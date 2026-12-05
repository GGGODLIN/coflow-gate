import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evaluateBatchGate } from "../src/core/batch-gate";
import { CERTIFICATE_SCHEMA_VERSION, ENGINE_VERSION, type BatchCertificate } from "../src/core/types";
import { verifyCertificate } from "../src/core/verifier";
import { redactSecrets } from "../src/server/rate-limit";

const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const MINT = "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN";

function sampleBatchCert(): BatchCertificate {
  const inputs: BatchCertificate["inputs"] = {
    token: {
      mint: MINT,
      symbol: "TRUMP",
      decimals: 6,
      tokenProgram: "spl-token",
      transferFeeBps: null,
      transferFeeMaxAtomic: null,
      verifiedAtSlot: 477829134,
    },
    quoteToken: { mint: USDC, symbol: "USDC", decimals: 6 },
    order1Atomic: "10000000000",
    order2Atomic: "10000000000",
    policy: { maxBatchPenaltyBps: 100, maxRefDiscountBps: 300, boundaryInclusive: true },
    refPrice: null,
    quote1: {
      host: "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC,
      inAmount: "10000000000",
      outAmount: "71740540000",
      priceImpactPct: "0.0265",
      contextSlot: 477829134,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [],
    },
    quote2: {
      host: "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC,
      inAmount: "10000000000",
      outAmount: "71740540000",
      priceImpactPct: "0.0265",
      contextSlot: 477829134,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [],
    },
    quoteCombined: {
      host: "api.jup.ag/swap/v1/quote",
      swapMode: "ExactIn",
      inputMint: MINT,
      outputMint: USDC,
      inAmount: "20000000000",
      outAmount: "129453620000",
      priceImpactPct: "0.1217",
      contextSlot: 477829134,
      fetchedAt: "2026-12-06T00:00:00Z",
      routePlan: [],
    },
  };
  return {
    schemaVersion: CERTIFICATE_SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    certificateType: "BATCH_COLLISION",
    caseId: "test-tamper",
    title: "Synthetic Tamper Check",
    capturedAt: "2026-12-06T00:00:00Z",
    attribution: {
      provider: "CoinGecko",
      label: "Data provided by CoinGecko",
      url: "https://www.coingecko.com/en/api",
      mode: "HISTORICAL_REPLAY",
      disclaimer: "Test fixture",
    },
    inputs,
    claimedResult: evaluateBatchGate(inputs),
  };
}

describe("verifyCertificate & secret redaction", () => {
  it("verifies clean certificates and pinpoints 1-micro-USDC tamper", () => {
    const clean = sampleBatchCert();
    const ok = verifyCertificate(clean);
    expect(ok.ok).toBe(true);
    expect(ok.arithmeticReplay).toBe("PASS");

    const tampered = structuredClone(clean);
    tampered.claimedResult.batchPenaltyMicroUsdc = "14027459999"; // off by 1 micro-USDC!
    const bad = verifyCertificate(tampered);
    expect(bad.ok).toBe(false);
    expect(bad.firstMismatch?.field).toBe("claimedResult.batchPenaltyMicroUsdc");

    const badVerdict = structuredClone(clean);
    badVerdict.claimedResult.verdict = "PASS";
    expect(verifyCertificate(badVerdict).ok).toBe(false);

    const badSchema = { ...clean, schemaVersion: "9.9.9" };
    expect(verifyCertificate(badSchema).ok).toBe(false);
  });

  it("redacts server API keys and RPC URLs from upstream error strings", () => {
    const prevKey = process.env.COINGECKO_API_KEY;
    const prevRpc = process.env.SOLANA_RPC_URL;
    process.env.COINGECKO_API_KEY = "CG-SECRET-TEST-KEY-9999";
    process.env.SOLANA_RPC_URL = "https://mainnet.helius-rpc.com/?api-key=HELIUS-SECRET-777";
    try {
      const msg = redactSecrets(
        "HTTP 401 for key CG-SECRET-TEST-KEY-9999 on https://mainnet.helius-rpc.com/?api-key=HELIUS-SECRET-777"
      );
      expect(msg).not.toContain("CG-SECRET-TEST-KEY-9999");
      expect(msg).not.toContain("HELIUS-SECRET-777");
      expect(msg).toContain("[REDACTED]");
    } finally {
      if (prevKey === undefined) delete process.env.COINGECKO_API_KEY;
      else process.env.COINGECKO_API_KEY = prevKey;
      if (prevRpc === undefined) delete process.env.SOLANA_RPC_URL;
      else process.env.SOLANA_RPC_URL = prevRpc;
    }
  });

  it("re-verifies all committed real Mainnet certificates offline if present", () => {
    const dir = path.resolve(process.cwd(), "data/recorded");
    if (!fs.existsSync(dir)) return;
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    for (const f of files) {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8"));
      const report = verifyCertificate(raw);
      expect(report.ok, `Recorded certificate ${f} failed verification`).toBe(true);
    }
  });
});
