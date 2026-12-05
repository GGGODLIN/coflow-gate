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
import { isValidSolanaAddress, symbolForMint } from "@/server/presets";
import {
  extractClientIp,
  perIpLiveLimiter,
  redactSecrets,
  serverCache,
} from "@/server/rate-limit";

export const runtime = "nodejs";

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

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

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
        message: "Provide two distinct non-USDC Solana token mint addresses.",
      },
      { status: 400 }
    );
  }

  const rawWindow = Number(body.windowSec ?? 300);
  const windowSec = rawWindow === 60 || rawWindow === 300 || rawWindow === 900 ? rawWindow : 300;
  const participationBps = Math.min(
    Math.max(Math.round(Number(body.participationBps ?? 500)), 50),
    5000
  );
  const directionMode: "all" | "directional" =
    body.directionMode === "directional" ? "directional" : "all";
  const haircutAlertBps = Math.min(
    Math.max(Math.round(Number(body.haircutAlertBps ?? 8500)), 1000),
    9900
  );

  const symA = symbolForMint(mintA);
  const symB = symbolForMint(mintB);

  try {
    const cacheKey = `live:coliq:${mintA}:${mintB}:${windowSec}:${participationBps}:${directionMode}:${haircutAlertBps}`;
    const cert = await serverCache.getOrRun<CoLiquidityCertificate>(cacheKey, 30_000, async () => {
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
        caseId: `live-coliq-${symA.toLowerCase()}-${symB.toLowerCase()}-${Date.now()}`,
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
