import ExcelJS from 'exceljs';
import { sql } from 'kysely';
import type { Tx } from '../db/pool.js';
import type { MatchReason } from '../db/types.js';
import { HttpError } from '../http.js';
import { sha256 } from '../security/crypto.js';

/**
 * Bank statement import (PAY-01): read the credits of a statement exported from the bank
 * (Excel or CSV, any Mauritian bank layout with a header row), then match each credit to an account.
 */

export interface StatementLine { lineNo: number; date: string; description: string; amountCents: number }

// ---------------------------------------------------------------- reading the file
function cellText(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('richText' in v) return v.richText.map((t) => t.text).join('').trim();
    if ('result' in v) return cellText(v.result as ExcelJS.CellValue);
    if ('text' in v) return String(v.text).trim();
  }
  return String(v).trim();
}

/** CSV with , ; or tab separators and "quoted" fields. */
export function parseCsv(text: string): string[][] {
  // the separator used most in the first lines (a title line above the table has none)
  const head = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10).join('\n');
  const sep = [';', '\t', ','].map((s) => ({ s, n: head.split(s).length })).sort((a, b) => b.n - a.n)[0]!.s;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === sep) { row.push(field.trim()); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim()); field = '';
      if (row.some((x) => x)) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field.trim());
  if (row.some((x) => x)) rows.push(row);
  return rows;
}

export async function readRows(buffer: Buffer): Promise<string[][]> {
  const isXlsx = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (!isXlsx) return parseCsv(buffer.toString('utf8').replace(/^﻿/, ''));
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    throw new HttpError(400, 'bank_file_unreadable');
  }
  const ws = wb.worksheets.find((w) => w.actualRowCount > 1) ?? wb.worksheets[0];
  if (!ws) throw new HttpError(400, 'bank_file_unreadable');
  const rows: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    const cells: string[] = [];
    for (let c = 1; c <= ws.columnCount; c++) cells.push(cellText(r.getCell(c).value));
    rows.push(cells);
  });
  return rows;
}

// ---------------------------------------------------------------- dates and amounts as banks print them
const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
  janv: 1, fev: 2, fév: 2, févr: 2, fevr: 2, mars: 3, avr: 4, mai: 5, juin: 6, juil: 7, aout: 8, août: 8, déc: 12,
};

function iso(y: number, m: number, d: number) {
  if (y < 100) y += 2000;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** Day-first dates (Mauritius): 05/03/2026, 5-3-26, 05.03.2026, 05-Mar-2026, 5 mars 2026, 2026-03-05, Excel serials. */
export function parseBankDate(s: string): string | null {
  const t = s.trim().toLowerCase();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return iso(+m[1]!, +m[2]!, +m[3]!);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})\b/.exec(t);
  if (m) return iso(+m[3]!, +m[2]!, +m[1]!);
  m = /^(\d{1,2})[\s/.-]+([a-zéû]{3,5})\.?[\s/.-]+(\d{2}|\d{4})\b/.exec(t);
  if (m && MONTHS[m[2]!]) return iso(+m[3]!, MONTHS[m[2]!]!, +m[1]!);
  if (/^\d{5}(\.\d+)?$/.test(t)) {
    const serial = Math.floor(Number(t));
    if (serial > 30000 && serial < 80000) return new Date(Date.UTC(1899, 11, 30) + serial * 86_400_000).toISOString().slice(0, 10);
  }
  return null;
}

/** "1,234.50", "Rs 1 234.50", "(500.00)", "500.00 CR", "-500" → cents (signed); null when not an amount. */
export function parseBankAmount(s: string): number | null {
  let t = s.trim().toUpperCase();
  if (!t) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(t)) { sign = -1; t = t.slice(1, -1); }
  if (/\bDR\b$/.test(t)) { sign = -1; t = t.replace(/\bDR\b$/, ''); }
  t = t.replace(/\bCR\b$/, '').replace(/MUR|RS\.?/g, '').replace(/[\s ,]/g, '');
  if (t.startsWith('-')) { sign = -sign; t = t.slice(1); }
  if (t.startsWith('+')) t = t.slice(1);
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [whole, dec = ''] = t.split('.');
  const cents = Number(whole) * 100 + Number((dec + '00').slice(0, 2));
  return Number.isSafeInteger(cents) ? sign * cents : null;
}

// ---------------------------------------------------------------- finding the columns
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
const DATE_RE = /\b(value date|transaction date|txn date|booking date|posting date|trans date|date valeur|date operation|date)\b/;
const CREDIT_RE = /\b(credit|credits|deposit|deposits|money in|paid in|cr amount|encaissement)\b/;
const DEBIT_RE = /\b(debit|debits|withdrawal|withdrawals|money out|paid out|dr amount|decaissement)\b/;
const AMOUNT_RE = /\b(amount|montant|transaction amount)\b/;
const TEXT_RE = /\b(description|descr|narrative|narration|details|detail|particulars|libelle|reference|ref|remarks|remark|memo|payee|payer|beneficiary|transaction|motif|communication|information)\b/;

export interface ParsedStatement { lines: StatementLine[]; skipped: number; unreadable: number[] }

export function parseStatement(rows: string[][]): ParsedStatement {
  let header = -1;
  let cols: { date: number; credit: number; debit: number; amount: number; text: number[] } | null = null;
  for (let r = 0; r < Math.min(rows.length, 40) && !cols; r++) {
    const h = rows[r]!.map(norm);
    const date = h.findIndex((x) => DATE_RE.test(x));
    const credit = h.findIndex((x) => CREDIT_RE.test(x));
    const amount = h.findIndex((x) => AMOUNT_RE.test(x) && !CREDIT_RE.test(x) && !DEBIT_RE.test(x));
    if (date < 0 || (credit < 0 && amount < 0)) continue;
    const debit = h.findIndex((x) => DEBIT_RE.test(x));
    const used = new Set([date, credit, debit, amount]);
    // a second date column (value date + booking date) is not text
    const text = h.map((x, i) => (!used.has(i) && TEXT_RE.test(x) && !/\bbalance|solde\b/.test(x) && !DATE_RE.test(x) ? i : -1)).filter((i) => i >= 0);
    header = r;
    cols = { date, credit, debit, amount, text };
  }
  if (!cols) throw new HttpError(400, 'bank_file_no_header');

  const lines: StatementLine[] = [];
  const unreadable: number[] = [];
  let skipped = 0;
  for (let r = header + 1; r < rows.length; r++) {
    const row = rows[r]!;
    const cell = (i: number) => (i >= 0 ? row[i] ?? '' : '');
    if (!row.some((x) => x)) continue;
    const date = parseBankDate(cell(cols.date));
    let amount: number | null;
    if (cols.credit >= 0) {
      amount = parseBankAmount(cell(cols.credit));
      if (amount === null && cell(cols.credit) === '') { skipped++; continue; } // a debit line
    } else {
      amount = parseBankAmount(cell(cols.amount));
    }
    if (!date) {
      // opening/closing balance lines and footers carry no date: not a transaction
      if (/balance|solde|total|brought|carried|report/i.test(row.join(' '))) { skipped++; continue; }
      if (amount !== null) unreadable.push(r + 1);
      else skipped++;
      continue;
    }
    if (amount === null) { unreadable.push(r + 1); continue; }
    if (amount <= 0) { skipped++; continue; }
    const description = cols.text.map(cell).filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim().slice(0, 500);
    lines.push({ lineNo: r + 1, date, description: description || '—', amountCents: amount });
  }
  return { lines, skipped, unreadable };
}

// ---------------------------------------------------------------- matching a credit to an account
export const compact = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

export interface Match {
  unitId: string | null; reason: MatchReason | null; declarationId: string | null; duplicatePaymentId: string | null;
}

function daysApart(a: string, b: string) {
  return Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
}

export async function matcher(trx: Tx, propertyId: string) {
  const notices = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id')
    .select(['n.unit_id', 'n.payment_reference', 'n.amount_cents']).where('c.property_id', '=', propertyId).where('c.status', '=', 'issued').execute();
  const refs = notices.map((n) => ({ ...n, key: compact(n.payment_reference) })).filter((n) => n.key.length >= 4).sort((a, b) => b.key.length - a.key.length);
  const declarations = await trx.selectFrom('payment_declarations').select(['id', 'unit_id', 'amount_cents', 'paid_on', 'reference'])
    .where('property_id', '=', propertyId).where('status', '=', 'pending').execute();
  const units = await trx.selectFrom('units').select(['id', 'ref']).where('property_id', '=', propertyId)
    .where('status', '=', 'active').where('attached_to_unit_id', 'is', null).execute();
  const balances = new Map((await trx.selectFrom('ledger_entries').select(['unit_id', sql<number>`sum(amount_cents)::bigint`.as('b')])
    .where('property_id', '=', propertyId).groupBy('unit_id').execute()).map((r) => [r.unit_id, Number(r.b)]));
  const recent = await trx.selectFrom('payments').select(['id', 'unit_id', 'amount_cents', 'paid_on'])
    .where('property_id', '=', propertyId).where('status', '=', 'active')
    .where('paid_on', '>=', sql<string>`(current_date - interval '400 days')::date`).execute();
  const usedDeclarations = new Set<string>();

  return function match(line: StatementLine): Match {
    const text = compact(line.description);
    const tokens = new Set(line.description.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean));
    let unitId: string | null = null;
    let reason: MatchReason | null = null;
    let declarationId: string | null = null;

    // 1. the payment reference printed on the notice (most reliable)
    const byRef = refs.find((n) => text.includes(n.key));
    if (byRef) { unitId = byRef.unit_id; reason = 'reference'; }

    // 2. an "I have paid" declaration of the same amount within 10 days
    const candidates = declarations.filter((d) => !usedDeclarations.has(d.id) && d.amount_cents === line.amountCents
      && daysApart(d.paid_on, line.date) <= 10 && (!unitId || d.unit_id === unitId));
    let decl = candidates.length === 1 ? candidates[0] : undefined;
    if (!decl && candidates.length > 1) {
      const withRef = candidates.filter((d) => d.reference && compact(d.reference).length >= 4 && text.includes(compact(d.reference)));
      if (withRef.length === 1) decl = withRef[0];
    }
    if (decl) {
      usedDeclarations.add(decl.id);
      declarationId = decl.id;
      if (!unitId) { unitId = decl.unit_id; reason = 'declaration'; }
    }

    // 3. the unit number written in the transfer, with the amount of one of its notices or its balance
    if (!unitId) {
      const fits = units.filter((u) => tokens.has(compact(u.ref)) && compact(u.ref).length >= 1
        && (notices.some((n) => n.unit_id === u.id && n.amount_cents === line.amountCents) || balances.get(u.id) === line.amountCents));
      if (fits.length === 1) { unitId = fits[0]!.id; reason = 'unit_amount'; }
    }

    // a receipt already recorded by hand for the same account and amount, a few days apart
    const dup = unitId ? recent.find((p) => p.unit_id === unitId && p.amount_cents === line.amountCents && daysApart(p.paid_on, line.date) <= 5) : undefined;
    return { unitId, reason, declarationId, duplicatePaymentId: dup?.id ?? null };
  };
}

/** Identity of a bank line: the same credit imported twice (overlapping statements) is recognised. */
export function fingerprints(lines: StatementLine[]) {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = `${l.date}|${l.amountCents}|${compact(l.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return sha256(`${base}|${n}`);
  });
}
