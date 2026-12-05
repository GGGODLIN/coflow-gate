#!/usr/bin/env tsx
/**
 * CoFlow Gate Offline Zero-API-Key Certificate Verifier
 * Usage: npm run verify-cert -- data/recorded/*.json
 */

import fs from "node:fs";
import path from "node:path";
import { verifyCertificate } from "../src/core/verifier";

const args = process.argv.slice(2);
if (args.length === 0) {
  console.error("Usage: npm run verify-cert -- <cert1.json> [cert2.json ...]");
  process.exit(2);
}

let failures = 0;
const tStart = performance.now();

for (const fileArg of args) {
  const absPath = path.resolve(fileArg);
  if (!fs.existsSync(absPath)) {
    console.error(`FAIL | ${fileArg} | file not found`);
    failures += 1;
    continue;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(absPath, "utf-8"));
  } catch (err) {
    console.error(`FAIL | ${fileArg} | invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    failures += 1;
    continue;
  }

  let report;
  try {
    report = verifyCertificate(parsed);
  } catch (err) {
    console.error(
      `ARITHMETIC_REPLAY=FAIL | ${path.basename(fileArg)} | unexpected error: ${err instanceof Error ? err.message : String(err)}`
    );
    failures += 1;
    continue;
  }
  const label = report.ok ? "ARITHMETIC_REPLAY=PASS" : "ARITHMETIC_REPLAY=FAIL";
  console.log(
    `${label} | ${path.basename(fileArg)} | type=${report.certificateType} | schema=${report.schemaVersion} | slot=${report.slotIntegrity} | coverage=${report.coverageAudit} | ${report.elapsedMs.toFixed(2)}ms`
  );
  if (!report.ok && report.firstMismatch) {
    console.error(
      `  FIRST MISMATCH at ${report.firstMismatch.field}: expected=${JSON.stringify(report.firstMismatch.expected)} actual=${JSON.stringify(report.firstMismatch.actual)}`
    );
    failures += 1;
  }
}

const totalMs = (performance.now() - tStart).toFixed(2);
console.log(`---`);
console.log(
  `OFFLINE ARITHMETIC REPLAY SUMMARY: ${args.length - failures}/${args.length} PASS | network_calls=0 | api_keys=0 | elapsed=${totalMs}ms (recomputes embedded inputs offline; does not re-query live APIs or Solana RPC)`
);
process.exit(failures === 0 ? 0 : 1);
