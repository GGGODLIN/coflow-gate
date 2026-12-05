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
    defaultLegUsd: 75_000,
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
    defaultLegUsd: 50_000,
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

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const TX_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,96}$/;

export function isValidSolanaAddress(value: unknown): value is string {
  return typeof value === "string" && BASE58_RE.test(value.trim());
}

export function isValidSolanaSignature(value: unknown): value is string {
  return typeof value === "string" && TX_SIG_RE.test(value.trim());
}

export function symbolForMint(mint: string): string {
  return SOLANA_TOKEN_PRESETS.find((p) => p.mint === mint)?.symbol ?? `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}
