import { apportion } from './apportion.js';
import { assertCents, type Cents } from './money.js';

/**
 * Calls for funds (appels de fonds) — Code Civil Mauricien art. 664-75:
 * contributions equal to a quarter of the budget, due on the first day of each quarter,
 * unless the AGM sets another period (e.g. monthly).
 */
export type Schedule = 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';

export const PERIODS_PER_YEAR: Record<Schedule, number> = { monthly: 12, quarterly: 4, half_yearly: 2, yearly: 1 };

/** Minimum fonds de prévoyance: 5% of the annual budget (art. 664-76), in basis points. */
export const MIN_RESERVE_BP = 500;

export function minimumReserve(operatingTotal: Cents): Cents {
  assertCents(operatingTotal);
  return Math.ceil((operatingTotal * MIN_RESERVE_BP) / 10_000);
}

/**
 * Split an annual amount into n period amounts that add up exactly.
 * Leftover cents go to the earliest periods (documented rounding rule).
 */
export function splitPeriods(amount: Cents, n: number): Cents[] {
  if (!Number.isInteger(n) || n < 1) throw new Error(`Invalid number of periods: ${n}`);
  return apportion(amount, Array.from({ length: n }, (_, i) => ({ key: i, weight: 1 }))).map((r) => r.amount);
}

export interface Period { index: number; start: string; end: string; due: string; label: string }

function iso(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m, d));
  return dt.toISOString().slice(0, 10);
}

/** Periods of a financial year starting on `yearStart` (YYYY-MM-01). Due date = first day of the period. */
export function schedulePeriods(yearStart: string, schedule: Schedule): Period[] {
  const [y, m] = yearStart.split('-').map(Number) as [number, number];
  const n = PERIODS_PER_YEAR[schedule];
  const months = 12 / n;
  const labelPrefix: Record<Schedule, string> = { monthly: 'M', quarterly: 'Q', half_yearly: 'H', yearly: 'Y' };
  return Array.from({ length: n }, (_, i) => {
    const start = iso(y, m - 1 + i * months, 1);
    const end = iso(y, m - 1 + (i + 1) * months, 0);
    return { index: i, start, end, due: start, label: `${labelPrefix[schedule]}${i + 1}` };
  });
}

export interface KeyBudget { keyId: string; annualAmount: Cents; shares: { unitId: string; shares: number }[] }

export interface CallLine { unitId: string; keyId: string; component: 'operating' | 'reserve'; amount: Cents }

/**
 * Lines of the call for period `index` out of `n`:
 * each key's annual budget is split into periods, then apportioned to units by tantièmes (BUD-03).
 * The reserve fund (fonds de prévoyance) is called separately, by the general key (BUD-04).
 */
export function computeCallLines(opts: {
  keys: KeyBudget[];
  reserve: { keyId: string; annualAmount: Cents; shares: { unitId: string; shares: number }[] } | null;
  periodIndex: number;
  periods: number;
}): CallLine[] {
  const lines: CallLine[] = [];
  const add = (keyId: string, annual: Cents, shares: { unitId: string; shares: number }[], component: CallLine['component']) => {
    if (annual === 0) return;
    const periodAmount = splitPeriods(annual, opts.periods)[opts.periodIndex]!;
    const weighted = shares.filter((s) => s.shares > 0);
    if (!weighted.length) throw new Error(`No tantièmes in key ${keyId}`);
    for (const r of apportion(periodAmount, weighted.map((s) => ({ key: s.unitId, weight: s.shares })))) {
      if (r.amount !== 0) lines.push({ unitId: r.key, keyId, component, amount: r.amount });
    }
  };
  for (const k of opts.keys) add(k.keyId, k.annualAmount, k.shares, 'operating');
  if (opts.reserve) add(opts.reserve.keyId, opts.reserve.annualAmount, opts.reserve.shares, 'reserve');
  return lines;
}
