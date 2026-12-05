import { describe, expect, it } from "vitest";
import { evaluateBatchGate } from "../src/core/batch-gate";
import type { BatchGateInputs, RouteHop } from "../src/core/types";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";

function hop(ammKey: string, label = "Meteora DLMM"): RouteHop {
  return {
    ammKey,
    label,
    inputMint: MINT,
    outputMint: USDC,
    inAmount: "1000000000",
    outAmount: "1000000000",
    feeAmount: "1000",
    feeMint: MINT,
    percent: 100,
  };
}

function makeBaseInputs(overrides?: Partial<BatchGateInputs>): BatchGateInputs {
  return {
    token: {
      mint: MINT,
      symbol: "TRUMP",
      decimals: 6,
      tokenProgram: "spl-token",
      transferFeeBps: null,
      transferFeeMaxAtomic: null,
      verifiedAtSlot: 477829134,
    },
    quoteToken: { mint: USDC, symbol: "USDC", decimals: 6 },
    order1Atomic: "10000000000", // 10,000 tokens
    order2Atomic: "10000000000",
    policy: {
      maxBatchPenaltyBps: 100, // 1.00%
      maxRefDiscountBps: 300, // 3.00%
      boundaryInclusive: true,
    },
    refPrice: {
      priceMicroUsd: "1000000", // $1.00
      sourceTier: "geckoterminal-public",
      endpoint: "/simple/networks/solana/token_price/{addresses}",
      fetchedAt: "2026-12-06T00:00:00Z",
      upstreamLastUpdatedAt: null,
      stale: false,
    },
    quote1: {
      host: "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC,
      inAmount: "10000000000",
      outAmount: "9800000000", // $9,800 (2% discount -> PASS <= 3%)
      priceImpactPct: "0.02",
      contextSlot: 477829134,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [hop("PoolAAA")],
    },
    quote2: {
      host: "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC,
      inAmount: "10000000000",
      outAmount: "9800000000",
      priceImpactPct: "0.02",
      contextSlot: 477829134,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [hop("PoolAAA")],
    },
    quoteCombined: {
      host: "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC,
      inAmount: "20000000000",
      outAmount: "19404000000", // exactly 1.00% (100 bps) below 19,600,000,000 -> PASS boundary
      priceImpactPct: "0.03",
      contextSlot: 477829134,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [hop("PoolAAA")],
    },
    ...overrides,
  };
}

describe("evaluateBatchGate", () => {
  it("passes at exact inclusive boundary (100 bps) and flips to FAIL at +1 bps beyond threshold", () => {
    const exactPass = evaluateBatchGate(makeBaseInputs());
    expect(exactPass.verdict).toBe("PASS");
    expect(exactPass.batchPenaltyBps).toBe(100);
    expect(exactPass.routeAttribution).toBe("SINGLE_SHARED_POOL");

    // Subtract 1,000,000 micro-USDC (~0.51 bps -> rounds to 101 bps)
    const inputsFail = makeBaseInputs();
    inputsFail.quoteCombined.outAmount = "19402000000";
    const failRes = evaluateBatchGate(inputsFail);
    expect(failRes.verdict).toBe("FAIL");
    expect(failRes.batchPenaltyBps).toBe(101);
    expect(failRes.reasonCode).toBe("BATCH_PENALTY_EXCEEDED");
  });

  it("detects BOTH_PENALTY_AND_FLOOR_FLIP when Order 1 & 2 pass individually but combined breaks ref floor", () => {
    const inp = makeBaseInputs();
    inp.quoteCombined.outAmount = "17500000000"; // 12.5% ref discount vs 2% individual
    inp.quoteCombined.routePlan = [hop("PoolAAA"), hop("PoolBBB", "Orca Whirlpool")];
    const res = evaluateBatchGate(inp);
    expect(res.verdict).toBe("FAIL");
    expect(res.collisionFlip).toBe(true);
    expect(res.reasonCode).toBe("BOTH_PENALTY_AND_FLOOR_FLIP");
    expect(res.routeAttribution).toBe("AGGREGATED_MULTI_POOL_ROUTE");
    expect(res.distinctAmmKeys).toEqual(["PoolAAA", "PoolBBB"]);
  });

  it("returns UNKNOWN on contextSlot mismatch or missing contextSlot", () => {
    const mismatch = makeBaseInputs();
    mismatch.quoteCombined.contextSlot = 477829135;
    const r1 = evaluateBatchGate(mismatch);
    expect(r1.verdict).toBe("UNKNOWN");
    expect(r1.reasonCode).toBe("SLOT_MISMATCH");

    const missing = makeBaseInputs();
    missing.quote1.contextSlot = null;
    const r2 = evaluateBatchGate(missing);
    expect(r2.verdict).toBe("UNKNOWN");
    expect(r2.reasonCode).toBe("MISSING_SLOT");
  });

  it("returns UNKNOWN if combined inAmount does not equal order1 + order2", () => {
    const bad = makeBaseInputs();
    bad.quoteCombined.inAmount = "19999999999";
    const res = evaluateBatchGate(bad);
    expect(res.verdict).toBe("UNKNOWN");
    expect(res.reasonCode).toBe("IN_AMOUNT_MISMATCH");
  });

  it("emits Token-2022 transfer fee warning and marks 0-penalty control cleanly", () => {
    const ctrl = makeBaseInputs();
    ctrl.token.tokenProgram = "token-2022";
    ctrl.token.transferFeeBps = 100;
    ctrl.token.transferFeeMaxAtomic = "5000000";
    ctrl.quoteCombined.outAmount = "19600000000"; // exact 0 penalty
    const res = evaluateBatchGate(ctrl);
    expect(res.verdict).toBe("PASS");
    expect(res.noExtraPenaltyObserved).toBe(true);
    expect(res.batchPenaltyDisplayPct).toBe("0.00%");
    expect(res.token2022FeeWarning).toContain("Token-2022 transfer fee active");
  });
});
