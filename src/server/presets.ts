export interface TokenPreset {
  symbol: string;
  name: string;
  mint: string;
  defaultLegUsd: number;
  category: "long-tail" | "blue-chip";
}

export const SOLANA_TOKEN_PRESETS: TokenPreset[] = [
  {
    symbol: "TRUMP",
    name: "Official Trump",
    mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
    defaultLegUsd: 60_000,
    category: "long-tail",
  },
  {
    symbol: "PENGU",
    name: "Pudgy Penguins",
    mint: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv",
    defaultLegUsd: 25_000,
    category: "long-tail",
  },
  {
    symbol: "JUP",
    name: "Jupiter",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    defaultLegUsd: 40_000,
    category: "long-tail",
  },
  {
    symbol: "BONK",
    name: "Bonk",
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    defaultLegUsd: 35_000,
    category: "long-tail",
  },
  {
    symbol: "WIF",
    name: "dogwifhat",
    mint: "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm",
    defaultLegUsd: 30_000,
    category: "long-tail",
  },
  {
    symbol: "cbBTC",
    name: "Coinbase Wrapped BTC",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    defaultLegUsd: 25_000,
    category: "blue-chip",
  },
  {
    symbol: "RAY",
    name: "Raydium",
    mint: "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R",
    defaultLegUsd: 25_000,
    category: "long-tail",
  },
];

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>(
  [...BASE58_ALPHABET].map((ch, idx) => [ch, idx])
);

/**
 * Decodes a Base58 string and returns its exact byte length, or null if invalid.
 */
export function decodeBase58ByteLength(value: string): number | null {
  if (value.length === 0) return null;
  let leadingZeros = 0;
  while (leadingZeros < value.length && value[leadingZeros] === "1") {
    leadingZeros += 1;
  }
  let acc = 0n;
  for (let i = leadingZeros; i < value.length; i++) {
    const digit = BASE58_MAP.get(value[i]);
    if (digit === undefined) return null;
    acc = acc * 58n + BigInt(digit);
  }
  let payloadBytes = 0;
  while (acc > 0n) {
    acc >>= 8n;
    payloadBytes += 1;
  }
  return leadingZeros + payloadBytes;
}

export function isValidSolanaAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 32 || trimmed.length > 44) return false;
  return decodeBase58ByteLength(trimmed) === 32;
}

export function isValidSolanaSignature(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 64 || trimmed.length > 96) return false;
  return decodeBase58ByteLength(trimmed) === 64;
}

export function symbolForMint(mint: string): string {
  return (
    SOLANA_TOKEN_PRESETS.find((p) => p.mint === mint)?.symbol ??
    `${mint.slice(0, 4)}…${mint.slice(-4)}`
  );
}

export function safeSlugForMint(mint: string): string {
  const known = SOLANA_TOKEN_PRESETS.find((p) => p.mint === mint)?.symbol;
  if (known) return known.toLowerCase().replace(/[^a-z0-9]/g, "");
  return mint.slice(0, 8).toLowerCase();
}
