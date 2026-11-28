/**
 * Money is always held as an integer number of cents of a rupee (MUR).
 * Never use floating point for amounts.
 */
export type Cents = number;

export function assertCents(value: number, label = 'amount'): asserts value is Cents {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be an integer number of cents, got ${value}`);
  }
}

/** Parse "1,234.56" / "1234.5" / "1234" into cents. Throws on invalid input. */
export function parseRupees(input: string): Cents {
  const cleaned = input.replace(/[\s,]/g, '').replace(/^Rs\.?/i, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Invalid amount: "${input}"`);
  }
  const negative = cleaned.startsWith('-');
  const [whole, frac = ''] = cleaned.replace('-', '').split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  return negative ? -cents : cents;
}

/** Format cents as "Rs 1,234.56". */
export function formatRupees(cents: Cents): string {
  assertCents(cents);
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString('en-US');
  const frac = String(abs % 100).padStart(2, '0');
  return `${negative ? '-' : ''}Rs ${whole}.${frac}`;
}
