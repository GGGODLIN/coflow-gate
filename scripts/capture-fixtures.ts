#!/usr/bin/env tsx
/**
 * Captures 3 real Solana Mainnet Proof Certificates through the exact same
 * server adapters (src/server/) and deterministic core (src/core/) used at runtime.
 */

import fs from "node:fs";
import path from "node:path";
import { evaluateBatchGate, isValidSolanaSlot } from "../src/core/batch-gate";
import { evaluateCoLiquidityGate } from "../src/core/coliquidity-gate";
import { divRoundHalfEven, parseAtomic, parseDecimalToMicro } from "../src/core/bigint-math";
import {
  CERTIFICATE_SCHEMA_VERSION,
  ENGINE_VERSION,
  type BatchCertificate,
  type CoLiquidityCertificate,
} from "../src/core/types";
import { verifyCertificate } from "../src/core/verifier";
import {
  USDC_MINT,
  fetchPoolTradesWithCoverage,
  fetchSolanaRefPrice,
  findTopDirectUsdcPool,
} from "../src/server/coingecko";
import { fetchParallelBatchQuotes } from "../src/server/jupiter";
import { fetchMintMetadata, verifySolanaTradeTransaction } from "../src/server/solana-rpc";

const OUT_DIR = path.resolve("data/recorded");
fs.mkdirSync(OUT_DIR, { recursive: true });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const HISTORICAL_ATTRIBUTION = {
  provider: "CoinGecko" as const,
  label: "Data provided by CoinGecko" as const,
  url: "https://www.coingecko.com/en/api" as const,
  mode: "HISTORICAL_REPLAY" as const,
  disclaimer:
    "Historical mainnet snapshot for deterministic verification and hackathon review; not live execution advice.",
};

async function captureBatchCase(opts: {
  caseId: string;
  title: string;
  symbol: string;
  mint: string;
  legUsdTarget: number;
  maxBatchPenaltyBps: number;
  maxRefDiscountBps: number;
  filename: string;
}) {
  console.log(`\nCapturing Batch Case: ${opts.caseId} (${opts.symbol})...`);
  const token = await fetchMintMetadata(opts.mint, opts.symbol);
  await sleep(1500);
  const refPrice = await fetchSolanaRefPrice(opts.mint);
  if (!refPrice) {
    throw new Error(`Could not fetch CoinGecko ref price for ${opts.symbol}`);
  }
  const priceMicro = parseAtomic(refPrice.priceMicroUsd, "refPrice.priceMicroUsd");
  const legMicroUsd = parseDecimalToMicro(opts.legUsdTarget.toString());
  const order1Atomic = divRoundHalfEven(legMicroUsd * 10n ** BigInt(token.decimals), priceMicro);
  const order2Atomic = order1Atomic;

  // Retry up to 4 times to capture an authentic exact same-slot bundle
  let quotes: Awaited<ReturnType<typeof fetchParallelBatchQuotes>> | null = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const q = await fetchParallelBatchQuotes({
      inputMint: opts.mint,
      outputMint: USDC_MINT,
      order1Atomic,
      order2Atomic,
      slippageBps: 500,
    });
    if (
      isValidSolanaSlot(q.quote1.contextSlot) &&
      q.quote1.contextSlot === q.quote2.contextSlot &&
      q.quote1.contextSlot === q.quoteCombined.contextSlot
    ) {
      quotes = q;
      break;
    }
    console.log(
      `  Attempt ${attempt}: slot drift (${q.quote1.contextSlot} vs ${q.quoteCombined.contextSlot}), retrying...`
    );
    await sleep(1200);
  }
  if (!quotes) {
    throw new Error(`Failed to capture same-slot bundle for ${opts.symbol}`);
  }

  const inputs = {
    token,
    quoteToken: { mint: USDC_MINT, symbol: "USDC" as const, decimals: 6 as const },
    order1Atomic: order1Atomic.toString(),
    order2Atomic: order2Atomic.toString(),
    policy: {
      maxBatchPenaltyBps: opts.maxBatchPenaltyBps,
      maxRefDiscountBps: opts.maxRefDiscountBps,
      boundaryInclusive: true as const,
    },
    refPrice,
    quote1: quotes.quote1,
    quote2: quotes.quote2,
    quoteCombined: quotes.quoteCombined,
  };

  const claimedResult = evaluateBatchGate(inputs);
  const cert: BatchCertificate = {
    schemaVersion: CERTIFICATE_SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    certificateType: "BATCH_COLLISION",
    caseId: opts.caseId,
    title: opts.title,
    capturedAt: new Date().toISOString(),
    attribution: HISTORICAL_ATTRIBUTION,
    inputs,
    claimedResult,
  };

  const verify = verifyCertificate(cert);
  if (!verify.ok) {
    throw new Error(`Self-verification failed for ${opts.caseId}: ${JSON.stringify(verify.firstMismatch)}`);
  }
  const dest = path.join(OUT_DIR, opts.filename);
  fs.writeFileSync(dest, JSON.stringify(cert, null, 2) + "\n", "utf-8");
  console.log(
    `  SAVED ${dest} | verdict=${claimedResult.verdict} | slot=${claimedResult.contextSlot} | penalty=${claimedResult.batchPenaltyDisplayPct} (${claimedResult.batchPenaltyMicroUsdc} uUSDC) | route=${claimedResult.routeAttribution}`
  );
}

async function captureCoLiquidityCase() {
  console.log("\nCapturing Co-Liquidity Case: pengu-jup-coliquidity...");
  const mintA = "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv"; // PENGU
  const mintB = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"; // JUP

  const poolA = await findTopDirectUsdcPool(mintA);
  await sleep(6500);
  const poolB = await findTopDirectUsdcPool(mintB);
  if (!poolA || !poolB) {
    throw new Error("Could not find direct USDC pools for PENGU and JUP");
  }
  await sleep(6500);
  const legAData = await fetchPoolTradesWithCoverage({
    mint: mintA,
    symbol: "PENGU",
    poolAddress: poolA.poolAddress,
    poolName: poolA.poolName,
    dex: poolA.dex,
    tvlMicroUsd: poolA.tvlMicroUsd,
    volume24hMicroUsd: poolA.volume24hMicroUsd,
  });
  await sleep(6500);
  const legBData = await fetchPoolTradesWithCoverage({
    mint: mintB,
    symbol: "JUP",
    poolAddress: poolB.poolAddress,
    poolName: poolB.poolName,
    dex: poolB.dex,
    tvlMicroUsd: poolB.tvlMicroUsd,
    volume24hMicroUsd: poolB.volume24hMicroUsd,
  });

  const inputs = {
    legA: legAData.coverage,
    legB: legBData.coverage,
    tradesA: legAData.trades,
    tradesB: legBData.trades,
    policy: {
      windowSec: 300,
      participationBps: 500,
      directionMode: "all" as const,
      minCompleteWindows: 6,
      haircutAlertBps: 8500,
    },
  };

  const claimedResult = evaluateCoLiquidityGate(inputs);
  const sampleRpcReceipts = [];
  for (const b of (claimedResult.phase0?.buckets ?? []).slice(0, 3)) {
    if (b.sampleTxA && sampleRpcReceipts.length < 5) {
      await sleep(1200);
      const rec = await verifySolanaTradeTransaction(b.sampleTxA, mintA);
      if (rec.status === "VERIFIED_ONCHAIN") sampleRpcReceipts.push(rec);
    }
    if (b.sampleTxB && sampleRpcReceipts.length < 5) {
      await sleep(1200);
      const rec = await verifySolanaTradeTransaction(b.sampleTxB, mintB);
      if (rec.status === "VERIFIED_ONCHAIN") sampleRpcReceipts.push(rec);
    }
  }

  const cert: CoLiquidityCertificate = {
    schemaVersion: CERTIFICATE_SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    certificateType: "COLIQUIDITY_ALIGNMENT",
    caseId: "pengu-jup-coliquidity",
    title: "PENGU / USDC -> JUP / USDC Two-Leg Co-Liquidity Alignment",
    capturedAt: new Date().toISOString(),
    attribution: HISTORICAL_ATTRIBUTION,
    inputs,
    claimedResult,
    sampleRpcReceipts,
  };

  const verify = verifyCertificate(cert);
  if (!verify.ok) {
    throw new Error(`Self-verification failed for pengu-jup: ${JSON.stringify(verify.firstMismatch)}`);
  }
  const dest = path.join(OUT_DIR, "pengu-jup-coliquidity.json");
  fs.writeFileSync(dest, JSON.stringify(cert, null, 2) + "\n", "utf-8");
  console.log(
    `  SAVED ${dest} | verdict=${claimedResult.verdict} | windows=${claimedResult.phase0?.completeWindowCount} | phase0=${claimedResult.phase0?.coLiquidityRatioBps}bps | phase+150s=${claimedResult.phaseHalf?.coLiquidityRatioBps}bps | rpcReceipts=${sampleRpcReceipts.length}`
  );
}

async function main() {
  await captureBatchCase({
    caseId: "trump-usdc-batch-collision",
    title: "TRUMP -> USDC Same-Slot Batch Collision",
    symbol: "TRUMP",
    mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
    legUsdTarget: 75_000,
    maxBatchPenaltyBps: 100,
    maxRefDiscountBps: 350,
    filename: "trump-usdc-batch-collision.json",
  });

  await sleep(6500);
  await captureBatchCase({
    caseId: "cbbtc-usdc-liquid-control",
    title: "cbBTC -> USDC Liquid Control (Clean Pass)",
    symbol: "cbBTC",
    mint: "cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij",
    legUsdTarget: 50_000,
    maxBatchPenaltyBps: 100,
    maxRefDiscountBps: 100,
    filename: "cbbtc-usdc-liquid-control.json",
  });

  await sleep(6500);
  await captureCoLiquidityCase();
  console.log("\nAll 3 real Mainnet Proof Certificates captured & offline-verified.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
