interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, BucketState>();
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly maxKeys: number;

  constructor(maxPerMinute: number, maxKeys = 512) {
    this.capacity = maxPerMinute;
    this.refillPerMs = maxPerMinute / 60_000;
    this.maxKeys = maxKeys;
  }

  private prune(now: number): void {
    if (this.buckets.size < this.maxKeys) return;
    // Evict stale fully-refilled buckets first, then oldest insertion-order keys
    const fullRefillMs = this.capacity / this.refillPerMs;
    for (const [k, st] of this.buckets) {
      if (now - st.lastRefillMs >= fullRefillMs) {
        this.buckets.delete(k);
      }
      if (this.buckets.size < this.maxKeys) return;
    }
    for (const k of this.buckets.keys()) {
      this.buckets.delete(k);
      if (this.buckets.size < this.maxKeys) return;
    }
  }

  get size(): number {
    return this.buckets.size;
  }

  tryConsume(key: string, cost = 1): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    if (!this.buckets.has(key)) {
      this.prune(now);
    }
    const state = this.buckets.get(key) ?? {
      tokens: this.capacity,
      lastRefillMs: now,
    };
    const elapsed = Math.max(0, now - state.lastRefillMs);
    const refilled = Math.min(this.capacity, state.tokens + elapsed * this.refillPerMs);
    if (refilled < cost) {
      this.buckets.set(key, { tokens: refilled, lastRefillMs: now });
      const missing = cost - refilled;
      return {
        allowed: false,
        retryAfterSec: Math.max(1, Math.ceil(missing / this.refillPerMs / 1000)),
      };
    }
    this.buckets.set(key, { tokens: refilled - cost, lastRefillMs: now });
    return { allowed: true, retryAfterSec: 0 };
  }
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class CoalescedTtlCache {
  private readonly store = new Map<string, CacheEntry<unknown>>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 256) {
    this.maxEntries = maxEntries;
  }

  private prune(now: number): void {
    for (const [k, v] of this.store) {
      if (v.expiresAt <= now) {
        this.store.delete(k);
      }
    }
    while (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  get size(): number {
    return this.store.size;
  }

  get inflightSize(): number {
    return this.inflight.size;
  }

  async getOrRun<T>(
    key: string,
    ttlMs: number,
    loader: () => Promise<T>,
    shouldCache: (val: T) => boolean = () => true
  ): Promise<T> {
    const now = Date.now();
    const hit = this.store.get(key);
    if (hit) {
      if (hit.expiresAt > now) {
        return hit.value as T;
      }
      this.store.delete(key);
    }
    const existing = this.inflight.get(key);
    if (existing) {
      return (await existing) as T;
    }
    // Bound concurrent inflight keys to maxEntries to prevent unbounded memory under key churn
    if (this.inflight.size >= this.maxEntries) {
      const val = await loader();
      if (shouldCache(val)) {
        const ts = Date.now();
        this.prune(ts);
        this.store.set(key, { value: val, expiresAt: ts + ttlMs });
      }
      return val;
    }
    const promise = loader()
      .then((val) => {
        if (shouldCache(val)) {
          const ts = Date.now();
          this.prune(ts);
          this.store.set(key, { value: val, expiresAt: ts + ttlMs });
        }
        this.inflight.delete(key);
        return val;
      })
      .catch((err) => {
        this.inflight.delete(key);
        throw err;
      });
    this.inflight.set(key, promise);
    return await promise;
  }
}

export const globalCoinGeckoLimiter = new TokenBucketLimiter(
  process.env.COINGECKO_API_KEY && process.env.COINGECKO_API_TIER === "pro" ? 400 : 20,
  16
);
export const perIpLiveLimiter = new TokenBucketLimiter(12, 512);
export const globalJupiterLimiter = new TokenBucketLimiter(
  process.env.JUPITER_API_KEY ? 55 : 24,
  16
);
export const globalRpcLimiter = new TokenBucketLimiter(60, 16);
export const serverCache = new CoalescedTtlCache(256);

export function redactSecrets(message: string): string {
  const keys = [
    process.env.COINGECKO_API_KEY,
    process.env.JUPITER_API_KEY,
    process.env.SOLANA_RPC_URL,
  ].filter((k): k is string => Boolean(k && k.length >= 6));
  let out = message;
  for (const secret of keys) {
    out = out.split(secret).join("[REDACTED]");
  }
  return out;
}

export function extractClientIp(headers: Headers): string {
  // Prefer edge-overwritten headers on Vercel before falling back to x-real-ip / x-forwarded-for
  const vercelIp = headers.get("x-vercel-forwarded-for");
  if (vercelIp) return vercelIp.split(",")[0].trim();
  const realIp = headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const fwd = headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return "local";
}
