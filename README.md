# CoFlow Gate — Solana Treasury Batch Collision & Two-Leg Co-Liquidity Auditor

> Built from scratch for the **CoinGecko × Superteam Long Tail Hackathon** (*Trading & Financial Markets* track, Dec 2026).  
> **Market & Onchain Data provided by [CoinGecko](https://www.coingecko.com/en/api).**

Solana treasuries, trading desks, and execution agents routinely evaluate orders in isolation — missing two orthogonal execution risks that silently erode long-tail fills:

1. **Same-Slot Batch Collision (Spatial Convexity Gate):** Two treasury sell orders each pass an individual execution floor (`3.05% <= 3.50%`), yet submitting them together on the same Solana `contextSlot` flips the desk floor to `13.90%` FAIL (`BOTH_PENALTY_AND_FLOOR_FLIP`). On a real Solana Mainnet capture of `TRUMP -> USDC` (`slot 477,853,435`), two separate `$75K` sells quote `$145,432.40` combined (`$72,716.20 × 2`), while batching them at the exact same slot returns `$129,153.75` — an extra **`$16,278.66` (`11.19%`) Aggregated-Route Batch Penalty**.
2. **Two-Leg Co-Liquidity Mismatch (Temporal Participation Gate):** When rotating from Token A (`Sell A -> USDC`) into Token B (`Buy B <- USDC`) under a per-window volume participation cap (e.g., `5%` per 5-minute window), naive aggregate volume (`5% × min(ΣA, ΣB)`) overstates simultaneous paired capacity because long-tail pools trade in asynchronous bursts. On a real Solana Mainnet capture of `PENGU / USDC -> JUP / USDC` across `98.7` minutes (`18` complete 5-min windows), simultaneous paired capacity retains **`80.70%`** on standard UTC boundaries (`0s`) and **`77.45%`** after shifting all bucket boundaries by `+150s` (`+Δt/2`), confirming a persistent `~20%` co-liquidity haircut rather than a binning artifact.

Every screen opens immediately on **3 real Solana Mainnet Proof Certificates** (0 upstream API calls on load), supports **live Solana Mainnet checks**, and lets any judge deterministically recompute every gate verdict and metric **100% offline with zero API keys** in `<10 ms` via a single shared BigInt engine (`src/core/`, while embedded Solana RPC trade receipts are preserved as provenance snapshots and are not re-queried offline).

---

## Screenshots

### 1. Gate 1 — Same-Slot Batch Collision (`TRUMP -> USDC`, FAIL · `-11.19%` / `-$16,278.66`)
![CoFlow Gate TRUMP/USDC same-slot batch collision showing $16,278.66 extra penalty, routePlan hop attribution, and 0.30ms offline browser re-verification](docs/screens/01-batch-collision-trump.png)

### 2. Gate 2 — Two-Leg Co-Liquidity Alignment (`PENGU -> JUP`, FAIL · `80.70%` / `77.45%` across phase shift)
![CoFlow Gate PENGU/JUP 5-minute aligned timeline, 0s vs +150s phase-shift comparison, and verified Solana Mainnet RPC getTransaction receipts](docs/screens/02-coliquidity-pengu-jup.png)

### 3. Liquid Control (`cbBTC -> USDC`, PASS · `0.01%` / `$10.80`)
![CoFlow Gate cbBTC/USDC liquid control passing cleanly at 0.01% batch penalty](docs/screens/03-liquid-control-cbbtc.png)

---

## Quick Start & Offline Verification

```bash
git clone https://github.com/GGGODLIN/coflow-gate.git
cd coflow-gate
npm install
cp .env.example .env    # Optional: runs out-of-the-box with zero API keys

# 1. Run deterministic unit, boundary & tamper-detection tests (32 tests, <1s)
npm test

# 2. Offline zero-API-key verification of all 3 real Solana Mainnet Proof Certificates
npm run verify-cert -- data/recorded/*.json

# 3. Launch the interactive web app locally
npm run dev             # http://localhost:3042
```

### Offline Verifier Sample Output

```text
ARITHMETIC_REPLAY=PASS | cbbtc-usdc-liquid-control.json | type=BATCH_COLLISION | schema=1.0.0 | slot=PASS | coverage=N/A | 0.33ms
ARITHMETIC_REPLAY=PASS | pengu-jup-coliquidity.json | type=COLIQUIDITY_ALIGNMENT | schema=1.0.0 | slot=N/A | coverage=PASS | 0.57ms
ARITHMETIC_REPLAY=PASS | trump-usdc-batch-collision.json | type=BATCH_COLLISION | schema=1.0.0 | slot=PASS | coverage=N/A | 0.04ms
---
OFFLINE ARITHMETIC REPLAY SUMMARY: 3/3 PASS | network_calls=0 | api_keys=0 | elapsed=1.99ms (recomputes embedded inputs offline; does not re-query live APIs or Solana RPC)
```

---

## How CoinGecko API is used

All market reference prices, Solana pool discovery, and pool-level trade streams are fetched exclusively through server-side Next.js API routes (`src/server/coingecko.ts`) — **no API key is ever bundled into browser JavaScript or exposed in logs/errors**.

- **Unified 3-tier adapter** configured via `.env`:
  1. **CoinGecko Analyst / Pro API** (`COINGECKO_API_KEY` + `COINGECKO_API_TIER=pro` → `https://pro-api.coingecko.com/api/v3` & `/onchain`, `x-cg-pro-api-key`)
  2. **CoinGecko Demo API** (`COINGECKO_API_TIER=demo` → `https://api.coingecko.com/api/v3`, `x-cg-demo-api-key`)
  3. **Keyless GeckoTerminal Onchain API** (`https://api.geckoterminal.com/api/v2`, zero-key default so judges can run locally immediately)
- **Endpoints powering CoFlow Gate**:
  - `/simple/token_price/solana` & `/onchain/simple/networks/solana/token_price/{addresses}` — anchors the USD notional reference price and computes separate CoinGecko Reference Discount metrics (never conflated with Jupiter price impact or batch penalty).
  - `/onchain/networks/solana/tokens/{mint}/pools` — discovers the highest-liquidity direct-USDC Solana pools for Leg A and Leg B.
  - `/onchain/networks/solana/pools/{address}/trades` — retrieves raw trade streams with `id`, `tx_hash`, `block_number`, `block_timestamp`, `kind`, and `volume_in_usd`.
- **Integrity safeguards**:
  - Deduplicates trades by composite key `(sourceTier, network, poolAddress, tradeId)` rather than `tx_hash` alone (preserving multiple distinct swaps inside one routed transaction while dropping cross-page duplicates).
  - Never zero-fills truncated or uncovered intervals: explicitly computes verified overlap `[max(startA, startB), min(endA, endB)]` and clips incomplete edge windows across both `0s` and `+Δt/2` phases, returning `UNKNOWN` if overlap coverage is insufficient.
  - Non-passthrough server routes (`/api/coflow/batch`, `/api/coflow/coliquidity`) with per-IP + global token-bucket limits and response coalescing protect server API quotas from open-proxy abuse.

---

## How Solana is used

1. **Jupiter Swap v1 Atomic Same-Slot Quotes (`api.jup.ag/swap/v1/quote`)**:
   - Fires one parallel bundle (`q1`, `q2`, `q1+q2` — deduplicated to 2 calls when `q1 === q2`) and strictly enforces identical, non-null Solana `contextSlot`. Any slot skew or missing slot returns `UNKNOWN` (`SLOT_MISMATCH` / `MISSING_SLOT`) instead of comparing quotes across different blocks.
   - Records every `routePlan` hop (`ammKey`, `label`, `percent`, `inAmount`, `outAmount`) and explicitly distinguishes `SINGLE_SHARED_POOL` from `AGGREGATED_MULTI_POOL_ROUTE`.
2. **Solana Mainnet RPC Mint & Token-2022 Inspection (`getAccountInfo`, `jsonParsed`)**:
   - Reads live on-chain mint accounts (`src/server/solana-rpc.ts`) to resolve exact `decimals`, token program (`spl-token` vs `token-2022`), and active `transferFeeConfig` extensions, flagging transfer-fee mints transparently where splitting orders changes per-transfer fee rounding.
3. **Click-to-Verify On-Chain Trade Audit (`getTransaction`, `jsonParsed`)**:
   - Every trade bucket in the Co-Liquidity timeline links directly to `/api/coflow/tx`, executing live Solana Mainnet RPC `getTransaction` (`maxSupportedTransactionVersion: 1`) to confirm exact `slot`, `meta.err === null`, and `preTokenBalances`/`postTokenBalances` SPL deltas with Solscan links.
4. **Zero-Float Exact Integer Arithmetic (`BigInt`)**:
   - All atomic token amounts and micro-USDC (`10^6`) values are serialized as canonical decimal strings (`schemaVersion: "1.0.0"`) and processed via `BigInt` round-half-even math shared verbatim between the Next.js server, browser re-verifier, and `npm run verify-cert` CLI.

---

## Project Structure

```text
src/
  core/                    # Pure deterministic TypeScript engine (shared by Web, API, CLI)
    types.ts               # Versioned schema (1.0.0) & canonical decimal string contracts
    bigint-math.ts         # Exact BigInt micro-USD, bps, round-half-even & formatting
    batch-gate.ts          # Same-slot batch collision & route attribution engine
    coliquidity-gate.ts    # Aligned window co-liquidity & +dt/2 phase-shift engine
    verifier.ts            # Offline certificate re-computation & mismatch pinpointing
  server/
    coingecko.ts           # 3-tier CoinGecko/GeckoTerminal server-only adapter
    jupiter.ts             # Atomic parallel Jupiter v1 quote bundler
    solana-rpc.ts          # Mainnet RPC getAccountInfo (Token-2022) & getTransaction audit
    rate-limit.ts          # Token-bucket rate limiter, coalesced TTL cache & secret redaction
    presets.ts             # Curated Solana mint presets & Base58 address/signature guards
  app/
    page.tsx               # Zero-API-call SSR landing page loading real recorded certificates
    api/coflow/            # Fixed non-passthrough Gate API routes (/batch, /coliquidity, /tx, /recorded)
  components/              # Trading-desk UI, SVG charts, RoutePlan inspector & CertificateBar
data/recorded/             # 3 real Solana Mainnet proof certificates (verified offline in <10ms)
scripts/
  verify-cert.ts           # Zero-API-key offline CLI verifier
  capture-fixtures.ts      # Live Mainnet capture script using the exact runtime adapters
tests/                     # 32 deterministic Vitest unit, boundary, route-guard & tamper-detection tests
```

---

## Attribution & Disclaimer

- Market prices, pool metadata, and on-chain trade data are provided by **[CoinGecko](https://www.coingecko.com/en/api)**.
- All recorded cases are clearly labeled as historical Mainnet snapshots for deterministic audit verification; CoFlow Gate is a read-only risk auditing tool and does not execute trades or provide financial advice.
- License: [MIT](LICENSE).
