import type { Cents } from './money.js';

/** A price band: units from `fromUnit` (inclusive) to `toUnit` (inclusive, null = no upper limit). */
export interface PriceBand {
  fromUnit: number;
  toUnit: number | null;
  ratePerUnit: Cents;
}

/** Indicative bands agreed 20 Nov 2026 (nominal, to be set after market research). */
export const DEFAULT_PRICE_BANDS: PriceBand[] = [
  { fromUnit: 1, toUnit: 10, ratePerUnit: 200_00 },
  { fromUnit: 11, toUnit: 25, ratePerUnit: 175_00 },
  { fromUnit: 26, toUnit: 50, ratePerUnit: 150_00 },
  { fromUnit: 51, toUnit: 100, ratePerUnit: 100_00 },
  { fromUnit: 101, toUnit: null, ratePerUnit: 50_00 },
];

export interface BandLine {
  fromUnit: number;
  toUnit: number;
  units: number;
  ratePerUnit: Cents;
  amount: Cents;
}

/**
 * Graduated (tax-band style) monthly fee: each unit is charged at the rate of the
 * band it falls in. E.g. 11 units = 10 × Rs 200 + 1 × Rs 175.
 */
export function graduatedFee(units: number, bands: PriceBand[] = DEFAULT_PRICE_BANDS) {
  if (!Number.isInteger(units) || units < 0) throw new Error(`Invalid unit count: ${units}`);
  const sorted = [...bands].sort((a, b) => a.fromUnit - b.fromUnit);
  const lines: BandLine[] = [];
  for (const band of sorted) {
    if (units < band.fromUnit) break;
    const top = band.toUnit === null ? units : Math.min(units, band.toUnit);
    const count = top - band.fromUnit + 1;
    if (count <= 0) continue;
    lines.push({
      fromUnit: band.fromUnit,
      toUnit: top,
      units: count,
      ratePerUnit: band.ratePerUnit,
      amount: count * band.ratePerUnit,
    });
  }
  const total = lines.reduce((s, l) => s + l.amount, 0);
  return { units, lines, total };
}
