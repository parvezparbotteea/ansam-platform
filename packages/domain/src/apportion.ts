import { assertCents, type Cents } from './money.js';

export interface ShareInput<K extends string | number = string> {
  key: K;
  /** Tantièmes (share units). Must be a non-negative integer. */
  weight: number;
}

export interface ShareResult<K extends string | number = string> {
  key: K;
  amount: Cents;
}

/**
 * Split an amount across units in proportion to their tantièmes, to the cent.
 *
 * Rounding rule (documented, BUD-03): largest remainder method.
 *  1. Each unit gets floor(amount × weight / totalWeight) cents.
 *  2. The cents left over are given one by one to the units with the largest
 *     fractional remainder; ties go to the larger weight, then to input order.
 * The shares therefore always add up exactly to the amount called.
 */
export function apportion<K extends string | number>(
  amount: Cents,
  shares: ShareInput<K>[],
): ShareResult<K>[] {
  assertCents(amount);
  if (shares.length === 0) throw new Error('At least one unit is required');
  let totalWeight = 0n;
  for (const s of shares) {
    if (!Number.isSafeInteger(s.weight) || s.weight < 0) {
      throw new Error(`Invalid weight for ${String(s.key)}: ${s.weight}`);
    }
    totalWeight += BigInt(s.weight);
  }
  if (totalWeight === 0n) throw new Error('Total tantièmes must be greater than zero');

  const sign = amount < 0 ? -1n : 1n;
  const abs = BigInt(Math.abs(amount));

  const rows = shares.map((s, index) => {
    const numerator = abs * BigInt(s.weight);
    return {
      key: s.key,
      weight: s.weight,
      index,
      base: numerator / totalWeight,
      remainder: numerator % totalWeight,
    };
  });

  let distributed = rows.reduce((sum, r) => sum + r.base, 0n);
  let leftover = abs - distributed;

  const order = [...rows].sort((a, b) => {
    if (a.remainder !== b.remainder) return a.remainder > b.remainder ? -1 : 1;
    if (a.weight !== b.weight) return b.weight - a.weight;
    return a.index - b.index;
  });

  const extra = new Map<number, bigint>();
  for (const r of order) {
    if (leftover === 0n) break;
    if (r.weight === 0) continue;
    extra.set(r.index, 1n);
    leftover -= 1n;
    distributed += 1n;
  }

  return rows.map((r) => ({
    key: r.key,
    amount: Number(sign * (r.base + (extra.get(r.index) ?? 0n))),
  }));
}
