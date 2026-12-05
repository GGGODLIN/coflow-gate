import type { DecimalString } from "./types";

const CANONICAL_INT_RE = /^-?(?:0|[1-9][0-9]*)$/;
const DECIMAL_RE = /^(-?)([0-9]+)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/;

export function isCanonicalIntString(value: unknown): value is DecimalString {
  return typeof value === "string" && CANONICAL_INT_RE.test(value);
}

export function parseAtomic(value: DecimalString, label = "amount"): bigint {
  if (!isCanonicalIntString(value)) {
    throw new Error(`Invalid canonical integer string for ${label}: ${String(value)}`);
  }
  return BigInt(value);
}

/**
 * Parses a decimal string (including scientific notation like "1.23e-4") into an
 * exact integer scaled by 10^scale using round-half-even. Never passes through IEEE-754 Number.
 */
export function parseDecimalScaled(raw: string | number, scale: number): bigint {
  const str = typeof raw === "number" ? raw.toFixed(Math.min(scale + 4, 18)) : raw.trim();
  const match = DECIMAL_RE.exec(str);
  if (!match) {
    throw new Error(`Invalid decimal value: ${str}`);
  }
  const sign = match[1] === "-" ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] ?? "";
  const exp = match[4] ? Number.parseInt(match[4], 10) : 0;

  const digits = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, "") || "0";
  const netShift = scale + exp - fracPart.length;

  let mag: bigint;
  if (netShift >= 0) {
    mag = BigInt(digits) * 10n ** BigInt(netShift);
  } else {
    const divisor = 10n ** BigInt(-netShift);
    mag = divRoundHalfEven(BigInt(digits), divisor);
  }
  return mag === 0n ? 0n : sign * mag;
}

export function parseDecimalToMicro(raw: string | number): bigint {
  return parseDecimalScaled(raw, 6);
}

/**
 * Exact round-half-even division for BigInt (supports signed numerator, positive denominator).
 */
export function divRoundHalfEven(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) {
    throw new Error("Denominator must be positive");
  }
  const neg = numerator < 0n;
  const absNum = neg ? -numerator : numerator;
  const q = absNum / denominator;
  const r = absNum % denominator;
  const twiceR = r * 2n;

  let rounded = q;
  if (twiceR > denominator) {
    rounded = q + 1n;
  } else if (twiceR === denominator && q % 2n === 1n) {
    rounded = q + 1n;
  }
  return neg && rounded !== 0n ? -rounded : rounded;
}

/**
 * Computes (part / whole) in basis points (10000 = 100.00%) using exact BigInt round-half-even.
 */
export function ratioBps(part: bigint, whole: bigint): number | null {
  if (whole === 0n) return null;
  const bps = divRoundHalfEven(part * 10_000n, whole);
  return Number(bps);
}

/**
 * Computes integer floor of (amount * bps) / 10000 for conservative capacity caps.
 */
export function applyBpsFloor(amount: bigint, bps: number): bigint {
  return (amount * BigInt(bps)) / 10_000n;
}

export function formatMicroUsd(micro: bigint | DecimalString, decimals = 2): string {
  const val = typeof micro === "bigint" ? micro : parseAtomic(micro, "microUsd");
  const neg = val < 0n;
  const abs = neg ? -val : val;
  const scaleDiv = 10n ** BigInt(6 - decimals);
  const scaled = decimals <= 6 ? divRoundHalfEven(abs, scaleDiv) : abs * 10n ** BigInt(decimals - 6);
  const unit = 10n ** BigInt(decimals);
  const whole = scaled / unit;
  const frac = (scaled % unit).toString().padStart(decimals, "0");
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const prefix = neg && scaled !== 0n ? "-$" : "$";
  return decimals > 0 ? `${prefix}${wholeFormatted}.${frac}` : `${prefix}${wholeFormatted}`;
}

export function formatBpsAsPct(bps: number | null): string {
  if (bps === null) return "N/A";
  const sign = bps < 0 ? "-" : "";
  const abs = Math.abs(bps);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${frac}%`;
}

/**
 * Formats exact penalty percentage from (penaltyAtomic / denominatorAtomic) with `< 0.01%` clarity
 * when non-zero penalty rounds below 1 bps.
 */
export function formatExactPenaltyPct(penaltyAtomic: bigint, denominatorAtomic: bigint): string {
  if (denominatorAtomic <= 0n) return "N/A";
  if (penaltyAtomic === 0n) return "0.00%";
  const bps = ratioBps(penaltyAtomic, denominatorAtomic);
  if (bps === 0) {
    return penaltyAtomic > 0n ? "< 0.01%" : "> -0.01%";
  }
  return formatBpsAsPct(bps);
}
