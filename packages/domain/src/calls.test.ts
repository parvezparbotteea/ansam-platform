import { describe, expect, it } from 'vitest';
import { computeCallLines, minimumReserve, schedulePeriods, splitPeriods } from './calls.js';

describe('splitPeriods', () => {
  it('splits exactly, extra cents to the first periods', () => {
    expect(splitPeriods(1000_01, 4)).toEqual([250_01, 250_00, 250_00, 250_00]);
    expect(splitPeriods(100, 3)).toEqual([34, 33, 33]);
    expect(splitPeriods(1_234_567_89, 12).reduce((a, b) => a + b, 0)).toBe(1_234_567_89);
  });
});

describe('schedulePeriods (art. 664-75)', () => {
  it('quarterly from January: due on the first day of each quarter', () => {
    expect(schedulePeriods('2027-01-01', 'quarterly').map((p) => [p.label, p.start, p.end, p.due])).toEqual([
      ['Q1', '2027-01-01', '2027-03-31', '2027-01-01'],
      ['Q2', '2027-04-01', '2027-06-30', '2027-04-01'],
      ['Q3', '2027-07-01', '2027-09-30', '2027-07-01'],
      ['Q4', '2027-10-01', '2027-12-31', '2027-10-01'],
    ]);
  });
  it('a year starting in July crosses the calendar year', () => {
    const p = schedulePeriods('2026-07-01', 'monthly');
    expect(p).toHaveLength(12);
    expect(p[11]).toMatchObject({ start: '2027-06-01', end: '2027-06-30' });
    expect(schedulePeriods('2026-07-01', 'half_yearly')[1]).toMatchObject({ start: '2027-01-01', end: '2027-06-30' });
  });
});

describe('minimumReserve (art. 664-76)', () => {
  it('is 5% of the operating budget, rounded up to the cent', () => {
    expect(minimumReserve(1_000_000_00)).toBe(50_000_00);
    expect(minimumReserve(333)).toBe(17);
  });
});

describe('computeCallLines', () => {
  const gen = [{ unitId: 'A', shares: 600 }, { unitId: 'B', shares: 400 }];
  it('one period of each key, apportioned by tantièmes, reserve separate', () => {
    const lines = computeCallLines({
      keys: [{ keyId: 'GEN', annualAmount: 400_000_00, shares: gen }, { keyId: 'LIFT', annualAmount: 40_000_00, shares: [{ unitId: 'B', shares: 1 }] }],
      reserve: { keyId: 'GEN', annualAmount: 22_000_00, shares: gen },
      periodIndex: 0, periods: 4,
    });
    expect(lines).toEqual([
      { unitId: 'A', keyId: 'GEN', component: 'operating', amount: 60_000_00 },
      { unitId: 'B', keyId: 'GEN', component: 'operating', amount: 40_000_00 },
      { unitId: 'B', keyId: 'LIFT', component: 'operating', amount: 10_000_00 },
      { unitId: 'A', keyId: 'GEN', component: 'reserve', amount: 3_300_00 },
      { unitId: 'B', keyId: 'GEN', component: 'reserve', amount: 2_200_00 },
    ]);
  });

  it('all periods of a year add up exactly to the annual budget', () => {
    const shares = Array.from({ length: 37 }, (_, i) => ({ unitId: `U${i}`, shares: 11 + ((i * 37) % 97) }));
    let total = 0;
    for (let p = 0; p < 12; p++) {
      total += computeCallLines({ keys: [{ keyId: 'GEN', annualAmount: 1_000_000_01, shares }], reserve: { keyId: 'GEN', annualAmount: 50_000_01, shares }, periodIndex: p, periods: 12 })
        .reduce((s, l) => s + l.amount, 0);
    }
    expect(total).toBe(1_050_000_02);
  });
});
