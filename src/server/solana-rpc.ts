import type { MintMetadata, RpcTradeReceipt, TokenProgramKind } from "../core/types";
import { globalRpcLimiter, serverCache } from "./rate-limit";

const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
const FALLBACK_RPC_URL = "https://api.mainnet.solana.com";

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

async function callSolanaRpc<T>(method: string, params: unknown[]): Promise<{ result: T; endpoint: string }> {
  const quota = globalRpcLimiter.tryConsume(method, 1);
  if (!quota.allowed) {
    throw new Error(`SOLANA_RPC_RATE_LIMITED: retry after ${quota.retryAfterSec}s`);
  }
  const endpoints = [
    process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC_URL,
    FALLBACK_RPC_URL,
  ];
  let lastError: Error | null = null;
  for (const endpoint of endpoints) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
      if (res.status === 429) {
        lastError = new Error(`RPC 429 on ${endpoint}`);
        continue;
      }
      if (!res.ok) {
        lastError = new Error(`RPC HTTP ${res.status} on ${endpoint}`);
        continue;
      }
      const json = (await res.json()) as { result?: T; error?: { message?: string } };
      if (json.error) {
        throw new Error(json.error.message ?? "Unknown Solana RPC error");
      }
      return { result: json.result as T, endpoint };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastError ?? new Error("Solana RPC failed");
}

interface ParsedMintAccount {
  context?: { slot?: number };
  value?: {
    owner?: string;
    data?: {
      parsed?: {
        info?: {
          decimals?: number;
          extensions?: Array<{
            extension?: string;
            state?: {
              newerTransferFee?: {
                epoch?: number;
                transferFeeBasisPoints?: number;
                maximumFee?: number | string;
              };
              olderTransferFee?: {
                epoch?: number;
                transferFeeBasisPoints?: number;
                maximumFee?: number | string;
              };
            };
          }>;
        };
      };
    };
  };
}

export async function fetchMintMetadata(mint: string, symbol: string): Promise<MintMetadata> {
  return await serverCache.getOrRun(`mint:${mint}`, 600_000, async () => {
    const { result, endpoint } = await callSolanaRpc<ParsedMintAccount>("getAccountInfo", [
      mint,
      { encoding: "jsonParsed" },
    ]);
    const owner = result?.value?.owner ?? "";
    const tokenProgram: TokenProgramKind =
      owner === SPL_TOKEN_PROGRAM
        ? "spl-token"
        : owner === TOKEN_2022_PROGRAM
          ? "token-2022"
          : "unknown";
    const info = result?.value?.data?.parsed?.info;
    const decimals = typeof info?.decimals === "number" ? info.decimals : 6;

    let transferFeeBps: number | null = null;
    let transferFeeMaxAtomic: string | null = null;
    if (tokenProgram === "token-2022" && Array.isArray(info?.extensions)) {
      const feeExt = info.extensions.find((e) => e.extension === "transferFeeConfig");
      const activeFee = feeExt?.state?.newerTransferFee ?? feeExt?.state?.olderTransferFee;
      if (activeFee && typeof activeFee.transferFeeBasisPoints === "number") {
        transferFeeBps = activeFee.transferFeeBasisPoints;
        transferFeeMaxAtomic =
          activeFee.maximumFee !== undefined ? String(activeFee.maximumFee) : null;
      }
    }

    return {
      mint,
      symbol,
      decimals,
      tokenProgram,
      transferFeeBps,
      transferFeeMaxAtomic,
      verifiedAtSlot: result?.context?.slot ?? null,
      rpcEndpoint: endpoint,
    };
  });
}

interface ParsedTxResult {
  slot?: number;
  meta?: {
    err: unknown;
    preTokenBalances?: Array<{
      accountIndex: number;
      mint: string;
      uiTokenAmount?: { amount?: string };
    }>;
    postTokenBalances?: Array<{
      accountIndex: number;
      mint: string;
      uiTokenAmount?: { amount?: string };
    }>;
  };
}

export async function verifySolanaTradeTransaction(
  txHash: string,
  expectedMint?: string
): Promise<RpcTradeReceipt> {
  return await serverCache.getOrRun(`tx:${txHash}:${expectedMint ?? ""}`, 3_600_000, async () => {
    const verifiedAt = new Date().toISOString();
    try {
      const { result } = await callSolanaRpc<ParsedTxResult | null>("getTransaction", [
        txHash,
        { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 },
      ]);
      if (!result) {
        return {
          txHash,
          cluster: "mainnet-beta",
          verifiedAt,
          slot: null,
          err: null,
          status: "NOT_FOUND",
          mintMatched: false,
          prePostBalanceCount: 0,
          observedMintDeltaAtomic: null,
          note: "Transaction not returned by public RPC (pruned or invalid signature).",
        };
      }
      const pre = result.meta?.preTokenBalances ?? [];
      const post = result.meta?.postTokenBalances ?? [];
      const prePostBalanceCount = Math.max(pre.length, post.length);

      let mintMatched = false;
      let maxAbsDelta = 0n;

      if (expectedMint) {
        const byIdx = new Map<number, { pre: bigint; post: bigint }>();
        for (const p of pre) {
          if (p.mint !== expectedMint) continue;
          mintMatched = true;
          byIdx.set(p.accountIndex, {
            pre: BigInt(p.uiTokenAmount?.amount ?? "0"),
            post: 0n,
          });
        }
        for (const p of post) {
          if (p.mint !== expectedMint) continue;
          mintMatched = true;
          const prev = byIdx.get(p.accountIndex) ?? { pre: 0n, post: 0n };
          prev.post = BigInt(p.uiTokenAmount?.amount ?? "0");
          byIdx.set(p.accountIndex, prev);
        }
        for (const entry of byIdx.values()) {
          const diff = entry.post >= entry.pre ? entry.post - entry.pre : entry.pre - entry.post;
          if (diff > maxAbsDelta) maxAbsDelta = diff;
        }
      }

      const succeeded = result.meta?.err === null;
      const status: RpcTradeReceipt["status"] =
        succeeded && (!expectedMint || mintMatched)
          ? "VERIFIED_ONCHAIN"
          : "SIGNATURE_ONLY";

      return {
        txHash,
        cluster: "mainnet-beta",
        verifiedAt,
        slot: typeof result.slot === "number" ? result.slot : null,
        err: result.meta?.err ?? null,
        status,
        mintMatched,
        prePostBalanceCount,
        observedMintDeltaAtomic: mintMatched ? maxAbsDelta.toString() : null,
        note:
          status === "VERIFIED_ONCHAIN"
            ? `Confirmed on Solana mainnet slot ${result.slot} with err=null and verified SPL balance delta.`
            : `Transaction found at slot ${result.slot ?? "unknown"}, but expected mint balance attribution could not be isolated.`,
      };
    } catch (err) {
      return {
        txHash,
        cluster: "mainnet-beta",
        verifiedAt,
        slot: null,
        err: err instanceof Error ? err.message : String(err),
        status: "RPC_ERROR",
        mintMatched: false,
        prePostBalanceCount: 0,
        observedMintDeltaAtomic: null,
        note: err instanceof Error ? err.message : String(err),
      };
    }
  });
}
