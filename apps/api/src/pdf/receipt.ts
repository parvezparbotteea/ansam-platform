import PDFDocument from 'pdfkit';
import { config } from '../config.js';
import { formatDateFr, formatRs } from '../messages.js';

export interface ReceiptPdfData {
  lang: 'en' | 'fr';
  managerName: string;
  propertyName: string;
  receiptNumber: number;
  propertyCode: string;
  unitRef: string;
  payerName: string | null;
  amount: number;
  paidOn: string;
  method: string;
  reference: string | null;
  allocations: { label: string; amount: number }[];
  credit: number;
  issuedOn: string;
  reversed: boolean;
}

const METHOD: Record<'en' | 'fr', Record<string, string>> = {
  en: { bank_transfer: 'Bank transfer', juice: 'Juice', cheque: 'Cheque', cash: 'Cash', other: 'Other' },
  fr: { bank_transfer: 'Virement', juice: 'Juice', cheque: 'Chèque', cash: 'Espèces', other: 'Autre' },
};
const T = {
  en: { title: 'RECEIPT', no: 'Receipt no.', unit: 'Unit', from: 'Received from', date: 'Payment date', method: 'Method', ref: 'Reference', amount: 'Amount received', settles: 'Settles', credit: 'Left as credit on the account', reversed: 'CANCELLED', issued: 'Issued on' },
  fr: { title: 'REÇU', no: 'Reçu n°', unit: 'Lot', from: 'Reçu de', date: 'Date du paiement', method: 'Mode', ref: 'Référence', amount: 'Montant reçu', settles: 'Imputé sur', credit: 'Reste au crédit du compte', reversed: 'ANNULÉ', issued: 'Émis le' },
};

export function renderReceiptPdf(d: ReceiptPdfData): Promise<Buffer> {
  const t = T[d.lang];
  const doc = new PDFDocument({ size: 'A5', layout: 'landscape', margin: 36, info: { Title: `${t.title} ${d.receiptNumber}`, Author: d.managerName, Creator: config.APP_NAME } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  const green = '#0b6e4f';
  const grey = '#5f6b7a';
  if (d.reversed) {
    doc.save().rotate(-20, { origin: [300, 210] }).fontSize(60).fillColor('#e03131').opacity(0.15).text(t.reversed, 60, 180, { width: 480, align: 'center' }).restore().opacity(1);
  }
  doc.fillColor(green).font('Helvetica-Bold').fontSize(14).text(d.managerName, 36, 36);
  doc.fillColor(grey).font('Helvetica').fontSize(9).text(d.propertyName, 36, 54);
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(18).text(t.title, 300, 36, { width: 259, align: 'right' });
  doc.font('Helvetica').fontSize(10).text(`${t.no} ${d.propertyCode}-R${String(d.receiptNumber).padStart(4, '0')}`, 300, 60, { width: 259, align: 'right' });
  doc.moveTo(36, 82).lineTo(559, 82).strokeColor('#d0d7de').stroke();
  const rows: [string, string][] = [
    [t.unit, d.unitRef], [t.from, d.payerName ?? '—'], [t.date, formatDateFr(d.paidOn)],
    [t.method, METHOD[d.lang][d.method] ?? d.method], [t.ref, d.reference ?? '—'], [t.issued, formatDateFr(d.issuedOn)],
  ];
  rows.forEach(([k, v], i) => {
    const x = i % 2 === 0 ? 36 : 300;
    const y = 94 + Math.floor(i / 2) * 18;
    doc.fillColor(grey).fontSize(9).font('Helvetica').text(k, x, y, { width: 95 });
    doc.fillColor('#000').fontSize(10).font('Helvetica-Bold').text(v, x + 95, y - 1, { width: 160, height: 14, ellipsis: true });
  });
  doc.rect(36, 152, 523, 34).fill('#eef6f2');
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(12).text(t.amount, 48, 163).text(formatRs(d.amount), 300, 163, { width: 247, align: 'right' });
  let y = 198;
  if (d.allocations.length) {
    doc.font('Helvetica-Bold').fontSize(9).fillColor(grey).text(t.settles, 36, y);
    y += 14;
    for (const a of d.allocations.slice(0, 8)) {
      doc.font('Helvetica').fillColor('#000').fontSize(9).text(a.label, 48, y, { width: 380 }).text(formatRs(a.amount), 430, y, { width: 129, align: 'right' });
      y += 13;
    }
  }
  if (d.credit > 0) doc.font('Helvetica').fontSize(9).fillColor('#000').text(t.credit, 48, y + 4, { width: 380 }).text(formatRs(d.credit), 430, y + 4, { width: 129, align: 'right' });
  doc.fillColor(grey).fontSize(7.5).text(config.APP_NAME, 36, 385, { width: 523, align: 'center' });
  doc.end();
  return done;
}
