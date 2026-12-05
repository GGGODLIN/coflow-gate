interface BucketState {
  tokens: number;
  lastRefillMs: number;
}

export class TokenBucketLimiter {
  private readonly buckets = new Map<string, BucketState>();
  private readonly capacity: number;
  private readonly refillPerMs: number;

  constructor(maxPerMinute: number) {
    this.capacity = maxPerMinute;
    this.refillPerMs = maxPerMinute / 60_000;
  }

  tryConsume(key: string, cost = 1): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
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

  async getOrRun<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.store.get(key);
    if (hit && hit.expiresAt > now) {
      return hit.value as T;
    }
    const existing = this.inflight.get(key);
    if (existing) {
      return (await existing) as T;
    }
    const promise = loader()
      .then((val) => {
        this.store.set(key, { value: val, expiresAt: Date.now() + ttlMs });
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
  process.env.COINGECKO_API_KEY && process.env.COINGECKO_API_TIER === "pro" ? 400 : 20
);
export const perIpLiveLimiter = new TokenBucketLimiter(12);
export const globalJupiterLimiter = new TokenBucketLimiter(
  process.env.JUPITER_API_KEY ? 55 : 24
);
export const globalRpcLimiter = new TokenBucketLimiter(60);
export const serverCache = new CoalescedTtlCache();

export function redactSecrets(message: string): string {
  const keys = [process.env.COINGECKO_API_KEY, process.env.JUPITER_API_KEY].filter(
    (k): k is string => Boolean(k && k.length >= 6)
  );
  let out = message;
  for (const secret of keys) {
    out = out.split(secret).join("[REDACTED_KEY]");
  }
  return out;
}

export function extractClientIp(headers: Headers): string {
  const fwd = headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return headers.get("x-real-ip") ?? "local";
}
