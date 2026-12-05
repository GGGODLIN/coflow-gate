import { describe, expect, it } from "vitest";
import {
  applyBpsFloor,
  divRoundHalfEven,
  formatBpsAsPct,
  formatExactPenaltyPct,
  formatMicroUsd,
  parseAtomic,
  parseDecimalScaled,
  parseDecimalToMicro,
  ratioBps,
} from "../src/core/bigint-math";

describe("bigint-math deterministic arithmetic", () => {
  it("preserves exact precision beyond Number.MAX_SAFE_INTEGER", () => {
    const huge = "9007199254740993";
    expect(parseAtomic(huge).toString()).toBe("9007199254740993");
    expect(() => parseAtomic("12.34")).toThrow();
    expect(() => parseAtomic("0123")).toThrow();
  });

  it("parses decimal and scientific notation strings without float drift", () => {
    expect(parseDecimalToMicro("71740.54").toString()).toBe("71740540000");
    expect(parseDecimalToMicro("0.000012").toString()).toBe("12");
    expect(parseDecimalScaled("1.5e-4", 6).toString()).toBe("150");
    expect(parseDecimalScaled("2.5e2", 6).toString()).toBe("250000000");
  });

  it("applies round-half-even cleanly", () => {
    expect(divRoundHalfEven(5n, 2n)).toBe(2n);
    expect(divRoundHalfEven(7n, 2n)).toBe(4n);
    expect(divRoundHalfEven(-5n, 2n)).toBe(-2n);
    expect(divRoundHalfEven(-7n, 2n)).toBe(-4n);
  });

  it("formats micro-USD, bps, and sub-bps exact penalties accurately", () => {
    expect(formatMicroUsd("14027460000")).toBe("$14,027.46");
    expect(formatMicroUsd("-350000")).toBe("-$0.35");
    expect(formatBpsAsPct(978)).toBe("9.78%");
    expect(formatBpsAsPct(null)).toBe("N/A");
    expect(formatExactPenaltyPct(0n, 100_000_000n)).toBe("0.00%");
    expect(formatExactPenaltyPct(10n, 100_000_000n)).toBe("< 0.01%");
    expect(ratioBps(14_027_460_000n, 143_481_080_000n)).toBe(978);
    expect(applyBpsFloor(100_000_000n, 500)).toBe(5_000_000n);
  });
});
