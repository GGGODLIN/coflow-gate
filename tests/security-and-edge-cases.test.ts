import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { POST as postBatch } from "../src/app/api/coflow/batch/route";
import { POST as postCoLiq } from "../src/app/api/coflow/coliquidity/route";
import { GET as getTx } from "../src/app/api/coflow/tx/route";
import { evaluateBatchGate } from "../src/core/batch-gate";
import { formatMicroUsd } from "../src/core/bigint-math";
import { evaluateCoLiquidityGate } from "../src/core/coliquidity-gate";
import { CERTIFICATE_SCHEMA_VERSION, ENGINE_VERSION, type BatchCertificate, type BatchGateInputs } from "../src/core/types";
import { verifyCertificate } from "../src/core/verifier";
import { resolveCoinGeckoConfig, USDC_MINT } from "../src/server/coingecko";
import { fetchParallelBatchQuotes } from "../src/server/jupiter";
import {
  decodeBase58ByteLength,
  isValidSolanaAddress,
  isValidSolanaSignature,
} from "../src/server/presets";
import { CoalescedTtlCache, TokenBucketLimiter } from "../src/server/rate-limit";
import { fetchMintMetadata, verifySolanaTradeTransaction } from "../src/server/solana-rpc";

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

  it("rejects leading-plus strings and JSON arrays with HTTP 400 (never 500)", async () => {
    const rPlus = await postBatch(
      new Request("http://localhost/api/coflow/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": "10.0.1.1" },
        body: JSON.stringify({ mint: MINT, order1Usd: "+1000", order2Usd: "1000" }),
      })
    );
    expect(rPlus.status).toBe(400);

    const rArr = await postBatch(
      new Request("http://localhost/api/coflow/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": "10.0.1.2" },
        body: "[]",
      })
    );
    expect(rArr.status).toBe(400);
  });

  it("rejects undefined or non-positive contextSlot in both gate and offline verifier", () => {
    const inputs = makeExactBoundaryInputs("9900000");
    // Simulate missing contextSlot fields after JSON deserialization
    delete (inputs.quote1 as unknown as Record<string, unknown>).contextSlot;
    delete (inputs.quote2 as unknown as Record<string, unknown>).contextSlot;
    delete (inputs.quoteCombined as unknown as Record<string, unknown>).contextSlot;

    const evaluated = evaluateBatchGate(inputs);
    expect(evaluated.verdict).toBe("UNKNOWN");
    expect(evaluated.reasonCode).toBe("MISSING_SLOT");

    const cert: BatchCertificate = {
      schemaVersion: CERTIFICATE_SCHEMA_VERSION,
      engineVersion: ENGINE_VERSION,
      certificateType: "BATCH_COLLISION",
      caseId: "missing-slot-undefined",
      title: "Undefined slot check",
      capturedAt: "2026-12-06T00:00:00Z",
      attribution: {
        provider: "CoinGecko",
        label: "Data provided by CoinGecko",
        url: "https://www.coingecko.com/en/api",
        mode: "HISTORICAL_REPLAY",
        disclaimer: "Test",
      },
      inputs,
      claimedResult: evaluated,
    };
    const report = verifyCertificate(cert);
    expect(report.ok).toBe(true);
    expect(report.slotIntegrity).toBe("UNKNOWN");
  });

  it("enforces exact BigInt threshold in Co-Liquidity gate (84.9999% FAILS 85.00% threshold)", () => {
    const t0 = 1_765_000_200;
    const mintA = "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv";
    const mintB = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
    // Create 8 windows: total A = total B = 100,000,000,000 micro-USD; paired = 84,999,900,000 micro-USD (84.9999%)
    // Window 0: A=84,999,900,000, B=84,999,900,000; Window 1: A=15,001,000,000, B=0; Window 2: A=0, B=15,001,000,000
    const res = evaluateCoLiquidityGate({
      legA: {
        mint: mintA, symbol: "PENGU", poolAddress: "PA", poolName: "PENGU/USDC", dex: "orca",
        sourceTier: "geckoterminal-public", endpoint: "/trades", fetchedAt: "2026-12-06T00:00:00Z",
        coverageStartSec: t0, coverageEndSec: t0 + 300 * 8, rawRowsFetched: 2, dedupedTrades: 2,
        truncatedAtLimit: false, paginationStatus: "single-page-recent", tvlMicroUsd: "1", volume24hMicroUsd: "1",
      },
      legB: {
        mint: mintB, symbol: "JUP", poolAddress: "PB", poolName: "JUP/USDC", dex: "meteora",
        sourceTier: "geckoterminal-public", endpoint: "/trades", fetchedAt: "2026-12-06T00:00:00Z",
        coverageStartSec: t0, coverageEndSec: t0 + 300 * 8, rawRowsFetched: 2, dedupedTrades: 2,
        truncatedAtLimit: false, paginationStatus: "single-page-recent", tvlMicroUsd: "1", volume24hMicroUsd: "1",
      },
      tradesA: [
        { eventKey: "a1", tradeId: "1", txHash: "t1", blockNumber: 1, timestampSec: t0 + 460, kind: "sell", volumeMicroUsd: "84999900000", fromMint: mintA, toMint: USDC_MINT },
        { eventKey: "a2", tradeId: "2", txHash: "t2", blockNumber: 1, timestampSec: t0 + 760, kind: "sell", volumeMicroUsd: "15001000000", fromMint: mintA, toMint: USDC_MINT },
      ],
      tradesB: [
        { eventKey: "b1", tradeId: "3", txHash: "t3", blockNumber: 1, timestampSec: t0 + 460, kind: "buy", volumeMicroUsd: "84999900000", fromMint: USDC_MINT, toMint: mintB },
        { eventKey: "b2", tradeId: "4", txHash: "t4", blockNumber: 1, timestampSec: t0 + 1360, kind: "buy", volumeMicroUsd: "15001000000", fromMint: USDC_MINT, toMint: mintB },
      ],
      policy: {
        windowSec: 300,
        participationBps: 500,
        directionMode: "all",
        minCompleteWindows: 6,
        haircutAlertBps: 8500,
      },
    });
    expect(res.phase0?.coLiquidityRatioBps).toBe(8500); // rounded display bps is 8500!
    expect(res.verdict).toBe("FAIL"); // exact BigInt check catches 84.9999% < 85.00%!
  });

  it("enforces strict swapMode=ExactIn in Jupiter adapter and rejects missing swapMode", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          inputMint: MINT,
          outputMint: USDC_MINT,
          inAmount: "1000",
          outAmount: "999",
          contextSlot: 123,
          routePlan: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await expect(
        fetchParallelBatchQuotes({
          inputMint: MINT,
          outputMint: USDC_MINT,
          order1Atomic: 1000n,
          order2Atomic: 1000n,
        })
      ).rejects.toThrow(/JUPITER_SWAP_MODE_MISMATCH/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("handles RPC mintless signature-only, null token balances, uncached NOT_FOUND, and uncached Token-2022 epoch failure", async () => {
    let txCalls = 0;
    const txStub = vi.fn(async (_url: string, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body ?? "{}")) as { method: string; params: unknown[] };
      if (req.method === "getTransaction") {
        txCalls += 1;
        if (req.params[0] === "sig-null-balances") {
          return new Response(
            JSON.stringify({ result: { slot: 500, meta: { err: null, preTokenBalances: null, postTokenBalances: [] } } }),
            { status: 200 }
          );
        }
        if (req.params[0] === "sig-mintless") {
          return new Response(
            JSON.stringify({ result: { slot: 501, meta: { err: null, preTokenBalances: [], postTokenBalances: [] } } }),
            { status: 200 }
          );
        }
        if (req.params[0] === "sig-pending-then-ok") {
          if (txCalls <= 1) {
            return new Response(JSON.stringify({ result: null }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              result: {
                slot: 502,
                meta: {
                  err: null,
                  preTokenBalances: [{ accountIndex: 0, mint: MINT, uiTokenAmount: { amount: "100" } }],
                  postTokenBalances: [{ accountIndex: 0, mint: MINT, uiTokenAmount: { amount: "200" } }],
                },
              },
            }),
            { status: 200 }
          );
        }
      }
      if (req.method === "getAccountInfo") {
        return new Response(
          JSON.stringify({
            result: {
              context: { slot: 600 },
              value: {
                owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                data: {
                  parsed: {
                    info: {
                      decimals: 6,
                      extensions: [
                        {
                          extension: "transferFeeConfig",
                          state: {
                            newerTransferFee: { epoch: 800, transferFeeBasisPoints: 50, maximumFee: "1000" },
                            olderTransferFee: { epoch: 700, transferFeeBasisPoints: 25, maximumFee: "500" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          }),
          { status: 200 }
        );
      }
      if (req.method === "getEpochInfo") {
        return new Response(JSON.stringify({ error: { code: -32000, message: "secret upstream trace" } }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: null }), { status: 200 });
    });

    vi.stubGlobal("fetch", txStub);
    try {
      const rNullBal = await verifySolanaTradeTransaction("sig-null-balances", MINT);
      expect(rNullBal.status).toBe("BALANCE_DATA_UNAVAILABLE");
      expect(rNullBal.verifiedMint).toBe(MINT);

      const rMintless = await verifySolanaTradeTransaction("sig-mintless");
      expect(rMintless.status).toBe("SIGNATURE_ONLY");
      expect(rMintless.verifiedMint).toBeNull();

      txCalls = 0;
      const rFirst = await verifySolanaTradeTransaction("sig-pending-then-ok", MINT);
      expect(rFirst.status).toBe("NOT_FOUND");
      const rSecond = await verifySolanaTradeTransaction("sig-pending-then-ok", MINT);
      expect(rSecond.status).toBe("VERIFIED_ONCHAIN");
      expect(rSecond.verifiedMint).toBe(MINT);

      // Token-2022 epoch failure marks transferFeeUnknown and does NOT cache the failed state
      const meta1 = await fetchMintMetadata("Token2022TestMint111111111111111111111111111", "T22");
      expect(meta1.transferFeeUnknown).toBe(true);
      expect(meta1.transferFeeBps).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects mismatched engineVersion, missing per-entry token amount, and out-of-range rounding numbers", async () => {
    // 1. Unsupported legacy engineVersion is rejected cleanly instead of misreporting arithmetic failure
    const inputs = makeExactBoundaryInputs("9900000");
    const legacyCert = {
      schemaVersion: CERTIFICATE_SCHEMA_VERSION,
      engineVersion: "coflow-gate/1.0.0",
      certificateType: "BATCH_COLLISION",
      caseId: "legacy-engine",
      title: "Legacy",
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
    const legacyRep = verifyCertificate(legacyCert);
    expect(legacyRep.ok).toBe(false);
    expect(legacyRep.firstMismatch?.field).toBe("engineVersion");

    // 2. Out-of-range numbers that would round into [100, 5_000_000] are rejected with 400
    const rLow = await postBatch(
      new Request("http://localhost/api/coflow/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-real-ip": "10.0.2.1" },
        body: JSON.stringify({ mint: MINT, order1Usd: 99.9999999, order2Usd: 1000 }),
      })
    );
    expect(rLow.status).toBe(400);

    // 3. Per-entry missing uiTokenAmount.amount returns BALANCE_DATA_UNAVAILABLE
    const partialStub = vi.fn(async () =>
      new Response(
        JSON.stringify({
          result: {
            slot: 777,
            meta: {
              err: null,
              preTokenBalances: [{ accountIndex: 0, mint: MINT, uiTokenAmount: {} }],
              postTokenBalances: [{ accountIndex: 0, mint: MINT, uiTokenAmount: { amount: "100" } }],
            },
          },
        }),
        { status: 200 }
      )
    );
    vi.stubGlobal("fetch", partialStub);
    try {
      const rPartial = await verifySolanaTradeTransaction("sig-partial-missing-amount", MINT);
      expect(rPartial.status).toBe("BALANCE_DATA_UNAVAILABLE");
      expect(rPartial.mintMatched).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("recovers Token-2022 transferFeeBps on second call once getEpochInfo recovers (no negative caching)", async () => {
    let epochOk = false;
    const recoverStub = vi.fn(async (_url: string, init?: RequestInit) => {
      const req = JSON.parse(String(init?.body ?? "{}")) as { method: string };
      if (req.method === "getAccountInfo") {
        return new Response(
          JSON.stringify({
            result: {
              context: { slot: 800 },
              value: {
                owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
                data: {
                  parsed: {
                    info: {
                      decimals: 6,
                      extensions: [
                        {
                          extension: "transferFeeConfig",
                          state: {
                            newerTransferFee: { epoch: 800, transferFeeBasisPoints: 50, maximumFee: "1000" },
                            olderTransferFee: { epoch: 700, transferFeeBasisPoints: 25, maximumFee: "500" },
                          },
                        },
                      ],
                    },
                  },
                },
              },
            },
          }),
          { status: 200 }
        );
      }
      if (req.method === "getEpochInfo") {
        if (!epochOk) {
          return new Response(JSON.stringify({ error: { code: -32000, message: "transient" } }), { status: 200 });
        }
        return new Response(JSON.stringify({ result: { epoch: 850 } }), { status: 200 });
      }
      return new Response(JSON.stringify({ result: null }), { status: 200 });
    });

    vi.stubGlobal("fetch", recoverStub);
    try {
      const mintKey = "Token2022RecoverMint22222222222222222222222";
      const first = await fetchMintMetadata(mintKey, "T22R");
      expect(first.transferFeeUnknown).toBe(true);
      epochOk = true;
      const second = await fetchMintMetadata(mintKey, "T22R");
      expect(second.transferFeeUnknown).toBeUndefined();
      expect(second.transferFeeBps).toBe(50);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("caps both store size and concurrent inflight map size on CoalescedTtlCache", async () => {
    const cache = new CoalescedTtlCache(3);
    let peakInflight = 0;
    const loaders = Array.from({ length: 6 }, (_, i) =>
      cache.getOrRun(`conc-${i}`, 60_000, async () => {
        peakInflight = Math.max(peakInflight, cache.inflightSize);
        await new Promise((r) => setTimeout(r, 15));
        return i;
      })
    );
    await Promise.all(loaders);
    expect(peakInflight).toBeLessThanOrEqual(3);
    expect(cache.size).toBeLessThanOrEqual(3);
  });

  it("rejects missing attribution envelope and non-string engineVersion safely, and prevents saturated cache stale overwrites", async () => {
    const inputs = makeExactBoundaryInputs("9900000");
    const noAttr = {
      schemaVersion: CERTIFICATE_SCHEMA_VERSION,
      engineVersion: ENGINE_VERSION,
      certificateType: "BATCH_COLLISION",
      caseId: "no-attr",
      title: "Missing attribution",
      capturedAt: "2026-12-06T00:00:00Z",
      inputs,
      claimedResult: evaluateBatchGate(inputs),
    };
    const rNoAttr = verifyCertificate(noAttr);
    expect(rNoAttr.ok).toBe(false);
    expect(rNoAttr.firstMismatch?.field).toBe("attribution");

    const badEngineObj = { ...noAttr, engineVersion: Object.create(null) };
    const rBadEngine = verifyCertificate(badEngineObj);
    expect(rBadEngine.ok).toBe(false);
    expect(rBadEngine.firstMismatch?.field).toBe("engineVersion");

    // Saturated overflow request finishing late must NOT overwrite a newer cached value
    const cache = new CoalescedTtlCache(1);
    let releaseBlocker!: () => void;
    const blocker = cache.getOrRun("slot-0", 60_000, () => new Promise<string>((r) => {
      releaseBlocker = () => r("blocker");
    }));
    let releaseSlowOverflow!: () => void;
    const slowOverflow = cache.getOrRun("target", 60_000, () => new Promise<string>((r) => {
      releaseSlowOverflow = () => r("stale-old");
    }));
    releaseBlocker();
    await blocker;
    // Now cache has free inflight slot -> fresh request caches "fresh-new"
    const fresh = await cache.getOrRun("target", 60_000, async () => "fresh-new");
    expect(fresh).toBe("fresh-new");
    // Now stale saturated overflow finishes late
    releaseSlowOverflow();
    expect(await slowOverflow).toBe("stale-old");
    // Cache must STILL serve "fresh-new", not "stale-old"
    expect(await cache.getOrRun("target", 60_000, async () => "should-not-run")).toBe("fresh-new");
  });
});
