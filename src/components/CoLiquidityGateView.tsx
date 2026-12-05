"use client";

import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  Play,
  RefreshCw,
  SearchCheck,
} from "lucide-react";
import { formatBpsAsPct, formatMicroUsd } from "@/core/bigint-math";
import type { CoLiquidityCertificate, RpcTradeReceipt } from "@/core/types";
import { SOLANA_TOKEN_PRESETS } from "@/server/presets";
import { CertificateBar } from "./CertificateBar";

interface CoLiquidityGateViewProps {
  certificate: CoLiquidityCertificate;
  onLiveResult: (cert: CoLiquidityCertificate) => void;
}

export function CoLiquidityGateView({
  certificate,
  onLiveResult,
}: CoLiquidityGateViewProps) {
  const { inputs, claimedResult: res } = certificate;
  const [activePhase, setActivePhase] = useState<"0" | "half">("0");
  const [mintA, setMintA] = useState(inputs.legA.mint);
  const [mintB, setMintB] = useState(inputs.legB.mint);
  const [windowSec, setWindowSec] = useState(String(inputs.policy.windowSec));
  const [participationPct, setParticipationPct] = useState(
    String(inputs.policy.participationBps / 100)
  );
  const [directionMode, setDirectionMode] = useState<"all" | "directional">(
    inputs.policy.directionMode
  );
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [rpcReceipts, setRpcReceipts] = useState<Record<string, RpcTradeReceipt>>(() => {
    const map: Record<string, RpcTradeReceipt> = {};
    for (const r of certificate.sampleRpcReceipts ?? []) {
      if (r.verifiedMint) {
        map[`${r.txHash}:${r.verifiedMint}`] = r;
      }
    }
    return map;
  });
  const [verifyingKeys, setVerifyingKeys] = useState<Record<string, boolean>>({});
  const [verifyErrors, setVerifyErrors] = useState<Record<string, string>>({});

  const phaseData = activePhase === "0" ? res.phase0 : res.phaseHalf;
  const buckets = phaseData?.buckets ?? [];
  const maxBucketVol = Math.max(
    1,
    ...buckets.map((b) => Math.max(Number(b.volAMicroUsd), Number(b.volBMicroUsd)) / 1e6)
  );

  const handleRunLive = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const resp = await fetch("/api/coflow/coliquidity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mintA,
          mintB,
          windowSec: Number(windowSec),
          participationBps: Math.round(Number(participationPct) * 100),
          directionMode,
          haircutAlertBps: inputs.policy.haircutAlertBps,
        }),
      });
      const json = (await resp.json()) as CoLiquidityCertificate & { message?: string; error?: string };
      if (!resp.ok) {
        setErrorMsg(json.message ?? json.error ?? "Live scan temporarily unavailable.");
        return;
      }
      onLiveResult(json);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Network error");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyTx = async (txHash: string, expectedMint: string) => {
    const key = `${txHash}:${expectedMint}`;
    const existing = rpcReceipts[key];
    if (existing && existing.status === "VERIFIED_ONCHAIN") return;
    if (verifyingKeys[key]) return;
    setVerifyingKeys((prev) => ({ ...prev, [key]: true }));
    setVerifyErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const resp = await fetch(
        `/api/coflow/tx?tx=${encodeURIComponent(txHash)}&mint=${encodeURIComponent(expectedMint)}`
      );
      let payload: unknown = null;
      try {
        payload = await resp.json();
      } catch {
        payload = null;
      }
      if (resp.ok && payload && typeof payload === "object") {
        setRpcReceipts((prev) => ({ ...prev, [key]: payload as RpcTradeReceipt }));
      } else {
        const msg =
          resp.status === 429
            ? "Rate-limited (429); retry"
            : `HTTP ${resp.status}; retry`;
        setVerifyErrors((prev) => ({ ...prev, [key]: msg }));
      }
    } catch {
      setVerifyErrors((prev) => ({ ...prev, [key]: "Network error; retry" }));
    } finally {
      setVerifyingKeys((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const verdictStyles =
    res.verdict === "FAIL"
      ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
      : res.verdict === "PASS"
        ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
        : "border-amber-500/40 bg-amber-500/10 text-amber-200";

  const formatUtcTime = (sec: number) =>
    new Date(sec * 1000).toISOString().slice(11, 16);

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
              {res.phase0 && res.phaseHalf
                ? `Under a ${inputs.policy.participationBps / 100}% per-${inputs.policy.windowSec / 60}m cap, simultaneous paired capacity retains ${formatBpsAsPct(res.phase0.coLiquidityRatioBps)} (0s aligned) and ${formatBpsAsPct(res.phaseHalf.coLiquidityRatioBps)} (+${inputs.policy.windowSec / 2}s shifted) of naive marginal volume.`
                : "Verified common overlap between the two pools is too short for the requested window count; marked UNKNOWN without zero-filling."}
            </p>
          </div>

          <div className="text-right font-mono-num text-xs text-slate-300 space-y-1">
            <div>
              Verified Overlap:{" "}
              <span className="font-semibold text-white">
                {(res.overlapDurationSec / 60).toFixed(1)} min
              </span>
            </div>
            <div>
              Complete Windows:{" "}
              <span className="font-semibold text-white">
                {res.phase0?.completeWindowCount ?? 0} (0s) /{" "}
                {res.phaseHalf?.completeWindowCount ?? 0} (+{inputs.policy.windowSec / 2}s)
              </span>
            </div>
            <div>
              Dedup Key: <span className="text-slate-200">(source, net, pool, id)</span> ·
              Removed: {res.dedupRemovedA + res.dedupRemovedB}
            </div>
            <div className="text-[11px] text-slate-400">
              Captured: {new Date(certificate.capturedAt).toUTCString()}
            </div>
          </div>
        </div>
      </div>

      {/* Side-by-Side Phase Sensitivity Cards */}
      {res.phase0 && res.phaseHalf && (
        <div className="grid gap-4 md:grid-cols-2">
          {[
            { key: "0" as const, label: "Phase 0 · Standard UTC Boundaries (0s)", data: res.phase0 },
            {
              key: "half" as const,
              label: `Phase +${inputs.policy.windowSec / 2}s · Half-Window Shift Check`,
              data: res.phaseHalf,
            },
          ].map(({ key, label, data }) => (
            <button
              key={key}
              type="button"
              onClick={() => setActivePhase(key)}
              className={`rounded-xl border p-4 text-left transition ${
                activePhase === key
                  ? "border-sky-400/70 bg-[#101826]"
                  : "border-slate-800 bg-[#0d121a] hover:border-slate-700"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-sky-300">{label}</span>
                <span className="font-mono-num text-[11px] text-slate-400">
                  {data.completeWindowCount} complete windows
                </span>
              </div>
              <div className="mt-3 grid grid-cols-3 gap-2 font-mono-num">
                <div>
                  <div className="text-[11px] text-slate-400">Naive Marginal Cap</div>
                  <div className="text-sm font-bold text-slate-200">
                    {formatMicroUsd(data.marginalCapMicroUsd)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Simultaneous Cap</div>
                  <div className="text-sm font-bold text-emerald-300">
                    {formatMicroUsd(data.pairedCapMicroUsd)}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Retained / Haircut</div>
                  <div className="text-sm font-bold text-rose-300">
                    {formatBpsAsPct(data.coLiquidityRatioBps)} (-
                    {formatBpsAsPct(data.haircutBps)})
                  </div>
                </div>
              </div>
            </button>
          ))}
        </div>
      )}

      {/* Timeline Visualization + Live Control */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="lg:col-span-8 rounded-xl border border-slate-800 bg-[#0d121a] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Aligned {inputs.policy.windowSec / 60}-Minute Co-Liquidity Timeline (
                {inputs.legA.symbol} vs. {inputs.legB.symbol})
              </h3>
              <p className="text-xs text-slate-400">
                Emerald floor = simultaneous overlap <code className="text-slate-300">min(Vol A, Vol B)</code>. Click any trade button below to audit on Solana Mainnet RPC.
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px]">
              <span className="inline-flex items-center gap-1 text-sky-300">
                <span className="h-2.5 w-2.5 rounded-sm bg-sky-500/70" /> {inputs.legA.symbol}
              </span>
              <span className="inline-flex items-center gap-1 text-violet-300">
                <span className="h-2.5 w-2.5 rounded-sm bg-violet-500/70" /> {inputs.legB.symbol}
              </span>
              <span className="inline-flex items-center gap-1 text-emerald-300">
                <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" /> Paired Floor
              </span>
            </div>
          </div>

          {/* Crisp SVG Dual-Bar Chart */}
          {buckets.length > 0 ? (
            <div className="mt-4 overflow-x-auto">
              <svg
                viewBox={`0 0 ${Math.max(560, buckets.length * 34 + 40)} 185`}
                className="w-full min-w-[520px]"
                role="img"
                aria-label="Aligned window co-liquidity timeline"
              >
                {buckets.map((b, idx) => {
                  const x = 20 + idx * 34;
                  const hA = Math.max(2, (Number(b.volAMicroUsd) / 1e6 / maxBucketVol) * 130);
                  const hB = Math.max(2, (Number(b.volBMicroUsd) / 1e6 / maxBucketVol) * 130);
                  const hPair = Math.max(
                    0,
                    (Number(b.pairedVolMicroUsd) / 1e6 / maxBucketVol) * 130
                  );
                  return (
                    <g key={b.bucketStartSec}>
                      <rect
                        x={x}
                        y={145 - hA}
                        width={11}
                        height={hA}
                        rx={2}
                        fill="rgba(56, 189, 248, 0.72)"
                      />
                      <rect
                        x={x + 12}
                        y={145 - hB}
                        width={11}
                        height={hB}
                        rx={2}
                        fill="rgba(167, 139, 250, 0.72)"
                      />
                      {hPair > 0 && (
                        <line
                          x1={x - 1}
                          x2={x + 24}
                          y1={145 - hPair}
                          y2={145 - hPair}
                          stroke="#34d399"
                          strokeWidth={2.5}
                        />
                      )}
                      {idx % 3 === 0 && (
                        <text
                          x={x + 11}
                          y={166}
                          textAnchor="middle"
                          fontSize="9"
                          fill="#94a3b8"
                          fontFamily="monospace"
                        >
                          {formatUtcTime(b.bucketStartSec)}
                        </text>
                      )}
                    </g>
                  );
                })}
                <line x1={16} x2={buckets.length * 34 + 24} y1={146} y2={146} stroke="#334155" />
              </svg>
            </div>
          ) : (
            <div className="mt-4 rounded-lg border border-slate-800 bg-[#080b10] p-6 text-center text-xs text-slate-400">
              No complete overlap windows available for this selection.
            </div>
          )}

          {/* On-Chain Solana RPC Trade Verification Table */}
          <div className="mt-5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                <SearchCheck className="h-4 w-4 text-emerald-400" />
                Click-to-Verify On-Chain Solana Mainnet RPC Receipts (
                <code className="text-sky-300">getTransaction</code>)
              </span>
              <span className="text-[11px] text-slate-400">
                All {buckets.length} complete windows
              </span>
            </div>

            <div className="max-h-60 overflow-y-auto rounded-lg border border-slate-800 bg-[#080b10]">
              <table className="w-full text-left font-mono-num text-[11px]">
                <thead className="sticky top-0 bg-slate-900 text-slate-400">
                  <tr>
                    <th className="px-2.5 py-2">UTC Window</th>
                    <th className="px-2.5 py-2">{inputs.legA.symbol}</th>
                    <th className="px-2.5 py-2">{inputs.legB.symbol}</th>
                    <th className="px-2.5 py-2">Paired Floor</th>
                    <th className="px-2.5 py-2">Solana RPC Audit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {buckets.map((b) => {
                    const tx = b.sampleTxA ?? b.sampleTxB;
                    const mintForTx = b.sampleTxA ? inputs.legA.mint : inputs.legB.mint;
                    const key = tx ? `${tx}:${mintForTx}` : "";
                    const rec = key ? rpcReceipts[key] : undefined;
                    return (
                      <tr key={b.bucketStartSec} className="hover:bg-slate-900/50">
                        <td className="px-2.5 py-1.5 text-slate-300">
                          {formatUtcTime(b.bucketStartSec)}–{formatUtcTime(b.bucketEndSec)}
                        </td>
                        <td className="px-2.5 py-1.5 text-sky-300">
                          {formatMicroUsd(b.volAMicroUsd, 0)}
                        </td>
                        <td className="px-2.5 py-1.5 text-violet-300">
                          {formatMicroUsd(b.volBMicroUsd, 0)}
                        </td>
                        <td className="px-2.5 py-1.5 text-emerald-300">
                          {formatMicroUsd(b.pairedVolMicroUsd, 0)}
                        </td>
                        <td className="px-2.5 py-1.5">
                          {rec && rec.status === "VERIFIED_ONCHAIN" ? (
                            <span className="inline-flex items-center gap-1.5 text-emerald-300">
                              <CheckCircle2 className="h-3 w-3 shrink-0" />
                              slot {rec.slot?.toLocaleString("en-US")} (VERIFIED)
                              <a
                                href={`https://solscan.io/tx/${rec.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-sky-400 hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </span>
                          ) : rec &&
                            rec.status !== "RPC_ERROR" &&
                            rec.status !== "NOT_FOUND" &&
                            rec.status !== "BALANCE_DATA_UNAVAILABLE" ? (
                            <span className="inline-flex items-center gap-1.5 text-amber-300">
                              <AlertTriangle className="h-3 w-3 shrink-0" />
                              {rec.slot ? `slot ${rec.slot.toLocaleString("en-US")} ` : ""}({rec.status})
                              <a
                                href={`https://solscan.io/tx/${rec.txHash}`}
                                target="_blank"
                                rel="noreferrer"
                                className="text-sky-400 hover:underline"
                              >
                                <ExternalLink className="h-3 w-3" />
                              </a>
                            </span>
                          ) : tx ? (
                            <span className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => { void handleVerifyTx(tx, mintForTx); }}
                                disabled={Boolean(verifyingKeys[key])}
                                className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] text-slate-200 hover:border-emerald-500 hover:text-emerald-300 disabled:opacity-60"
                              >
                                {verifyingKeys[key]
                                  ? "Checking RPC..."
                                  : rec?.status === "RPC_ERROR" ||
                                      rec?.status === "NOT_FOUND" ||
                                      rec?.status === "BALANCE_DATA_UNAVAILABLE" ||
                                      verifyErrors[key]
                                    ? `Retry ${tx.slice(0, 6)}…`
                                    : `Verify ${tx.slice(0, 6)}…`}
                              </button>
                              {verifyErrors[key] && (
                                <span className="text-[10px] text-amber-300">{verifyErrors[key]}</span>
                              )}
                              {!verifyErrors[key] && rec?.status === "NOT_FOUND" && (
                                <span className="text-[10px] text-amber-300">Not found</span>
                              )}
                              {!verifyErrors[key] && rec?.status === "BALANCE_DATA_UNAVAILABLE" && (
                                <span className="text-[10px] text-amber-300">Balances unavailable</span>
                              )}
                            </span>
                          ) : (
                            <span className="text-slate-500">no trades</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Live Scan Control */}
        <div className="lg:col-span-4 rounded-xl border border-slate-800 bg-[#0d121a] p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-100">
              Run Live Co-Liquidity Check
            </h3>
            <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              CoinGecko Onchain
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Pulls direct USDC pools on Solana, aligns complete overlap windows, and checks both 0s
            and half-window phase shifts.
          </p>

          <form onSubmit={(e) => { void handleRunLive(e); }} className="mt-4 space-y-3.5">
            <div>
              <label className="block text-xs font-medium text-slate-300">Leg A (Sell into USDC)</label>
              <select
                value={mintA}
                onChange={(e) => setMintA(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {SOLANA_TOKEN_PRESETS.map((p) => (
                  <option key={p.mint} value={p.mint}>
                    {p.symbol} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">Leg B (Buy from USDC)</label>
              <select
                value={mintB}
                onChange={(e) => setMintB(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
              >
                {SOLANA_TOKEN_PRESETS.map((p) => (
                  <option key={p.mint} value={p.mint}>
                    {p.symbol} — {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-300">Window Size</label>
                <select
                  value={windowSec}
                  onChange={(e) => setWindowSec(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                >
                  <option value="60">1 minute</option>
                  <option value="300">5 minutes</option>
                  <option value="900">15 minutes</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Max Share / Window (%)
                </label>
                <input
                  type="number"
                  min={1}
                  max={50}
                  step={1}
                  value={participationPct}
                  onChange={(e) => setParticipationPct(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-[#080b10] px-3 py-2 font-mono-num text-xs text-slate-100 focus:border-emerald-500 focus:outline-none"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">Volume Side Filter</label>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {(["all", "directional"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDirectionMode(m)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                      directionMode === m
                        ? "border-emerald-400 bg-emerald-500/15 text-emerald-200"
                        : "border-slate-700 bg-slate-900 text-slate-400"
                    }`}
                  >
                    {m === "all" ? "All Pool Volume" : "Sell A / Buy B Only"}
                  </button>
                ))}
              </div>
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
                  Scanning Solana Pools...
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  Run Live Co-Liquidity Check
                </>
              )}
            </button>
          </form>

          <div className="mt-4 rounded-lg border border-slate-800/80 bg-[#080b10] p-3 text-[11px] text-slate-400 space-y-1">
            <div>
              <strong className="text-slate-200">Pool A:</strong> {inputs.legA.poolName} (
              {inputs.legA.dex}) · {inputs.legA.dedupedTrades} deduped trades
            </div>
            <div>
              <strong className="text-slate-200">Pool B:</strong> {inputs.legB.poolName} (
              {inputs.legB.dex}) · {inputs.legB.dedupedTrades} deduped trades
            </div>
            <div>
              <strong className="text-slate-200">No fake zeros:</strong> Edge windows outside
              verified overlap are clipped rather than zero-filled.
            </div>
          </div>
        </div>
      </div>

      <CertificateBar certificate={certificate} />
    </div>
  );
}
