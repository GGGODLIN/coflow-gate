"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, HelpCircle, Layers, Play, RefreshCw } from "lucide-react";
import { formatBpsAsPct, formatMicroUsd } from "@/core/bigint-math";
import type { BatchCertificate } from "@/core/types";
import { SOLANA_TOKEN_PRESETS } from "@/server/presets";
import { CertificateBar } from "./CertificateBar";

interface BatchGateViewProps {
  certificate: BatchCertificate;
  onLiveResult: (cert: BatchCertificate) => void;
}

export function BatchGateView({ certificate, onLiveResult }: BatchGateViewProps) {
  const { inputs, claimedResult: res } = certificate;
  const defaultOrder1 = res.refNotionalMicroUsdc.order1
    ? String(Math.round(Number(res.refNotionalMicroUsdc.order1) / 1e6))
    : "75000";
  const defaultOrder2 = res.refNotionalMicroUsdc.order2
    ? String(Math.round(Number(res.refNotionalMicroUsdc.order2) / 1e6))
    : defaultOrder1;

  const [selectedMint, setSelectedMint] = useState(inputs.token.mint);
  const [customMint, setCustomMint] = useState("");
  const [showCustomMint, setShowCustomMint] = useState(false);
  const [order1Usd, setOrder1Usd] = useState(defaultOrder1);
  const [order2Usd, setOrder2Usd] = useState(defaultOrder2);
  const [maxPenaltyPct, setMaxPenaltyPct] = useState(
    (inputs.policy.maxBatchPenaltyBps / 100).toFixed(2)
  );
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const separateSumNum = Number(res.outSeparateSumMicroUsdc) / 1e6;
  const combinedNum = Number(res.outCombinedMicroUsdc) / 1e6;
  const penaltyNum = Number(res.batchPenaltyMicroUsdc) / 1e6;
  const maxBar = Math.max(separateSumNum, combinedNum, 1);

  const handleRunLive = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    const activeMint = showCustomMint && customMint.trim() ? customMint.trim() : selectedMint;
    const preset = SOLANA_TOKEN_PRESETS.find((p) => p.mint === activeMint);
    try {
      const resp = await fetch("/api/coflow/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mint: activeMint,
          symbol: preset?.symbol,
          order1Usd: Number(order1Usd),
          order2Usd: Number(order2Usd),
          maxBatchPenaltyBps: Math.round(Number(maxPenaltyPct) * 100),
          maxRefDiscountBps: inputs.policy.maxRefDiscountBps,
        }),
      });
      const json = (await resp.json()) as BatchCertificate & { message?: string; error?: string };
      if (!resp.ok) {
        setErrorMsg(json.message ?? json.error ?? "Live quote temporarily unavailable.");
        return;
      }
      onLiveResult(json);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error");
    } finally {
      setLoading(false);
    }
  };

  const verdictStyles =
    res.verdict === "FAIL"
      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
      : res.verdict === "PASS"
        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
        : "border-amber-500/40 bg-amber-500/10 text-amber-200";

  return (
    <div className="space-y-5">
      {/* Verdict Header Banner */}
      <div className={`rounded-xl border p-5 ${verdictStyles}`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              {res.verdict === "FAIL" ? (
                <AlertTriangle className="h-5 w-5 text-rose-400" />
              ) : res.verdict === "PASS" ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-400" />
              ) : (
                <HelpCircle className="h-5 w-5 text-amber-400" />
              )}
              <span className="font-mono-num text-sm font-bold tracking-wide uppercase">
                {res.verdict} · {res.reasonCode.replaceAll("_", " ")}
              </span>
              <span className="rounded-full border border-current/30 px-2.5 py-0.5 text-[11px] font-medium">
                {certificate.attribution.mode === "HISTORICAL_REPLAY"
                  ? "HISTORICAL MAINNET SNAPSHOT"
                  : "LIVE MAINNET CHECK"}
              </span>
            </div>
            <h2 className="text-xl font-bold text-white">{certificate.title}</h2>
            <p className="text-sm text-slate-200/90">
              {res.verdict === "FAIL"
                ? `Combining Order 1 + Order 2 at the same Solana slot loses ${formatMicroUsd(res.batchPenaltyMicroUsdc)} (${res.batchPenaltyDisplayPct}) beyond the sum of separate quotes, exceeding the ${formatBpsAsPct(inputs.policy.maxBatchPenaltyBps)} ceiling.`
                : res.verdict === "PASS"
                  ? res.noExtraPenaltyObserved
                    ? "No extra batch collision penalty observed at this size on this slot."
                    : `Extra batch penalty of ${formatMicroUsd(res.batchPenaltyMicroUsdc)} (${res.batchPenaltyDisplayPct}) remains within the ${formatBpsAsPct(inputs.policy.maxBatchPenaltyBps)} threshold.`
                  : "Quotes could not be pinned to the same Solana contextSlot; verdict withheld as UNKNOWN."}
            </p>
          </div>

          <div className="text-right font-mono-num text-xs text-slate-300 space-y-1">
            <div>
              Solana contextSlot:{" "}
              <span className="font-semibold text-white">
                {res.contextSlot !== null ? res.contextSlot.toLocaleString("en-US") : "MISMATCH"}
              </span>
            </div>
            <div>
              Route Scope:{" "}
              <span className="font-semibold text-white">
                {res.routeAttribution === "SINGLE_SHARED_POOL"
                  ? "Single Shared Pool"
                  : "Aggregated Multi-Pool Route"}
              </span>
            </div>
            <div>
              Program: <span className="text-slate-200">{inputs.token.tokenProgram}</span> ·
              Decimals: <span className="text-slate-200">{inputs.token.decimals}</span>
            </div>
            <div className="text-[11px] text-slate-400">
              Captured: {new Date(certificate.capturedAt).toUTCString()}
            </div>
          </div>
        </div>

        {res.token2022FeeWarning && (
          <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/50 px-3 py-2 text-xs text-amber-200">
            {res.token2022FeeWarning}
          </div>
        )}
      </div>

      {/* Waterfall Comparison Visual + Key Numbers */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7 rounded-xl border border-slate-800 bg-[#0d121a] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="text-sm font-semibold text-slate-100">
              Separate Quotes Sum vs. Same-Slot Batched Execution
            </h3>
            <span className="font-mono-num text-xs text-slate-400">
              Exact USDC atomic math (10^6)
            </span>
          </div>

          <div className="mt-4 space-y-4">
            {/* Bar 1: Separate Quotes Sum */}
            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-slate-300">
                  Naive Separate Sum: out(Order 1) + out(Order 2)
                </span>
                <span className="font-mono-num font-semibold text-emerald-300">
                  {formatMicroUsd(res.outSeparateSumMicroUsdc)} USDC
                </span>
              </div>
              <div className="h-8 w-full overflow-hidden rounded-lg bg-slate-900">
                <div
                  className="flex h-full items-center bg-emerald-500/80 px-3 font-mono-num text-xs font-semibold text-slate-950"
                  style={{ width: `${Math.max(8, (separateSumNum / maxBar) * 100)}%` }}
                >
                  {formatMicroUsd(res.out1MicroUsdc)} + {formatMicroUsd(res.out2MicroUsdc)}
                </div>
              </div>
            </div>

            {/* Bar 2: Batched Output + Penalty Segment */}
            <div>
              <div className="mb-1 flex justify-between text-xs">
                <span className="text-slate-300">
                  Same-Slot Batched Output: out(Order 1 + Order 2)
                </span>
                <span className="font-mono-num font-semibold text-white">
                  {formatMicroUsd(res.outCombinedMicroUsdc)} USDC
                </span>
              </div>
              <div className="flex h-8 w-full overflow-hidden rounded-lg bg-slate-900">
                <div
                  className="flex h-full items-center bg-sky-500/80 px-3 font-mono-num text-xs font-semibold text-slate-950"
                  style={{ width: `${Math.max(8, (combinedNum / maxBar) * 100)}%` }}
                >
                  {formatMicroUsd(res.outCombinedMicroUsdc)}
                </div>
                {penaltyNum > 0 && (
                  <div
                    className="flex h-full items-center justify-center bg-rose-500/85 px-1.5 font-mono-num text-[11px] font-bold text-white overflow-hidden whitespace-nowrap"
                    style={{
                      width: `${Math.max(1.5, (penaltyNum / maxBar) * 100)}%`,
                    }}
                    title={`Aggregated-Route Batch Penalty: -${res.batchPenaltyDisplayPct}`}
                  >
                    {(penaltyNum / maxBar) * 100 >= 7 ? `-${res.batchPenaltyDisplayPct}` : ""}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Separated Metric Breakdown (Never conflated) */}
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-slate-800 bg-[#080b10] p-3">
              <div className="text-[11px] text-slate-400">Batch Penalty</div>
              <div
                className={`mt-1 font-mono-num text-base font-bold ${
                  penaltyNum > 0 && res.verdict === "FAIL" ? "text-rose-400" : "text-emerald-300"
                }`}
              >
                {formatMicroUsd(res.batchPenaltyMicroUsdc)}
              </div>
              <div className="font-mono-num text-[11px] text-slate-400">
                {res.batchPenaltyDisplayPct} of sep. sum
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#080b10] p-3">
              <div className="text-[11px] text-slate-400">Jupiter Impact (1x → 2x)</div>
              <div className="mt-1 font-mono-num text-base font-bold text-slate-100">
                {(Number(res.providerPriceImpactPct.order1) * 100).toFixed(2)}% →{" "}
                {(Number(res.providerPriceImpactPct.combined) * 100).toFixed(2)}%
              </div>
              <div className="text-[11px] text-slate-400">Provider-reported</div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#080b10] p-3">
              <div className="text-[11px] text-slate-400">CoinGecko Ref Discount</div>
              <div className="mt-1 font-mono-num text-base font-bold text-slate-100">
                {formatBpsAsPct(res.refDiscountBps.order1)} →{" "}
                {formatBpsAsPct(res.refDiscountBps.combined)}
              </div>
              <div className="text-[11px] text-slate-400">
                Floor: {formatBpsAsPct(inputs.policy.maxRefDiscountBps)}
              </div>
            </div>

            <div className="rounded-lg border border-slate-800 bg-[#080b10] p-3">
              <div className="text-[11px] text-slate-400">CoinGecko Ref Price</div>
              <div className="mt-1 font-mono-num text-base font-bold text-slate-100">
                {inputs.refPrice
                  ? formatMicroUsd(inputs.refPrice.priceMicroUsd, 4)
                  : "N/A"}
              </div>
              <div className="text-[11px] text-slate-400">
                {inputs.refPrice?.sourceTier ?? "no ref"}
              </div>
            </div>
          </div>

          {/* RoutePlan Hop Inspector */}
          <div className="mt-5 rounded-lg border border-slate-800/80 bg-[#080b10] p-3.5">
            <div className="flex items-center justify-between text-xs">
              <span className="inline-flex items-center gap-1.5 font-semibold text-slate-200">
                <Layers className="h-3.5 w-3.5 text-sky-400" />
                Combined Quote Route Plan ({inputs.quoteCombined.routePlan.length} hops ·{" "}
                {res.distinctAmmKeys.length} unique pools across bundle)
              </span>
              <span className="font-mono-num text-[11px] text-slate-400">
                {inputs.quoteCombined.host}
              </span>
            </div>
            <div className="mt-2.5 space-y-1.5">
              {inputs.quoteCombined.routePlan.slice(0, 6).map((hop, idx) => (
                <div
                  key={`${hop.ammKey}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-800/70 bg-slate-900/50 px-2.5 py-1.5 font-mono-num text-[11px]"
                >
                  <span className="font-semibold text-sky-300">{hop.label}</span>
                  <span className="text-slate-400">
                    pool {hop.ammKey.slice(0, 6)}…{hop.ammKey.slice(-4)}
                  </span>
                  <span className="text-slate-300">{hop.percent}% share</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Live Check Form */}
        <div className="lg:col-span-5 rounded-xl border border-slate-800 bg-[#0d121a] p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">
              Run Live Same-Slot Batch Check
            </h3>
            <span className="rounded bg-sky-500/15 px-2 py-0.5 text-[11px] font-medium text-sky-300">
              api.jup.ag v1 + CoinGecko
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Fires one atomic parallel quote bundle on Solana Mainnet and verifies exact{" "}
            <code className="text-slate-200">contextSlot</code> equality.
          </p>

          <form onSubmit={(e) => { void handleRunLive(e); }} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300">
                Token to Sell (into USDC)
              </label>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {SOLANA_TOKEN_PRESETS.map((p) => (
                  <button
                    key={p.mint}
                    type="button"
                    onClick={() => {
                      setShowCustomMint(false);
                      setSelectedMint(p.mint);
                      setOrder1Usd(String(p.defaultLegUsd));
                      setOrder2Usd(String(p.defaultLegUsd));
                    }}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                      !showCustomMint && selectedMint === p.mint
                        ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                        : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-500"
                    }`}
                  >
                    {p.symbol}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setShowCustomMint((v) => !v)}
                  className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                    showCustomMint
                      ? "border-sky-400 bg-sky-500/15 text-sky-200"
                      : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Custom Mint
                </button>
              </div>

              {showCustomMint && (
                <input
                  type="text"
                  value={customMint}
                  onChange={(e) => setCustomMint(e.target.value)}
                  placeholder="Paste Solana SPL mint address..."
                  className="mt-2 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 font-mono-num text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Order 1 Size (USD)
                </label>
                <input
                  type="number"
                  min={100}
                  max={5000000}
                  step={100}
                  value={order1Usd}
                  onChange={(e) => setOrder1Usd(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 font-mono-num text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Order 2 Size (USD)
                </label>
                <input
                  type="number"
                  min={100}
                  max={5000000}
                  step={100}
                  value={order2Usd}
                  onChange={(e) => setOrder2Usd(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 font-mono-num text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">
                Max Acceptable Extra Batch Penalty (%)
              </label>
              <input
                type="number"
                min={0.01}
                max={50}
                step={0.01}
                value={maxPenaltyPct}
                onChange={(e) => setMaxPenaltyPct(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 font-mono-num text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {errorMsg && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-60"
            >
              {loading ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Fetching Live Mainnet Bundle...
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  Run Live Same-Slot Check
                </>
              )}
            </button>
          </form>

          <div className="mt-4 rounded-lg border border-slate-800/80 bg-[#080b10] p-3 text-[11px] text-slate-400 space-y-1">
            <div>
              <strong className="text-slate-200">Why same-slot matters:</strong> If quotes land on
              different Solana slots, market drift contaminates the delta. CoFlow Gate rejects
              mismatched slots as <code className="text-amber-300">UNKNOWN</code> instead of
              guessing.
            </div>
            <div>
              <strong className="text-slate-200">Read-only safety:</strong> Zero wallets or private
              keys required; API keys stay strictly on the server.
            </div>
          </div>
        </div>
      </div>

      <CertificateBar certificate={certificate} />
    </div>
  );
}
