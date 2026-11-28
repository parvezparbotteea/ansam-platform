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
