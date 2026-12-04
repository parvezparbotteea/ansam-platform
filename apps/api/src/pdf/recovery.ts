import PDFDocument from 'pdfkit';
import { config } from '../config.js';
import type { EtatDateFigures } from '../finance/recovery.js';
import { formatDateFr, formatRs } from '../messages.js';

const GREEN = '#0b6e4f';
const GREY = '#5f6b7a';
const L = 50;
const W = 495;

export function start(title: string, author: string) {
  const doc = new PDFDocument({ size: 'A4', margin: L, info: { Title: title, Author: author, Creator: config.APP_NAME } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  return { doc, done };
}

export function header(doc: PDFKit.PDFDocument, managerName: string, propertyName: string) {
  doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(15).text(managerName, L, 46);
  doc.fillColor(GREY).font('Helvetica').fontSize(9).text(propertyName, L, 66);
  doc.moveTo(L, 84).lineTo(L + W, 84).strokeColor('#d0d7de').stroke();
}

/** Small footer at the bottom of the page, without starting a new page. */
export function footer(doc: PDFKit.PDFDocument) {
  doc.page.margins.bottom = 0;
  doc.fillColor(GREY).font('Helvetica').fontSize(7.5).text(config.APP_NAME, L, 812, { width: W, align: 'center', lineBreak: false });
}

function row(doc: PDFKit.PDFDocument, label: string, amount: string, opts: { bold?: boolean; indent?: number } = {}) {
  const y = doc.y;
  doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9.5).fillColor('#000')
    .text(label, L + (opts.indent ?? 0), y, { width: 360 - (opts.indent ?? 0) })
    .text(amount, L + 360, y, { width: W - 360, align: 'right' });
  doc.moveDown(0.3);
}

// ---------------------------------------------------------------- formal demand letter (mise en demeure)
export interface DemandPdfData {
  lang: 'en' | 'fr'; managerName: string; propertyName: string; propertyCode: string; number: number; issuedOn: string; deadlineOn: string;
  addressee: string; address: string | null; unitRef: string; items: { description: string; dueOn: string; amount: number }[]; fee: number;
  interestRateBp: number; interestFromDemand: boolean; reference: string;
  pay: { bankName: string | null; accountName: string | null; accountNumber: string | null; juiceNumber: string | null };
  registeredPostRef: string | null;
}

export function renderDemandPdf(d: DemandPdfData): Promise<Buffer> {
  const fr = d.lang === 'fr';
  const no = `${d.propertyCode}-MED-${String(d.number).padStart(3, '0')}`;
  const { doc, done } = start(fr ? `Mise en demeure ${no}` : `Formal demand ${no}`, d.managerName);
  header(doc, d.managerName, d.propertyName);
  doc.font('Helvetica').fontSize(10).fillColor('#000').text(d.addressee, 320, 110, { width: 225 });
  if (d.address) doc.text(d.address, { width: 225 });
  doc.text(`${fr ? 'Lot' : 'Unit'} ${d.unitRef}`, { width: 225 });
  doc.fontSize(9).fillColor(GREY).text(`${fr ? 'Le' : 'Date:'} ${formatDateFr(d.issuedOn)}`, 320, doc.y + 12, { width: 225 });
  doc.y = Math.max(doc.y, 190) + 14;
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(10)
    .text(fr ? 'LETTRE RECOMMANDÉE AVEC AVIS DE RÉCEPTION' : 'REGISTERED LETTER WITH ACKNOWLEDGEMENT OF RECEIPT', L, doc.y);
  if (d.registeredPostRef) doc.font('Helvetica').fontSize(9).text(`${fr ? 'N° d’envoi' : 'Posting no.'} ${d.registeredPostRef}`);
  doc.moveDown(0.6).font('Helvetica-Bold').fontSize(13).text(fr ? `MISE EN DEMEURE N° ${no}` : `FORMAL DEMAND No. ${no}`);
  doc.moveDown(0.8).font('Helvetica').fontSize(10);
  const total = d.items.reduce((s, i) => s + i.amount, 0);
  const p = (txt: string) => doc.text(txt, L, doc.y, { width: W, align: 'justify' }).moveDown(0.6);
  p(fr ? 'Madame, Monsieur,' : 'Dear Sir or Madam,');
  p(fr
    ? `En qualité de syndic de la copropriété ${d.propertyName}, nous constatons que, malgré nos précédents rappels, les sommes suivantes restent impayées sur le compte du lot ${d.unitRef} :`
    : `As managing agent (syndic) of ${d.propertyName}, we note that, despite our previous reminders, the following amounts remain unpaid on the account of unit ${d.unitRef}:`);
  doc.moveDown(0.2);
  for (const i of d.items) row(doc, `${i.description} — ${fr ? 'échéance' : 'due'} ${formatDateFr(i.dueOn)}`, formatRs(i.amount), { indent: 12 });
  if (d.fee > 0) row(doc, fr ? 'Frais de mise en demeure' : 'Formal demand costs', formatRs(d.fee), { indent: 12 });
  doc.moveTo(L + 360, doc.y).lineTo(L + W, doc.y).strokeColor('#d0d7de').stroke();
  doc.moveDown(0.3);
  row(doc, fr ? 'TOTAL À PAYER' : 'TOTAL TO PAY', formatRs(total + d.fee), { bold: true });
  doc.moveDown(0.6).font('Helvetica').fontSize(10);
  p(fr
    ? `Par la présente, nous vous mettons en demeure de régler la somme de ${formatRs(total + d.fee)} au plus tard le ${formatDateFr(d.deadlineOn)}.`
    : `We hereby formally demand payment of ${formatRs(total + d.fee)} by ${formatDateFr(d.deadlineOn)} at the latest.`);
  if (d.interestRateBp > 0) {
    const rate = (d.interestRateBp / 100).toLocaleString(fr ? 'fr-FR' : 'en-US', { maximumFractionDigits: 2 });
    p(fr
      ? `Conformément à l’article 664-77 du Code Civil et au règlement de copropriété, ces sommes portent intérêt au taux de ${rate} % l’an${d.interestFromDemand ? ' à compter de la présente mise en demeure' : ''}, jusqu’à complet paiement.`
      : `Under article 664-77 of the Civil Code and the co-ownership rules, these amounts bear interest at ${rate} % a year${d.interestFromDemand ? ' from this formal demand' : ''} until paid in full.`);
  }
  p(fr
    ? 'À défaut de paiement dans ce délai, le syndicat des copropriétaires se réserve le droit d’engager sans autre avis une procédure judiciaire de recouvrement, dont les frais resteront à votre charge.'
    : 'Failing payment within this time, the syndicate of co-owners reserves the right to start legal recovery proceedings without further notice, at your cost.');
  const pay = [`${fr ? 'Référence à indiquer' : 'Reference to quote'} : ${d.reference}`];
  if (d.pay.accountNumber) pay.push(`${fr ? 'Virement' : 'Bank transfer'} : ${[d.pay.bankName, d.pay.accountName, d.pay.accountNumber].filter(Boolean).join(' · ')}`);
  if (d.pay.juiceNumber) pay.push(`Juice : ${d.pay.juiceNumber}`);
  doc.rect(L, doc.y, W, 16 + pay.length * 13).fill('#eef6f2');
  doc.fillColor('#000').fontSize(9.5);
  let y = doc.y + 8;
  for (const l of pay) { doc.text(l, L + 10, y, { width: W - 20 }); y += 13; }
  doc.y = y + 16;
  p(fr ? 'Si vous avez réglé ces sommes entre-temps, nous vous prions de ne pas tenir compte de la présente.' : 'If you have paid these amounts in the meantime, please disregard this letter.');
  p(fr ? 'Veuillez agréer, Madame, Monsieur, l’expression de nos salutations distinguées.' : 'Yours faithfully,');
  doc.moveDown(0.8).font('Helvetica-Bold').text(fr ? `Le syndic — ${d.managerName}` : `The syndic — ${d.managerName}`);
  footer(doc);
  doc.end();
  return done;
}

// ---------------------------------------------------------------- état daté (statement for the sale of a unit)
const UNIT_FR: Record<string, string> = { apartment: 'appartement', villa: 'villa', shop: 'commerce', office: 'bureau', parking: 'parking', storage: 'cave / débarras', plot: 'terrain', other: 'autre' };
const UNIT_EN: Record<string, string> = { apartment: 'apartment', villa: 'villa', shop: 'shop', office: 'office', parking: 'parking', storage: 'storage', plot: 'plot', other: 'other' };
export interface EtatDatePdfData {
  lang: 'en' | 'fr'; managerName: string; propertyName: string; propertyCode: string; address: string | null; number: number; unitRef: string; unitType: string;
  requestedBy: string; sellerName: string; buyerName: string | null; saleDate: string | null; issuedOn: string; f: EtatDateFigures;
}

export function renderEtatDatePdf(d: EtatDatePdfData): Promise<Buffer> {
  const fr = d.lang === 'fr';
  const no = `${d.propertyCode}-ED-${String(d.number).padStart(3, '0')}`;
  const { doc, done } = start(fr ? `État daté ${no}` : `Statement for sale ${no}`, d.managerName);
  header(doc, d.managerName, d.propertyName + (d.address ? ` — ${d.address}` : ''));
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(15).text(fr ? 'ÉTAT DATÉ' : 'STATEMENT FOR THE SALE OF A UNIT (ÉTAT DATÉ)', L, 100);
  doc.font('Helvetica').fontSize(9).fillColor(GREY).text(`${no} · ${fr ? 'arrêté au' : 'as at'} ${formatDateFr(d.f.asOf)} · ${fr ? 'art. 664-78 du Code Civil' : 'art. 664-78 Civil Code'}`);
  doc.moveDown(0.8).fillColor('#000').fontSize(9.5);
  const info: [string, string][] = [
    [fr ? 'Lot' : 'Unit', `${d.unitRef} (${(fr ? UNIT_FR : UNIT_EN)[d.unitType] ?? d.unitType})`], [fr ? 'Vendeur' : 'Seller', d.sellerName],
    [fr ? 'Acquéreur' : 'Buyer', d.buyerName ?? '—'], [fr ? 'Date de vente prévue' : 'Expected sale date', d.saleDate ? formatDateFr(d.saleDate) : '—'],
    [fr ? 'Demandé par' : 'Requested by', d.requestedBy],
  ];
  for (const [k, v] of info) { const y = doc.y; doc.fillColor(GREY).text(k, L, y, { width: 130 }); doc.fillColor('#000').text(v, L + 130, y, { width: W - 130 }); doc.moveDown(0.2); }

  const section = (title: string) => { doc.moveDown(0.8).font('Helvetica-Bold').fontSize(11).fillColor(GREEN).text(title, L, doc.y).moveDown(0.3).fillColor('#000'); };
  const f = d.f;
  section(fr ? '1. Sommes dues par le vendeur au syndicat' : '1. Amounts owed by the seller to the syndicate');
  if (!f.owedBySeller.overdue.length && !f.owedBySeller.notDue.length) row(doc, fr ? 'Aucune somme due' : 'Nothing owed', formatRs(0), { indent: 12 });
  if (f.owedBySeller.overdue.length) {
    doc.font('Helvetica-Oblique').fontSize(9).text(fr ? 'Échues et impayées :' : 'Due and unpaid:', L + 6).moveDown(0.2);
    for (const l of f.owedBySeller.overdue) row(doc, `${l.description} — ${formatDateFr(l.due)}`, formatRs(l.outstanding), { indent: 12 });
  }
  if (f.owedBySeller.notDue.length) {
    doc.font('Helvetica-Oblique').fontSize(9).text(fr ? 'Appelées, non encore échues :' : 'Called, not yet due:', L + 6).moveDown(0.2);
    for (const l of f.owedBySeller.notDue) row(doc, `${l.description} — ${formatDateFr(l.due)}`, formatRs(l.outstanding), { indent: 12 });
  }
  row(doc, fr ? 'Total dû par le vendeur' : 'Total owed by the seller', formatRs(f.owedBySeller.totalCents), { bold: true });

  section(fr ? '2. Sommes dues par le syndicat au vendeur' : '2. Amounts owed by the syndicate to the seller');
  row(doc, fr ? 'Avances et crédit du compte' : 'Advances and account credit', formatRs(f.owedToSeller.creditCents), { indent: 12 });

  section(fr ? '3. Sommes qui seront à la charge de l’acquéreur' : '3. Amounts the buyer will have to pay');
  if (f.upcoming) {
    row(doc, fr
      ? `Appels restant à émettre sur le budget ${f.upcoming.label} : ${f.upcoming.periodsLeft} × ${formatRs(f.upcoming.perPeriod)} (estimation)`
      : `Calls still to be issued under the ${f.upcoming.label} budget: ${f.upcoming.periodsLeft} × ${formatRs(f.upcoming.perPeriod)} (estimate)`, formatRs(f.upcoming.total), { indent: 12 });
  } else row(doc, fr ? 'Aucun appel restant connu à ce jour' : 'No further call known to date', '—', { indent: 12 });
  doc.font('Helvetica').fontSize(8.5).fillColor(GREY).text(fr
    ? 'Ainsi que la régularisation de l’exercice en cours et toute dépense votée après la date du présent état.'
    : 'Plus the year-end adjustment of the current year and any expense voted after the date of this statement.', L + 12, doc.y, { width: W - 12 }).fillColor('#000');

  section(fr ? '4. Fonds de prévoyance' : '4. Reserve fund (fonds de prévoyance)');
  row(doc, fr ? 'Cotisations appelées pour ce lot (attachées au lot, non remboursables au vendeur)' : 'Contributions called for this unit (attached to the unit, not refunded to the seller)', formatRs(f.reserveCents), { indent: 12 });

  section(fr ? '5. Procédures en cours' : '5. Proceedings in progress');
  if (!f.procedures.demands.length && !f.procedures.plan) doc.font('Helvetica').fontSize(9.5).text(fr ? 'Aucune.' : 'None.', L + 12);
  for (const m of f.procedures.demands) {
    row(doc, fr
      ? `Mise en demeure n° ${m.number} du ${formatDateFr(m.issuedOn)}${m.status === 'lawyer' ? ` — transmise à l’avocat${m.lawyer ? ` (${m.lawyer})` : ''}` : ''}`
      : `Formal demand no. ${m.number} of ${formatDateFr(m.issuedOn)}${m.status === 'lawyer' ? ` — handed to a lawyer${m.lawyer ? ` (${m.lawyer})` : ''}` : ''}`, formatRs(m.remaining), { indent: 12 });
  }
  if (f.procedures.plan) row(doc, fr ? `Échéancier de paiement en cours${f.procedures.plan.late ? ' (en retard)' : ''}` : `Payment plan in progress${f.procedures.plan.late ? ' (late)' : ''}`, formatRs(f.procedures.plan.remainingCents), { indent: 12 });

  doc.moveDown(1).font('Helvetica').fontSize(8.5).fillColor(GREY).text(fr
    ? 'Le syndic dispose d’un délai de 15 jours à compter de la notification de la vente pour former opposition au versement du prix, pour les sommes restant dues par le vendeur (art. 664-79 du Code Civil). Montants en roupies mauriciennes.'
    : 'The syndic has 15 days from the notice of the sale to object to the payment of the price, for the amounts still owed by the seller (art. 664-79 Civil Code). Amounts in Mauritian rupees.', L, doc.y, { width: W, align: 'justify' });
  doc.moveDown(1).fillColor('#000').font('Helvetica-Bold').fontSize(10).text(`${fr ? 'Établi le' : 'Issued on'} ${formatDateFr(d.issuedOn)} — ${fr ? 'le syndic' : 'the syndic'}, ${d.managerName}`);
  footer(doc);
  doc.end();
  return done;
}
