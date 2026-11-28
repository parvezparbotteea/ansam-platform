import { describe, expect, it } from 'vitest';
import { apportion, formatRupees, graduatedFee, parseRupees } from './index.js';

describe('apportion (BUD-03)', () => {
  it('acceptance: Rs 1,000,000 over 37 units with unequal tantièmes adds up exactly', () => {
    const shares = Array.from({ length: 37 }, (_, i) => ({ key: `U${i + 1}`, weight: 17 + ((i * 7919) % 113) }));
    const result = apportion(1_000_000_00, shares);
    expect(result).toHaveLength(37);
    expect(result.reduce((s, r) => s + r.amount, 0)).toBe(1_000_000_00);
    for (const r of result) expect(Number.isInteger(r.amount)).toBe(true);
  });

  it('gives leftover cents to the largest remainders', () => {
    // 100 cents over 3 equal units → 34, 33, 33 (tie broken by input order)
    expect(apportion(100, [
      { key: 'A', weight: 1 }, { key: 'B', weight: 1 }, { key: 'C', weight: 1 },
    ]).map((r) => r.amount)).toEqual([34, 33, 33]);
  });

  it('is proportional when it divides exactly', () => {
    expect(apportion(1000, [
      { key: 'A', weight: 250 }, { key: 'B', weight: 750 },
    ]).map((r) => r.amount)).toEqual([250, 750]);
  });

  it('never gives cents to a zero-weight unit', () => {
    const r = apportion(101, [{ key: 'A', weight: 0 }, { key: 'B', weight: 1 }, { key: 'C', weight: 1 }]);
    expect(r[0]!.amount).toBe(0);
    expect(r.reduce((s, x) => s + x.amount, 0)).toBe(101);
  });

  it('handles credits (negative amounts) symmetrically', () => {
    const r = apportion(-100, [{ key: 'A', weight: 1 }, { key: 'B', weight: 2 }]);
    expect(r.reduce((s, x) => s + x.amount, 0)).toBe(-100);
  });

  it('rejects bad input', () => {
    expect(() => apportion(10.5, [{ key: 'A', weight: 1 }])).toThrow();
    expect(() => apportion(100, [])).toThrow();
    expect(() => apportion(100, [{ key: 'A', weight: 0 }])).toThrow();
    expect(() => apportion(100, [{ key: 'A', weight: 1.5 }])).toThrow();
  });
});

describe('money', () => {
  it('parses and formats rupees', () => {
    expect(parseRupees('1,234.5')).toBe(123450);
    expect(parseRupees('Rs 10')).toBe(1000);
    expect(formatRupees(123450)).toBe('Rs 1,234.50');
    expect(() => parseRupees('12.345')).toThrow();
  });
});

describe('graduatedFee (indicative pricing)', () => {
  it.each([
    [0, 0],
    [8, 1_600_00],
    [10, 2_000_00],
    [11, 2_175_00],
    [25, 4_625_00],
    [40, 6_875_00],
    [50, 8_375_00],
    [100, 13_375_00],
    [120, 14_375_00],
    [400, 28_375_00],
  ])('%i units → %i cents', (units, total) => {
    expect(graduatedFee(units).total).toBe(total);
  });

  it('never decreases when a unit is added', () => {
    let previous = 0;
    for (let u = 1; u <= 500; u++) {
      const t = graduatedFee(u).total;
      expect(t).toBeGreaterThan(previous);
      previous = t;
    }
  });
});
