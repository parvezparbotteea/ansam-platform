import PDFDocument from 'pdfkit';
import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import { withScope, type Tx } from '../db/pool.js';
import { recordPayment } from '../finance/payments.js';
import { createDraftCall, issueCall } from '../finance/service.js';
import { hashPassword, randomToken, temporaryPassword } from '../security/crypto.js';
import { addMembership, findOrCreateUser } from '../routes/users.js';
import { MODULES } from '../modules.js';

/**
 * Demo account for sales demos (staging only). Everything is fictional: names, emails (@example.com),
 * bank details. No email is sent while seeding. Each run creates a new demo manager; older demos are closed.
 */

const OWNERS: [string, string | null, 'en' | 'fr'][] = [
  ['Anil Ramgoolam', null, 'en'], ['Marie-Claire Desvaux', null, 'fr'], ['Kevin Li Wan Po', null, 'en'], ['Nadia Hossen', null, 'fr'],
  ['Jean-Marc Laval', 'France', 'fr'], ['Priya Seegoolam', null, 'en'], ['Thomas Smith', 'United Kingdom', 'en'], ['Fabienne Maurel', null, 'fr'],
  ['Rajesh Appadoo', null, 'en'], ['Sophie Dupont', 'France', 'fr'], ['Yusuf Rajabally', null, 'en'], ['Christine Lam Po Tang', null, 'fr'],
  ['Pieter van der Berg', 'South Africa', 'en'], ['Vinod Bhujun', null, 'en'], ['Isabelle Toussaint', null, 'fr'], ['Ashwin Jeetah', null, 'en'],
  ['Laura Rossi', 'Italy', 'en'], ['Daniel Ah Kong', null, 'fr'], ['Meera Nair', 'India', 'en'], ['Patrick Pillay', null, 'fr'],
  ['Hélène Gungah', null, 'fr'], ['Sanjay Dookhun', null, 'en'], ['Emma Chen', 'Australia', 'en'], ['Olivier Fokeer', null, 'fr'],
  ['Reshma Juman', null, 'en'], ['Bernard Narain', null, 'fr'], ['Claire Martin', 'Réunion', 'fr'], ['Deepak Ramdin', null, 'en'],
  ['Natacha Bégué', null, 'fr'], ['Michael Brown', 'United Kingdom', 'en'], ['Shirin Beeharry', null, 'en'], ['Luc Desvaux', null, 'fr'],
  ['Kavita Ramsurrun', null, 'en'], ['Arnaud Koenig', 'Switzerland', 'fr'], ['Farah Joomun', null, 'en'], ['Gilles Rivet', null, 'fr'],
  ['Harish Persand', null, 'en'], ['Anne-Sophie Baissac', null, 'fr'], ['Ryan Ng', 'Singapore', 'en'], ['Mélanie Corson', null, 'fr'],
];

// owners in arrears (index → quarters unpaid) and partial payers
const ARREARS: Record<number, number> = { 6: 4, 12: 3, 21: 2, 29: 2, 35: 1 };
const PARTIAL = new Set([3, 17, 26]);
const PAID_AHEAD = new Set([1, 9, 33]);
const DECLARED = [8, 14, 24]; // "I have paid" waiting for the manager's confirmation

function simplePdf(title: string, lines: string[]): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: 60 });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.fontSize(18).font('Helvetica-Bold').text(title).moveDown();
  doc.fontSize(9).font('Helvetica').fillColor('#888').text('DOCUMENT DE DÉMONSTRATION — DEMO DOCUMENT').moveDown().fillColor('#000');
  for (const l of lines) doc.fontSize(11).text(l).moveDown(0.5);
  doc.end();
  return done;
}

async function addDocument(trx: Tx, tenantId: string, propertyId: string, userId: string, title: string, category: 'reglement' | 'minutes' | 'insurance', lines: string[]) {
  const content = await simplePdf(title, lines);
  const d = await trx.insertInto('documents').values({
    tenant_id: tenantId, property_id: propertyId, title, category, visibility: 'residents', file_name: `${title}.pdf`,
    mime_type: 'application/pdf', size_bytes: content.length, sha256: createHash('sha256').update(content).digest('hex'), uploaded_by: userId,
  }).returning('id').executeTakeFirstOrThrow();
  await trx.insertInto('document_blobs').values({ document_id: d.id, tenant_id: tenantId, content }).execute();
}

export async function createDemo(operatorUserId: string, adminEmail: string, adminName: string) {
  const stamp = new Date().toISOString().slice(0, 10);
  const tag = randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '') || 'x';

  // 1) manager account + admin + one resident login (operator scope)
  const created = await withScope({ userId: operatorUserId, operator: true }, async (trx) => {
    await trx.updateTable('tenants').set({ status: 'closed' }).where('name', 'like', 'Demo Syndic%').where('status', '=', 'active').execute();
    const t = await trx.insertInto('tenants').values({
      name: `Demo Syndic Ltd (${stamp})`, brn: 'C00000000', email: 'contact@demo-syndic.example', phone: '+230 400 0000', address: 'Ebène, Mauritius',
    }).returning('id').executeTakeFirstOrThrow();
    await trx.insertInto('tenant_modules').values(MODULES.map((m) => ({ tenant_id: t.id, module_code: m.code, enabled: m.defaultOn }))).execute();
    const admin = await findOrCreateUser(trx, adminEmail.toLowerCase(), adminName, 'temporary');
    if (admin.isOperator) throw new Error('The demo admin email must not be the Digital Breez super admin');
    await addMembership(trx, t.id, admin.userId, 'manager_admin');
    // the demo resident signs in with a known password (residents have no 2FA)
    const residentPassword = temporaryPassword();
    const res = await trx.insertInto('users').values({
      email: `demo.resident.${tag}@example.com`, full_name: OWNERS[0]![0], password_hash: await hashPassword(residentPassword), locale: 'en',
    }).returning(['id', 'email']).executeTakeFirstOrThrow();
    await trx.insertInto('memberships').values({ tenant_id: t.id, user_id: res.id, role: 'resident' }).execute();
    return { tenantId: t.id, adminUserId: admin.userId, adminTemp: admin.temporaryPassword, residentUserId: res.id, residentEmail: res.email, residentPassword };
  });

  // 2) property data and a year of activity (tenant scope, as the demo admin)
  await withScope({ userId: created.adminUserId, tenantId: created.tenantId }, async (trx) => {
    const T = created.tenantId;
    const U = created.adminUserId;
    const p = await trx.insertInto('properties').values({
      tenant_id: T, name: 'Résidence Les Flamboyants', code: 'FLAM', address: 'Avenue des Flamboyants, Quatre Bornes', district: 'Plaines Wilhems',
      bank_name: 'MCB (demo)', bank_account_name: 'Syndicat Résidence Les Flamboyants', bank_account_number: '000 123 456 789', juice_number: '5 900 0000',
      reglement_reference: 'Règlement de copropriété du 12/03/2015, modifié par l’AG du 05/06/2021',
      insurance_details: 'Multirisque immeuble — Assureur démo, police n° DEMO-2026-001, échéance 31/12/2026',
      emergency_contacts: 'Gardien : 5 900 0001 · Ascensoriste : 5 900 0002 · Plombier : 5 900 0003',
    }).returning('id').executeTakeFirstOrThrow();
    const P = p.id;
    const key = async (code: string, name: string, total: number, general = false) =>
      (await trx.insertInto('apportionment_keys').values({ tenant_id: T, property_id: P, code, name, declared_total: total, is_general: general }).returning('id').executeTakeFirstOrThrow()).id;
    const GEN = await key('GEN', 'Charges générales', 10000, true);
    const LIFTA = await key('ASC-A', 'Ascenseur bâtiment A', 1000);
    const LIFTB = await key('ASC-B', 'Ascenseur bâtiment B', 1000);
    const bA = (await trx.insertInto('buildings').values({ tenant_id: T, property_id: P, name: 'A', floors: 4 }).returning('id').executeTakeFirstOrThrow()).id;
    const bB = (await trx.insertInto('buildings').values({ tenant_id: T, property_id: P, name: 'B', floors: 4 }).returning('id').executeTakeFirstOrThrow()).id;

    // 40 apartments: 2 buildings × 4 floors × 5 units; general tantièmes add up to 10 000, lift keys to 1 000 per building
    const genWeights = [220, 260, 250, 270, 250]; // per position on a floor (sum 1 250 per floor → 10 000 over 8 floors)
    const liftWeights = [[45, 50, 50, 55], [45, 50, 50, 55]]; // by floor index, × 5 units = 1 000 per building
    const units: { id: string; ref: string; owner: number }[] = [];
    let i = 0;
    for (const [bi, building] of [[0, bA], [1, bB]] as const) {
      for (let floor = 1; floor <= 4; floor++) {
        for (let pos = 1; pos <= 5; pos++) {
          const ref = `${bi === 0 ? 'A' : 'B'}-${floor}0${pos}`;
          const u = await trx.insertInto('units').values({
            tenant_id: T, property_id: P, building_id: building, ref, unit_type: 'apartment', floor: String(floor), area_m2: 70 + genWeights[pos - 1]! / 10 + floor,
          }).returning('id').executeTakeFirstOrThrow();
          await trx.insertInto('unit_shares').values([
            { tenant_id: T, key_id: GEN, unit_id: u.id, shares: genWeights[pos - 1]! },
            { tenant_id: T, key_id: bi === 0 ? LIFTA : LIFTB, unit_id: u.id, shares: liftWeights[bi]![floor - 1]! },
          ]).execute();
          units.push({ id: u.id, ref, owner: i++ });
        }
      }
    }
    // 10 parkings attached to apartments (billed with them)
    for (let k = 0; k < 10; k++) {
      await trx.insertInto('units').values({
        tenant_id: T, property_id: P, ref: `P-${String(k + 1).padStart(2, '0')}`, unit_type: 'parking', floor: '0', area_m2: 12.5, attached_to_unit_id: units[k * 4]!.id,
      }).execute();
    }

    // residents: everyone has an owner; the first one is the demo resident login
    for (const u of units) {
      const [name, country, lang] = OWNERS[u.owner]!;
      const isDemo = u.owner === 0;
      const registered = isDemo || u.owner % 3 !== 2;
      await trx.insertInto('unit_residents').values({
        tenant_id: T, property_id: P, unit_id: u.id, full_name: name, language: lang, country,
        email: isDemo ? created.residentEmail : `owner${u.owner + 1}.${tag}@example.com`, phone: country ? null : `+230 5${String(7000000 + u.owner * 1373).slice(0, 7)}`,
        user_id: isDemo ? created.residentUserId : null,
        registered_at: registered ? new Date(Date.now() - (60 - u.owner) * 86_400_000) : null,
        invite_sent_at: isDemo || u.owner % 3 !== 0 ? new Date(Date.now() - 70 * 86_400_000) : null,
        invite_expires_at: new Date(Date.now() - 56 * 86_400_000),
      }).execute();
    }
    // the "registered" count on the dashboard uses user_id: give registered owners a login without password (cannot sign in)
    for (const u of units.filter((x) => x.owner !== 0 && x.owner % 3 !== 2)) {
      const ghost = await trx.insertInto('users').values({ email: `owner${u.owner + 1}.${tag}@example.com`, full_name: OWNERS[u.owner]![0], password_hash: null, status: 'active' }).returning('id').executeTakeFirstOrThrow();
      await trx.insertInto('memberships').values({ tenant_id: T, user_id: ghost.id, role: 'resident' }).execute();
      await trx.updateTable('unit_residents').set({ user_id: ghost.id }).where('unit_id', '=', u.id).execute();
    }

    // opening balances carried over from the previous syndic
    for (const [idx, amount] of [[6, 18_450_00], [12, 9_200_00], [33, -2_500_00]] as const) {
      await trx.insertInto('ledger_entries').values({ tenant_id: T, property_id: P, unit_id: units[idx]!.id, entry_date: '2025-12-31', kind: 'opening', description: 'Opening balance / Solde d’ouverture', amount_cents: amount, created_by: U }).execute();
    }

    // budget 2026 voted by the AGM, quarterly calls Q1–Q4 issued (no email)
    const budget = await trx.insertInto('budgets').values({
      tenant_id: T, property_id: P, label: '2026', year_start: '2026-01-01', schedule: 'quarterly', status: 'approved',
      approved_at: '2025-12-10', approval_note: 'AGO du 10/12/2025, résolution n° 6', created_by: U, reserve_cents: 0,
    }).returning('id').executeTakeFirstOrThrow();
    const lines: [string, string, number][] = [
      ['Nettoyage des parties communes', GEN, 600_000_00], ['Gardiennage / sécurité', GEN, 900_000_00], ['Jardinage', GEN, 180_000_00],
      ['Électricité des parties communes', GEN, 240_000_00], ['Eau des parties communes', GEN, 120_000_00], ['Assurance multirisque', GEN, 150_000_00],
      ['Honoraires du syndic', GEN, 360_000_00], ['Entretien ascenseur A', LIFTA, 90_000_00], ['Entretien ascenseur B', LIFTB, 90_000_00], ['Divers et imprévus', GEN, 60_000_00],
    ];
    await trx.insertInto('budget_lines').values(lines.map(([heading, keyId, amount], pos) => ({ tenant_id: T, budget_id: budget.id, heading, key_id: keyId, amount_cents: amount, position: pos }))).execute();
    const operating = lines.reduce((s, l) => s + l[2], 0);
    await trx.updateTable('budgets').set({ reserve_cents: Math.ceil(operating * 0.05) }).where('id', '=', budget.id).execute();
    for (let q = 0; q < 4; q++) {
      const c = await createDraftCall(trx, { tenantId: T, propertyId: P, budgetId: budget.id, periodIndex: q, userId: U });
      const issued = new Date(Date.UTC(2025 + (q === 0 ? 0 : 1), q === 0 ? 11 : q * 3 - 1, 15));
      await issueCall(trx, { tenantId: T, propertyId: P, callId: c.id, userId: U, notify: false, entryDate: issued.toISOString().slice(0, 10) });
      await sql`update calls set issued_at = ${issued} where id = ${c.id}::uuid`.execute(trx);
    }

    // payments over the year
    const notices = await trx.selectFrom('call_notices as n').innerJoin('calls as c', 'c.id', 'n.call_id')
      .select(['n.unit_id', 'n.amount_cents', 'n.payment_reference', 'c.period_index']).where('c.property_id', '=', P).execute();
    const methods = ['bank_transfer', 'juice', 'bank_transfer', 'cheque'] as const;
    for (const u of units) {
      const own = notices.filter((n) => n.unit_id === u.id).sort((a, b) => a.period_index! - b.period_index!);
      const unpaid = ARREARS[u.owner] ?? 0;
      const paidQuarters = 4 - unpaid;
      for (let q = 0; q < paidQuarters; q++) {
        if (q === 3 && DECLARED.includes(u.owner)) continue; // Q4 declared, not confirmed yet
        let amount = own[q]!.amount_cents;
        if (PARTIAL.has(u.owner) && q === paidQuarters - 1) amount = Math.round(amount * 0.6);
        if (PAID_AHEAD.has(u.owner) && q === 3) amount += 10_000_00;
        const day = 3 + ((u.owner * 7 + q * 5) % 20);
        await recordPayment(trx, {
          tenantId: T, propertyId: P, unitId: u.id, amountCents: amount, paidOn: `2026-${String(q * 3 + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
          method: methods[(u.owner + q) % 4]!, reference: own[q]!.payment_reference, userId: U,
        });
      }
    }
    for (const idx of DECLARED) {
      const u = units[idx]!;
      const q4 = notices.find((n) => n.unit_id === u.id && n.period_index === 3)!;
      await trx.insertInto('payment_declarations').values({
        tenant_id: T, property_id: P, unit_id: u.id, declared_by: null, amount_cents: q4.amount_cents, paid_on: `2026-11-${String(18 + idx % 8).padStart(2, '0')}`,
        method: idx % 2 ? 'juice' : 'bank_transfer', reference: q4.payment_reference, note: 'Virement fait depuis mon application bancaire',
      }).execute();
    }
    // reminders already sent to the oldest debtors
    for (const idx of [6, 12]) {
      await trx.insertInto('reminders').values({ tenant_id: T, property_id: P, unit_id: units[idx]!.id, level: 1, overdue_cents: 0, sent_to: 'demo', sent_by: U, created_at: new Date('2026-09-15') }).execute();
    }

    // incidents
    const createdResident = created.residentUserId;
    const inc = async (n: number, unitIdx: number | null, title: string, description: string, category: string, urgency: 'low' | 'normal' | 'high' | 'emergency', status: 'new' | 'acknowledged' | 'in_progress' | 'resolved', daysAgo: number, assigned: string | null, staffMsg: string | null) => {
      const at = new Date(Date.now() - daysAgo * 86_400_000);
      const owner = unitIdx === null ? null : OWNERS[units[unitIdx]!.owner]![0];
      const r = await trx.insertInto('incidents').values({
        tenant_id: T, property_id: P, unit_id: unitIdx === null ? null : units[unitIdx]!.id, number: n, reported_by: unitIdx === 0 ? createdResident : null,
        reporter_name: owner ?? 'Gardien', title, description, category, urgency, status, assigned_to: assigned, created_at: at,
        acknowledged_at: status !== 'new' ? new Date(at.getTime() + 3 * 3600_000) : null, resolved_at: status === 'resolved' ? new Date(at.getTime() + 2 * 86_400_000) : null,
      }).returning('id').executeTakeFirstOrThrow();
      if (staffMsg) {
        await trx.insertInto('incident_updates').values({ tenant_id: T, incident_id: r.id, author_id: U, author_name: 'Demo Syndic', from_staff: true, message: staffMsg, status_change: status === 'new' ? null : status, created_at: new Date(at.getTime() + 3 * 3600_000) }).execute();
      }
    };
    await inc(1, 14, 'Portail d’entrée bloqué', 'Le portail motorisé ne s’ouvre plus avec la télécommande.', 'security', 'high', 'resolved', 40, 'Portails Services (démo)', 'Le technicien a remplacé la carte électronique. Merci de votre patience.');
    await inc(2, null, 'Fuite d’eau local technique B', 'Fuite constatée au surpresseur du bâtiment B.', 'plumbing', 'high', 'in_progress', 6, 'Plomberie Express (démo)', 'Plombier sur place, pièce commandée, réparation prévue jeudi.');
    await inc(3, 22, 'Arrosage automatique déréglé', 'Les arroseurs se déclenchent à midi.', 'garden', 'low', 'acknowledged', 3, 'Jardinier', 'Le jardinier passera vendredi pour régler la programmation.');
    await inc(4, 0, 'Bruit anormal ascenseur A', 'Grincement à chaque arrêt au 2e étage.', 'lift', 'normal', 'new', 1, null, null);
    await inc(5, 31, 'Éclairage parking éteint', 'Trois lampes ne fonctionnent plus côté P-05 à P-08.', 'electricity', 'normal', 'new', 0, null, null);

    // announcements and documents
    for (const [title, body, days] of [
      ['Coupure d’eau mardi 9h–12h', 'La CWA nous informe d’une coupure d’eau mardi de 9h à 12h pour travaux sur le réseau. Merci de prévoir vos réserves.', 2],
      ['Saison cyclonique 2026–2027', 'Rappel : rentrez le mobilier de balcon dès l’alerte de classe 2 et vérifiez vos volets. Le gardien reste joignable au 5 900 0001.', 12],
      ['Assemblée générale annuelle', 'L’AGO se tiendra le 12 décembre 2026 à 18h30 dans la salle commune. Convocation et documents suivront.', 20],
    ] as const) {
      await trx.insertInto('announcements').values({ tenant_id: T, property_id: P, title, body, send_email: false, created_by: U, published_at: new Date(Date.now() - days * 86_400_000) }).execute();
    }
    await addDocument(trx, T, P, U, 'Règlement de copropriété (extrait)', 'reglement', [
      'Article 1 — Objet : le présent règlement régit la Résidence Les Flamboyants, composée de deux bâtiments A et B.',
      'Article 12 — Charges générales : réparties selon les tantièmes de la clé GEN (total 10 000).',
      'Article 13 — Charges d’ascenseur : réparties par bâtiment selon les clés ASC-A et ASC-B (total 1 000 chacune).',
    ]);
    await addDocument(trx, T, P, U, 'Procès-verbal AGO 10-12-2025', 'minutes', [
      'Résolution 6 — Budget 2026 : approuvé à la majorité de l’article 664-34 (budget de fonctionnement Rs 2 790 000, fonds de prévoyance 5 %).',
      'Résolution 7 — Appels trimestriels exigibles le premier jour de chaque trimestre (art. 664-75).',
    ]);
    await addDocument(trx, T, P, U, 'Attestation assurance 2026', 'insurance', ['Police multirisque immeuble n° DEMO-2026-001, valable du 01/01/2026 au 31/12/2026.']);

    // next year's budget prepared as a draft (copy of 2026)
    const b27 = await trx.insertInto('budgets').values({ tenant_id: T, property_id: P, label: '2027', year_start: '2027-01-01', schedule: 'quarterly', created_by: U, reserve_cents: Math.ceil(operating * 1.04 * 0.05) }).returning('id').executeTakeFirstOrThrow();
    await trx.insertInto('budget_lines').values(lines.map(([heading, keyId, amount], pos) => ({ tenant_id: T, budget_id: b27.id, heading, key_id: keyId, amount_cents: Math.round(amount * 1.04), position: pos }))).execute();
  });

  return { tenantId: created.tenantId, adminEmail, adminTemporaryPassword: created.adminTemp, residentEmail: created.residentEmail, residentPassword: created.residentPassword };
}
