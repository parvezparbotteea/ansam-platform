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

export function formalDemandEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; number: number; amount: number; fee: number; deadline: string; interest: boolean; reference: string; pay: PayTo; url: string }) {
  const fr = lang === 'fr';
  return {
    subject: fr ? `${p.propertyName} : mise en demeure n° ${p.number} — lot ${p.unitRef}` : `${p.propertyName}: formal demand no. ${p.number} — unit ${p.unitRef}`,
    ...layout({
      heading: fr ? 'Mise en demeure de payer' : 'Formal demand for payment',
      paragraphs: [
        fr ? `Madame, Monsieur ${p.name},` : `Dear ${p.name},`,
        fr
          ? `Malgré nos rappels, la somme de ${formatRs(p.amount)} reste impayée sur le compte du lot ${p.unitRef}. Par la présente, nous vous mettons en demeure de régler cette somme au plus tard le ${formatDateFr(p.deadline)}.`
          : `Despite our reminders, ${formatRs(p.amount)} is still unpaid on the account of unit ${p.unitRef}. We hereby formally demand that you pay this amount by ${formatDateFr(p.deadline)} at the latest.`,
        ...(p.fee > 0 ? [fr ? `Des frais de recouvrement de ${formatRs(p.fee)} ont été portés à votre compte, conformément au règlement de copropriété.` : `Recovery costs of ${formatRs(p.fee)} have been charged to your account, as provided by the co-ownership rules.`] : []),
        p.interest
          ? (fr ? 'Des intérêts de retard courent sur ces sommes à compter de la présente mise en demeure (art. 664-77 du Code Civil).' : 'Late interest runs on these amounts from this formal demand (art. 664-77 Civil Code).')
          : (fr ? 'À défaut de paiement dans ce délai, le syndicat pourra engager une procédure de recouvrement judiciaire, à vos frais.' : 'Failing payment within this time, the syndicate may start legal recovery proceedings, at your cost.'),
        fr ? 'La lettre de mise en demeure et le détail des sommes sont disponibles dans votre espace résidents. Si vous avez payé entre-temps, merci de ne pas tenir compte de ce message.' : 'The formal demand letter and the detail of the amounts are in your residents\' portal. If you have paid in the meantime, please disregard this message.',
        ...payLines(lang, p.reference, p.pay),
      ],
      button: { label: fr ? 'Voir la mise en demeure' : 'View the formal demand', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function paymentPlanEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; total: number; instalments: { due: string; amount: number }[]; reference: string; pay: PayTo; url: string }) {
  const fr = lang === 'fr';
  const lines = p.instalments.map((i, n) => `${n + 1}. ${formatDateFr(i.due)} — ${formatRs(i.amount)}`).join('\n');
  return {
    subject: fr ? `${p.propertyName} : échéancier de paiement — lot ${p.unitRef}` : `${p.propertyName}: payment plan — unit ${p.unitRef}`,
    ...layout({
      heading: fr ? 'Votre échéancier de paiement' : 'Your payment plan',
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        fr ? `Comme convenu, la somme de ${formatRs(p.total)} due sur le lot ${p.unitRef} sera réglée selon l’échéancier suivant :` : `As agreed, the ${formatRs(p.total)} due on unit ${p.unitRef} will be paid according to this schedule:`,
        lines,
        fr ? 'Les appels de fonds à venir restent dus à leur échéance, en plus de cet échéancier. Tant que les échéances sont respectées, aucune relance ne vous sera adressée.' : 'Future calls for funds remain due on their due date, on top of this plan. As long as the instalments are paid on time, you will receive no reminders.',
        ...payLines(lang, p.reference, p.pay),
      ],
      button: { label: fr ? 'Voir mon compte' : 'View my account', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function arrearsAlertEmail(p: { propertyName: string; level: 'warning' | 'critical'; pct: number; overdue: number; called: number; warningPct: number; url: string }) {
  const critical = p.level === 'critical';
  return {
    subject: `[${p.propertyName}] ${critical ? '⚠ ' : ''}Arrears at ${p.pct.toFixed(1)} % of sums called`,
    ...layout({
      heading: critical ? `Arrears have reached ${p.pct.toFixed(1)} % — legal threshold` : `Arrears at ${p.pct.toFixed(1)} % — approaching 25 %`,
      paragraphs: [
        `Unpaid overdue amounts: ${formatRs(p.overdue)}, against ${formatRs(p.called)} called over the last 12 months.`,
        critical
          ? 'The 25 % threshold of art. 664-104 Civil Code is reached: inform the council and the co-owners, and consider the measures provided by the law (formal demands, legal recovery, and if needed the appointment of a provisional administrator).'
          : `Alert set at ${p.warningPct} %. Art. 664-104 Civil Code requires action when arrears reach 25 % of the sums due: send formal demands and agree payment plans now.`,
      ],
      button: { label: 'Open the arrears', url: p.url },
      footer: `Arrears alert for ${p.propertyName}.`,
    }),
  };
}

// ---------------------------------------------------------------- general meetings (S7–S8)
export interface AgendaLine { position: number; title: string; majority: string }

export function meetingNoticeEmail(lang: Lang, p: {
  name: string; propertyName: string; managerName: string; number: number; kind: 'ordinary' | 'extraordinary'; when: string; location: string | null; videoUrl: string | null;
  agenda: AgendaLine[]; remoteUntil: string | null; documents: number; suspended: string | null; url: string;
}) {
  const fr = lang === 'fr';
  const kind = fr ? (p.kind === 'ordinary' ? 'assemblée générale ordinaire' : 'assemblée générale extraordinaire') : (p.kind === 'ordinary' ? 'ordinary general meeting' : 'extraordinary general meeting');
  const agenda = p.agenda.map((a) => `${a.position}. ${a.title}${a.majority ? ` (${a.majority})` : ''}`).join('\n');
  return {
    subject: fr ? `${p.propertyName} : convocation à l'${kind} n° ${p.number}` : `${p.propertyName}: notice of ${kind} no. ${p.number}`,
    ...layout({
      heading: fr ? `Convocation — ${kind}` : `Notice of meeting — ${kind}`,
      paragraphs: [
        fr ? `Madame, Monsieur ${p.name},` : `Dear ${p.name},`,
        fr ? `En qualité de syndic, ${p.managerName} vous convoque à l'${kind} des copropriétaires de ${p.propertyName}, qui se tiendra le ${p.when}${p.location ? `, ${p.location}` : ''}.`
          : `As managing agent, ${p.managerName} convenes you to the ${kind} of the co-owners of ${p.propertyName}, to be held on ${p.when}${p.location ? `, ${p.location}` : ''}.`,
        ...(p.videoUrl ? [fr ? `Lien de la réunion : ${p.videoUrl}` : `Meeting link: ${p.videoUrl}`] : []),
        `${fr ? 'Ordre du jour' : 'Agenda'} :\n${agenda}`,
        p.remoteUntil
          ? (fr ? `Vous pouvez voter à distance dans votre espace résidents jusqu'au ${p.remoteUntil}, ou donner un pouvoir à la personne de votre choix. Un code à usage unique vous sera envoyé pour confirmer.`
            : `You can vote remotely in your residents' portal until ${p.remoteUntil}, or give a proxy to the person of your choice. A one-time code is sent to you to confirm.`)
          : (fr ? 'Si vous ne pouvez pas être présent, vous pouvez donner un pouvoir à la personne de votre choix dans votre espace résidents ou sur papier.'
            : 'If you cannot attend, you can give a proxy to the person of your choice in your residents\' portal or on paper.'),
        ...(p.documents ? [fr ? `Les documents de l'assemblée (${p.documents}) sont disponibles dans votre espace résidents.` : `The meeting documents (${p.documents}) are in your residents' portal.`] : []),
        ...(p.suspended ? [fr ? `Important : vos droits de vote sont suspendus en raison d'un arriéré de plus d'un an (${p.suspended}). Ils seront rétablis si la somme est réglée avant l'assemblée.`
          : `Important: your voting rights are suspended because of arrears of more than one year (${p.suspended}). They are restored if the amount is paid before the meeting.`] : []),
        fr ? 'Merci de confirmer la réception de cette convocation dans votre espace résidents.' : 'Please confirm receipt of this notice in your residents\' portal.',
      ],
      button: { label: fr ? 'Voir la convocation' : 'View the notice', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function meetingCodeEmail(lang: Lang, p: { name: string; propertyName: string; number: number; code: string; purpose: 'ballot' | 'proxy' }) {
  const fr = lang === 'fr';
  const what = p.purpose === 'ballot' ? (fr ? 'votre vote à distance' : 'your remote vote') : (fr ? 'votre pouvoir' : 'your proxy');
  return {
    subject: fr ? `${p.propertyName} : code de confirmation ${p.code}` : `${p.propertyName}: confirmation code ${p.code}`,
    ...layout({
      heading: fr ? 'Votre code de confirmation' : 'Your confirmation code',
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        fr ? `Voici le code pour confirmer ${what} pour l'assemblée générale n° ${p.number} :` : `Here is the code to confirm ${what} for general meeting no. ${p.number}:`,
        p.code,
        fr ? 'Il est valable 15 minutes. Si vous n\'avez rien demandé, ignorez ce message.' : 'It is valid for 15 minutes. If you did not ask for it, ignore this message.',
      ],
      footer: p.propertyName,
    }),
  };
}

export function ballotReceiptEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; number: number; receipt: string; castAt: string; until: string; lines: string[]; url: string }) {
  const fr = lang === 'fr';
  return {
    subject: fr ? `${p.propertyName} : accusé de réception de votre vote (AG n° ${p.number})` : `${p.propertyName}: receipt for your vote (meeting no. ${p.number})`,
    ...layout({
      heading: fr ? 'Votre vote a été enregistré' : 'Your vote has been recorded',
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        fr ? `Votre vote à distance pour le lot ${p.unitRef} a été enregistré le ${p.castAt}. Numéro de reçu : ${p.receipt}.` : `Your remote vote for unit ${p.unitRef} was recorded on ${p.castAt}. Receipt number: ${p.receipt}.`,
        p.lines.join('\n'),
        fr ? `Vous pouvez le modifier jusqu'au ${p.until}. Il sera compté dans le procès-verbal de l'assemblée.` : `You can change it until ${p.until}. It will be counted in the minutes of the meeting.`,
      ],
      button: { label: fr ? 'Voir mon vote' : 'View my vote', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function proxyConfirmEmail(lang: Lang, p: { name: string; propertyName: string; unitRef: string; number: number; holder: string; lines: string[]; url: string }) {
  const fr = lang === 'fr';
  return {
    subject: fr ? `${p.propertyName} : votre pouvoir pour l'AG n° ${p.number}` : `${p.propertyName}: your proxy for meeting no. ${p.number}`,
    ...layout({
      heading: fr ? 'Votre pouvoir a été enregistré' : 'Your proxy has been recorded',
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        fr ? `Pour le lot ${p.unitRef}, vous avez donné pouvoir à ${p.holder}.` : `For unit ${p.unitRef}, you gave your proxy to ${p.holder}.`,
        ...(p.lines.length ? [`${fr ? 'Consignes de vote' : 'Voting instructions'} :\n${p.lines.join('\n')}`] : [fr ? 'Sans consigne de vote : votre mandataire vote librement.' : 'No voting instructions: your proxy holder votes freely.']),
        fr ? 'Vous pouvez le révoquer dans votre espace résidents avant l\'assemblée.' : 'You can revoke it in your residents\' portal before the meeting.',
      ],
      button: { label: fr ? 'Voir l\'assemblée' : 'View the meeting', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function decisionsEmail(lang: Lang, p: { name: string; propertyName: string; number: number; heldOn: string; reason: 'absent' | 'opposing'; lines: string[]; url: string }) {
  const fr = lang === 'fr';
  return {
    subject: fr ? `${p.propertyName} : notification des décisions de l'AG n° ${p.number}` : `${p.propertyName}: notification of the decisions of meeting no. ${p.number}`,
    ...layout({
      heading: fr ? 'Notification des décisions de l\'assemblée générale' : 'Notification of the general meeting\'s decisions',
      paragraphs: [
        fr ? `Madame, Monsieur ${p.name},` : `Dear ${p.name},`,
        fr ? `L'assemblée générale du ${p.heldOn} a pris les décisions suivantes. Vous recevez cette notification car vous étiez ${p.reason === 'absent' ? 'absent(e) et non représenté(e)' : 'opposant(e) à au moins une décision'}.`
          : `The general meeting of ${p.heldOn} took the decisions below. You receive this notification because you were ${p.reason === 'absent' ? 'absent and not represented' : 'opposed to at least one decision'}.`,
        p.lines.join('\n'),
        fr ? 'Les actions en contestation des décisions de l\'assemblée générale doivent, à peine de déchéance, être introduites par les copropriétaires opposants ou défaillants dans un délai de deux mois à compter de la notification du procès-verbal (art. 664-114, al. 2 du Code Civil).'
          : 'Under art. 664-114 para. 2 of the Civil Code, co-owners who were opposing or absent must bring any action challenging the decisions of the general meeting within two months of the notification of the minutes, failing which they lose that right.',
        fr ? 'Le procès-verbal complet est disponible dans votre espace résidents.' : 'The full minutes are in your residents\' portal.',
      ],
      button: { label: fr ? 'Lire le procès-verbal' : 'Read the minutes', url: p.url },
      footer: p.propertyName,
    }),
  };
}

// ---------------------------------------------------------------- council space and legal alerts (S9)
export function councilWelcomeEmail(lang: Lang, p: { name: string; propertyName: string; role: 'chair' | 'member'; url: string }) {
  const fr = lang === 'fr';
  const role = fr ? (p.role === 'chair' ? 'président(e) du conseil syndical' : 'membre du conseil syndical') : (p.role === 'chair' ? 'chair of the council' : 'member of the council');
  return {
    subject: fr ? `${p.propertyName} : accès à l'espace du conseil syndical` : `${p.propertyName}: access to the council space`,
    ...layout({
      heading: fr ? 'Espace du conseil syndical' : 'Council space',
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        fr ? `Vous êtes enregistré(e) comme ${role} de ${p.propertyName}. Dans votre espace résidents, l'onglet « Conseil » vous donne accès aux comptes de la copropriété, aux documents du conseil, aux échanges avec le syndic et aux demandes d'avis.`
          : `You are recorded as ${role} of ${p.propertyName}. In your residents' portal, the "Council" tab gives you the property's accounts, the council documents, discussions with the managing agent and requests for your opinion.`,
        fr ? 'Ces informations sont confidentielles et réservées au conseil.' : 'This information is confidential and for the council only.',
      ],
      button: { label: fr ? 'Ouvrir l\'espace du conseil' : 'Open the council space', url: p.url },
      footer: p.propertyName,
    }),
  };
}

export function councilTopicEmail(lang: Lang, p: { name: string; propertyName: string; number: number; title: string; body: string; author: string; opinion: boolean; due: string | null; reply: boolean; url: string }) {
  const fr = lang === 'fr';
  const subject = p.reply
    ? (fr ? `${p.propertyName} : nouveau message — conseil n° ${p.number}` : `${p.propertyName}: new message — council topic #${p.number}`)
    : p.opinion
      ? (fr ? `${p.propertyName} : avis du conseil demandé — ${p.title}` : `${p.propertyName}: council opinion requested — ${p.title}`)
      : (fr ? `${p.propertyName} : conseil syndical — ${p.title}` : `${p.propertyName}: council — ${p.title}`);
  return {
    subject,
    ...layout({
      heading: `${fr ? 'Sujet n°' : 'Topic #'}${p.number} — ${p.title}`,
      paragraphs: [
        fr ? `Bonjour ${p.name},` : `Hello ${p.name},`,
        `${p.author} :`,
        p.body,
        ...(p.opinion && !p.reply ? [fr ? `Le syndic demande l'avis du conseil${p.due ? ` avant le ${formatDateFr(p.due)}` : ''}.` : `The managing agent asks for the council's opinion${p.due ? ` by ${p.due}` : ''}.`] : []),
      ],
      button: { label: fr ? 'Répondre' : 'Reply', url: p.url },
      footer: fr ? `Conseil syndical de ${p.propertyName} — confidentiel.` : `Council of ${p.propertyName} — confidential.`,
    }),
  };
}

export function councilStaffEmail(p: { propertyName: string; number: number; title: string; author: string; body: string; kind: 'topic' | 'comment' | 'opinion'; url: string }) {
  const what = p.kind === 'topic' ? 'raised a new topic' : p.kind === 'opinion' ? 'gave an opinion' : 'replied';
  return {
    subject: `[${p.propertyName}] Council: ${p.author} ${what} — #${p.number} ${p.title}`,
    ...layout({
      heading: `Council topic #${p.number} — ${p.title}`,
      paragraphs: [`${p.author} (council) ${what}:`, p.body],
      button: { label: 'Open the council topic', url: p.url },
      footer: `Council of ${p.propertyName}.`,
    }),
  };
}

export function legalAlertEmail(p: { propertyName: string; heading: string; lines: string[]; url: string }) {
  return {
    subject: `[${p.propertyName}] ⚠ ${p.heading}`,
    ...layout({ heading: p.heading, paragraphs: p.lines, button: { label: 'Open the legal alerts', url: p.url }, footer: `Legal alert for ${p.propertyName}.` }),
  };
}
