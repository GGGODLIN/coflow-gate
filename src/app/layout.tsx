import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "CoFlow Gate — Solana Treasury Batch Collision & Co-Liquidity Auditor",
  description:
    "Deterministic same-slot batch collision gate and two-leg co-liquidity alignment auditor for Solana long-tail markets, powered by CoinGecko API, Jupiter v1, and Solana Mainnet RPC.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="min-h-screen bg-[#080b10] text-slate-100 antialiased selection:bg-emerald-500/30">
        {children}
      </body>
    </html>
  );
}
