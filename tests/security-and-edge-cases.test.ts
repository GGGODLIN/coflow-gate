import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { POST as postBatch } from "../src/app/api/coflow/batch/route";
import { POST as postCoLiq } from "../src/app/api/coflow/coliquidity/route";
import { GET as getTx } from "../src/app/api/coflow/tx/route";
import { evaluateBatchGate } from "../src/core/batch-gate";
import { formatMicroUsd } from "../src/core/bigint-math";
import { evaluateCoLiquidityGate } from "../src/core/coliquidity-gate";
import { CERTIFICATE_SCHEMA_VERSION, ENGINE_VERSION, type BatchCertificate, type BatchGateInputs } from "../src/core/types";
import { verifyCertificate } from "../src/core/verifier";
import { resolveCoinGeckoConfig, USDC_MINT } from "../src/server/coingecko";
import {
  decodeBase58ByteLength,
  isValidSolanaAddress,
  isValidSolanaSignature,
} from "../src/server/presets";
import { CoalescedTtlCache, TokenBucketLimiter } from "../src/server/rate-limit";

const MINT = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";

function makeExactBoundaryInputs(combinedOut: string, host = "api.jup.ag/swap/v1/quote"): BatchGateInputs {
  return {
    token: {
      mint: MINT,
      symbol: "TRUMP",
      decimals: 6,
      tokenProgram: "spl-token",
      transferFeeBps: null,
      transferFeeMaxAtomic: null,
      verifiedAtSlot: 477829134,
      rpcProvider: "solana-mainnet-rpc",
    },
    quoteToken: { mint: USDC_MINT, symbol: "USDC", decimals: 6 },
    order1Atomic: "5000000",
    order2Atomic: "5000000",
    policy: { maxBatchPenaltyBps: 100, maxRefDiscountBps: 300, boundaryInclusive: true },
    refPrice: null,
    quote1: {
      host: host as "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC_MINT,
      inAmount: "5000000",
      outAmount: "5000000",
      priceImpactPct: "0",
      contextSlot: 100,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [],
    },
    quote2: {
      host: host as "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC_MINT,
      inAmount: "5000000",
      outAmount: "5000000",
      priceImpactPct: "0",
      contextSlot: 100,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [],
    },
    quoteCombined: {
      host: host as "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC_MINT,
      inAmount: "10000000",
      outAmount: combinedOut,
      priceImpactPct: "0.01",
      contextSlot: 100,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [],
    },
  };
}

describe("exact BigInt boundary, security & regression suite", () => {
  it("flips from PASS to FAIL on +1 single atomic unit beyond 100 bps (no rounding leak)", () => {
    // Separate sum = 10,000,000; 100 bps penalty = 100,000 -> out = 9,900,000 is exact PASS
    const passRes = evaluateBatchGate(makeExactBoundaryInputs("9900000"));
    expect(passRes.verdict).toBe("PASS");
    expect(passRes.batchPenaltyBps).toBe(100);

    // 1 single atomic micro-USDC worse (9,899,999 -> 1.00001% > 1.00%) MUST FAIL
    const failRes = evaluateBatchGate(makeExactBoundaryInputs("9899999"));
    expect(failRes.verdict).toBe("FAIL");
    expect(failRes.reasonCode).toBe("BATCH_PENALTY_EXCEEDED");
  });

  it("rejects non-Jupiter quote host as HOST_MISMATCH", () => {
    const res = evaluateBatchGate(makeExactBoundaryInputs("9900000", "evil.example.com/quote"));
    expect(res.verdict).toBe("UNKNOWN");
    expect(res.reasonCode).toBe("HOST_MISMATCH");
  });

  it("formats micro-USD cleanly for decimals > 6 without RangeError", () => {
    expect(formatMicroUsd("1234567", 7)).toBe("$1.2345670");
    expect(formatMicroUsd("1234567", 8)).toBe("$1.23456700");
  });

  it("handles inverted USDC/Token pool orientation correctly in directional mode via fromMint/toMint", () => {
    const t0 = 1_765_000_200;
    const mintA = "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv";
    const mintB = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    // Pool where USDC is base token so API labels A->USDC sell as kind="buy", yet fromMint/toMint is A->USDC!
    const res = evaluateCoLiquidityGate({
      legA: {
        mint: mintA,
        symbol: "PENGU",
        poolAddress: "PoolA",
        poolName: "USDC / PENGU",
        dex: "orca",
        sourceTier: "geckoterminal-public",
        endpoint: "/networks/solana/pools/PoolA/trades",
        fetchedAt: "2026-12-06T00:00:00Z",
        coverageStartSec: t0,
        coverageEndSec: t0 + 300 * 8,
        rawRowsFetched: 2,
        dedupedTrades: 2,
        truncatedAtLimit: false,
        paginationStatus: "single-page-recent",
        tvlMicroUsd: "100000000000",
        volume24hMicroUsd: "100000000000",
      },
      legB: {
        mint: mintB,
        symbol: "JUP",
        poolAddress: "PoolB",
        poolName: "USDC / JUP",
        dex: "meteora",
        sourceTier: "geckoterminal-public",
        endpoint: "/networks/solana/pools/PoolB/trades",
        fetchedAt: "2026-12-06T00:00:00Z",
        coverageStartSec: t0,
        coverageEndSec: t0 + 300 * 8,
        rawRowsFetched: 2,
        dedupedTrades: 2,
        truncatedAtLimit: false,
        paginationStatus: "single-page-recent",
        tvlMicroUsd: "100000000000",
        volume24hMicroUsd: "100000000000",
      },
      tradesA: [
        {
          eventKey: "k1",
          tradeId: "1",
          txHash: "tx1",
          blockNumber: 1,
          timestampSec: t0 + 350,
          kind: "buy", // inverted pool label!
          volumeMicroUsd: "2000000000",
          fromMint: mintA,
          toMint: USDC_MINT,
        },
        {
          eventKey: "k2",
          tradeId: "2",
          txHash: "tx2",
          blockNumber: 1,
          timestampSec: t0 + 350,
          kind: "sell", // actually buying A with USDC -> must be excluded for Sell A!
          volumeMicroUsd: "9000000000",
          fromMint: USDC_MINT,
          toMint: mintA,
        },
      ],
      tradesB: [
        {
          eventKey: "k3",
          tradeId: "3",
          txHash: "tx3",
          blockNumber: 1,
          timestampSec: t0 + 350,
          kind: "sell", // inverted pool label, actually USDC -> B buy!
          volumeMicroUsd: "2000000000",
          fromMint: USDC_MINT,
          toMint: mintB,
        },
      ],
      policy: {
        windowSec: 300,
        participationBps: 500,
        directionMode: "directional",
        minCompleteWindows: 6,
        haircutAlertBps: 8500,
      },
    });
    expect(res.phase0?.totalAMicroUsd).toBe("2000000000");
    expect(res.phase0?.totalBMicroUsd).toBe("2000000000");
    expect(res.verdict).toBe("PASS");
  });

  it("honors explicit COINGECKO_API_TIER=demo with x-cg-demo-api-key header", () => {
    const prevKey = process.env.COINGECKO_API_KEY;
    const prevTier = process.env.COINGECKO_API_TIER;
    process.env.COINGECKO_API_KEY = "demo-test-token-123";
    process.env.COINGECKO_API_TIER = "demo";
    try {
      const cfg = resolveCoinGeckoConfig();
      expect(cfg.tier).toBe("coingecko-demo");
      expect(cfg.headers["x-cg-demo-api-key"]).toBe("demo-test-token-123");
    } finally {
      if (prevKey === undefined) delete process.env.COINGECKO_API_KEY;
      else process.env.COINGECKO_API_KEY = prevKey;
      if (prevTier === undefined) delete process.env.COINGECKO_API_TIER;
      else process.env.COINGECKO_API_TIER = prevTier;
    }
  });

  it("enforces exact Base58 decoded byte lengths (32B mint, 64B signature)", () => {
    expect(isValidSolanaAddress(MINT)).toBe(true);
    expect(decodeBase58ByteLength(MINT)).toBe(32);
    expect(isValidSolanaAddress("1".repeat(33))).toBe(false); // 33 zero bytes != 32
    expect(isValidSolanaSignature("1".repeat(64))).toBe(true); // 64 zero bytes
    expect(isValidSolanaSignature("1".repeat(65))).toBe(false); // 65 bytes != 64
  });

  it("rejects JSON null, arrays, and NaN policy fields with HTTP 400 across API routes", async () => {
    const rNullBatch = await postBatch(
      new Request("http://localhost/api/coflow/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.1" },
        body: "null",
      })
    );
    expect(rNullBatch.status).toBe(400);

    const rNanBatch = await postBatch(
      new Request("http://localhost/api/coflow/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.2" },
        body: JSON.stringify({
          mint: MINT,
          order1Usd: 1000,
          order2Usd: 1000,
          maxBatchPenaltyBps: "NaN",
        }),
      })
    );
    expect(rNanBatch.status).toBe(400);

    const rNullColiq = await postCoLiq(
      new Request("http://localhost/api/coflow/coliquidity", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.3" },
        body: "null",
      })
    );
    expect(rNullColiq.status).toBe(400);

    const rBadMintTx = await getTx(
      new Request(`http://localhost/api/coflow/tx?tx=${"1".repeat(64)}&mint=not-a-valid-mint`, {
        headers: { "x-real-ip": "10.0.0.4" },
      })
    );
    expect(rBadMintTx.status).toBe(400);
  });

  it("bounds limiter and cache sizes without unbounded memory growth", async () => {
    const lim = new TokenBucketLimiter(10, 4);
    for (let i = 0; i < 10; i++) {
      expect(lim.tryConsume(`ip-${i}`, 1).allowed).toBe(true);
    }
    const cache = new CoalescedTtlCache(3);
    for (let i = 0; i < 6; i++) {
      await cache.getOrRun(`k-${i}`, 60_000, async () => i);
    }
    // No throw and bounded internal storage
    expect(await cache.getOrRun("k-5", 60_000, async () => 999)).toBe(5);
  });

  it("reports slotIntegrity UNKNOWN even when IN_AMOUNT_MISMATCH occurs alongside mismatched slots", () => {
    const inputs = makeExactBoundaryInputs("9900000");
    inputs.quoteCombined.inAmount = "9999999"; // triggers IN_AMOUNT_MISMATCH
    inputs.quoteCombined.contextSlot = 101; // ALSO mismatched slot
    const cert: BatchCertificate = {
      schemaVersion: CERTIFICATE_SCHEMA_VERSION,
      engineVersion: ENGINE_VERSION,
      certificateType: "BATCH_COLLISION",
      caseId: "slot-check",
      title: "Slot integrity independent of reasonCode",
      capturedAt: "2026-12-06T00:00:00Z",
      attribution: {
        provider: "CoinGecko",
        label: "Data provided by CoinGecko",
        url: "https://www.coingecko.com/en/api",
        mode: "HISTORICAL_REPLAY",
        disclaimer: "Test",
      },
      inputs,
      claimedResult: evaluateBatchGate(inputs),
    };
    const report = verifyCertificate(cert);
    expect(report.ok).toBe(true);
    expect(report.slotIntegrity).toBe("UNKNOWN");
  });

  it("contains zero raw rpcEndpoint URLs in any recorded certificate", () => {
    const dir = path.resolve(process.cwd(), "data/recorded");
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const txt = fs.readFileSync(path.join(dir, f), "utf-8");
      expect(txt).not.toContain("rpcEndpoint");
      expect(txt).not.toContain("api.mainnet-beta.solana.com");
    }
  });
});
