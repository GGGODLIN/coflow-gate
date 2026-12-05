import { NextResponse } from "next/server";
import { divRoundHalfEven, parseAtomic, parseDecimalToMicro } from "@/core/bigint-math";
import { evaluateBatchGate } from "@/core/batch-gate";
import {
  CERTIFICATE_SCHEMA_VERSION,
  ENGINE_VERSION,
  type BatchCertificate,
} from "@/core/types";
import { USDC_MINT, fetchSolanaRefPrice } from "@/server/coingecko";
import { fetchParallelBatchQuotes } from "@/server/jupiter";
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
import { fetchMintMetadata } from "@/server/solana-rpc";

export const runtime = "nodejs";

function parseStrictPositiveUsdToMicro(
  raw: unknown,
  minUsd: number,
  maxUsd: number,
  minMicro: bigint,
  maxMicro: bigint
): bigint | null {
  let canonical: string;
  if (typeof raw === "number") {
    // Reject out-of-range numbers BEFORE formatting so 99.9999999 / 5000000.0000001 cannot round into range
    if (!Number.isFinite(raw) || raw < minUsd || raw > maxUsd) return null;
    const rawStr = String(raw);
    if (!/^\d+(?:\.\d{1,6})?$/.test(rawStr)) return null;
    canonical = rawStr;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(?:\.\d{1,6})?$/.test(trimmed)) return null;
    canonical = trimmed;
  } else {
    return null;
  }
  try {
    const micro = parseDecimalToMicro(canonical);
    if (micro < minMicro || micro > maxMicro) return null;
    return micro;
  } catch {
    return null;
  }
}

function parseStrictFiniteInt(
  raw: unknown,
  min: number,
  max: number,
  defaultVal: number
): number | null {
  if (raw === undefined) return defaultVal;
  if (typeof raw !== "number" && typeof raw !== "string") return null;
  if (typeof raw === "string" && !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export async function POST(request: Request) {
  const ip = extractClientIp(request.headers);
  const ipCheck = perIpLiveLimiter.tryConsume(`batch:${ip}`, 1);
  if (!ipCheck.allowed) {
    return NextResponse.json(
      {
        error: "LIVE_RATE_LIMITED",
        message: `Live quoting temporarily rate-limited. Retry in ${ipCheck.retryAfterSec}s or inspect recorded mainnet proofs.`,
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

  const mint = typeof body.mint === "string" ? body.mint.trim() : "";
  if (!isValidSolanaAddress(mint) || mint === USDC_MINT) {
    return NextResponse.json(
      { error: "INVALID_MINT", message: "Provide a valid 32-byte non-USDC Solana token mint address." },
      { status: 400 }
    );
  }

  const MIN_USD_MICRO = 100_000_000n; // $100
  const MAX_USD_MICRO = 5_000_000_000_000n; // $5,000,000
  const order1MicroUsd = parseStrictPositiveUsdToMicro(body.order1Usd, 100, 5_000_000, MIN_USD_MICRO, MAX_USD_MICRO);
  const order2MicroUsd = parseStrictPositiveUsdToMicro(body.order2Usd, 100, 5_000_000, MIN_USD_MICRO, MAX_USD_MICRO);
  const maxBatchPenaltyBps = parseStrictFiniteInt(body.maxBatchPenaltyBps, 1, 5000, 100);
  const maxRefDiscountBps = parseStrictFiniteInt(body.maxRefDiscountBps, 1, 5000, 300);

  if (order1MicroUsd === null || order2MicroUsd === null) {
    return NextResponse.json(
      {
        error: "INVALID_AMOUNT",
        message: "Each order leg must be an unsigned decimal between $100 and $5,000,000 USD notional (up to 6 decimal places).",
      },
      { status: 400 }
    );
  }

  if (maxBatchPenaltyBps === null || maxRefDiscountBps === null) {
    return NextResponse.json(
      {
        error: "INVALID_POLICY",
        message: "maxBatchPenaltyBps and maxRefDiscountBps must be integers between 1 and 5000.",
      },
      { status: 400 }
    );
  }

  const symbol = symbolForMint(mint);
  const safeSlug = safeSlugForMint(mint);

  try {
    const cacheKey = `live:batch:${mint}:${order1MicroUsd.toString()}:${order2MicroUsd.toString()}:${maxBatchPenaltyBps}:${maxRefDiscountBps}`;
    const cert = await serverCache.getOrRun<BatchCertificate>(
      cacheKey,
      15_000,
      async () => {
        const [token, refPrice] = await Promise.all([
          fetchMintMetadata(mint, symbol),
          fetchSolanaRefPrice(mint),
        ]);
        if (!refPrice) {
          throw new Error("COINGECKO_NO_PRICE: Token USD reference price not available on CoinGecko.");
        }
        const priceMicro = parseAtomic(refPrice.priceMicroUsd, "refPrice.priceMicroUsd");
        if (priceMicro <= 0n) {
          throw new Error("COINGECKO_ZERO_PRICE: Reference price is zero.");
        }
        // Exact BigInt conversion to atomic token units (no float truncation)
        const scale = 10n ** BigInt(token.decimals);
        const order1Atomic = divRoundHalfEven(order1MicroUsd * scale, priceMicro);
        const order2Atomic = divRoundHalfEven(order2MicroUsd * scale, priceMicro);

        let quotes = await fetchParallelBatchQuotes({
          inputMint: mint,
          outputMint: USDC_MINT,
          order1Atomic,
          order2Atomic,
          slippageBps: 500,
        });
        if (
          quotes.quote1.contextSlot !== quotes.quote2.contextSlot ||
          quotes.quote1.contextSlot !== quotes.quoteCombined.contextSlot
        ) {
          quotes = await fetchParallelBatchQuotes({
            inputMint: mint,
            outputMint: USDC_MINT,
            order1Atomic,
            order2Atomic,
            slippageBps: 500,
          });
        }

        const inputs = {
          token,
          quoteToken: { mint: USDC_MINT, symbol: "USDC" as const, decimals: 6 as const },
          order1Atomic: order1Atomic.toString(),
          order2Atomic: order2Atomic.toString(),
          policy: {
            maxBatchPenaltyBps,
            maxRefDiscountBps,
            boundaryInclusive: true as const,
          },
          refPrice,
          quote1: quotes.quote1,
          quote2: quotes.quote2,
          quoteCombined: quotes.quoteCombined,
        };

        const claimedResult = evaluateBatchGate(inputs);
        return {
          schemaVersion: CERTIFICATE_SCHEMA_VERSION,
          engineVersion: ENGINE_VERSION,
          certificateType: "BATCH_COLLISION",
          caseId: `live-batch-${safeSlug}-${Date.now()}`,
          title: `${symbol} -> USDC Live Same-Slot Batch Check`,
          capturedAt: new Date().toISOString(),
          attribution: {
            provider: "CoinGecko",
            label: "Data provided by CoinGecko",
            url: "https://www.coingecko.com/en/api",
            mode: "LIVE_CHECK",
            disclaimer:
              "Live quote snapshot pinned to Solana contextSlot; not guaranteed fill or financial advice.",
          },
          inputs,
          claimedResult,
        };
      },
      // Do not cache transient unknown-epoch Token-2022 states so recovery is immediate
      (c) => !c.inputs.token.transferFeeUnknown
    );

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
