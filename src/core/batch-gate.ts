import {
  divRoundHalfEven,
  formatExactPenaltyPct,
  parseAtomic,
  ratioBps,
} from "./bigint-math";
import type {
  BatchGateInputs,
  BatchGateResult,
  RouteAttribution,
  RouteHop,
} from "./types";

function extractAmmKeys(routePlan: RouteHop[]): string[] {
  const keys = new Set<string>();
  for (const hop of routePlan) {
    if (hop.ammKey) keys.add(hop.ammKey);
  }
  return [...keys].sort();
}

function classifyRouteAttribution(
  r1: RouteHop[],
  r2: RouteHop[],
  rc: RouteHop[]
): {
  attribution: RouteAttribution;
  sharedAmmKeys: string[];
  distinctAmmKeys: string[];
} {
  const k1 = extractAmmKeys(r1);
  const k2 = extractAmmKeys(r2);
  const kc = extractAmmKeys(rc);
  const all = [...new Set([...k1, ...k2, ...kc])].sort();
  if (all.length === 0) {
    return { attribution: "UNKNOWN", sharedAmmKeys: [], distinctAmmKeys: [] };
  }
  const set2 = new Set(k2);
  const setC = new Set(kc);
  const shared = k1.filter((k) => set2.has(k) && setC.has(k));

  const singlePool =
    all.length === 1 &&
    r1.length === 1 &&
    r2.length === 1 &&
    rc.length === 1 &&
    shared.length === 1;

  return {
    attribution: singlePool
      ? "SINGLE_SHARED_POOL"
      : "AGGREGATED_MULTI_POOL_ROUTE",
    sharedAmmKeys: shared,
    distinctAmmKeys: all,
  };
}

export function isValidSolanaSlot(slot: unknown): slot is number {
  return typeof slot === "number" && Number.isSafeInteger(slot) && slot > 0;
}

function computeNotionalMicroUsdc(
  atomicAmount: bigint,
  decimals: number,
  priceMicroUsd: bigint
): bigint {
  const denom = 10n ** BigInt(decimals);
  return divRoundHalfEven(atomicAmount * priceMicroUsd, denom);
}

export function evaluateBatchGate(inputs: BatchGateInputs): BatchGateResult {
  const { token, quoteToken, policy, refPrice, quote1, quote2, quoteCombined } = inputs;
  const order1 = parseAtomic(inputs.order1Atomic, "order1Atomic");
  const order2 = parseAtomic(inputs.order2Atomic, "order2Atomic");
  const expectedCombined = order1 + order2;

  const q1In = parseAtomic(quote1.inAmount, "quote1.inAmount");
  const q2In = parseAtomic(quote2.inAmount, "quote2.inAmount");
  const qCIn = parseAtomic(quoteCombined.inAmount, "quoteCombined.inAmount");

  const out1 = parseAtomic(quote1.outAmount, "quote1.outAmount");
  const out2 = parseAtomic(quote2.outAmount, "quote2.outAmount");
  const outSum = out1 + out2;
  const outCombined = parseAtomic(quoteCombined.outAmount, "quoteCombined.outAmount");

  const routeMeta = classifyRouteAttribution(
    quote1.routePlan,
    quote2.routePlan,
    quoteCombined.routePlan
  );

  const token2022FeeWarning =
    token.tokenProgram === "token-2022" && token.transferFeeUnknown
      ? "Token-2022 transferFeeConfig present, but active Solana epoch could not be confirmed; transfer fee impact is unknown."
      : token.tokenProgram === "token-2022" && token.transferFeeBps && token.transferFeeBps > 0
        ? `Token-2022 transfer fee active (${(token.transferFeeBps / 100).toFixed(2)}%, cap ${token.transferFeeMaxAtomic ?? "unknown"} atomic); split orders incur separate per-transfer rounding.`
        : null;

  const baseResult: BatchGateResult = {
    verdict: "UNKNOWN",
    reasonCode: "OK",
    contextSlot: null,
    routeAttribution: routeMeta.attribution,
    sharedAmmKeys: routeMeta.sharedAmmKeys,
    distinctAmmKeys: routeMeta.distinctAmmKeys,
    out1MicroUsdc: out1.toString(),
    out2MicroUsdc: out2.toString(),
    outSeparateSumMicroUsdc: outSum.toString(),
    outCombinedMicroUsdc: outCombined.toString(),
    batchPenaltyMicroUsdc: (outSum - outCombined).toString(),
    batchPenaltyBps: null,
    batchPenaltyDisplayPct: "N/A",
    noExtraPenaltyObserved: false,
    providerPriceImpactPct: {
      order1: quote1.priceImpactPct,
      order2: quote2.priceImpactPct,
      combined: quoteCombined.priceImpactPct,
    },
    refNotionalMicroUsdc: {
      order1: null,
      order2: null,
      combined: null,
    },
    refDiscountBps: {
      order1: null,
      order2: null,
      combined: null,
    },
    collisionFlip: false,
    token2022FeeWarning,
  };

  if (
    quote1.host !== "api.jup.ag/swap/v1/quote" ||
    quote2.host !== "api.jup.ag/swap/v1/quote" ||
    quoteCombined.host !== "api.jup.ag/swap/v1/quote" ||
    quote1.swapMode !== "ExactIn" ||
    quote2.swapMode !== "ExactIn" ||
    quoteCombined.swapMode !== "ExactIn"
  ) {
    return { ...baseResult, verdict: "UNKNOWN", reasonCode: "HOST_MISMATCH" };
  }

  if (
    quote1.inputMint !== token.mint ||
    quote2.inputMint !== token.mint ||
    quoteCombined.inputMint !== token.mint ||
    quote1.outputMint !== quoteToken.mint ||
    quote2.outputMint !== quoteToken.mint ||
    quoteCombined.outputMint !== quoteToken.mint
  ) {
    return { ...baseResult, verdict: "UNKNOWN", reasonCode: "MINT_MISMATCH" };
  }

  if (q1In !== order1 || q2In !== order2 || qCIn !== expectedCombined) {
    return { ...baseResult, verdict: "UNKNOWN", reasonCode: "IN_AMOUNT_MISMATCH" };
  }

  if (
    !isValidSolanaSlot(quote1.contextSlot) ||
    !isValidSolanaSlot(quote2.contextSlot) ||
    !isValidSolanaSlot(quoteCombined.contextSlot)
  ) {
    return { ...baseResult, verdict: "UNKNOWN", reasonCode: "MISSING_SLOT" };
  }

  if (
    quote1.contextSlot !== quote2.contextSlot ||
    quote1.contextSlot !== quoteCombined.contextSlot
  ) {
    return { ...baseResult, verdict: "UNKNOWN", reasonCode: "SLOT_MISMATCH" };
  }

  if (outSum <= 0n || outCombined <= 0n) {
    return {
      ...baseResult,
      contextSlot: quote1.contextSlot,
      verdict: "UNKNOWN",
      reasonCode: "ZERO_OUTPUT",
    };
  }

  const batchPenalty = outSum - outCombined;
  const batchPenaltyBps = ratioBps(batchPenalty, outSum);
  const batchPenaltyDisplayPct = formatExactPenaltyPct(batchPenalty, outSum);

  let refNotional1: bigint | null = null;
  let refNotional2: bigint | null = null;
  let refNotionalC: bigint | null = null;
  let refDiscount1: number | null = null;
  let refDiscount2: number | null = null;
  let refDiscountC: number | null = null;

  if (refPrice && !refPrice.stale) {
    const priceMicro = parseAtomic(refPrice.priceMicroUsd, "refPrice.priceMicroUsd");
    if (priceMicro > 0n) {
      refNotional1 = computeNotionalMicroUsdc(order1, token.decimals, priceMicro);
      refNotional2 = computeNotionalMicroUsdc(order2, token.decimals, priceMicro);
      refNotionalC = computeNotionalMicroUsdc(expectedCombined, token.decimals, priceMicro);
      refDiscount1 = ratioBps(refNotional1 - out1, refNotional1);
      refDiscount2 = ratioBps(refNotional2 - out2, refNotional2);
      refDiscountC = ratioBps(refNotionalC - outCombined, refNotionalC);
    }
  }

  // Exact BigInt cross-multiplication boundary (PASS iff metric <= threshold; rounding is display-only)
  const penaltyExceeded =
    batchPenalty * 10_000n > outSum * BigInt(policy.maxBatchPenaltyBps);

  const maxRefBps = BigInt(policy.maxRefDiscountBps);
  const collisionFlip =
    refNotional1 !== null &&
    refNotional2 !== null &&
    refNotionalC !== null &&
    refNotional1 > 0n &&
    refNotional2 > 0n &&
    refNotionalC > 0n &&
    (refNotional1 - out1) * 10_000n <= refNotional1 * maxRefBps &&
    (refNotional2 - out2) * 10_000n <= refNotional2 * maxRefBps &&
    (refNotionalC - outCombined) * 10_000n > refNotionalC * maxRefBps;

  let verdict: "PASS" | "FAIL" = "PASS";
  let reasonCode: BatchGateResult["reasonCode"] = "OK";

  if (penaltyExceeded && collisionFlip) {
    verdict = "FAIL";
    reasonCode = "BOTH_PENALTY_AND_FLOOR_FLIP";
  } else if (penaltyExceeded) {
    verdict = "FAIL";
    reasonCode = "BATCH_PENALTY_EXCEEDED";
  } else if (collisionFlip) {
    verdict = "FAIL";
    reasonCode = "COLLISION_FLOOR_FLIP";
  }

  return {
    ...baseResult,
    verdict,
    reasonCode,
    contextSlot: quote1.contextSlot,
    batchPenaltyMicroUsdc: batchPenalty.toString(),
    batchPenaltyBps,
    batchPenaltyDisplayPct,
    noExtraPenaltyObserved: batchPenalty <= 0n,
    refNotionalMicroUsdc: {
      order1: refNotional1 !== null ? refNotional1.toString() : null,
      order2: refNotional2 !== null ? refNotional2.toString() : null,
      combined: refNotionalC !== null ? refNotionalC.toString() : null,
    },
    refDiscountBps: {
      order1: refDiscount1,
      order2: refDiscount2,
      combined: refDiscountC,
    },
    collisionFlip,
  };
}
