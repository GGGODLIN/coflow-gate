import { NextResponse } from "next/server";
import { parseDecimalScaled } from "@/core/bigint-math";
import { evaluateBatchGate } from "@/core/batch-gate";
import {
  CERTIFICATE_SCHEMA_VERSION,
  ENGINE_VERSION,
  type BatchCertificate,
} from "@/core/types";
import { USDC_MINT, fetchSolanaRefPrice } from "@/server/coingecko";
import { fetchParallelBatchQuotes } from "@/server/jupiter";
import { isValidSolanaAddress, symbolForMint } from "@/server/presets";
import {
  extractClientIp,
  perIpLiveLimiter,
  redactSecrets,
  serverCache,
} from "@/server/rate-limit";
import { fetchMintMetadata } from "@/server/solana-rpc";

export const runtime = "nodejs";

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

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "INVALID_JSON" }, { status: 400 });
  }

  const mint = typeof body.mint === "string" ? body.mint.trim() : "";
  if (!isValidSolanaAddress(mint) || mint === USDC_MINT) {
    return NextResponse.json(
      { error: "INVALID_MINT", message: "Provide a valid non-USDC Solana token mint address." },
      { status: 400 }
    );
  }

  const order1Usd = Number(body.order1Usd);
  const order2Usd = Number(body.order2Usd);
  const maxBatchPenaltyBps = Math.min(
    Math.max(Math.round(Number(body.maxBatchPenaltyBps ?? 100)), 1),
    5000
  );
  const maxRefDiscountBps = Math.min(
    Math.max(Math.round(Number(body.maxRefDiscountBps ?? 300)), 1),
    5000
  );

  if (
    !Number.isFinite(order1Usd) ||
    !Number.isFinite(order2Usd) ||
    order1Usd < 100 ||
    order2Usd < 100 ||
    order1Usd > 5_000_000 ||
    order2Usd > 5_000_000
  ) {
    return NextResponse.json(
      {
        error: "INVALID_AMOUNT",
        message: "Each order leg must be between $100 and $5,000,000 USD notional.",
      },
      { status: 400 }
    );
  }

  const symbol =
    typeof body.symbol === "string" && body.symbol.trim().length > 0
      ? body.symbol.trim().slice(0, 16)
      : symbolForMint(mint);

  try {
    const cacheKey = `live:batch:${mint}:${Math.round(order1Usd)}:${Math.round(order2Usd)}:${maxBatchPenaltyBps}:${maxRefDiscountBps}`;
    const cert = await serverCache.getOrRun<BatchCertificate>(cacheKey, 10_000, async () => {
      const [token, refPrice] = await Promise.all([
        fetchMintMetadata(mint, symbol),
        fetchSolanaRefPrice(mint),
      ]);
      if (!refPrice) {
        throw new Error("COINGECKO_NO_PRICE: Token USD reference price not available on CoinGecko.");
      }
      const priceUsd = Number(refPrice.priceMicroUsd) / 1e6;
      if (priceUsd <= 0) {
        throw new Error("COINGECKO_ZERO_PRICE: Reference price is zero.");
      }
      const order1Atomic = parseDecimalScaled((order1Usd / priceUsd).toFixed(6), token.decimals);
      const order2Atomic = parseDecimalScaled((order2Usd / priceUsd).toFixed(6), token.decimals);

      // Single atomic parallel quote bundle (up to 1 automatic retry on slot drift)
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
        caseId: `live-batch-${symbol.toLowerCase()}-${Date.now()}`,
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
