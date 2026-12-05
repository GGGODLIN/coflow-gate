"use client";

import { useState } from "react";
import { CheckCircle2, Copy, Download, ShieldCheck, Terminal, XCircle } from "lucide-react";
import type { CoFlowCertificate, VerificationReport } from "@/core/types";
import { verifyCertificate } from "@/core/verifier";

interface CertificateBarProps {
  certificate: CoFlowCertificate;
}

export function CertificateBar({ certificate }: CertificateBarProps) {
  const [report, setReport] = useState<VerificationReport | null>(null);
  const [copied, setCopied] = useState(false);

  const safeCaseId = certificate.caseId.replace(/[^a-zA-Z0-9._-]/g, "_");
  const filename = `${safeCaseId}.json`;
  const isRecorded = certificate.attribution.mode === "HISTORICAL_REPLAY";
  const cliCommand = isRecorded
    ? `npm run verify-cert -- data/recorded/${filename}`
    : `npm run verify-cert -- ~/Downloads/${filename}`;

  const handleVerifyInBrowser = () => {
    setReport(verifyCertificate(certificate));
  };

  const handleDownload = () => {
    const blob = new Blob([JSON.stringify(certificate, null, 2) + "\n"], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors in headless environments
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0d121a] p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-emerald-400" />
          <div>
            <div className="text-sm font-semibold text-slate-100">
              Offline Proof Certificate ({certificate.schemaVersion})
            </div>
            <div className="text-xs text-slate-400">
              Deterministic gate metrics recompute from embedded raw inputs via shared BigInt core — 0 API keys, 0 network calls (embedded RPC receipts are provenance snapshots).
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleVerifyInBrowser}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20"
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Re-Verify Now
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
          >
            <Download className="h-3.5 w-3.5" />
            Download JSON
          </button>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#080b10] px-3 py-2 text-xs">
        <div className="flex items-center gap-2 font-mono-num text-slate-300 overflow-x-auto">
          <Terminal className="h-3.5 w-3.5 shrink-0 text-slate-500" />
          <code>{cliCommand}</code>
        </div>
        <button
          type="button"
          onClick={() => { void handleCopyCli(); }}
          className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
        >
          <Copy className="h-3 w-3" />
          {copied ? "Copied" : "Copy CLI"}
        </button>
      </div>

      {report && (
        <div
          className={`mt-3 rounded-lg border px-3.5 py-2.5 text-xs ${
            report.ok
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-rose-500/40 bg-rose-500/10 text-rose-200"
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-mono-num">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              {report.ok ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : (
                <XCircle className="h-4 w-4 text-rose-400" />
              )}
              {report.ok ? "ARITHMETIC REPLAY PASS" : "VERIFICATION FAILED"} · arithmetic={report.arithmeticReplay} · slot={report.slotIntegrity} · coverage={report.coverageAudit}
            </span>
            <span className="text-slate-300">{report.elapsedMs.toFixed(2)} ms offline</span>
          </div>
          {report.notes.map((n, idx) => (
            <div key={idx} className="mt-1 text-[11px] opacity-90">
              {n}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
