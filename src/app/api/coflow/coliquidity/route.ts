import { NextResponse } from "next/server";
import { evaluateCoLiquidityGate } from "@/core/coliquidity-gate";
import {
  CERTIFICATE_SCHEMA_VERSION,
  ENGINE_VERSION,
  type CoLiquidityCertificate,
} from "@/core/types";
import {
  USDC_MINT,
  fetchPoolTradesWithCoverage,
  findTopDirectUsdcPool,
} from "@/server/coingecko";
import {
  isValidSolanaAddress,
  safeSlugForMint,
  symbolForMint,
} from "@/server/presets";
import {
  extractClientIp,
  perIpLiveLimiter,
  redactSecrets,
  serverCache,
} from "@/server/rate-limit";

export const runtime = "nodejs";

function parseStrictInt(raw: unknown, min: number, max: number, fallback: number): number | null {
  if (raw === undefined) return fallback;
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (typeof raw === "string" && raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

export async function POST(request: Request) {
  const ip = extractClientIp(request.headers);
  const ipCheck = perIpLiveLimiter.tryConsume(`coliq:${ip}`, 1);
  if (!ipCheck.allowed) {
    return NextResponse.json(
      {
        error: "LIVE_RATE_LIMITED",
        message: `Live co-liquidity scan temporarily rate-limited. Retry in ${ipCheck.retryAfterSec}s or inspect recorded mainnet proofs.`,
        retryAfterSec: ipCheck.retryAfterSec,
      },
      { status: 429 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return NextResponse.json(
      { error: "INVALID_BODY", message: "Request body must be a JSON object." },
      { status: 400 }
    );
  }
  const body = rawBody as Record<string, unknown>;

  const mintA = typeof body.mintA === "string" ? body.mintA.trim() : "";
  const mintB = typeof body.mintB === "string" ? body.mintB.trim() : "";
  if (
    !isValidSolanaAddress(mintA) ||
    !isValidSolanaAddress(mintB) ||
    mintA === mintB ||
    mintA === USDC_MINT ||
    mintB === USDC_MINT
  ) {
    return NextResponse.json(
      {
        error: "INVALID_MINTS",
        message: "Provide two distinct valid 32-byte non-USDC Solana token mint addresses.",
      },
      { status: 400 }
    );
  }

  const rawWindow = parseStrictInt(body.windowSec, 60, 900, 300);
  if (rawWindow === null || ![60, 300, 900].includes(rawWindow)) {
    return NextResponse.json(
      { error: "INVALID_WINDOW", message: "windowSec must be 60, 300, or 900." },
      { status: 400 }
    );
  }
  const windowSec = rawWindow;

  const participationBps = parseStrictInt(body.participationBps, 50, 5000, 500);
  const haircutAlertBps = parseStrictInt(body.haircutAlertBps, 1000, 9900, 8500);
  if (participationBps === null || haircutAlertBps === null) {
    return NextResponse.json(
      {
        error: "INVALID_POLICY",
        message: "participationBps (50–5000) and haircutAlertBps (1000–9900) must be valid integers.",
      },
      { status: 400 }
    );
  }

  if (
    body.directionMode !== undefined &&
    body.directionMode !== "all" &&
    body.directionMode !== "directional"
  ) {
    return NextResponse.json(
      { error: "INVALID_DIRECTION", message: 'directionMode must be "all" or "directional".' },
      { status: 400 }
    );
  }
  const directionMode: "all" | "directional" =
    body.directionMode === "directional" ? "directional" : "all";

  const symA = symbolForMint(mintA);
  const symB = symbolForMint(mintB);
  const slugA = safeSlugForMint(mintA);
  const slugB = safeSlugForMint(mintB);

  try {
    const cacheKey = `live:coliq:${mintA}:${mintB}:${windowSec}:${participationBps}:${directionMode}:${haircutAlertBps}`;
    const cert = await serverCache.getOrRun<CoLiquidityCertificate>(cacheKey, 15_000, async () => {
      const poolA = await findTopDirectUsdcPool(mintA);
      if (!poolA) {
        throw new Error(`NO_DIRECT_USDC_POOL: No direct USDC pool found for ${symA}.`);
      }
      const poolB = await findTopDirectUsdcPool(mintB);
      if (!poolB) {
        throw new Error(`NO_DIRECT_USDC_POOL: No direct USDC pool found for ${symB}.`);
      }

      const legAData = await fetchPoolTradesWithCoverage({
        mint: mintA,
        symbol: symA,
        poolAddress: poolA.poolAddress,
        poolName: poolA.poolName,
        dex: poolA.dex,
        tvlMicroUsd: poolA.tvlMicroUsd,
        volume24hMicroUsd: poolA.volume24hMicroUsd,
      });
      const legBData = await fetchPoolTradesWithCoverage({
        mint: mintB,
        symbol: symB,
        poolAddress: poolB.poolAddress,
        poolName: poolB.poolName,
        dex: poolB.dex,
        tvlMicroUsd: poolB.tvlMicroUsd,
        volume24hMicroUsd: poolB.volume24hMicroUsd,
      });

      const inputs = {
        legA: legAData.coverage,
        legB: legBData.coverage,
        tradesA: legAData.trades,
        tradesB: legBData.trades,
        policy: {
          windowSec,
          participationBps,
          directionMode,
          minCompleteWindows: 6,
          haircutAlertBps,
        },
      };

      const claimedResult = evaluateCoLiquidityGate(inputs);
      return {
        schemaVersion: CERTIFICATE_SCHEMA_VERSION,
        engineVersion: ENGINE_VERSION,
        certificateType: "COLIQUIDITY_ALIGNMENT",
        caseId: `live-coliq-${slugA}-${slugB}-${Date.now()}`,
        title: `${symA} / USDC -> ${symB} / USDC Live Co-Liquidity Check`,
        capturedAt: new Date().toISOString(),
        attribution: {
          provider: "CoinGecko",
          label: "Data provided by CoinGecko",
          url: "https://www.coingecko.com/en/api",
          mode: "LIVE_CHECK",
          disclaimer:
            "Historical observed-window capacity estimate; not future liquidity guarantee or financial advice.",
        },
        inputs,
        claimedResult,
        sampleRpcReceipts: [],
      };
    });

    return NextResponse.json(cert, { status: 200 });
  } catch (err) {
    const rawMsg = redactSecrets(err instanceof Error ? err.message : String(err));
    const status = rawMsg.includes("429") || rawMsg.includes("RATE_LIMITED") ? 429 : 502;
    return NextResponse.json(
      {
        error: status === 429 ? "UPSTREAM_RATE_LIMITED" : "LIVE_CHECK_FAILED",
        message: rawMsg,
      },
      { status }
    );
  }
}
