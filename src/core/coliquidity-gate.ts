import { applyBpsFloor, parseAtomic, ratioBps } from "./bigint-math";
import type {
  CoLiquidityInputs,
  CoLiquidityResult,
  NormalizedTrade,
  PhaseComputation,
  WindowBucketRow,
} from "./types";

function dedupeTradesByEventKey(trades: NormalizedTrade[]): {
  unique: NormalizedTrade[];
  removed: number;
} {
  const seen = new Set<string>();
  const unique: NormalizedTrade[] = [];
  for (const t of trades) {
    if (seen.has(t.eventKey)) continue;
    seen.add(t.eventKey);
    unique.push(t);
  }
  return { unique, removed: trades.length - unique.length };
}

const USDC_MINT_CANONICAL = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

function filterDirection(
  trades: NormalizedTrade[],
  mode: "all" | "directional",
  legMint: string,
  expectedSide: "sell" | "buy"
): NormalizedTrade[] {
  if (mode === "all") return trades;
  return trades.filter((t) => {
    // Prefer explicit token flow mints so inverted USDC/Token pools never flip buy/sell
    if (t.fromMint && t.toMint) {
      if (expectedSide === "sell") {
        return t.fromMint === legMint && t.toMint === USDC_MINT_CANONICAL;
      }
      return t.fromMint === USDC_MINT_CANONICAL && t.toMint === legMint;
    }
    return t.kind === expectedSide;
  });
}

/**
 * Computes complete aligned [start, start + windowSec) buckets strictly inside
 * the verified common coverage [overlapStartSec, overlapEndSec]. Never zero-fills
 * outside verified coverage.
 */
function computePhase(
  tradesA: NormalizedTrade[],
  tradesB: NormalizedTrade[],
  overlapStartSec: number,
  overlapEndSec: number,
  windowSec: number,
  shiftSec: number,
  participationBps: number
): PhaseComputation | null {
  // First aligned boundary >= overlapStartSec of the form k * windowSec + shiftSec
  const firstK = Math.ceil((overlapStartSec - shiftSec) / windowSec);
  const alignedStartSec = firstK * windowSec + shiftSec;
  // Last aligned boundary <= overlapEndSec
  const lastK = Math.floor((overlapEndSec - shiftSec) / windowSec);
  const alignedEndSec = lastK * windowSec + shiftSec;

  const completeWindowCount = lastK - firstK;
  if (completeWindowCount <= 0) {
    return null;
  }

  const mapA = new Map<number, { vol: bigint; count: number; sampleTx: string | null }>();
  const mapB = new Map<number, { vol: bigint; count: number; sampleTx: string | null }>();

  for (const t of tradesA) {
    if (t.timestampSec < alignedStartSec || t.timestampSec >= alignedEndSec) continue;
    const k = Math.floor((t.timestampSec - shiftSec) / windowSec);
    const prev = mapA.get(k) ?? { vol: 0n, count: 0, sampleTx: null };
    prev.vol += parseAtomic(t.volumeMicroUsd, "tradeA.volumeMicroUsd");
    prev.count += 1;
    if (!prev.sampleTx) prev.sampleTx = t.txHash;
    mapA.set(k, prev);
  }

  for (const t of tradesB) {
    if (t.timestampSec < alignedStartSec || t.timestampSec >= alignedEndSec) continue;
    const k = Math.floor((t.timestampSec - shiftSec) / windowSec);
    const prev = mapB.get(k) ?? { vol: 0n, count: 0, sampleTx: null };
    prev.vol += parseAtomic(t.volumeMicroUsd, "tradeB.volumeMicroUsd");
    prev.count += 1;
    if (!prev.sampleTx) prev.sampleTx = t.txHash;
    mapB.set(k, prev);
  }

  const buckets: WindowBucketRow[] = [];
  let totalA = 0n;
  let totalB = 0n;
  let pairedCapSum = 0n;

  for (let k = firstK; k < lastK; k++) {
    const startSec = k * windowSec + shiftSec;
    const endSec = startSec + windowSec;
    const a = mapA.get(k) ?? { vol: 0n, count: 0, sampleTx: null };
    const b = mapB.get(k) ?? { vol: 0n, count: 0, sampleTx: null };
    const pairedVol = a.vol < b.vol ? a.vol : b.vol;
    const pairedCap = applyBpsFloor(pairedVol, participationBps);

    totalA += a.vol;
    totalB += b.vol;
    pairedCapSum += pairedCap;

    buckets.push({
      bucketStartSec: startSec,
      bucketEndSec: endSec,
      volAMicroUsd: a.vol.toString(),
      volBMicroUsd: b.vol.toString(),
      pairedVolMicroUsd: pairedVol.toString(),
      pairedCapMicroUsd: pairedCap.toString(),
      tradesACount: a.count,
      tradesBCount: b.count,
      sampleTxA: a.sampleTx,
      sampleTxB: b.sampleTx,
    });
  }

  const minTotal = totalA < totalB ? totalA : totalB;
  const marginalCap = applyBpsFloor(minTotal, participationBps);
  const coLiquidityRatioBps = ratioBps(pairedCapSum, marginalCap);
  const haircutBps = coLiquidityRatioBps !== null ? 10_000 - coLiquidityRatioBps : null;

  return {
    shiftSec,
    alignedStartSec,
    alignedEndSec,
    completeWindowCount,
    totalAMicroUsd: totalA.toString(),
    totalBMicroUsd: totalB.toString(),
    marginalCapMicroUsd: marginalCap.toString(),
    pairedCapMicroUsd: pairedCapSum.toString(),
    coLiquidityRatioBps,
    haircutBps,
    buckets,
  };
}

export function evaluateCoLiquidityGate(inputs: CoLiquidityInputs): CoLiquidityResult {
  const { legA, legB, policy } = inputs;
  const dedupA = dedupeTradesByEventKey(inputs.tradesA);
  const dedupB = dedupeTradesByEventKey(inputs.tradesB);

  const overlapStartSec = Math.max(legA.coverageStartSec, legB.coverageStartSec);
  const overlapEndSec = Math.min(legA.coverageEndSec, legB.coverageEndSec);
  const overlapDurationSec = Math.max(0, overlapEndSec - overlapStartSec);

  if (
    legA.paginationStatus === "truncated-partial" ||
    legB.paginationStatus === "truncated-partial"
  ) {
    return {
      verdict: "UNKNOWN",
      reasonCode: "TRUNCATED_SOURCE_PARTIAL",
      overlapStartSec,
      overlapEndSec,
      overlapDurationSec,
      dedupRemovedA: dedupA.removed,
      dedupRemovedB: dedupB.removed,
      phase0: null,
      phaseHalf: null,
      worstPhaseRatioBps: null,
      phaseSpreadBps: null,
    };
  }

  const filteredA = filterDirection(dedupA.unique, policy.directionMode, legA.mint, "sell");
  const filteredB = filterDirection(dedupB.unique, policy.directionMode, legB.mint, "buy");

  const halfShift = Math.floor(policy.windowSec / 2);
  const phase0 = computePhase(
    filteredA,
    filteredB,
    overlapStartSec,
    overlapEndSec,
    policy.windowSec,
    0,
    policy.participationBps
  );
  const phaseHalf = computePhase(
    filteredA,
    filteredB,
    overlapStartSec,
    overlapEndSec,
    policy.windowSec,
    halfShift,
    policy.participationBps
  );

  if (
    !phase0 ||
    !phaseHalf ||
    phase0.completeWindowCount < policy.minCompleteWindows ||
    phaseHalf.completeWindowCount < policy.minCompleteWindows
  ) {
    return {
      verdict: "UNKNOWN",
      reasonCode: "INSUFFICIENT_OVERLAP_COVERAGE",
      overlapStartSec,
      overlapEndSec,
      overlapDurationSec,
      dedupRemovedA: dedupA.removed,
      dedupRemovedB: dedupB.removed,
      phase0,
      phaseHalf,
      worstPhaseRatioBps: null,
      phaseSpreadBps: null,
    };
  }

  if (phase0.coLiquidityRatioBps === null || phaseHalf.coLiquidityRatioBps === null) {
    return {
      verdict: "UNKNOWN",
      reasonCode: "ZERO_MARGINAL_VOLUME",
      overlapStartSec,
      overlapEndSec,
      overlapDurationSec,
      dedupRemovedA: dedupA.removed,
      dedupRemovedB: dedupB.removed,
      phase0,
      phaseHalf,
      worstPhaseRatioBps: null,
      phaseSpreadBps: null,
    };
  }

  const r0 = phase0.coLiquidityRatioBps;
  const rHalf = phaseHalf.coLiquidityRatioBps;
  const worstPhaseRatioBps = Math.min(r0, rHalf);
  const phaseSpreadBps = Math.abs(r0 - rHalf);

  // Exact BigInt cross-multiplication boundary so rounded display bps never leaks a PASS
  const alertBps = BigInt(policy.haircutAlertBps);
  const below0 =
    parseAtomic(phase0.pairedCapMicroUsd, "phase0.pairedCapMicroUsd") * 10_000n <
    parseAtomic(phase0.marginalCapMicroUsd, "phase0.marginalCapMicroUsd") * alertBps;
  const belowHalf =
    parseAtomic(phaseHalf.pairedCapMicroUsd, "phaseHalf.pairedCapMicroUsd") * 10_000n <
    parseAtomic(phaseHalf.marginalCapMicroUsd, "phaseHalf.marginalCapMicroUsd") * alertBps;

  let verdict: CoLiquidityResult["verdict"] = "PASS";
  let reasonCode: CoLiquidityResult["reasonCode"] = "OK";

  if (below0 && belowHalf) {
    verdict = "FAIL";
    reasonCode = "MATERIAL_HAIRCUT_BOTH_PHASES";
  } else if (below0 || belowHalf) {
    verdict = "WARN_PHASE_SENSITIVE";
    reasonCode = "PHASE_SENSITIVE_HAIRCUT";
  }

  return {
    verdict,
    reasonCode,
    overlapStartSec,
    overlapEndSec,
    overlapDurationSec,
    dedupRemovedA: dedupA.removed,
    dedupRemovedB: dedupB.removed,
    phase0,
    phaseHalf,
    worstPhaseRatioBps,
    phaseSpreadBps,
  };
}
