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

const ROLE_LABEL: Record<string, [string, string]> = {
  manager_admin: ['administrator', 'administrateur'], property_officer: ['property officer', 'gestionnaire de propriété'],
  accountant: ['accountant', 'comptable'], read_only: ['read-only user', 'utilisateur en lecture seule'], resident: ['resident', 'résident'],
};

/** Staff emails are bilingual (the person's language is not known yet). */
export function staffInviteEmail(p: { name: string; managerName: string; role: string; url: string; days: number; reset: boolean }) {
  const [en, fr] = ROLE_LABEL[p.role] ?? [p.role, p.role];
  return {
    subject: p.reset ? `${config.APP_NAME}: set a new password / définissez un nouveau mot de passe` : `${config.APP_NAME}: your access to ${p.managerName} / votre accès`,
    ...layout({
      heading: p.reset ? 'Set a new password · Nouveau mot de passe' : `Welcome · Bienvenue, ${p.name}`,
      paragraphs: p.reset ? [
        `Hello ${p.name}, your access to ${config.APP_NAME} was reset. Click the button to choose a new password, then set up two-step verification again.`,
        `Bonjour ${p.name}, votre accès à ${config.APP_NAME} a été réinitialisé. Cliquez sur le bouton pour choisir un nouveau mot de passe, puis réactivez la vérification en deux étapes.`,
        `This link is personal and valid for ${p.days} days. · Ce lien est personnel et valable ${p.days} jours.`,
      ] : [
        `You have been given access to ${config.APP_NAME} for ${p.managerName}, as ${en}. Click the button to choose your password, then set up two-step verification with an authenticator app (Google or Microsoft Authenticator).`,
        `Vous avez reçu un accès à ${config.APP_NAME} pour ${p.managerName}, en tant que ${fr}. Cliquez sur le bouton pour choisir votre mot de passe, puis activez la vérification en deux étapes avec une application d’authentification.`,
        `This link is personal and valid for ${p.days} days. · Ce lien est personnel et valable ${p.days} jours.`,
      ],
      button: { label: p.reset ? 'Choose a new password · Choisir un mot de passe' : 'Choose my password · Choisir mon mot de passe', url: p.url },
      footer: `If you did not expect this email, ignore it. · Si vous n’attendiez pas cet e-mail, ignorez-le.`,
    }),
  };
}

export function staffAccessEmail(p: { name: string; managerName: string; role: string; url: string }) {
  const [en, fr] = ROLE_LABEL[p.role] ?? [p.role, p.role];
  return {
    subject: `${config.APP_NAME}: access to ${p.managerName} / accès à ${p.managerName}`,
    ...layout({
      heading: `${p.managerName}`,
      paragraphs: [
        `Hello ${p.name}, you now also have access to ${p.managerName} as ${en}. Sign in with your usual email and password.`,
        `Bonjour ${p.name}, vous avez désormais aussi accès à ${p.managerName} en tant que ${fr}. Connectez-vous avec votre e-mail et votre mot de passe habituels.`,
      ],
      button: { label: 'Sign in · Se connecter', url: p.url },
      footer: `If you did not expect this email, ignore it. · Si vous n’attendiez pas cet e-mail, ignorez-le.`,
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

export function receiptEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; receiptNumber: number; amount: number; paidOn: string; balance: number; url: string }) {
  const fr = lang === 'fr';
  return {
    subject: fr ? `${p.propertyName} : reçu n° ${p.receiptNumber} — ${formatRs(p.amount)}` : `${p.propertyName}: receipt no. ${p.receiptNumber} — ${formatRs(p.amount)}`,
    ...layout({
      heading: fr ? `Reçu n° ${p.receiptNumber}` : `Receipt no. ${p.receiptNumber}`,
      paragraphs: fr ? [
        `Bonjour ${p.name},`,
        `Nous confirmons la réception de votre paiement de ${formatRs(p.amount)} du ${formatDateFr(p.paidOn)} pour le lot ${p.unitRef}. Merci.`,
        p.balance > 0 ? `Solde restant dû : ${formatRs(p.balance)}.` : p.balance < 0 ? `Votre compte est créditeur de ${formatRs(-p.balance)}.` : 'Votre compte est à jour.',
        'Le reçu (PDF) est disponible dans l’espace résidents.',
      ] : [
        `Hello ${p.name},`,
        `We confirm receipt of your payment of ${formatRs(p.amount)} dated ${formatDateFr(p.paidOn)} for unit ${p.unitRef}. Thank you.`,
        p.balance > 0 ? `Remaining balance due: ${formatRs(p.balance)}.` : p.balance < 0 ? `Your account is in credit by ${formatRs(-p.balance)}.` : 'Your account is up to date.',
        'The receipt (PDF) is available in the residents\' portal.',
      ],
      button: { label: fr ? 'Voir mon compte' : 'View my account', url: p.url },
      footer: fr ? `Reçu émis pour la copropriété ${p.propertyName}.` : `Receipt issued for ${p.propertyName}.`,
    }),
  };
}

export function declarationRejectedEmail(lang: Lang, p: { name: string; propertyName: string; amount: number; paidOn: string; reason: string; url: string }) {
  const fr = lang === 'fr';
  return {
    subject: fr ? `${p.propertyName} : paiement déclaré non confirmé` : `${p.propertyName}: declared payment not confirmed`,
    ...layout({
      heading: fr ? 'Paiement non confirmé' : 'Payment not confirmed',
      paragraphs: fr ? [
        `Bonjour ${p.name},`,
        `Le syndic n’a pas pu confirmer le paiement de ${formatRs(p.amount)} du ${formatDateFr(p.paidOn)} que vous avez déclaré.`,
        `Motif : ${p.reason}`, 'Vérifiez votre virement ou contactez votre syndic.',
      ] : [
        `Hello ${p.name},`,
        `The managing agent could not confirm the payment of ${formatRs(p.amount)} dated ${formatDateFr(p.paidOn)} that you declared.`,
        `Reason: ${p.reason}`, 'Please check your transfer or contact your managing agent.',
      ],
      button: { label: fr ? 'Voir mon compte' : 'View my account', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function reminderEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; overdue: number; oldestDue: string; level: number; reference: string | null; pay: PayTo; url: string }) {
  const fr = lang === 'fr';
  const second = p.level >= 2;
  return {
    subject: fr ? `${p.propertyName} : ${second ? 'deuxième rappel' : 'rappel'} — lot ${p.unitRef}` : `${p.propertyName}: ${second ? 'second reminder' : 'reminder'} — unit ${p.unitRef}`,
    ...layout({
      heading: fr ? (second ? 'Deuxième rappel de paiement' : 'Rappel de paiement') : (second ? 'Second payment reminder' : 'Payment reminder'),
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        fr
          ? `Sauf erreur de notre part, ${formatRs(p.overdue)} reste dû sur le compte du lot ${p.unitRef} (échéance la plus ancienne : ${formatDateFr(p.oldestDue)}).`
          : `Unless we are mistaken, ${formatRs(p.overdue)} is still due on the account of unit ${p.unitRef} (oldest due date: ${formatDateFr(p.oldestDue)}).`,
        second
          ? (fr ? 'Merci de régulariser sans délai pour éviter une mise en demeure, qui fait courir des intérêts (art. 664-77 du Code Civil).' : 'Please settle without delay to avoid a formal demand, from which interest runs (art. 664-77 Civil Code).')
          : (fr ? 'Si vous avez déjà payé, merci de ne pas tenir compte de ce message ou de le déclarer dans l’espace résidents.' : 'If you have already paid, please ignore this message or declare the payment in the residents\' portal.'),
        ...payLines(lang, p.reference ?? '—', p.pay),
      ],
      button: { label: fr ? 'Voir mon compte' : 'View my account', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function incidentStaffEmail(p: { propertyName: string; number: number; title: string; description: string; urgency: string; reporter: string; unitRef: string | null; url: string }) {
  return {
    subject: `[${p.propertyName}] ${p.urgency === 'emergency' || p.urgency === 'high' ? '⚠ ' : ''}Incident #${p.number}: ${p.title}`,
    ...layout({
      heading: `Incident #${p.number} — ${p.title}`,
      paragraphs: [`${p.reporter}${p.unitRef ? ` (${p.unitRef})` : ''} · urgency: ${p.urgency}`, p.description],
      button: { label: 'Open the incident', url: p.url },
      footer: `New incident reported for ${p.propertyName}.`,
    }),
  };
}

export function incidentUpdateEmail(lang: Lang, p: { name: string; propertyName: string; number: number; title: string; status: string | null; message: string | null; url: string }) {
  const fr = lang === 'fr';
  const statusFr: Record<string, string> = { acknowledged: 'pris en compte', in_progress: 'en cours de traitement', resolved: 'résolu', closed: 'clôturé', rejected: 'non retenu' };
  const statusEn: Record<string, string> = { acknowledged: 'acknowledged', in_progress: 'in progress', resolved: 'resolved', closed: 'closed', rejected: 'not accepted' };
  const st = p.status ? (fr ? statusFr[p.status] : statusEn[p.status]) ?? p.status : null;
  return {
    subject: fr ? `${p.propertyName} : incident n° ${p.number}${st ? ` ${st}` : ' — nouveau message'}` : `${p.propertyName}: incident #${p.number}${st ? ` ${st}` : ' — new message'}`,
    ...layout({
      heading: `${fr ? 'Incident n°' : 'Incident #'}${p.number} — ${p.title}`,
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        ...(st ? [fr ? `Statut : ${st}.` : `Status: ${st}.`] : []),
        ...(p.message ? [p.message] : []),
      ],
      button: { label: fr ? 'Suivre l’incident' : 'Follow the incident', url: p.url },
      footer: p.propertyName,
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

export function yearEndEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; label: string; amount: number; balance: number; url: string }) {
  const fr = lang === 'fr';
  const owe = p.amount > 0;
  return {
    subject: fr ? `${p.propertyName} : régularisation des charges ${p.label}` : `${p.propertyName}: year-end adjustment ${p.label}`,
    ...layout({
      heading: fr ? `Régularisation des charges ${p.label}` : `Year-end adjustment ${p.label}`,
      paragraphs: fr ? [
        `Bonjour ${p.name},`,
        `Les comptes de l’exercice ${p.label} sont arrêtés. Les dépenses réelles ont été comparées aux appels de fonds versés pour le lot ${p.unitRef}.`,
        owe ? `Complément à payer : ${formatRs(p.amount)}.` : `Trop-perçu porté au crédit de votre compte : ${formatRs(-p.amount)}. Il sera déduit de vos prochains appels.`,
        p.balance > 0 ? `Nouveau solde dû : ${formatRs(p.balance)}.` : p.balance < 0 ? `Votre compte est créditeur de ${formatRs(-p.balance)}.` : 'Votre compte est à jour.',
      ] : [
        `Hello ${p.name},`,
        `The accounts of the ${p.label} year are closed. The actual expenses were compared with the calls for funds for unit ${p.unitRef}.`,
        owe ? `Additional amount to pay: ${formatRs(p.amount)}.` : `Over-payment credited to your account: ${formatRs(-p.amount)}. It will be deducted from your next calls.`,
        p.balance > 0 ? `New balance due: ${formatRs(p.balance)}.` : p.balance < 0 ? `Your account is in credit by ${formatRs(-p.balance)}.` : 'Your account is up to date.',
      ],
      button: { label: fr ? 'Voir mon compte' : 'View my account', url: p.url },
      footer: fr ? `Régularisation de la copropriété ${p.propertyName}.` : `Year-end adjustment for ${p.propertyName}.`,
    }),
  };
}
