import { evaluateBatchGate, isValidSolanaSlot } from "./batch-gate";
import { evaluateCoLiquidityGate } from "./coliquidity-gate";
import {
  CERTIFICATE_SCHEMA_VERSION,
  ENGINE_VERSION,
  type BatchCertificate,
  type CoFlowCertificate,
  type CoLiquidityCertificate,
  type VerificationReport,
} from "./types";

function findFirstMismatch(
  expected: unknown,
  actual: unknown,
  path = "result"
): { field: string; expected: unknown; actual: unknown } | null {
  if (Object.is(expected, actual)) return null;
  if (
    expected === null ||
    actual === null ||
    typeof expected !== "object" ||
    typeof actual !== "object"
  ) {
    return { field: path, expected, actual };
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      return { field: path, expected, actual };
    }
    if (expected.length !== actual.length) {
      return { field: `${path}.length`, expected: expected.length, actual: actual.length };
    }
    for (let i = 0; i < expected.length; i++) {
      const m = findFirstMismatch(expected[i], actual[i], `${path}[${i}]`);
      if (m) return m;
    }
    return null;
  }
  const expObj = expected as Record<string, unknown>;
  const actObj = actual as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(expObj), ...Object.keys(actObj)])].sort();
  for (const k of keys) {
    const m = findFirstMismatch(expObj[k], actObj[k], `${path}.${k}`);
    if (m) return m;
  }
  return null;
}

function safeLabel(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v === null) return "null";
  if (v === undefined) return "undefined";
  return typeof v;
}

export function verifyCertificate(raw: unknown): VerificationReport {
  const t0 = performance.now();
  const failEarly = (
    reason: string,
    field = "certificate",
    expected: unknown = "valid CoFlowCertificate",
    actual: unknown = reason
  ): VerificationReport => ({
    ok: false,
    schemaVersion:
      typeof raw === "object" && raw !== null && "schemaVersion" in raw
        ? safeLabel((raw as { schemaVersion?: unknown }).schemaVersion)
        : "unknown",
    certificateType:
      typeof raw === "object" && raw !== null && "certificateType" in raw
        ? safeLabel((raw as { certificateType?: unknown }).certificateType)
        : "unknown",
    caseId:
      typeof raw === "object" && raw !== null && "caseId" in raw
        ? safeLabel((raw as { caseId?: unknown }).caseId)
        : "unknown",
    arithmeticReplay: "FAIL",
    slotIntegrity: "FAIL",
    coverageAudit: "FAIL",
    firstMismatch: { field, expected, actual },
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    notes: [reason],
  });

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return failEarly("Certificate payload must be a JSON object");
  }
  const cert = raw as Partial<CoFlowCertificate>;
  if (cert.schemaVersion !== CERTIFICATE_SCHEMA_VERSION) {
    return failEarly(
      `Unsupported schemaVersion: ${safeLabel(cert.schemaVersion)}`,
      "schemaVersion",
      CERTIFICATE_SCHEMA_VERSION,
      safeLabel(cert.schemaVersion)
    );
  }
  if (cert.engineVersion !== ENGINE_VERSION) {
    return failEarly(
      `Unsupported engineVersion: ${safeLabel(cert.engineVersion)} (verifier supports ${ENGINE_VERSION})`,
      "engineVersion",
      ENGINE_VERSION,
      safeLabel(cert.engineVersion)
    );
  }
  if (
    cert.certificateType !== "BATCH_COLLISION" &&
    cert.certificateType !== "COLIQUIDITY_ALIGNMENT"
  ) {
    return failEarly(
      `Unsupported certificateType: ${safeLabel(cert.certificateType)}`,
      "certificateType",
      "BATCH_COLLISION | COLIQUIDITY_ALIGNMENT",
      safeLabel(cert.certificateType)
    );
  }
  if (
    typeof cert.caseId !== "string" ||
    cert.caseId.trim() === "" ||
    typeof cert.title !== "string" ||
    cert.title.trim() === "" ||
    typeof cert.capturedAt !== "string"
  ) {
    return failEarly(
      "Certificate envelope is missing required caseId, title, or capturedAt string fields",
      "envelope"
    );
  }
  const attr = cert.attribution as unknown;
  if (
    !attr ||
    typeof attr !== "object" ||
    Array.isArray(attr) ||
    typeof (attr as Record<string, unknown>).provider !== "string" ||
    typeof (attr as Record<string, unknown>).label !== "string" ||
    typeof (attr as Record<string, unknown>).url !== "string" ||
    ((attr as Record<string, unknown>).mode !== "HISTORICAL_REPLAY" &&
      (attr as Record<string, unknown>).mode !== "LIVE_CHECK") ||
    typeof (attr as Record<string, unknown>).disclaimer !== "string"
  ) {
    return failEarly(
      "Certificate is missing required attribution block",
      "attribution"
    );
  }
  if (!cert.inputs || !cert.claimedResult) {
    return failEarly("Certificate is missing inputs or claimedResult");
  }

  try {
    if (cert.certificateType === "BATCH_COLLISION") {
      const batchCert = cert as BatchCertificate;
      const recomputed = evaluateBatchGate(batchCert.inputs);
      const mismatch = findFirstMismatch(recomputed, batchCert.claimedResult, "claimedResult");
      const s1 = batchCert.inputs.quote1.contextSlot;
      const s2 = batchCert.inputs.quote2.contextSlot;
      const sC = batchCert.inputs.quoteCombined.contextSlot;
      const slotIntegrity: VerificationReport["slotIntegrity"] =
        !isValidSolanaSlot(s1) ||
        !isValidSolanaSlot(s2) ||
        !isValidSolanaSlot(sC) ||
        s1 !== s2 ||
        s1 !== sC
          ? "UNKNOWN"
          : "PASS";
      const ok = mismatch === null;
      const notes = [
        ok
          ? `Arithmetic replay verified from embedded raw Jupiter quotes & CoinGecko ref price (${batchCert.engineVersion ?? "coflow-gate"}).`
          : `Arithmetic replay FAILED: recomputed result differs from claimedResult at ${mismatch.field}.`,
        slotIntegrity === "PASS"
          ? `Pinned Solana contextSlot: ${s1} (${recomputed.routeAttribution}).`
          : `Slot integrity inconclusive (slots: ${String(s1)}/${String(s2)}/${String(sC)}; gate verdict=${recomputed.verdict}).`,
        "Upstream live quote authenticity is not re-fetched offline; replay proves deterministic computation from embedded raw inputs.",
      ];
      return {
        ok,
        schemaVersion: batchCert.schemaVersion,
        certificateType: batchCert.certificateType,
        caseId: batchCert.caseId ?? "unknown",
        arithmeticReplay: ok ? "PASS" : "FAIL",
        slotIntegrity,
        coverageAudit: "N/A",
        firstMismatch: mismatch,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        notes,
      };
    } else {
      const coliqCert = cert as CoLiquidityCertificate;
      const recomputed = evaluateCoLiquidityGate(coliqCert.inputs);
      const mismatch = findFirstMismatch(recomputed, coliqCert.claimedResult, "claimedResult");
      const coverageAudit: VerificationReport["coverageAudit"] =
        recomputed.reasonCode === "INSUFFICIENT_OVERLAP_COVERAGE" ||
        recomputed.reasonCode === "TRUNCATED_SOURCE_PARTIAL"
          ? "UNKNOWN"
          : "PASS";
      const ok = mismatch === null;
      const receiptCount = Array.isArray(coliqCert.sampleRpcReceipts)
        ? coliqCert.sampleRpcReceipts.length
        : 0;
      const notes = [
        ok
          ? `Arithmetic replay verified ${recomputed.phase0?.completeWindowCount ?? 0} complete phase-0 windows and ${recomputed.phaseHalf?.completeWindowCount ?? 0} shifted windows from ${coliqCert.inputs.tradesA.length}+${coliqCert.inputs.tradesB.length} raw trades.`
          : `Arithmetic replay FAILED: recomputed co-liquidity result differs from claimedResult at ${mismatch.field}.`,
        `Deduped by (source, network, pool, tradeId): removed ${recomputed.dedupRemovedA} (Leg A) and ${recomputed.dedupRemovedB} (Leg B).`,
        `Embedded RPC receipts (${receiptCount}): provenance snapshots only — not re-queried offline.`,
      ];
      return {
        ok,
        schemaVersion: coliqCert.schemaVersion,
        certificateType: coliqCert.certificateType,
        caseId: coliqCert.caseId ?? "unknown",
        arithmeticReplay: ok ? "PASS" : "FAIL",
        slotIntegrity: "N/A",
        coverageAudit,
        firstMismatch: mismatch,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
        notes,
      };
    }
  } catch (err) {
    return failEarly(
      err instanceof Error ? err.message : String(err),
      "inputs",
      "parseable canonical inputs",
      err instanceof Error ? err.message : String(err)
    );
  }
}
