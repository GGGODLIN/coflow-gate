import type { RawQuoteSnapshot, RouteHop } from "../core/types";
import { globalJupiterLimiter, redactSecrets } from "./rate-limit";

const JUPITER_V1_QUOTE_URL = "https://api.jup.ag/swap/v1/quote";

interface JupiterQuoteApiResponse {
  inputMint: string;
  outputMint: string;
  inAmount: string;
  outAmount: string;
  swapMode?: string;
  priceImpactPct?: string;
  contextSlot?: number;
  routePlan?: Array<{
    swapInfo?: {
      ammKey?: string;
      label?: string;
      inputMint?: string;
      outputMint?: string;
      inAmount?: string;
      outAmount?: string;
      feeAmount?: string;
      feeMint?: string;
    };
    percent?: number;
  }>;
}

async function fetchSingleJupiterQuote(
  inputMint: string,
  outputMint: string,
  inAmountAtomic: bigint,
  slippageBps: number
): Promise<RawQuoteSnapshot> {
  const url = `${JUPITER_V1_QUOTE_URL}?inputMint=${encodeURIComponent(inputMint)}&outputMint=${encodeURIComponent(outputMint)}&amount=${inAmountAtomic.toString()}&slippageBps=${slippageBps}&swapMode=ExactIn`;
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "coflow-gate/1.0",
  };
  const jupKey = process.env.JUPITER_API_KEY?.trim();
  if (jupKey) {
    headers["x-api-key"] = jupKey;
  }

  const fetchedAt = new Date().toISOString();
  const res = await fetch(url, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  });

  if (res.status === 429) {
    throw new Error("JUPITER_RATE_LIMITED: upstream 429");
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(redactSecrets(`JUPITER_HTTP_${res.status}: ${text.slice(0, 160)}`));
  }
  const data = (await res.json()) as JupiterQuoteApiResponse;
  if (data.swapMode !== "ExactIn") {
    throw new Error(
      `JUPITER_SWAP_MODE_MISMATCH: expected ExactIn, got ${String(data.swapMode ?? "missing")}`
    );
  }
  const routePlan: RouteHop[] = (data.routePlan ?? []).map((step) => ({
    ammKey: step.swapInfo?.ammKey ?? "",
    label: step.swapInfo?.label ?? "Unknown AMM",
    inputMint: step.swapInfo?.inputMint ?? "",
    outputMint: step.swapInfo?.outputMint ?? "",
    inAmount: step.swapInfo?.inAmount ?? "0",
    outAmount: step.swapInfo?.outAmount ?? "0",
    feeAmount: step.swapInfo?.feeAmount ?? "0",
    feeMint: step.swapInfo?.feeMint ?? "",
    percent: typeof step.percent === "number" ? step.percent : 100,
  }));

  return {
    host: "api.jup.ag/swap/v1/quote",
    swapMode: "ExactIn",
    inputMint: data.inputMint,
    outputMint: data.outputMint,
    inAmount: data.inAmount,
    outAmount: data.outAmount,
    priceImpactPct: data.priceImpactPct ?? "0",
    contextSlot: typeof data.contextSlot === "number" ? data.contextSlot : null,
    fetchedAt,
    routePlan,
  };
}

/**
 * Fires ONE atomic parallel quote bundle (`q1`, `q2`, `q1+q2` — deduplicated to 2 calls
 * when `order1 === order2`) on `api.jup.ag/swap/v1/quote` to maximize same-slot alignment.
 */
export async function fetchParallelBatchQuotes(params: {
  inputMint: string;
  outputMint: string;
  order1Atomic: bigint;
  order2Atomic: bigint;
  slippageBps?: number;
}): Promise<{
  quote1: RawQuoteSnapshot;
  quote2: RawQuoteSnapshot;
  quoteCombined: RawQuoteSnapshot;
}> {
  const { inputMint, outputMint, order1Atomic, order2Atomic } = params;
  const slippageBps = params.slippageBps ?? 500;
  const equalLegs = order1Atomic === order2Atomic;
  const cost = equalLegs ? 2 : 3;

  const quota = globalJupiterLimiter.tryConsume("global", cost);
  if (!quota.allowed) {
    throw new Error(`JUPITER_RATE_LIMITED: retry after ${quota.retryAfterSec}s`);
  }

  const combinedAtomic = order1Atomic + order2Atomic;

  if (equalLegs) {
    const [q1, qC] = await Promise.all([
      fetchSingleJupiterQuote(inputMint, outputMint, order1Atomic, slippageBps),
      fetchSingleJupiterQuote(inputMint, outputMint, combinedAtomic, slippageBps),
    ]);
    return { quote1: q1, quote2: { ...q1 }, quoteCombined: qC };
  }

  const [quote1, quote2, quoteCombined] = await Promise.all([
    fetchSingleJupiterQuote(inputMint, outputMint, order1Atomic, slippageBps),
    fetchSingleJupiterQuote(inputMint, outputMint, order2Atomic, slippageBps),
    fetchSingleJupiterQuote(inputMint, outputMint, combinedAtomic, slippageBps),
  ]);
  return { quote1, quote2, quoteCombined };
}
