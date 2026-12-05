export const CERTIFICATE_SCHEMA_VERSION = "1.0.0" as const;
export const ENGINE_VERSION = "coflow-gate/1.1.0" as const;

export type DecimalString = string;

export type GateVerdict = "PASS" | "FAIL" | "UNKNOWN";

export type CoLiquidityVerdict =
  | "PASS"
  | "FAIL"
  | "WARN_PHASE_SENSITIVE"
  | "UNKNOWN";

export type RouteAttribution =
  | "SINGLE_SHARED_POOL"
  | "AGGREGATED_MULTI_POOL_ROUTE"
  | "UNKNOWN";

export type TokenProgramKind = "spl-token" | "token-2022" | "unknown";

export type DataSourceTier =
  | "coingecko-pro"
  | "coingecko-demo"
  | "geckoterminal-public";

export type QuoteHost = "api.jup.ag/swap/v1/quote";

export interface MintMetadata {
  mint: string;
  symbol: string;
  decimals: number;
  tokenProgram: TokenProgramKind;
  transferFeeBps: number | null;
  transferFeeMaxAtomic: DecimalString | null;
  transferFeeUnknown?: boolean;
  verifiedAtSlot: number | null;
  rpcProvider?: "solana-mainnet-rpc";
}

export interface RouteHop {
  ammKey: string;
  label: string;
  inputMint: string;
  outputMint: string;
  inAmount: DecimalString;
  outAmount: DecimalString;
  feeAmount: DecimalString;
  feeMint: string;
  percent: number;
}

export interface RawQuoteSnapshot {
  host: QuoteHost;
  swapMode: "ExactIn";
  inputMint: string;
  outputMint: string;
  inAmount: DecimalString;
  outAmount: DecimalString;
  priceImpactPct: DecimalString;
  contextSlot: number | null;
  fetchedAt: string;
  routePlan: RouteHop[];
}

export interface CoinGeckoRefPrice {
  priceMicroUsd: DecimalString;
  sourceTier: DataSourceTier;
  endpoint: string;
  fetchedAt: string;
  upstreamLastUpdatedAt: number | null;
  stale: boolean;
}

export interface BatchGatePolicy {
  maxBatchPenaltyBps: number;
  maxRefDiscountBps: number;
  boundaryInclusive: true;
}

export interface BatchGateInputs {
  token: MintMetadata;
  quoteToken: {
    mint: string;
    symbol: "USDC";
    decimals: 6;
  };
  order1Atomic: DecimalString;
  order2Atomic: DecimalString;
  policy: BatchGatePolicy;
  refPrice: CoinGeckoRefPrice | null;
  quote1: RawQuoteSnapshot;
  quote2: RawQuoteSnapshot;
  quoteCombined: RawQuoteSnapshot;
}

export interface BatchGateResult {
  verdict: GateVerdict;
  reasonCode:
    | "OK"
    | "BATCH_PENALTY_EXCEEDED"
    | "COLLISION_FLOOR_FLIP"
    | "BOTH_PENALTY_AND_FLOOR_FLIP"
    | "MISSING_SLOT"
    | "SLOT_MISMATCH"
    | "HOST_MISMATCH"
    | "MINT_MISMATCH"
    | "IN_AMOUNT_MISMATCH"
    | "ZERO_OUTPUT";
  contextSlot: number | null;
  routeAttribution: RouteAttribution;
  sharedAmmKeys: string[];
  distinctAmmKeys: string[];
  out1MicroUsdc: DecimalString;
  out2MicroUsdc: DecimalString;
  outSeparateSumMicroUsdc: DecimalString;
  outCombinedMicroUsdc: DecimalString;
  batchPenaltyMicroUsdc: DecimalString;
  batchPenaltyBps: number | null;
  batchPenaltyDisplayPct: string;
  noExtraPenaltyObserved: boolean;
  providerPriceImpactPct: {
    order1: DecimalString;
    order2: DecimalString;
    combined: DecimalString;
  };
  refNotionalMicroUsdc: {
    order1: DecimalString | null;
    order2: DecimalString | null;
    combined: DecimalString | null;
  };
  refDiscountBps: {
    order1: number | null;
    order2: number | null;
    combined: number | null;
  };
  collisionFlip: boolean;
  token2022FeeWarning: string | null;
}

export interface NormalizedTrade {
  /** Composite dedup key: `${sourceTier}:${network}:${poolAddress}:${tradeId}` */
  eventKey: string;
  tradeId: string;
  txHash: string;
  blockNumber: number | null;
  timestampSec: number;
  kind: "buy" | "sell" | "unknown";
  volumeMicroUsd: DecimalString;
  fromMint: string | null;
  toMint: string | null;
}

export interface PoolCoverage {
  mint: string;
  symbol: string;
  poolAddress: string;
  poolName: string;
  dex: string;
  sourceTier: DataSourceTier;
  endpoint: string;
  fetchedAt: string;
  coverageStartSec: number;
  coverageEndSec: number;
  rawRowsFetched: number;
  dedupedTrades: number;
  truncatedAtLimit: boolean;
  paginationStatus: "complete" | "single-page-recent" | "truncated-partial";
  tvlMicroUsd: DecimalString | null;
  volume24hMicroUsd: DecimalString | null;
}

export interface CoLiquidityPolicy {
  windowSec: number;
  participationBps: number;
  directionMode: "all" | "directional";
  minCompleteWindows: number;
  haircutAlertBps: number;
}

export interface CoLiquidityInputs {
  legA: PoolCoverage;
  legB: PoolCoverage;
  tradesA: NormalizedTrade[];
  tradesB: NormalizedTrade[];
  policy: CoLiquidityPolicy;
}

export interface WindowBucketRow {
  bucketStartSec: number;
  bucketEndSec: number;
  volAMicroUsd: DecimalString;
  volBMicroUsd: DecimalString;
  pairedVolMicroUsd: DecimalString;
  pairedCapMicroUsd: DecimalString;
  tradesACount: number;
  tradesBCount: number;
  sampleTxA: string | null;
  sampleTxB: string | null;
}

export interface PhaseComputation {
  shiftSec: number;
  alignedStartSec: number;
  alignedEndSec: number;
  completeWindowCount: number;
  totalAMicroUsd: DecimalString;
  totalBMicroUsd: DecimalString;
  marginalCapMicroUsd: DecimalString;
  pairedCapMicroUsd: DecimalString;
  coLiquidityRatioBps: number | null;
  haircutBps: number | null;
  buckets: WindowBucketRow[];
}

export interface CoLiquidityResult {
  verdict: CoLiquidityVerdict;
  reasonCode:
    | "OK"
    | "MATERIAL_HAIRCUT_BOTH_PHASES"
    | "PHASE_SENSITIVE_HAIRCUT"
    | "INSUFFICIENT_OVERLAP_COVERAGE"
    | "TRUNCATED_SOURCE_PARTIAL"
    | "ZERO_MARGINAL_VOLUME";
  overlapStartSec: number;
  overlapEndSec: number;
  overlapDurationSec: number;
  dedupRemovedA: number;
  dedupRemovedB: number;
  phase0: PhaseComputation | null;
  phaseHalf: PhaseComputation | null;
  worstPhaseRatioBps: number | null;
  phaseSpreadBps: number | null;
}

export interface RpcTradeReceipt {
  txHash: string;
  verifiedMint?: string | null;
  cluster: "mainnet-beta";
  verifiedAt: string;
  slot: number | null;
  err: unknown;
  status:
    | "VERIFIED_ONCHAIN"
    | "SIGNATURE_ONLY"
    | "BALANCE_DATA_UNAVAILABLE"
    | "NOT_FOUND"
    | "RPC_ERROR";
  mintMatched: boolean;
  prePostBalanceCount: number;
  observedMintDeltaAtomic: DecimalString | null;
  note: string;
}

export interface AttributionBlock {
  provider: "CoinGecko";
  label: "Data provided by CoinGecko";
  url: "https://www.coingecko.com/en/api";
  mode: "HISTORICAL_REPLAY" | "LIVE_CHECK";
  disclaimer: string;
}

export interface BatchCertificate {
  schemaVersion: typeof CERTIFICATE_SCHEMA_VERSION;
  engineVersion: typeof ENGINE_VERSION;
  certificateType: "BATCH_COLLISION";
  caseId: string;
  title: string;
  capturedAt: string;
  attribution: AttributionBlock;
  inputs: BatchGateInputs;
  claimedResult: BatchGateResult;
}

export interface CoLiquidityCertificate {
  schemaVersion: typeof CERTIFICATE_SCHEMA_VERSION;
  engineVersion: typeof ENGINE_VERSION;
  certificateType: "COLIQUIDITY_ALIGNMENT";
  caseId: string;
  title: string;
  capturedAt: string;
  attribution: AttributionBlock;
  inputs: CoLiquidityInputs;
  claimedResult: CoLiquidityResult;
  sampleRpcReceipts: RpcTradeReceipt[];
}

export type CoFlowCertificate = BatchCertificate | CoLiquidityCertificate;

export interface VerificationReport {
  ok: boolean;
  schemaVersion: string;
  certificateType: string;
  caseId: string;
  arithmeticReplay: "PASS" | "FAIL";
  slotIntegrity: "PASS" | "UNKNOWN" | "FAIL" | "N/A";
  coverageAudit: "PASS" | "UNKNOWN" | "FAIL" | "N/A";
  firstMismatch: {
    field: string;
    expected: unknown;
    actual: unknown;
  } | null;
  elapsedMs: number;
  notes: string[];
}
