import type { MintMetadata, RpcTradeReceipt, TokenProgramKind } from "../core/types";
import { globalRpcLimiter, serverCache } from "./rate-limit";

const DEFAULT_RPC_URL = "https://api.mainnet-beta.solana.com";
const FALLBACK_RPC_URL = "https://api.mainnet.solana.com";

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

async function callSolanaRpc<T>(method: string, params: unknown[]): Promise<T> {
  const configured = process.env.SOLANA_RPC_URL?.trim();
  const endpoints = configured
    ? [configured, FALLBACK_RPC_URL]
    : [DEFAULT_RPC_URL, FALLBACK_RPC_URL];

  let lastPublicError = "SOLANA_RPC_UNAVAILABLE";
  for (const endpoint of endpoints) {
    const quota = globalRpcLimiter.tryConsume("rpc-global", 1);
    if (!quota.allowed) {
      throw new Error(`SOLANA_RPC_RATE_LIMITED: retry after ${quota.retryAfterSec}s`);
    }
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(12_000),
      });
      if (res.status === 429) {
        lastPublicError = "SOLANA_RPC_UPSTREAM_429";
        continue;
      }
      if (!res.ok) {
        lastPublicError = `SOLANA_RPC_HTTP_${res.status}`;
        continue;
      }
      const json = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
      if (json.error) {
        lastPublicError =
          typeof json.error.code === "number"
            ? `SOLANA_RPC_ERROR_${json.error.code}`
            : "SOLANA_RPC_METHOD_ERROR";
        continue;
      }
      return json.result as T;
    } catch (err) {
      if (
        err instanceof Error &&
        /^SOLANA_RPC_(RATE_LIMITED|UPSTREAM_429|HTTP_\d+|ERROR_-?\d+|METHOD_ERROR|UNAVAILABLE|NETWORK_ERROR)$/.test(
          err.message
        )
      ) {
        lastPublicError = err.message;
      } else {
        lastPublicError = "SOLANA_RPC_NETWORK_ERROR";
      }
    }
  }
  throw new Error(lastPublicError);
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
  return await serverCache.getOrRun(
    `mint:${mint}`,
    600_000,
    async () => {
      const result = await callSolanaRpc<ParsedMintAccount>("getAccountInfo", [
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
      let transferFeeUnknown = false;
      if (tokenProgram === "token-2022" && Array.isArray(info?.extensions)) {
        const feeExt = info.extensions.find((e) => e.extension === "transferFeeConfig");
        const newer = feeExt?.state?.newerTransferFee;
        const older = feeExt?.state?.olderTransferFee;
        if (newer || older) {
          let activeFee = older ?? newer;
          try {
            const epochInfo = await callSolanaRpc<{ epoch?: number }>("getEpochInfo", []);
            const currentEpoch = typeof epochInfo?.epoch === "number" ? epochInfo.epoch : null;
            if (currentEpoch !== null && newer && typeof newer.epoch === "number") {
              activeFee = currentEpoch >= newer.epoch ? newer : (older ?? newer);
            } else if (currentEpoch === null) {
              activeFee = undefined;
              transferFeeUnknown = true;
            }
          } catch {
            activeFee = undefined;
            transferFeeUnknown = true;
          }
          if (activeFee && typeof activeFee.transferFeeBasisPoints === "number") {
            transferFeeBps = activeFee.transferFeeBasisPoints;
            transferFeeMaxAtomic =
              activeFee.maximumFee !== undefined ? String(activeFee.maximumFee) : null;
          }
        }
      }

      return {
        mint,
        symbol,
        decimals,
        tokenProgram,
        transferFeeBps,
        transferFeeMaxAtomic,
        ...(transferFeeUnknown ? { transferFeeUnknown: true } : {}),
        verifiedAtSlot: result?.context?.slot ?? null,
        rpcProvider: "solana-mainnet-rpc",
      };
    },
    (meta) => !meta.transferFeeUnknown
  );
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
  return await serverCache.getOrRun(
    `tx:${txHash}:${expectedMint ?? ""}`,
    3_600_000,
    async () => {
      const verifiedAt = new Date().toISOString();
      try {
        const result = await callSolanaRpc<ParsedTxResult | null>("getTransaction", [
          txHash,
          { encoding: "jsonParsed", maxSupportedTransactionVersion: 1 },
        ]);
        if (!result) {
          return {
            txHash,
            verifiedMint: expectedMint ?? null,
            cluster: "mainnet-beta",
            verifiedAt,
            slot: null,
            err: null,
            status: "NOT_FOUND",
            mintMatched: false,
            prePostBalanceCount: 0,
            observedMintDeltaAtomic: null,
            note: "Transaction not returned by RPC (unconfirmed, pruned, or invalid signature).",
          };
        }

        const slot = typeof result.slot === "number" ? result.slot : null;
        const succeeded = result.meta?.err === null;

        if (!expectedMint) {
          return {
            txHash,
            verifiedMint: null,
            cluster: "mainnet-beta",
            verifiedAt,
            slot,
            err: result.meta?.err ?? null,
            status: "SIGNATURE_ONLY",
            mintMatched: false,
            prePostBalanceCount: Math.max(
              Array.isArray(result.meta?.preTokenBalances) ? result.meta.preTokenBalances.length : 0,
              Array.isArray(result.meta?.postTokenBalances) ? result.meta.postTokenBalances.length : 0
            ),
            observedMintDeltaAtomic: null,
            note: succeeded
              ? `Confirmed on Solana mainnet slot ${slot ?? "unknown"} with err=null (signature-only; no mint requested for balance delta audit).`
              : `Transaction found at slot ${slot ?? "unknown"} with non-null execution error.`,
          };
        }

        if (
          !Array.isArray(result.meta?.preTokenBalances) ||
          !Array.isArray(result.meta?.postTokenBalances)
        ) {
          return {
            txHash,
            verifiedMint: expectedMint,
            cluster: "mainnet-beta",
            verifiedAt,
            slot,
            err: result.meta?.err ?? null,
            status: "BALANCE_DATA_UNAVAILABLE",
            mintMatched: false,
            prePostBalanceCount: 0,
            observedMintDeltaAtomic: null,
            note: `Transaction found at slot ${slot ?? "unknown"}, but RPC omitted pre/post token balances so SPL mint delta could not be audited.`,
          };
        }

        const pre = result.meta.preTokenBalances;
        const post = result.meta.postTokenBalances;
        const prePostBalanceCount = Math.max(pre.length, post.length);

        let mintSeen = false;
        let maxAbsDelta = 0n;
        let malformedAmount = false;
        const DECIMAL_INT_RE = /^\d+$/;

        const byIdx = new Map<number, { pre: bigint; post: bigint }>();
        for (const p of pre) {
          if (p.mint !== expectedMint) continue;
          const amt = p.uiTokenAmount?.amount;
          if (typeof amt !== "string" || !DECIMAL_INT_RE.test(amt)) {
            malformedAmount = true;
            break;
          }
          mintSeen = true;
          byIdx.set(p.accountIndex, {
            pre: BigInt(amt),
            post: 0n,
          });
        }
        if (!malformedAmount) {
          for (const p of post) {
            if (p.mint !== expectedMint) continue;
            const amt = p.uiTokenAmount?.amount;
            if (typeof amt !== "string" || !DECIMAL_INT_RE.test(amt)) {
              malformedAmount = true;
              break;
            }
            mintSeen = true;
            const prev = byIdx.get(p.accountIndex) ?? { pre: 0n, post: 0n };
            prev.post = BigInt(amt);
            byIdx.set(p.accountIndex, prev);
          }
        }
        if (malformedAmount) {
          return {
            txHash,
            verifiedMint: expectedMint,
            cluster: "mainnet-beta",
            verifiedAt,
            slot,
            err: result.meta?.err ?? null,
            status: "BALANCE_DATA_UNAVAILABLE",
            mintMatched: false,
            prePostBalanceCount,
            observedMintDeltaAtomic: null,
            note: `Transaction found at slot ${slot ?? "unknown"}, but one or more token balance entries for the expected mint lacked a valid integer amount.`,
          };
        }
        for (const entry of byIdx.values()) {
          const diff = entry.post >= entry.pre ? entry.post - entry.pre : entry.pre - entry.post;
          if (diff > maxAbsDelta) maxAbsDelta = diff;
        }

        const mintDeltaVerified = mintSeen && maxAbsDelta > 0n;
        const status: RpcTradeReceipt["status"] =
          succeeded && mintDeltaVerified ? "VERIFIED_ONCHAIN" : "SIGNATURE_ONLY";

        return {
          txHash,
          verifiedMint: expectedMint,
          cluster: "mainnet-beta",
          verifiedAt,
          slot,
          err: result.meta?.err ?? null,
          status,
          mintMatched: mintDeltaVerified,
          prePostBalanceCount,
          observedMintDeltaAtomic: mintSeen ? maxAbsDelta.toString() : null,
          note:
            status === "VERIFIED_ONCHAIN"
              ? `Confirmed on Solana mainnet slot ${slot ?? "unknown"} with err=null and non-zero SPL balance delta (${maxAbsDelta.toString()} atomic).`
              : `Transaction found at slot ${slot ?? "unknown"}, but non-zero balance delta for the expected mint was not observed.`,
        };
      } catch (err) {
        const publicCode =
          err instanceof Error && err.message.startsWith("SOLANA_RPC_RATE_LIMITED")
            ? "SOLANA_RPC_RATE_LIMITED"
            : err instanceof Error && err.message === "SOLANA_RPC_UPSTREAM_429"
              ? "SOLANA_RPC_UPSTREAM_429"
              : "SOLANA_RPC_UNAVAILABLE";
        return {
          txHash,
          verifiedMint: expectedMint ?? null,
          cluster: "mainnet-beta",
          verifiedAt,
          slot: null,
          err: publicCode,
          status: "RPC_ERROR",
          mintMatched: false,
          prePostBalanceCount: 0,
          observedMintDeltaAtomic: null,
          note:
            publicCode === "SOLANA_RPC_RATE_LIMITED" || publicCode === "SOLANA_RPC_UPSTREAM_429"
              ? "Solana RPC is temporarily rate-limited; retry shortly."
              : "Solana RPC could not verify this transaction right now; retry shortly.",
        };
      }
    },
    // Cache only finalized positive/balance-audited receipts; never cache transient RPC_ERROR or unconfirmed NOT_FOUND
    (receipt) => receipt.status === "VERIFIED_ONCHAIN"
  );
}
