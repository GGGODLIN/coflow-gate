import { parseDecimalToMicro } from "../core/bigint-math";
import type {
  CoinGeckoRefPrice,
  DataSourceTier,
  NormalizedTrade,
  PoolCoverage,
} from "../core/types";
import { globalCoinGeckoLimiter, redactSecrets } from "./rate-limit";

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface ResolvedCoinGeckoConfig {
  tier: DataSourceTier;
  coreBaseUrl: string;
  onchainBaseUrl: string;
  headers: Record<string, string>;
}

export function resolveCoinGeckoConfig(): ResolvedCoinGeckoConfig {
  const apiKey = process.env.COINGECKO_API_KEY?.trim() ?? "";
  const explicitTier = (process.env.COINGECKO_API_TIER?.trim() ?? "auto").toLowerCase();

  if (apiKey && explicitTier === "pro") {
    return {
      tier: "coingecko-pro",
      coreBaseUrl: "https://pro-api.coingecko.com/api/v3",
      onchainBaseUrl: "https://pro-api.coingecko.com/api/v3/onchain",
      headers: {
        Accept: "application/json",
        "x-cg-pro-api-key": apiKey,
      },
    };
  }

  if (apiKey && (explicitTier === "demo" || explicitTier === "auto")) {
    return {
      tier: "coingecko-demo",
      coreBaseUrl: "https://api.coingecko.com/api/v3",
      onchainBaseUrl: "https://api.geckoterminal.com/api/v2",
      headers: {
        Accept: "application/json",
        "x-cg-demo-api-key": apiKey,
      },
    };
  }

  return {
    tier: "geckoterminal-public",
    coreBaseUrl: "https://api.coingecko.com/api/v3",
    onchainBaseUrl: "https://api.geckoterminal.com/api/v2",
    headers: {
      Accept: "application/json",
    },
  };
}

async function fetchJsonSafe(url: string, headers: Record<string, string>): Promise<unknown> {
  const quota = globalCoinGeckoLimiter.tryConsume("global", 1);
  if (!quota.allowed) {
    throw new Error(`COINGECKO_RATE_LIMITED: retry after ${quota.retryAfterSec}s`);
  }
  const res = await fetch(url, {
    headers: { ...headers, "User-Agent": "coflow-gate/1.0" },
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 429) {
    throw new Error("COINGECKO_UPSTREAM_429: upstream rate limit reached");
  }
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(
      redactSecrets(`COINGECKO_HTTP_${res.status}: ${body.slice(0, 160)}`)
    );
  }
  return await res.json();
}

export async function fetchSolanaRefPrice(mint: string): Promise<CoinGeckoRefPrice | null> {
  const cfg = resolveCoinGeckoConfig();
  const fetchedAt = new Date().toISOString();

  // Prefer CoinGecko simple/token_price/solana when key is available, fallback to onchain simple token_price
  if (cfg.tier === "coingecko-pro" || cfg.tier === "coingecko-demo") {
    const url = `${cfg.coreBaseUrl}/simple/token_price/solana?contract_addresses=${encodeURIComponent(mint)}&vs_currencies=usd&include_last_updated_at=true`;
    try {
      const data = (await fetchJsonSafe(url, cfg.headers)) as Record<
        string,
        { usd?: number; last_updated_at?: number }
      >;
      const entry = data[mint] ?? data[mint.toLowerCase()];
      if (entry && typeof entry.usd === "number" && entry.usd > 0) {
        const lastUpdated =
          typeof entry.last_updated_at === "number" ? entry.last_updated_at : null;
        const stale =
          lastUpdated !== null && Date.now() / 1000 - lastUpdated > 600;
        return {
          priceMicroUsd: parseDecimalToMicro(entry.usd).toString(),
          sourceTier: cfg.tier,
          endpoint: "/simple/token_price/solana",
          fetchedAt,
          upstreamLastUpdatedAt: lastUpdated,
          stale,
        };
      }
    } catch {
      // Fall through to onchain simple price
    }
  }

  const onchainUrl = `${cfg.onchainBaseUrl}/simple/networks/solana/token_price/${encodeURIComponent(mint)}`;
  const onchainHeaders =
    cfg.tier === "coingecko-pro" ? cfg.headers : { Accept: "application/json" };
  const data = (await fetchJsonSafe(onchainUrl, onchainHeaders)) as {
    data?: { attributes?: { token_prices?: Record<string, string> } };
  };
  const prices = data?.data?.attributes?.token_prices ?? {};
  const rawPrice = prices[mint] ?? prices[mint.toLowerCase()];
  if (!rawPrice) return null;

  return {
    priceMicroUsd: parseDecimalToMicro(rawPrice).toString(),
    sourceTier: cfg.tier === "coingecko-pro" ? "coingecko-pro" : "geckoterminal-public",
    endpoint: "/simple/networks/solana/token_price/{addresses}",
    fetchedAt,
    upstreamLastUpdatedAt: null,
    stale: false,
  };
}

export interface DiscoveredUsdcPool {
  mint: string;
  poolAddress: string;
  poolName: string;
  dex: string;
  tvlMicroUsd: string | null;
  volume24hMicroUsd: string | null;
  basePriceMicroUsd: string | null;
  sourceTier: DataSourceTier;
}

export async function findTopDirectUsdcPool(mint: string): Promise<DiscoveredUsdcPool | null> {
  const cfg = resolveCoinGeckoConfig();
  const url = `${cfg.onchainBaseUrl}/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`;
  const headers = cfg.tier === "coingecko-pro" ? cfg.headers : { Accept: "application/json" };
  const payload = (await fetchJsonSafe(url, headers)) as {
    data?: Array<{
      attributes?: {
        address?: string;
        name?: string;
        reserve_in_usd?: string | null;
        base_token_price_usd?: string | null;
        volume_usd?: { h24?: string | null };
      };
      relationships?: {
        base_token?: { data?: { id?: string } };
        quote_token?: { data?: { id?: string } };
        dex?: { data?: { id?: string } };
      };
    }>;
  };

  for (const item of payload.data ?? []) {
    const baseMint = item.relationships?.base_token?.data?.id?.replace(/^solana_/, "") ?? "";
    const quoteMint = item.relationships?.quote_token?.data?.id?.replace(/^solana_/, "") ?? "";
    const isDirectUsdc =
      (baseMint === mint && quoteMint === USDC_MINT) ||
      (quoteMint === mint && baseMint === USDC_MINT);
    if (!isDirectUsdc || !item.attributes?.address) continue;

    return {
      mint,
      poolAddress: item.attributes.address,
      poolName: item.attributes.name ?? `${mint.slice(0, 6)} / USDC`,
      dex: item.relationships?.dex?.data?.id ?? "unknown",
      tvlMicroUsd: item.attributes.reserve_in_usd
        ? parseDecimalToMicro(item.attributes.reserve_in_usd).toString()
        : null,
      volume24hMicroUsd: item.attributes.volume_usd?.h24
        ? parseDecimalToMicro(item.attributes.volume_usd.h24).toString()
        : null,
      basePriceMicroUsd: item.attributes.base_token_price_usd
        ? parseDecimalToMicro(item.attributes.base_token_price_usd).toString()
        : null,
      sourceTier: cfg.tier === "coingecko-pro" ? "coingecko-pro" : "geckoterminal-public",
    };
  }
  return null;
}

export async function fetchPoolTradesWithCoverage(params: {
  mint: string;
  symbol: string;
  poolAddress: string;
  poolName: string;
  dex: string;
  tvlMicroUsd: string | null;
  volume24hMicroUsd: string | null;
}): Promise<{ coverage: PoolCoverage; trades: NormalizedTrade[] }> {
  const cfg = resolveCoinGeckoConfig();
  const fetchedAt = new Date().toISOString();
  const effectiveTier: DataSourceTier =
    cfg.tier === "coingecko-pro" ? "coingecko-pro" : "geckoterminal-public";
  const endpoint = `/networks/solana/pools/${params.poolAddress}/trades`;
  const url = `${cfg.onchainBaseUrl}${endpoint}?trade_volume_in_usd_greater_than=0`;
  const headers = cfg.tier === "coingecko-pro" ? cfg.headers : { Accept: "application/json" };

  const payload = (await fetchJsonSafe(url, headers)) as {
    data?: Array<{
      id?: string;
      attributes?: {
        tx_hash?: string;
        block_number?: number | null;
        block_timestamp?: string;
        kind?: string;
        volume_in_usd?: string | null;
        from_token_address?: string | null;
        to_token_address?: string | null;
      };
    }>;
  };

  const rawRows = payload.data ?? [];
  const seenKeys = new Set<string>();
  const trades: NormalizedTrade[] = [];

  for (const row of rawRows) {
    const a = row.attributes;
    if (!a?.tx_hash || !a.block_timestamp || !a.volume_in_usd) continue;
    const tradeId = row.id ?? `${a.tx_hash}:${a.block_timestamp}:${a.volume_in_usd}`;
    const eventKey = `${effectiveTier}:solana:${params.poolAddress}:${tradeId}`;
    if (seenKeys.has(eventKey)) continue;
    seenKeys.add(eventKey);

    const tsSec = Math.floor(Date.parse(a.block_timestamp) / 1000);
    if (!Number.isFinite(tsSec)) continue;

    const kind =
      a.kind === "buy" || a.kind === "sell" ? a.kind : "unknown";

    trades.push({
      eventKey,
      tradeId,
      txHash: a.tx_hash,
      blockNumber: typeof a.block_number === "number" ? a.block_number : null,
      timestampSec: tsSec,
      kind,
      volumeMicroUsd: parseDecimalToMicro(a.volume_in_usd).toString(),
      fromMint: a.from_token_address ?? null,
      toMint: a.to_token_address ?? null,
    });
  }

  const truncatedAtLimit = rawRows.length >= 300;
  let coverageStartSec = 0;
  let coverageEndSec = 0;
  if (trades.length > 0) {
    const minTs = Math.min(...trades.map((t) => t.timestampSec));
    const maxTs = Math.max(...trades.map((t) => t.timestampSec));
    // Exclude potentially partial oldest second when capped at the 300-row ceiling
    coverageStartSec = truncatedAtLimit && maxTs > minTs ? minTs + 1 : minTs;
    coverageEndSec = maxTs;
  }

  const coverage: PoolCoverage = {
    mint: params.mint,
    symbol: params.symbol,
    poolAddress: params.poolAddress,
    poolName: params.poolName,
    dex: params.dex,
    sourceTier: effectiveTier,
    endpoint,
    fetchedAt,
    coverageStartSec,
    coverageEndSec,
    rawRowsFetched: rawRows.length,
    dedupedTrades: trades.length,
    truncatedAtLimit,
    paginationStatus: "single-page-recent",
    tvlMicroUsd: params.tvlMicroUsd,
    volume24hMicroUsd: params.volume24hMicroUsd,
  };

  return { coverage, trades };
}
