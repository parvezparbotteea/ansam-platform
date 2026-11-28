import { config } from './config.js';
import { layout } from './email.js';

type Lang = 'en' | 'fr';

export function invitationEmail(lang: Lang, p: { name: string; managerName: string; propertyName: string; unitRef: string; url: string; days: number }) {
  if (lang === 'fr') {
    return {
      subject: `${p.propertyName} : votre accès à l’espace résidents`,
      ...layout({
        heading: `Bonjour ${p.name},`,
        paragraphs: [
          `${p.managerName} vous invite à créer votre accès à l’espace résidents de ${p.propertyName} (lot ${p.unitRef}) sur ${config.APP_NAME}.`,
          'Vous y retrouverez les documents de la résidence, les annonces du syndic et, bientôt, votre compte de charges et vos paiements.',
          `Ce lien personnel est valable ${p.days} jours. Ne le transférez pas.`,
        ],
        button: { label: 'Créer mon accès', url: p.url },
        footer: `Vous recevez cet e-mail car ${p.managerName} gère ${p.propertyName}. Si vous n’êtes pas concerné, ignorez-le.`,
      }),
    };
  }
  return {
    subject: `${p.propertyName}: your access to the residents' portal`,
    ...layout({
      heading: `Hello ${p.name},`,
      paragraphs: [
        `${p.managerName} invites you to create your access to the residents' portal of ${p.propertyName} (unit ${p.unitRef}) on ${config.APP_NAME}.`,
        'There you will find the residence documents, announcements from the managing agent and, soon, your account and payments.',
        `This personal link is valid for ${p.days} days. Please do not forward it.`,
      ],
      button: { label: 'Create my access', url: p.url },
      footer: `You receive this email because ${p.managerName} manages ${p.propertyName}. If this is not you, please ignore it.`,
    }),
  };
}

export function formatRs(cents: number) {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  return `${neg ? '-' : ''}Rs ${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}

export function formatDateFr(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export interface PayTo { bankName: string | null; accountName: string | null; accountNumber: string | null; juiceNumber: string | null }

function payLines(lang: Lang, reference: string, pay: PayTo): string[] {
  const fr = lang === 'fr';
  const lines = [fr ? `Référence de paiement à indiquer : ${reference}` : `Payment reference to quote: ${reference}`];
  if (pay.accountNumber) lines.push(`${fr ? 'Virement' : 'Bank transfer'}: ${[pay.bankName, pay.accountName, pay.accountNumber].filter(Boolean).join(' · ')}`);
  if (pay.juiceNumber) lines.push(`Juice: ${pay.juiceNumber}`);
  return lines;
}

export function callEmail(lang: Lang, p: {
  name: string; propertyName: string; title: string; unitRef: string; amount: number; balance: number; due: string; reference: string; pay: PayTo; url: string;
}) {
  if (lang === 'fr') {
    return {
      subject: `${p.propertyName} : appel de fonds ${p.title} — lot ${p.unitRef}`,
      ...layout({
        heading: `Appel de fonds ${p.title}`,
        paragraphs: [
          `Bonjour ${p.name},`,
          `Le syndic de ${p.propertyName} émet l’appel de fonds ${p.title} pour votre lot ${p.unitRef} : ${formatRs(p.amount)}, à régler au plus tard le ${formatDateFr(p.due)}.`,
          `Solde total de votre compte après cet appel : ${formatRs(p.balance)}.`,
          ...payLines('fr', p.reference, p.pay),
          'L’avis détaillé (PDF) et votre relevé de compte sont disponibles dans l’espace résidents.',
        ],
        button: { label: 'Voir mon compte', url: p.url },
        footer: `Paiement à effectuer directement sur le compte de la copropriété ${p.propertyName}.`,
      }),
    };
  }
  return {
    subject: `${p.propertyName}: call for funds ${p.title} — unit ${p.unitRef}`,
    ...layout({
      heading: `Call for funds ${p.title}`,
      paragraphs: [
        `Hello ${p.name},`,
        `The managing agent of ${p.propertyName} issues the call for funds ${p.title} for your unit ${p.unitRef}: ${formatRs(p.amount)}, due by ${formatDateFr(p.due)}.`,
        `Total balance of your account after this call: ${formatRs(p.balance)}.`,
        ...payLines('en', p.reference, p.pay),
        'The detailed notice (PDF) and your account statement are available in the residents\' portal.',
      ],
      button: { label: 'View my account', url: p.url },
      footer: `Payment is made directly to the bank account of ${p.propertyName}.`,
    }),
  };
}

export function announcementEmail(lang: Lang, p: { name: string; propertyName: string; title: string; body: string; url: string }) {
  if (lang === 'fr') {
    return {
      subject: `${p.propertyName} : ${p.title}`,
      ...layout({
        heading: p.title, paragraphs: [`Bonjour ${p.name},`, p.body],
        button: { label: 'Ouvrir l’espace résidents', url: p.url },
        footer: `Annonce publiée pour les résidents de ${p.propertyName}.`,
      }),
    };
  }
  return {
    subject: `${p.propertyName}: ${p.title}`,
    ...layout({
      heading: p.title, paragraphs: [`Hello ${p.name},`, p.body],
      button: { label: 'Open the residents\' portal', url: p.url },
      footer: `Announcement published for the residents of ${p.propertyName}.`,
    }),
  };
}
