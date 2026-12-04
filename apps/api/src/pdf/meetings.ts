import PDFDocument from 'pdfkit';
import { config } from '../config.js';
import type { Majority } from '../db/types.js';
import { MAJORITY_ARTICLE, type Tally } from '../meetings/engine.js';

const GREEN = '#0b6e4f';
const GREY = '#5f6b7a';
const L = 50;
const W = 495;

function begin(title: string, author: string) {
  const doc = new PDFDocument({ size: 'A4', margin: L, bufferPages: true, info: { Title: title, Author: author, Creator: config.APP_NAME } });
  const chunks: Buffer[] = [];
  doc.on('data', (c: Buffer) => chunks.push(c));
  const done = new Promise<Buffer>((resolve) => doc.on('end', () => resolve(Buffer.concat(chunks))));
  return { doc, done };
}

function head(doc: PDFKit.PDFDocument, managerName: string, propertyName: string) {
  doc.fillColor(GREEN).font('Helvetica-Bold').fontSize(15).text(managerName, L, 46);
  doc.fillColor(GREY).font('Helvetica').fontSize(9).text(propertyName, L, 66);
  doc.moveTo(L, 84).lineTo(L + W, 84).strokeColor('#d0d7de').stroke();
  doc.y = 100;
}

/** Page numbers on every page, written at the end (pages are buffered). */
function finish(doc: PDFKit.PDFDocument, fr: boolean) {
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.fillColor(GREY).font('Helvetica').fontSize(7.5)
      .text(`${config.APP_NAME} — ${fr ? 'page' : 'page'} ${i + 1}/${range.count}`, L, 812, { width: W, align: 'center', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
  doc.end();
}

export const MAJORITY_LABEL: Record<Majority, [string, string]> = {
  none: ['Information, no vote', 'Information, sans vote'],
  simple: ['Simple majority', 'Majorité simple'],
  absolute: ['Absolute majority', 'Majorité absolue'],
  double: ['Double majority', 'Double majorité'],
  unanimity: ['Unanimity', 'Unanimité'],
};
export function majorityText(m: Majority, fr: boolean) {
  const a = MAJORITY_ARTICLE[m];
  return `${MAJORITY_LABEL[m][fr ? 1 : 0]}${a ? ` (art. ${a})` : ''}`;
}

const para = (doc: PDFKit.PDFDocument, txt: string, opts: { size?: number; bold?: boolean; color?: string; gap?: number } = {}) => {
  doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size ?? 10).fillColor(opts.color ?? '#000').text(txt, L, doc.y, { width: W, align: 'left' });
  doc.moveDown(opts.gap ?? 0.5);
};

// ---------------------------------------------------------------- notice (convocation) with the proxy form
export interface NoticePdfData {
  lang: 'en' | 'fr'; managerName: string; propertyName: string; address: string | null; number: number; kind: 'ordinary' | 'extraordinary';
  when: string; location: string | null; videoUrl: string | null; remoteUntil: string | null; sentOn: string;
  items: { position: number; title: string; body: string | null; majority: Majority; keyName: string | null }[];
  documents: string[]; proxyMax: number; proxyFreePct: number;
}

export function renderNoticePdf(d: NoticePdfData): Promise<Buffer> {
  const fr = d.lang === 'fr';
  const kind = fr ? (d.kind === 'ordinary' ? 'ASSEMBLÉE GÉNÉRALE ORDINAIRE' : 'ASSEMBLÉE GÉNÉRALE EXTRAORDINAIRE') : (d.kind === 'ordinary' ? 'ORDINARY GENERAL MEETING' : 'EXTRAORDINARY GENERAL MEETING');
  const { doc, done } = begin(fr ? `Convocation AG ${d.number}` : `Notice of meeting ${d.number}`, d.managerName);
  head(doc, d.managerName, d.propertyName);
  para(doc, fr ? `CONVOCATION — ${kind} N° ${d.number}` : `NOTICE — ${kind} No. ${d.number}`, { size: 13, bold: true, gap: 0.8 });
  para(doc, fr ? `Copropriété ${d.propertyName}${d.address ? `, ${d.address}` : ''}` : `Co-ownership ${d.propertyName}${d.address ? `, ${d.address}` : ''}`);
  para(doc, fr ? `Madame, Monsieur, en qualité de syndic, nous vous convoquons à l'assemblée générale des copropriétaires qui se tiendra le ${d.when}${d.location ? `, ${d.location}` : ''}.`
    : `Dear co-owner, as managing agent we convene you to the general meeting of the co-owners, to be held on ${d.when}${d.location ? `, ${d.location}` : ''}.`);
  if (d.videoUrl) para(doc, `${fr ? 'Lien de la réunion' : 'Meeting link'}: ${d.videoUrl}`);
  para(doc, fr ? 'ORDRE DU JOUR' : 'AGENDA', { bold: true, gap: 0.4 });
  for (const i of d.items) {
    para(doc, `${i.position}. ${i.title}`, { bold: true, gap: 0.15 });
    if (i.body) para(doc, i.body, { size: 9.5, gap: 0.15 });
    para(doc, `${majorityText(i.majority, fr)}${i.keyName ? ` — ${fr ? 'clé' : 'key'} ${i.keyName}` : ''}`, { size: 8.5, color: GREY, gap: 0.5 });
  }
  if (d.documents.length) {
    para(doc, fr ? 'DOCUMENTS JOINTS (espace résidents)' : 'MEETING DOCUMENTS (residents\' portal)', { bold: true, gap: 0.3 });
    for (const t of d.documents) para(doc, `• ${t}`, { size: 9.5, gap: 0.15 });
    doc.moveDown(0.4);
  }
  para(doc, fr ? 'COMMENT VOTER' : 'HOW TO VOTE', { bold: true, gap: 0.3 });
  para(doc, fr ? '• En personne à l\'assemblée.' : '• In person at the meeting.', { size: 9.5, gap: 0.15 });
  para(doc, fr ? `• Par un mandataire de votre choix (pouvoir ci-après ou dans votre espace résidents). Le syndic, son conjoint et ses préposés ne peuvent pas recevoir de pouvoir. Un mandataire ne peut détenir plus de ${d.proxyMax} pouvoirs, sauf si le total de ses voix ne dépasse pas ${d.proxyFreePct} % des voix (art. 664-32).`
    : `• Through a proxy holder of your choice (form below or in your residents' portal). The managing agent, its spouse and its staff cannot hold proxies. A holder cannot hold more than ${d.proxyMax} proxies unless their total votes stay within ${d.proxyFreePct} % of the votes (art. 664-32).`, { size: 9.5, gap: 0.15 });
  if (d.remoteUntil) {
    para(doc, fr ? `• À distance dans votre espace résidents, jusqu'au ${d.remoteUntil}, confirmé par un code à usage unique envoyé par email. Un vote à distance sur une résolution amendée en séance n'est pas pris en compte.`
      : `• Remotely in your residents' portal, until ${d.remoteUntil}, confirmed by a one-time code sent by email. A remote vote on a resolution amended during the meeting is not counted.`, { size: 9.5, gap: 0.15 });
  }
  doc.moveDown(0.4);
  para(doc, `${fr ? 'Fait le' : 'Dated'} ${d.sentOn} — ${d.managerName}, ${fr ? 'syndic' : 'managing agent'}`, { size: 9.5, color: GREY });

  // proxy form
  doc.addPage();
  head(doc, d.managerName, d.propertyName);
  para(doc, fr ? `POUVOIR — AG N° ${d.number}` : `PROXY FORM — MEETING No. ${d.number}`, { size: 13, bold: true, gap: 0.8 });
  const line = (label: string) => { para(doc, `${label} ......................................................................................`, { gap: 0.6 }); };
  line(fr ? 'Je soussigné(e)' : 'I, the undersigned');
  line(fr ? 'propriétaire du lot n°' : 'owner of unit no.');
  line(fr ? 'donne pouvoir à' : 'appoint as my proxy');
  para(doc, fr ? `pour me représenter à l'assemblée générale du ${d.when} et voter en mon nom, selon les consignes ci-dessous (sans consigne, le mandataire vote librement).`
    : `to represent me at the general meeting of ${d.when} and vote on my behalf, following the instructions below (without instruction, the holder votes freely).`);
  doc.moveDown(0.3);
  const cols = [L, L + 300, L + 365, L + 430];
  doc.font('Helvetica-Bold').fontSize(9);
  const y0 = doc.y;
  doc.text(fr ? 'Résolution' : 'Resolution', cols[0]!, y0).text(fr ? 'Pour' : 'For', cols[1]!, y0).text(fr ? 'Contre' : 'Against', cols[2]!, y0).text(fr ? 'Abstention' : 'Abstain', cols[3]!, y0);
  doc.moveDown(0.4);
  for (const i of d.items.filter((x) => x.majority !== 'none')) {
    const y = doc.y;
    doc.font('Helvetica').fontSize(9).text(`${i.position}. ${i.title}`, cols[0]!, y, { width: 290 });
    const after = doc.y;
    for (const c of cols.slice(1)) doc.rect(c + 8, y, 9, 9).strokeColor('#000').stroke();
    doc.y = Math.max(after, y + 12) + 4;
  }
  doc.moveDown(1);
  para(doc, `${fr ? 'Fait à' : 'Signed at'} ..........................., ${fr ? 'le' : 'on'} ....................       ${fr ? 'Signature' : 'Signature'} :`);
  finish(doc, fr);
  return done;
}

// ---------------------------------------------------------------- minutes (procès-verbal)
export interface MinutesPdfData {
  lang: 'en' | 'fr'; managerName: string; propertyName: string; address: string | null; number: number; kind: 'ordinary' | 'extraordinary';
  when: string; location: string | null; chair: string | null; secretary: string | null; scrutineers: string | null; notes: string | null;
  totalVotes: number; members: number;
  attendance: { present: string[]; represented: string[]; remote: string[]; absent: string[]; suspended: string[]; presentVotes: number };
  items: { position: number; title: string; body: string | null; amendedText: string | null; majority: Majority; status: string; keyName: string | null; r1: Tally | null; r2: Tally | null }[];
}

export function renderMinutesPdf(d: MinutesPdfData): Promise<Buffer> {
  const fr = d.lang === 'fr';
  const { doc, done } = begin(fr ? `Procès-verbal AG ${d.number}` : `Minutes of meeting ${d.number}`, d.managerName);
  head(doc, d.managerName, d.propertyName);
  const kind = fr ? (d.kind === 'ordinary' ? 'ordinaire' : 'extraordinaire') : (d.kind === 'ordinary' ? 'ordinary' : 'extraordinary');
  para(doc, fr ? `PROCÈS-VERBAL DE L'ASSEMBLÉE GÉNÉRALE ${kind.toUpperCase()} N° ${d.number}` : `MINUTES OF THE ${kind.toUpperCase()} GENERAL MEETING No. ${d.number}`, { size: 13, bold: true, gap: 0.6 });
  para(doc, fr ? `Copropriété ${d.propertyName}${d.address ? `, ${d.address}` : ''}. Assemblée tenue le ${d.when}${d.location ? `, ${d.location}` : ''}.`
    : `Co-ownership ${d.propertyName}${d.address ? `, ${d.address}` : ''}. Meeting held on ${d.when}${d.location ? `, ${d.location}` : ''}.`);
  para(doc, `${fr ? 'Président de séance' : 'Chair'}: ${d.chair ?? '—'}  ·  ${fr ? 'Secrétaire' : 'Secretary'}: ${d.secretary ?? '—'}  ·  ${fr ? 'Scrutateur(s)' : 'Scrutineer(s)'}: ${d.scrutineers ?? '—'}`, { size: 9.5 });
  const a = d.attendance;
  para(doc, fr ? 'PRÉSENCES' : 'ATTENDANCE', { bold: true, gap: 0.3 });
  para(doc, fr ? `Copropriétaires présents, représentés ou ayant voté à distance : ${a.present.length + a.represented.length + a.remote.length} sur ${d.members}, totalisant ${a.presentVotes} voix sur ${d.totalVotes}.`
    : `Co-owners present, represented or having voted remotely: ${a.present.length + a.represented.length + a.remote.length} of ${d.members}, holding ${a.presentVotes} of ${d.totalVotes} votes.`, { size: 9.5, gap: 0.3 });
  const list = (label: string, names: string[]) => { if (names.length) para(doc, `${label}: ${names.join(', ')}`, { size: 8.5, gap: 0.3 }); };
  list(fr ? 'Présents' : 'Present', a.present);
  list(fr ? 'Représentés' : 'Represented', a.represented);
  list(fr ? 'Vote à distance' : 'Remote vote', a.remote);
  list(fr ? 'Absents' : 'Absent', a.absent);
  list(fr ? 'Voix suspendues (arriéré de plus d\'un an, art. 664-32)' : 'Votes suspended (arrears over one year, art. 664-32)', a.suspended);
  doc.moveDown(0.4);
  para(doc, fr ? 'RÉSOLUTIONS' : 'RESOLUTIONS', { bold: true, gap: 0.4 });
  const outcome = (s: string) => fr
    ? ({ adopted: 'ADOPTÉE', rejected: 'REJETÉE', not_voted: 'NON VOTÉE', pending: 'NON VOTÉE', second_vote: 'REJETÉE' } as Record<string, string>)[s] ?? s
    : ({ adopted: 'ADOPTED', rejected: 'REJECTED', not_voted: 'NOT VOTED', pending: 'NOT VOTED', second_vote: 'REJECTED' } as Record<string, string>)[s] ?? s;
  const names = (l: { name: string; weight: number }[]) => l.map((x) => `${x.name} (${x.weight})`).join(', ');
  const round = (t: Tally, label: string) => {
    const rule = t.majority === 'simple' || t.round === 2
      ? (fr ? `majorité des voix exprimées, sur ${t.totalVotes} voix` : `majority of the votes cast, out of ${t.totalVotes} votes`)
      : `${fr ? 'voix requises' : 'votes required'}: ${t.required} / ${t.totalVotes}`;
    para(doc, `${label}${fr ? 'Pour' : 'For'}: ${t.forVotes} · ${fr ? 'Contre' : 'Against'}: ${t.againstVotes} · ${fr ? 'Abstention' : 'Abstain'}: ${t.abstainVotes} — ${rule}`, { size: 9, gap: 0.2 });
    if (t.against.length) para(doc, `${fr ? 'Ont voté contre' : 'Voted against'}: ${names(t.against)}`, { size: 8.5, gap: 0.2 });
    if (t.abstain.length) para(doc, `${fr ? 'Se sont abstenus' : 'Abstained'}: ${names(t.abstain)}`, { size: 8.5, gap: 0.2 });
  };
  for (const i of d.items) {
    if (doc.y > 700) doc.addPage();
    para(doc, `${fr ? 'Résolution' : 'Resolution'} ${i.position} — ${i.title}`, { bold: true, gap: 0.2 });
    if (i.body) para(doc, i.body, { size: 9.5, gap: 0.2 });
    if (i.amendedText) para(doc, `${fr ? 'Amendée en séance' : 'Amended in the meeting'}: ${i.amendedText}`, { size: 9.5, gap: 0.2 });
    para(doc, `${majorityText(i.majority, fr)}${i.keyName ? ` — ${fr ? 'clé' : 'key'} ${i.keyName}` : ''}`, { size: 8.5, color: GREY, gap: 0.2 });
    if (i.r1) round(i.r1, i.r2 ? (fr ? '1er vote — ' : 'First vote — ') : '');
    if (i.r2) {
      para(doc, fr ? 'La résolution ayant recueilli au moins le tiers des voix, il a été procédé immédiatement à un second vote à la majorité de l\'art. 664-34 (art. 664-36).'
        : 'As the resolution obtained at least one third of the votes, a second vote was held immediately at the majority of art. 664-34 (art. 664-36).', { size: 8.5, gap: 0.2 });
      round(i.r2, fr ? '2nd vote — ' : 'Second vote — ');
    } else if (i.r1?.secondVote) {
      para(doc, fr ? 'La résolution a recueilli au moins le tiers des voix, mais aucun second vote n’a été demandé en séance.'
        : 'The resolution obtained at least one third of the votes, but no second vote was held in the meeting.', { size: 8.5, gap: 0.2 });
    }
    if (i.majority !== 'none') para(doc, outcome(i.status), { bold: true, size: 9.5, color: i.status === 'adopted' ? GREEN : '#b42318', gap: 0.6 });
    else doc.moveDown(0.4);
  }
  if (d.notes) { para(doc, fr ? 'OBSERVATIONS' : 'NOTES', { bold: true, gap: 0.3 }); para(doc, d.notes, { size: 9.5 }); }
  if (doc.y > 680) doc.addPage();
  doc.moveDown(1);
  para(doc, fr ? 'Les copropriétaires opposants ou défaillants disposent d\'un délai de deux mois à compter de la notification du présent procès-verbal pour contester les décisions (art. 664-114, al. 2).'
    : 'Co-owners who were opposing or absent have two months from the notification of these minutes to challenge the decisions (art. 664-114 para. 2).', { size: 8.5, color: GREY, gap: 1.2 });
  const y = doc.y;
  doc.font('Helvetica').fontSize(9).fillColor('#000')
    .text(fr ? 'Le président' : 'The chair', L, y).text(fr ? 'Le secrétaire' : 'The secretary', L + 170, y).text(fr ? 'Le(s) scrutateur(s)' : 'The scrutineer(s)', L + 340, y);
  finish(doc, fr);
  return done;
}
