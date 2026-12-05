import { describe, expect, it } from "vitest";
import { evaluateCoLiquidityGate } from "../src/core/coliquidity-gate";
import type { CoLiquidityInputs, NormalizedTrade } from "../src/core/types";

function makeTrade(
  pool: string,
  id: string,
  txHash: string,
  timestampSec: number,
  volMicroUsd: string,
  kind: "buy" | "sell" = "sell"
): NormalizedTrade {
  return {
    eventKey: `geckoterminal-public:solana:${pool}:${id}`,
    tradeId: id,
    txHash,
    blockNumber: 477800000,
    timestampSec,
    kind,
    volumeMicroUsd: volMicroUsd,
    fromMint: null,
    toMint: null,
  };
}

function makeInputs(
  tradesA: NormalizedTrade[],
  tradesB: NormalizedTrade[],
  overrides?: Partial<CoLiquidityInputs>
): CoLiquidityInputs {
  const baseTs = 1_765_000_200; // aligned to 300s (1765000200 % 300 === 0)
  return {
    legA: {
      mint: "MintA",
      symbol: "PENGU",
      poolAddress: "PoolA",
      poolName: "PENGU / USDC",
      dex: "orca",
      sourceTier: "geckoterminal-public",
      endpoint: "/networks/solana/pools/PoolA/trades",
      fetchedAt: "2026-12-06T00:00:00Z",
      coverageStartSec: baseTs,
      coverageEndSec: baseTs + 300 * 8, // 8 full 5-min windows
      rawRowsFetched: tradesA.length,
      dedupedTrades: tradesA.length,
      truncatedAtLimit: false,
      paginationStatus: "single-page-recent",
      tvlMicroUsd: "200000000000",
      volume24hMicroUsd: "500000000000",
    },
    legB: {
      mint: "MintB",
      symbol: "JUP",
      poolAddress: "PoolB",
      poolName: "JUP / USDC",
      dex: "meteora",
      sourceTier: "geckoterminal-public",
      endpoint: "/networks/solana/pools/PoolB/trades",
      fetchedAt: "2026-12-06T00:00:00Z",
      coverageStartSec: baseTs,
      coverageEndSec: baseTs + 300 * 8,
      rawRowsFetched: tradesB.length,
      dedupedTrades: tradesB.length,
      truncatedAtLimit: false,
      paginationStatus: "single-page-recent",
      tvlMicroUsd: "200000000000",
      volume24hMicroUsd: "500000000000",
    },
    tradesA,
    tradesB,
    policy: {
      windowSec: 300,
      participationBps: 500,
      directionMode: "all",
      minCompleteWindows: 6,
      haircutAlertBps: 8500,
    },
    ...overrides,
  };
}

describe("evaluateCoLiquidityGate", () => {
  it("deduplicates by composite eventKey while preserving two distinct swaps sharing the same txHash", () => {
    const t0 = 1_765_000_200;
    const tradesA = [
      makeTrade("PoolA", "id-1", "SAME_TX", t0 + 350, "1000000000"), // $1,000
      makeTrade("PoolA", "id-2", "SAME_TX", t0 + 350, "1000000000"), // distinct swap in SAME tx -> KEEP
      makeTrade("PoolA", "id-2", "SAME_TX", t0 + 350, "1000000000"), // duplicate eventKey -> DROP
    ];
    const tradesB = [
      makeTrade("PoolB", "b-1", "TX_B1", t0 + 360, "2000000000"), // $2,000
    ];
    const res = evaluateCoLiquidityGate(makeInputs(tradesA, tradesB));
    expect(res.dedupRemovedA).toBe(1);
    expect(res.phase0?.totalAMicroUsd).toBe("2000000000"); // both distinct swaps preserved!
    expect(res.phase0?.coLiquidityRatioBps).toBe(10_000);
    expect(res.verdict).toBe("PASS");
  });

  it("flags MATERIAL_HAIRCUT_BOTH_PHASES when legs trade asynchronously across both 0s and +150s phases", () => {
    const t0 = 1_765_000_200;
    // Leg A trades exclusively in windows 1 & 2; Leg B trades exclusively in windows 5 & 6
    // Far enough apart that neither 0s nor +150s phase overlaps!
    const tradesA = [
      makeTrade("PoolA", "a1", "txA1", t0 + 300 + 60, "5000000000"),
      makeTrade("PoolA", "a2", "txA2", t0 + 600 + 60, "5000000000"),
    ];
    const tradesB = [
      makeTrade("PoolB", "b1", "txB1", t0 + 1500 + 60, "5000000000"),
      makeTrade("PoolB", "b2", "txB2", t0 + 1800 + 60, "5000000000"),
    ];
    const res = evaluateCoLiquidityGate(makeInputs(tradesA, tradesB));
    expect(res.verdict).toBe("FAIL");
    expect(res.reasonCode).toBe("MATERIAL_HAIRCUT_BOTH_PHASES");
    expect(res.phase0?.coLiquidityRatioBps).toBe(0);
    expect(res.phaseHalf?.coLiquidityRatioBps).toBe(0);
  });

  it("never zero-fills truncated partial pagination or insufficient overlap", () => {
    const t0 = 1_765_000_200;
    const base = makeInputs(
      [makeTrade("PoolA", "a1", "txA1", t0 + 10, "1000000000")],
      [makeTrade("PoolB", "b1", "txB1", t0 + 10, "1000000000")]
    );
    base.legB.paginationStatus = "truncated-partial";
    const rTrunc = evaluateCoLiquidityGate(base);
    expect(rTrunc.verdict).toBe("UNKNOWN");
    expect(rTrunc.reasonCode).toBe("TRUNCATED_SOURCE_PARTIAL");

    const shortCov = makeInputs(
      [makeTrade("PoolA", "a1", "txA1", t0 + 10, "1000000000")],
      [makeTrade("PoolB", "b1", "txB1", t0 + 10, "1000000000")]
    );
    shortCov.legB.coverageEndSec = t0 + 600; // only 2 windows < minCompleteWindows (6)
    const rShort = evaluateCoLiquidityGate(shortCov);
    expect(rShort.verdict).toBe("UNKNOWN");
    expect(rShort.reasonCode).toBe("INSUFFICIENT_OVERLAP_COVERAGE");
  });

  it("applies directional filtering consistently to both numerator and denominator", () => {
    const t0 = 1_765_000_200;
    // Leg A (Sell A) only keeps "sell"; Leg B (Buy B) only keeps "buy"
    const tradesA = [
      makeTrade("PoolA", "a-buy", "tx1", t0 + 350, "9000000000", "buy"),
      makeTrade("PoolA", "a-sell", "tx2", t0 + 350, "1000000000", "sell"),
    ];
    const tradesB = [
      makeTrade("PoolB", "b-sell", "tx3", t0 + 350, "9000000000", "sell"),
      makeTrade("PoolB", "b-buy", "tx4", t0 + 350, "1000000000", "buy"),
    ];
    const inp = makeInputs(tradesA, tradesB);
    inp.policy.directionMode = "directional";
    const res = evaluateCoLiquidityGate(inp);
    expect(res.phase0?.totalAMicroUsd).toBe("1000000000");
    expect(res.phase0?.totalBMicroUsd).toBe("1000000000");
    expect(res.phase0?.coLiquidityRatioBps).toBe(10_000);
  });
});
