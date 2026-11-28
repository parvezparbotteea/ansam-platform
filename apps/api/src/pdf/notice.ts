import PDFDocument from 'pdfkit';
import { config } from '../config.js';
import { formatDateFr, formatRs, type PayTo } from '../messages.js';

export interface NoticePdfData {
  lang: 'en' | 'fr';
  managerName: string;
  managerContact: string | null;
  propertyName: string;
  propertyAddress: string | null;
  callNumber: number;
  callTitle: string;
  periodStart: string | null;
  periodEnd: string | null;
  issuedOn: string;
  dueDate: string;
  unitRef: string;
  residentName: string | null;
  lines: { label: string; keyCode: string; unitRef: string; amount: number }[];
  amount: number;
  balanceBefore: number;
  reference: string;
  pay: PayTo;
  status: 'draft' | 'issued' | 'cancelled';
}

const T = {
  en: {
    title: 'CALL FOR FUNDS', unit: 'Unit', owner: 'Owner', period: 'Period', issued: 'Issued on', due: 'Due date', no: 'Call no.',
    detail: 'Detail', key: 'Key', amount: 'Amount', total: 'Amount of this call', before: 'Balance before this call', after: 'Total balance due',
    howToPay: 'How to pay', ref: 'Payment reference (always quote it)', bank: 'Bank transfer', juice: 'Juice', direct: 'Pay directly to the bank account of the property.',
    operating: 'Charges', reserve: 'Fonds de prévoyance (reserve fund)', draft: 'DRAFT — NOT ISSUED', cancelled: 'CANCELLED',
    footer: 'Contributions due on the first day of the period (Code Civil Mauricien, art. 664-75).',
  },
  fr: {
    title: 'APPEL DE FONDS', unit: 'Lot', owner: 'Copropriétaire', period: 'Période', issued: 'Émis le', due: 'Échéance', no: 'Appel n°',
    detail: 'Détail', key: 'Clé', amount: 'Montant', total: 'Montant de cet appel', before: 'Solde avant cet appel', after: 'Solde total dû',
    howToPay: 'Comment payer', ref: 'Référence de paiement (à toujours indiquer)', bank: 'Virement bancaire', juice: 'Juice', direct: 'Paiement directement sur le compte bancaire de la copropriété.',
    operating: 'Charges', reserve: 'Fonds de prévoyance', draft: 'BROUILLON — NON ÉMIS', cancelled: 'ANNULÉ',
    footer: 'Provisions exigibles le premier jour de la période (Code Civil Mauricien, art. 664-75).',
  },
};

export function noticeLabels(lang: 'en' | 'fr') {
  return { operating: T[lang].operating, reserve: T[lang].reserve };
}

/** Render a call notice as a PDF (A4). The notice is rebuilt from stored, immutable data. */
export function renderNoticePdf(d: NoticePdfData): Promise<Buffer> {
  const t = T[d.lang];
  const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `${t.title} ${d.callTitle} ${d.unitRef}`, Author: d.managerName, Creator: config.APP_NAME } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const green = '#0b6e4f';
  const grey = '#5f6b7a';

  if (d.status !== 'issued') {
    doc.save().rotate(-30, { origin: [300, 420] }).fontSize(54).fillColor('#e03131').opacity(0.15)
      .text(d.status === 'draft' ? t.draft : t.cancelled, 40, 400, { width: 520, align: 'center' }).restore().opacity(1);
  }

  // header
  doc.fillColor(green).fontSize(16).font('Helvetica-Bold').text(d.managerName, 50, 50);
  doc.fillColor(grey).fontSize(9).font('Helvetica').text(d.managerContact ?? '', 50, 70);
  doc.fillColor('#000').fontSize(20).font('Helvetica-Bold').text(t.title, 300, 50, { width: 245, align: 'right' });
  doc.fontSize(10).font('Helvetica').text(`${d.propertyName}`, 300, 76, { width: 245, align: 'right' });
  if (d.propertyAddress) doc.fillColor(grey).fontSize(9).text(d.propertyAddress, 300, 90, { width: 245, align: 'right' });

  // info block
  const y0 = 125;
  doc.moveTo(50, y0).lineTo(545, y0).strokeColor('#d0d7de').stroke();
  const info: [string, string][] = [
    [t.unit, d.unitRef], [t.owner, d.residentName ?? '—'], [t.no, `${d.callNumber} — ${d.callTitle}`],
    [t.period, d.periodStart && d.periodEnd ? `${formatDateFr(d.periodStart)} – ${formatDateFr(d.periodEnd)}` : '—'],
    [t.issued, formatDateFr(d.issuedOn)], [t.due, formatDateFr(d.dueDate)],
  ];
  info.forEach(([k, v], i) => {
    const col = i % 2 === 0 ? 50 : 300;
    const y = y0 + 12 + Math.floor(i / 2) * 18;
    doc.fillColor(grey).fontSize(9).font('Helvetica').text(k, col, y, { width: 90 });
    doc.fillColor('#000').fontSize(10).font('Helvetica-Bold').text(v, col + 90, y - 1, { width: 155, height: 14, ellipsis: true });
  });

  // detail table
  let y = y0 + 80;
  doc.fillColor('#000').fontSize(11).font('Helvetica-Bold').text(t.detail, 50, y);
  y += 18;
  doc.rect(50, y, 495, 18).fill('#eef6f2');
  doc.fillColor('#000').fontSize(9).font('Helvetica-Bold');
  doc.text(t.detail, 56, y + 5, { width: 250 }).text(t.unit, 306, y + 5, { width: 60 }).text(t.key, 370, y + 5, { width: 60 })
    .text(t.amount, 430, y + 5, { width: 109, align: 'right' });
  y += 22;
  doc.font('Helvetica').fontSize(9);
  for (const l of d.lines) {
    if (y > 700) { doc.addPage(); y = 50; }
    doc.fillColor('#000').text(l.label, 56, y, { width: 250 }).text(l.unitRef, 306, y, { width: 60 }).text(l.keyCode, 370, y, { width: 60 })
      .text(formatRs(l.amount), 430, y, { width: 109, align: 'right' });
    y += 15;
  }
  doc.moveTo(50, y + 2).lineTo(545, y + 2).strokeColor('#d0d7de').stroke();
  y += 10;
  const totals: [string, number, boolean][] = [[t.total, d.amount, true], [t.before, d.balanceBefore, false], [t.after, d.balanceBefore + d.amount, true]];
  for (const [label, value, bold] of totals) {
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor('#000')
      .text(label, 250, y, { width: 175, align: 'right' }).text(formatRs(value), 430, y, { width: 109, align: 'right' });
    y += 16;
  }

  // how to pay
  y += 14;
  doc.rect(50, y, 495, 98).strokeColor(green).lineWidth(1.2).stroke();
  doc.fillColor(green).font('Helvetica-Bold').fontSize(11).text(t.howToPay, 62, y + 10);
  doc.fillColor('#000').font('Helvetica').fontSize(9).text(t.ref, 62, y + 30);
  doc.font('Helvetica-Bold').fontSize(16).text(d.reference, 62, y + 42);
  const payParts: string[] = [];
  if (d.pay.accountNumber) payParts.push(`${t.bank}: ${[d.pay.bankName, d.pay.accountName, d.pay.accountNumber].filter(Boolean).join(' · ')}`);
  if (d.pay.juiceNumber) payParts.push(`${t.juice}: ${d.pay.juiceNumber}`);
  doc.font('Helvetica').fontSize(9).text(payParts.join('\n') || '—', 300, y + 30, { width: 235 });
  doc.fillColor(grey).fontSize(8).text(t.direct, 62, y + 78, { width: 470 });

  doc.fillColor(grey).fontSize(7.5).text(`${t.footer}  ·  ${config.APP_NAME}`, 50, 780, { width: 495, align: 'center' });
  doc.end();
  return done;
}
