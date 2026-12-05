"use client";

import { useState } from "react";
import { Activity, AlertTriangle, CheckCircle2, ExternalLink, Shield } from "lucide-react";
import { formatBpsAsPct, formatMicroUsd } from "@/core/bigint-math";
import type {
  BatchCertificate,
  CoFlowCertificate,
  CoLiquidityCertificate,
} from "@/core/types";
import { BatchGateView } from "./BatchGateView";
import { CoLiquidityGateView } from "./CoLiquidityGateView";

interface CoFlowWorkbenchProps {
  recordedCertificates: CoFlowCertificate[];
}

export function CoFlowWorkbench({ recordedCertificates }: CoFlowWorkbenchProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [liveOverride, setLiveOverride] = useState<CoFlowCertificate | null>(null);

  const activeCert = liveOverride ?? recordedCertificates[selectedIndex];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/90 pb-5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
            <Shield className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold tracking-tight text-white">CoFlow Gate</h1>
              <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono-num text-[11px] text-slate-300">
                Solana Treasury Execution Auditor
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Catches same-slot batch collisions &amp; two-leg co-liquidity gaps before orders hit Solana DEXs.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {liveOverride && (
            <button
              type="button"
              onClick={() => setLiveOverride(null)}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
            >
              Back to Recorded Cases
            </button>
          )}
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-900/50"
          >
            <Activity className="h-3.5 w-3.5" />
            Data provided by CoinGecko
            <ExternalLink className="h-3 w-3 opacity-70" />
          </a>
        </div>
      </header>

      {/* 15-Second Judge Walkthrough: 3 Real Mainnet Case Cards (0 API calls on landing) */}
      <section className="mt-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Recorded Solana Mainnet Proof Cases (Zero API Calls · Offline Verifiable)
          </div>
          <div className="text-xs text-slate-500">
            Click any case to inspect exact numbers, or run a live Mainnet query inside the panel
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {recordedCertificates.map((cert, idx) => {
            const isSelected = !liveOverride && selectedIndex === idx;
            const isBatch = cert.certificateType === "BATCH_COLLISION";
            const verdict = cert.claimedResult.verdict;
            const headline = isBatch
              ? `${cert.claimedResult.batchPenaltyDisplayPct} extra loss (${formatMicroUsd(cert.claimedResult.batchPenaltyMicroUsdc)})`
              : `${formatBpsAsPct(cert.claimedResult.phase0?.coLiquidityRatioBps ?? null)} / ${formatBpsAsPct(cert.claimedResult.phaseHalf?.coLiquidityRatioBps ?? null)} retained`;
            const sub = isBatch
              ? `Same-Token Batch · slot ${cert.claimedResult.contextSlot?.toLocaleString("en-US")}`
              : `Two-Leg Rotation · ${cert.claimedResult.phase0?.completeWindowCount ?? 0}×5m aligned`;

            return (
              <button
                key={cert.caseId}
                type="button"
                onClick={() => {
                  setLiveOverride(null);
                  setSelectedIndex(idx);
                }}
                className={`rounded-xl border p-4 text-left transition ${
                  isSelected
                    ? "border-emerald-400/70 bg-[#101826] shadow-lg shadow-emerald-950/30"
                    : "border-slate-800 bg-[#0d121a] hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono-num text-[11px] font-semibold uppercase text-slate-400">
                    {isBatch ? "Gate 1 · Batch Collision" : "Gate 2 · Co-Liquidity"}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono-num text-[11px] font-bold ${
                      verdict === "FAIL"
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-emerald-500/20 text-emerald-300"
                    }`}
                  >
                    {verdict === "FAIL" ? (
                      <AlertTriangle className="h-3 w-3" />
                    ) : (
                      <CheckCircle2 className="h-3 w-3" />
                    )}
                    {verdict}
                  </span>
                </div>
                <div className="mt-2 text-sm font-bold text-white">{cert.title}</div>
                <div className="mt-1 font-mono-num text-xs font-semibold text-sky-300">
                  {headline}
                </div>
                <div className="mt-1 text-[11px] text-slate-400">{sub}</div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Active Gate Workspace */}
      <main className="mt-6">
        {activeCert ? (
          activeCert.certificateType === "BATCH_COLLISION" ? (
            <BatchGateView
              key={activeCert.caseId}
              certificate={activeCert as BatchCertificate}
              onLiveResult={(c) => setLiveOverride(c)}
            />
          ) : (
            <CoLiquidityGateView
              key={activeCert.caseId}
              certificate={activeCert as CoLiquidityCertificate}
              onLiveResult={(c) => setLiveOverride(c)}
            />
          )
        ) : (
          <div className="rounded-xl border border-slate-800 bg-[#0d121a] p-8 text-center text-sm text-slate-400">
            No recorded certificates found in <code>data/recorded/</code>. Run{" "}
            <code>npm run capture-fixtures</code>.
          </div>
        )}
      </main>

      {/* Footer Attribution */}
      <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-5 text-xs text-slate-500">
        <div>
          CoFlow Gate · Built for the CoinGecko × Superteam Long Tail Hackathon (Trading &amp; Financial Markets)
        </div>
        <div className="flex items-center gap-4">
          <a
            href="https://www.coingecko.com/en/api"
            target="_blank"
            rel="noreferrer"
            className="text-emerald-400/90 hover:underline"
          >
            Market &amp; Onchain Data provided by CoinGecko
          </a>
          <span>Quotes: Jupiter v1 (api.jup.ag)</span>
          <span>Chain: Solana Mainnet RPC</span>
        </div>
      </footer>
    </div>
  );
}
