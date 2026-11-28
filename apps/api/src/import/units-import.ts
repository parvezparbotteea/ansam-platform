import ExcelJS from 'exceljs';
import type { Tx } from '../db/pool.js';
import type { UnitType } from '../db/types.js';
import { reallocateAccount } from '../finance/payments.js';
import { HttpError } from '../http.js';

/**
 * Initial import of buildings, units, apportionment keys and tantièmes from Excel (PRO-12).
 * planImport() never writes: it returns an anomaly report. applyImport() writes the plan,
 * and is only called when the report has no errors. Units are matched by their reference:
 * existing ones are updated, new ones created; nothing is deleted.
 */

export interface Issue { sheet: string; row?: number; column?: string; code: string; message: string }

const TYPE_ALIASES: Record<string, UnitType> = {
  apartment: 'apartment', appartement: 'apartment', apt: 'apartment', flat: 'apartment',
  villa: 'villa', house: 'villa', maison: 'villa',
  shop: 'shop', commerce: 'shop', boutique: 'shop', magasin: 'shop',
  office: 'office', bureau: 'office',
  parking: 'parking', garage: 'parking',
  storage: 'storage', cave: 'storage', store: 'storage', 'store room': 'storage', 'débarras': 'storage', debarras: 'storage',
  plot: 'plot', terrain: 'plot', land: 'plot',
  other: 'other', autre: 'other',
};

const UNIT_COLUMNS: Record<string, string[]> = {
  building: ['building', 'bâtiment', 'batiment', 'bloc', 'block'],
  ref: ['unit', 'lot', 'unit ref', 'ref', 'reference', 'référence'],
  type: ['type'],
  floor: ['floor', 'étage', 'etage', 'niveau', 'level'],
  area: ['area m2', 'area', 'surface', 'surface m2', 'superficie'],
  built: ['built (y/n)', 'built', 'bâti', 'bati', 'construit'],
  attached: ['attached to', 'rattaché à', 'rattache a', 'annexe de'],
  residentName: ['resident', 'resident name', 'owner', 'owner name', 'propriétaire', 'proprietaire', 'nom du résident', 'résident'],
  residentEmail: ['email', 'e-mail', 'resident email', 'owner email'],
  residentPhone: ['phone', 'téléphone', 'telephone', 'mobile'],
  language: ['language', 'langue'],
  relation: ['relation', 'owner/tenant', 'propriétaire/locataire'],
  opening: ['opening balance', 'opening balance (rs)', 'opening', 'solde d\'ouverture', 'solde d’ouverture', 'solde ouverture'],
};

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

function yesNo(s: string): boolean | null {
  const t = s.toLowerCase();
  if (['y', 'yes', 'o', 'oui', 'true', '1'].includes(t)) return true;
  if (['n', 'no', 'non', 'false', '0'].includes(t)) return false;
  return null;
}

const REF_RE = /^[A-Za-z0-9][A-Za-z0-9 ._/-]*$/;
const KEY_RE = /^[A-Z0-9-]{1,12}$/;

interface PlannedUnit {
  row: number; ref: string; building: string | null; type: UnitType; floor: string | null; area: number | null;
  built: boolean; attachedTo: string | null; shares: Record<string, number>; existingId: string | null;
  resident: { fullName: string; email: string | null; phone: string | null; language: 'en' | 'fr' | null; relation: 'owner' | 'tenant' | null } | null;
  /** balance carried over from the previous syndic / tool, in cents (positive = owed by the owner) */
  openingCents: number | null;
}
interface PlannedKey { code: string; name: string; declaredTotal: number; existingId: string | null }

export interface ImportPlan {
  errors: Issue[];
  units: PlannedUnit[];
  keys: PlannedKey[];
  newBuildings: string[];
  report: {
    errors: Issue[];
    warnings: Issue[];
    summary: { unitsCreated: number; unitsUpdated: number; buildingsCreated: number; keysCreated: number; keysUpdated: number; sharesSet: number; residents: number; openingBalances: number; openingTotalCents: number };
    keyTotals: { code: string; declaredTotal: number; allocated: number; balanced: boolean }[];
  };
}

export async function planImport(trx: Tx, propertyId: string, buffer: Buffer): Promise<ImportPlan> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  } catch {
    throw new HttpError(400, 'invalid_excel_file');
  }
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const err = (i: Issue) => errors.push(i);
  const warn = (i: Issue) => warnings.push(i);

  const existingKeys = await trx.selectFrom('apportionment_keys').selectAll().where('property_id', '=', propertyId).execute();
  const existingUnits = await trx.selectFrom('units').select(['id', 'ref', 'status', 'attached_to_unit_id']).where('property_id', '=', propertyId).execute();
  const existingBuildings = await trx.selectFrom('buildings').select(['id', 'name']).where('property_id', '=', propertyId).execute();
  const keyByCode = new Map(existingKeys.map((k) => [k.code, k]));
  const unitByRef = new Map(existingUnits.map((u) => [u.ref.toLowerCase(), u]));
  const buildingNames = new Set(existingBuildings.map((b) => b.name.toLowerCase()));
  const general = existingKeys.find((k) => k.is_general);

  // ------------------------------------------------ Keys sheet (optional)
  const keys: PlannedKey[] = [];
  const keysSheet = wb.worksheets.find((w) => /^(keys|clés|cles|clefs)$/i.test(w.name.trim()));
  if (keysSheet) {
    const seen = new Set<string>();
    keysSheet.eachRow((row, r) => {
      if (r === 1) return;
      const code = cellText(row.getCell(1).value).toUpperCase();
      const name = cellText(row.getCell(2).value);
      const totalText = cellText(row.getCell(3).value).replace(/[\s,]/g, '');
      const isGeneral = yesNo(cellText(row.getCell(4).value)) === true;
      if (!code && !name && !totalText) return;
      const at = { sheet: keysSheet.name, row: r };
      if (!KEY_RE.test(code)) return err({ ...at, column: 'Code', code: 'key_code_format', message: `Key code "${code}" must be 1–12 letters, digits or dashes` });
      if (seen.has(code)) return err({ ...at, column: 'Code', code: 'duplicate_key', message: `Key ${code} appears twice` });
      seen.add(code);
      const total = Number(totalText);
      if (!Number.isInteger(total) || total <= 0) return err({ ...at, column: 'Declared total', code: 'invalid_total', message: `Declared total of ${code} must be a whole number above 0` });
      if (isGeneral && general && general.code !== code) {
        return err({ ...at, column: 'General', code: 'one_general_key', message: `Only one general key per property: it is already ${general.code}` });
      }
      const existing = keyByCode.get(code);
      keys.push({ code, name: name || existing?.name || code, declaredTotal: total, existingId: existing?.id ?? null });
    });
  }
  const knownKeyCodes = new Set([...existingKeys.map((k) => k.code), ...keys.map((k) => k.code)]);

  // ------------------------------------------------ Units sheet
  const unitsSheet = wb.worksheets.find((w) => /^(units|lots)$/i.test(w.name.trim())) ?? wb.worksheets.find((w) => w !== keysSheet);
  const units: PlannedUnit[] = [];
  if (!unitsSheet) {
    err({ sheet: '-', code: 'no_units_sheet', message: 'The file has no "Units" sheet' });
  } else {
    const header = unitsSheet.getRow(1);
    const colOf: Record<string, number> = {};
    const keyCols: { col: number; code: string }[] = [];
    header.eachCell((cell, c) => {
      const label = cellText(cell.value);
      const norm = label.toLowerCase();
      const field = Object.entries(UNIT_COLUMNS).find(([, aliases]) => aliases.includes(norm))?.[0];
      if (field) { colOf[field] = c; return; }
      const code = label.toUpperCase();
      if (!label) return;
      if (!knownKeyCodes.has(code)) {
        err({ sheet: unitsSheet.name, row: 1, column: label, code: 'unknown_key', message: `Column "${label}" is not a known field or apportionment key. Add it to the Keys sheet or create the key first.` });
      } else {
        keyCols.push({ col: c, code });
      }
    });
    if (!colOf.ref) err({ sheet: unitsSheet.name, row: 1, code: 'missing_column', message: 'Column "Unit" (unit reference) is missing' });

    const seenRefs = new Map<string, number>();
    if (colOf.ref) {
      unitsSheet.eachRow((row, r) => {
        if (r === 1) return;
        const get = (field: string) => (colOf[field] ? cellText(row.getCell(colOf[field]!).value) : '');
        const ref = get('ref');
        const anyValue = Object.keys(colOf).some((f) => get(f)) || keyCols.some((k) => cellText(row.getCell(k.col).value));
        if (!anyValue) return;
        const at = { sheet: unitsSheet.name, row: r };
        if (!ref) return err({ ...at, column: 'Unit', code: 'missing_ref', message: 'Unit reference is empty' });
        if (ref.length > 20 || !REF_RE.test(ref)) return err({ ...at, column: 'Unit', code: 'unit_ref_format', message: `Unit reference "${ref}" is not valid (max 20 letters, digits, spaces, . _ / -)` });
        const lower = ref.toLowerCase();
        if (seenRefs.has(lower)) return err({ ...at, column: 'Unit', code: 'duplicate_ref', message: `Unit ${ref} already appears on row ${seenRefs.get(lower)}` });
        seenRefs.set(lower, r);

        const typeText = get('type').toLowerCase();
        const type = typeText ? TYPE_ALIASES[typeText] : 'apartment';
        if (!type) err({ ...at, column: 'Type', code: 'invalid_type', message: `Unknown type "${get('type')}" (apartment, villa, shop, office, parking, storage, plot, other)` });

        const areaText = get('area').replace(/[\s,]/g, '');
        let area: number | null = null;
        if (areaText) {
          area = Number(areaText);
          if (!Number.isFinite(area) || area < 0) { err({ ...at, column: 'Area m2', code: 'invalid_area', message: `Area "${get('area')}" is not a number` }); area = null; }
        }
        const builtText = get('built');
        let built = type !== 'plot';
        if (builtText) {
          const yn = yesNo(builtText);
          if (yn === null) err({ ...at, column: 'Built', code: 'invalid_built', message: `Built must be Y or N, not "${builtText}"` });
          else built = yn;
        }
        const shares: Record<string, number> = {};
        for (const k of keyCols) {
          const raw = cellText(row.getCell(k.col).value).replace(/[\s,]/g, '');
          if (!raw) continue;
          const n = Number(raw);
          if (!Number.isInteger(n) || n < 0) err({ ...at, column: k.code, code: 'invalid_shares', message: `Tantièmes for ${k.code} must be a whole number (got "${raw}")` });
          else shares[k.code] = n;
        }
        const building = get('building') || null;
        // optional resident (owner or tenant) of the unit
        let resident: PlannedUnit['resident'] = null;
        const rName = get('residentName');
        const rEmail = get('residentEmail').toLowerCase();
        const rLang = get('language').toLowerCase();
        const rRel = get('relation').toLowerCase();
        if (rName || rEmail) {
          if (!rName) err({ ...at, column: 'Resident', code: 'missing_resident_name', message: `Unit ${ref}: resident email given without a name` });
          if (rEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rEmail)) err({ ...at, column: 'Email', code: 'invalid_email', message: `"${rEmail}" is not a valid email address` });
          const language = !rLang ? null : rLang.startsWith('fr') ? 'fr' : rLang.startsWith('en') || rLang.startsWith('an') ? 'en' : undefined;
          if (language === undefined) err({ ...at, column: 'Language', code: 'invalid_language', message: `Language must be EN or FR, not "${get('language')}"` });
          const relation = !rRel ? null : ['owner', 'propriétaire', 'proprietaire', 'o', 'p'].includes(rRel) ? 'owner' : ['tenant', 'locataire', 't', 'l'].includes(rRel) ? 'tenant' : undefined;
          if (relation === undefined) err({ ...at, column: 'Relation', code: 'invalid_relation', message: `Relation must be owner or tenant, not "${get('relation')}"` });
          resident = { fullName: rName, email: rEmail || null, phone: get('residentPhone') || null, language: language ?? null, relation: relation ?? null };
        }
        units.push({
          row: r, ref, building, type: type ?? 'other', floor: get('floor') || null, area, built,
          attachedTo: get('attached') || null, shares, existingId: unitByRef.get(lower)?.id ?? null, resident, openingCents: null,
        });
        const openingText = get('opening').replace(/[\s,]/g, '').replace(/^Rs\.?/i, '');
        if (openingText) {
          if (!/^-?\d+(\.\d{1,2})?$/.test(openingText)) {
            err({ ...at, column: 'Opening balance', code: 'invalid_opening', message: `Opening balance "${get('opening')}" must be an amount in rupees, e.g. 1500 or -250.50` });
          } else {
            const cents = Math.round(Number(openingText) * 100);
            if (cents !== 0) units[units.length - 1]!.openingCents = cents;
          }
        }
      });
    }
    if (units.length === 0 && errors.length === 0) err({ sheet: unitsSheet.name, code: 'no_units', message: 'No unit rows found' });

    // attached-to references
    const fileRefs = new Map(units.map((u) => [u.ref.toLowerCase(), u]));
    for (const u of units) {
      if (!u.attachedTo) continue;
      const target = u.attachedTo.toLowerCase();
      const at = { sheet: unitsSheet.name, row: u.row, column: 'Attached to' };
      if (target === u.ref.toLowerCase()) { err({ ...at, code: 'invalid_attached_unit', message: 'A unit cannot be attached to itself' }); continue; }
      const inFile = fileRefs.get(target);
      const inDb = unitByRef.get(target);
      if (!inFile && !inDb) err({ ...at, code: 'unknown_attached_unit', message: `Unit "${u.attachedTo}" does not exist` });
      else if (inFile?.attachedTo || (!inFile && inDb?.attached_to_unit_id)) err({ ...at, code: 'invalid_attached_unit', message: `"${u.attachedTo}" is itself attached to another unit` });
    }
    // opening balances: on main units only, once per account
    const withOpening = units.filter((u) => u.openingCents !== null);
    const existingOpening = withOpening.length
      ? new Set((await trx.selectFrom('ledger_entries').select('unit_id').where('property_id', '=', propertyId).where('kind', '=', 'opening').execute()).map((e) => e.unit_id))
      : new Set<string>();
    for (const u of withOpening) {
      const at = { sheet: unitsSheet.name, row: u.row, column: 'Opening balance' };
      if (u.attachedTo) err({ ...at, code: 'opening_on_attached_unit', message: `Unit ${u.ref} is attached to ${u.attachedTo}: put its opening balance on ${u.attachedTo}` });
      else if (u.existingId && existingOpening.has(u.existingId)) { warn({ ...at, code: 'opening_exists', message: `Unit ${u.ref} already has an opening balance: this value is ignored` }); u.openingCents = null; }
    }
    for (const u of units) {
      if (!u.attachedTo && general && u.shares[general.code] === undefined && !u.existingId) {
        warn({ sheet: unitsSheet.name, row: u.row, column: general.code, code: 'no_general_shares', message: `Unit ${u.ref} has no tantièmes in the general key ${general.code}` });
      }
    }
  }

  // ------------------------------------------------ buildings to create
  const newBuildings = [...new Set(units.map((u) => u.building).filter((b): b is string => !!b && !buildingNames.has(b.toLowerCase())))];
  for (const b of newBuildings) {
    if (b.length > 80) err({ sheet: 'Units', column: 'Building', code: 'building_name_too_long', message: `Building name "${b.slice(0, 30)}…" is too long` });
  }

  // ------------------------------------------------ resulting totals per key (after import)
  const current = await trx.selectFrom('unit_shares as s').innerJoin('units as u', 'u.id', 's.unit_id')
    .innerJoin('apportionment_keys as k', 'k.id', 's.key_id')
    .select(['k.code', 'u.ref', 's.shares']).where('u.property_id', '=', propertyId).where('u.status', '=', 'active').execute();
  const totals = new Map<string, Map<string, number>>();
  for (const s of current) {
    const m = totals.get(s.code) ?? new Map<string, number>();
    m.set(s.ref.toLowerCase(), s.shares);
    totals.set(s.code, m);
  }
  for (const u of units) {
    for (const [code, n] of Object.entries(u.shares)) {
      const m = totals.get(code) ?? new Map<string, number>();
      m.set(u.ref.toLowerCase(), n);
      totals.set(code, m);
    }
  }
  const declared = new Map<string, number>(existingKeys.map((k) => [k.code, k.declared_total]));
  for (const k of keys) declared.set(k.code, k.declaredTotal);
  const keyTotals = [...declared.entries()].map(([code, declaredTotal]) => {
    const allocated = [...(totals.get(code)?.values() ?? [])].reduce((s, n) => s + n, 0);
    return { code, declaredTotal, allocated, balanced: allocated === declaredTotal };
  });
  for (const k of keyTotals) {
    if (!k.balanced && k.allocated > 0) {
      warn({ sheet: 'Keys', code: 'key_not_balanced', message: `Key ${k.code}: tantièmes add up to ${k.allocated}, declared total is ${k.declaredTotal}. Calls for funds cannot use this key until it balances.` });
    }
  }

  const sharesSet = units.reduce((s, u) => s + Object.keys(u.shares).length, 0);
  return {
    errors, units, keys, newBuildings,
    report: {
      errors, warnings, keyTotals,
      summary: {
        unitsCreated: units.filter((u) => !u.existingId).length,
        unitsUpdated: units.filter((u) => u.existingId).length,
        buildingsCreated: newBuildings.length,
        keysCreated: keys.filter((k) => !k.existingId).length,
        keysUpdated: keys.filter((k) => k.existingId).length,
        sharesSet,
        residents: units.filter((u) => u.resident).length,
        openingBalances: units.filter((u) => u.openingCents !== null).length,
        openingTotalCents: units.reduce((s, u) => s + (u.openingCents ?? 0), 0),
      },
    },
  };
}

export async function applyImport(trx: Tx, tenantId: string, propertyId: string, plan: ImportPlan, opts: { openingDate: string; userId: string }) {
  if (plan.errors.length) throw new HttpError(400, 'import_has_errors');

  for (const k of plan.keys) {
    if (k.existingId) {
      await trx.updateTable('apportionment_keys').set({ name: k.name, declared_total: k.declaredTotal, status: 'active' }).where('id', '=', k.existingId).execute();
    } else {
      await trx.insertInto('apportionment_keys').values({ tenant_id: tenantId, property_id: propertyId, code: k.code, name: k.name, declared_total: k.declaredTotal }).execute();
    }
  }
  for (const name of plan.newBuildings) {
    await trx.insertInto('buildings').values({ tenant_id: tenantId, property_id: propertyId, name }).execute();
  }
  const keyIds = new Map((await trx.selectFrom('apportionment_keys').select(['id', 'code']).where('property_id', '=', propertyId).execute()).map((k) => [k.code, k.id]));
  const buildingIds = new Map((await trx.selectFrom('buildings').select(['id', 'name']).where('property_id', '=', propertyId).execute()).map((b) => [b.name.toLowerCase(), b.id]));

  // first pass: create/update units without attachments
  const unitIds = new Map<string, string>();
  for (const u of plan.units) {
    const values = {
      unit_type: u.type, floor: u.floor, area_m2: u.area, built: u.built, status: 'active' as const,
      building_id: u.building ? buildingIds.get(u.building.toLowerCase()) ?? null : null,
    };
    if (u.existingId) {
      await trx.updateTable('units').set({ ...values, ref: u.ref }).where('id', '=', u.existingId).execute();
      unitIds.set(u.ref.toLowerCase(), u.existingId);
    } else {
      const created = await trx.insertInto('units').values({ tenant_id: tenantId, property_id: propertyId, ref: u.ref, ...values })
        .returning('id').executeTakeFirstOrThrow();
      unitIds.set(u.ref.toLowerCase(), created.id);
    }
  }
  const allUnits = new Map((await trx.selectFrom('units').select(['id', 'ref']).where('property_id', '=', propertyId).execute()).map((u) => [u.ref.toLowerCase(), u.id]));

  // second pass: attachments and shares
  for (const u of plan.units) {
    const unitId = unitIds.get(u.ref.toLowerCase())!;
    await trx.updateTable('units').set({ attached_to_unit_id: u.attachedTo ? allUnits.get(u.attachedTo.toLowerCase()) ?? null : null })
      .where('id', '=', unitId).execute();
    for (const [code, shares] of Object.entries(u.shares)) {
      const keyId = keyIds.get(code)!;
      await trx.insertInto('unit_shares').values({ tenant_id: tenantId, key_id: keyId, unit_id: unitId, shares })
        .onConflict((oc) => oc.columns(['key_id', 'unit_id']).doUpdateSet({ shares })).execute();
    }
    if (u.resident) {
      const res = u.resident;
      const current = await trx.selectFrom('unit_residents').select(['id', 'user_id', 'email']).where('unit_id', '=', unitId).where('status', '=', 'active').executeTakeFirst();
      const values = {
        full_name: res.fullName, phone: res.phone,
        ...(res.language ? { language: res.language } : {}), ...(res.relation ? { relation: res.relation } : {}),
      };
      if (!current) {
        await trx.insertInto('unit_residents').values({ tenant_id: tenantId, property_id: propertyId, unit_id: unitId, email: res.email, ...values }).execute();
      } else {
        // the email of a resident who already registered is never changed by an import
        const emailChange = !current.user_id && (res.email ?? '') !== (current.email ?? '')
          ? { email: res.email, invite_token_hash: null, invite_sent_at: null, invite_expires_at: null } : {};
        await trx.updateTable('unit_residents').set({ ...values, ...emailChange }).where('id', '=', current.id).execute();
      }
    }
    if (u.openingCents !== null && !u.attachedTo) {
      await trx.insertInto('ledger_entries').values({
        tenant_id: tenantId, property_id: propertyId, unit_id: unitId, entry_date: opts.openingDate, kind: 'opening',
        description: 'Opening balance / Solde d’ouverture', amount_cents: u.openingCents, created_by: opts.userId,
      }).execute();
      await reallocateAccount(trx, tenantId, unitId);
    }
  }
}

/** Excel template with instructions, a Keys sheet and a Units sheet (with example rows). */
export async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Digital Breez';

  const help = wb.addWorksheet('Instructions');
  help.columns = [{ width: 110 }];
  [
    'UNITS IMPORT TEMPLATE / MODÈLE D’IMPORT DES LOTS',
    '',
    '1. Sheet "Keys": one row per apportionment key (clé de répartition). GEN is the general key (charges générales by tantièmes).',
    '   Declared total = the total of tantièmes stated in the règlement / état descriptif de division (e.g. 10000).',
    '2. Sheet "Units": one row per unit (lot). Keep the header row. Unit = reference of the lot (e.g. A-101).',
    '   Type: apartment, villa, shop, office, parking, storage, plot, other.  Built: Y or N (unbuilt plot = N).',
    '   Attached to: for a parking or store room belonging to an apartment, the reference of that apartment (not billed separately).',
    '   Resident / Email / Phone / Language (EN or FR): the owner (or tenant) who will receive the invitation to the residents\' portal (optional).',
    '   Opening balance (Rs): what the owner owed on the start date in the previous syndic\'s books or tool (negative = in credit). Main units only, recorded once.',
    '   One column per key code (GEN, ASC, …): the tantièmes of the unit in that key. Leave empty if the unit does not take part.',
    '3. Upload the file: the platform shows an anomaly report first. Nothing is saved until you confirm.',
    '   Existing units with the same reference are updated; nothing is deleted.',
    '4. Delete the example rows before importing your data.',
  ].forEach((line, i) => {
    const row = help.addRow([line]);
    if (i === 0) row.font = { bold: true, size: 13 };
  });

  const keys = wb.addWorksheet('Keys');
  keys.columns = [
    { header: 'Code', width: 12 }, { header: 'Name', width: 36 }, { header: 'Declared total', width: 16 }, { header: 'General (Y/N)', width: 14 },
  ];
  keys.addRow(['GEN', 'Charges générales', 10000, 'Y']);
  keys.addRow(['ASC-A', 'Ascenseur bâtiment A', 1000, 'N']);

  const units = wb.addWorksheet('Units');
  units.columns = [
    { header: 'Building', width: 14 }, { header: 'Unit', width: 12 }, { header: 'Type', width: 12 }, { header: 'Floor', width: 8 },
    { header: 'Area m2', width: 10 }, { header: 'Built (Y/N)', width: 11 }, { header: 'Attached to', width: 12 },
    { header: 'Resident', width: 24 }, { header: 'Email', width: 28 }, { header: 'Phone', width: 16 }, { header: 'Language', width: 10 },
    { header: 'Opening balance', width: 16 },
    { header: 'GEN', width: 10 }, { header: 'ASC-A', width: 10 },
  ];
  units.addRow(['A', 'A-101', 'apartment', '1', 85.5, 'Y', '', 'Marie Dupont', 'marie.dupont@example.com', '+230 5 123 4567', 'FR', '', 6000, 600]);
  units.addRow(['A', 'A-102', 'apartment', '1', 62, 'Y', '', 'John Smith', 'john.smith@example.com', '+44 7700 900123', 'EN', '', 3900, 400]);
  units.addRow(['A', 'P-01', 'parking', '0', 12.5, 'Y', 'A-101', '', '', '', '', '', 100, '']);
  for (const ws of [keys, units]) {
    ws.getRow(1).font = { bold: true };
    ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9F2EA' } };
    ws.views = [{ state: 'frozen', ySplit: 1 }];
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
