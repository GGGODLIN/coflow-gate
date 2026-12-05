import { evaluateBatchGate } from "./batch-gate";
import { evaluateCoLiquidityGate } from "./coliquidity-gate";
import {
  CERTIFICATE_SCHEMA_VERSION,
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
        ? String((raw as { schemaVersion?: unknown }).schemaVersion)
        : "unknown",
    certificateType:
      typeof raw === "object" && raw !== null && "certificateType" in raw
        ? String((raw as { certificateType?: unknown }).certificateType)
        : "unknown",
    caseId:
      typeof raw === "object" && raw !== null && "caseId" in raw
        ? String((raw as { caseId?: unknown }).caseId)
        : "unknown",
    arithmeticReplay: "FAIL",
    slotIntegrity: "FAIL",
    coverageAudit: "FAIL",
    firstMismatch: { field, expected, actual },
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    notes: [reason],
  });

  if (!raw || typeof raw !== "object") {
    return failEarly("Certificate payload must be a JSON object");
  }
  const cert = raw as Partial<CoFlowCertificate>;
  if (cert.schemaVersion !== CERTIFICATE_SCHEMA_VERSION) {
    return failEarly(
      `Unsupported schemaVersion: ${String(cert.schemaVersion)}`,
      "schemaVersion",
      CERTIFICATE_SCHEMA_VERSION,
      cert.schemaVersion
    );
  }
  if (
    cert.certificateType !== "BATCH_COLLISION" &&
    cert.certificateType !== "COLIQUIDITY_ALIGNMENT"
  ) {
    return failEarly(
      `Unsupported certificateType: ${String(cert.certificateType)}`,
      "certificateType",
      "BATCH_COLLISION | COLIQUIDITY_ALIGNMENT",
      cert.certificateType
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
      const slotIntegrity: VerificationReport["slotIntegrity"] =
        recomputed.reasonCode === "MISSING_SLOT" || recomputed.reasonCode === "SLOT_MISMATCH"
          ? "UNKNOWN"
          : "PASS";
      const ok = mismatch === null;
      const notes = [
        `Recomputed from raw Jupiter quotes & CoinGecko ref price using ${batchCert.engineVersion ?? "coflow-gate"}.`,
        recomputed.contextSlot !== null
          ? `Pinned Solana contextSlot: ${recomputed.contextSlot} (${recomputed.routeAttribution}).`
          : `Slot integrity inconclusive (${recomputed.reasonCode}).`,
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
      const notes = [
        `Recomputed ${recomputed.phase0?.completeWindowCount ?? 0} complete phase-0 windows and ${recomputed.phaseHalf?.completeWindowCount ?? 0} complete shifted windows from ${coliqCert.inputs.tradesA.length}+${coliqCert.inputs.tradesB.length} raw trades.`,
        `Deduped by (source, network, pool, tradeId): removed ${recomputed.dedupRemovedA} (Leg A) and ${recomputed.dedupRemovedB} (Leg B).`,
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
