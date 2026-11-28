import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

const en = {
  app: { name: 'Ansam', tagline: 'Property management, together' },
  common: {
    save: 'Save', cancel: 'Cancel', create: 'Create', edit: 'Edit', back: 'Back', loading: 'Loading…',
    name: 'Name', email: 'Email', phone: 'Phone', address: 'Address', status: 'Status', role: 'Role',
    actions: 'Actions', yes: 'Yes', no: 'No', none: 'None yet', saved: 'Saved', created: 'Created',
    active: 'Active', disabled: 'Disabled', suspended: 'Suspended', closed: 'Closed', archived: 'Archived',
    language: 'Language', signOut: 'Sign out', changePassword: 'Change password', close: 'Close',
  },
  errors: {
    invalid_credentials: 'Email or password is incorrect.',
    account_locked: 'Too many attempts. The account is locked for 15 minutes.',
    invalid_code: 'This code is not valid. Check the time on your phone and try again.',
    password_too_short: 'The password must have at least 10 characters.',
    password_needs_letter_and_digit: 'The password must contain letters and digits.',
    password_must_differ: 'The new password must be different from the current one.',
    wrong_current_password: 'The current password is incorrect.',
    staff_limit_reached: 'Staff limit reached for your account. Contact Digital Breez to raise it.',
    already_a_member: 'This person already has access to this account.',
    code_taken: 'This code is already used by another property.',
    shared_login_contact_support: 'This login is shared with another account. Contact Digital Breez support to reset it.',
    validation: 'Please check the form.',
    forbidden: 'You do not have access to this page.',
    rate_limited: 'Too many requests. Wait a minute and try again.',
    server_error: 'Something went wrong. Please try again.',
  },
  auth: {
    signIn: 'Sign in', password: 'Password', currentPassword: 'Current password', newPassword: 'New password',
    confirmPassword: 'Confirm new password', passwordsDiffer: 'The two passwords differ.',
    passwordRule: 'At least 10 characters, with letters and digits.',
    mfaSetupTitle: 'Set up two-step verification',
    mfaSetupText: 'Scan this QR code with an authenticator app (Google Authenticator, Microsoft Authenticator…), then type the 6-digit code it shows.',
    mfaManual: 'Cannot scan? Enter this key manually:',
    mfaVerifyTitle: 'Two-step verification', mfaVerifyText: 'Enter the 6-digit code from your authenticator app.',
    code: 'Code', verify: 'Verify',
    changePasswordTitle: 'Choose your password', changePasswordText: 'You signed in with a temporary password. Choose a permanent one.',
  },
  nav: {
    dashboard: 'Dashboard', properties: 'Properties', staff: 'Staff', audit: 'Audit log', settings: 'Account settings',
    operator: 'Digital Breez console', customers: 'Property managers', operatorAudit: 'Security log', switchTo: 'Switch account',
  },
  roles: {
    manager_admin: 'Manager admin', property_officer: 'Property officer', accountant: 'Accountant',
    read_only: 'Read-only', resident: 'Resident',
  },
  operator: {
    customers: 'Property managers', newCustomer: 'New property manager', company: 'Company name', brn: 'BRN',
    vat: 'VAT number', staffLimit: 'Staff limit', adminName: 'Admin full name', adminEmail: 'Admin email',
    properties: 'Properties', units: 'Units', staff: 'Staff', monthlyFee: 'Monthly fee (indicative)',
    modules: 'Modules', phase: 'Phase', admins: 'Staff of this manager', addAdmin: 'Add an admin',
    resetAccess: 'Reset password & 2FA', twoFactor: '2FA', lastLogin: 'Last sign-in',
    tempPasswordTitle: 'Temporary password', tempPasswordText: 'Give this temporary password to {{email}} securely. It is shown only once; they must change it and set up 2FA at first sign-in.',
    existingUser: 'This person already had a login; they can sign in with their existing password.',
    suspend: 'Suspend', reactivate: 'Reactivate', usage: 'Usage & billing', feeNote: 'Graduated: units 1–10 at Rs 200, 11–25 at Rs 175, 26–50 at Rs 150, 51–100 at Rs 100, 101+ at Rs 50 (indicative).',
  },
  modules: {
    properties: 'Properties & units', residents: 'Residents & portal', finance: 'Calls for funds & payments',
    incidents: 'Incidents', documents: 'Documents', announcements: 'Announcements', recovery: 'Arrears & recovery',
    meetings: 'General meetings & e-voting', council: 'Council space', zoho: 'Zoho Books', online_payments: 'MIPS / card payments',
    messaging: 'WhatsApp & SMS', suppliers: 'Suppliers & bills', maintenance: 'Maintenance log', rental: 'Rental management',
    field_service: 'Field service (photo proof)',
  },
  tenant: {
    welcome: 'Welcome, {{name}}', propertiesCount: 'Properties', staffCount: 'Staff', soon: 'Coming in the next sprints: units & tantièmes, resident invitations, calls for funds and payments.',
    newProperty: 'New property', code: 'Code', codeHelp: '2–12 letters, digits or dashes, e.g. PALM-PLAZA',
    addStaff: 'Add staff member', staffLimitInfo: '{{count}} of {{limit}} staff logins used',
    disable: 'Disable', enable: 'Enable', when: 'When', who: 'Who', action: 'Action',
  },
};

type Dict = typeof en;

const fr: Dict = {
  app: { name: 'Ansam', tagline: 'Gestion de copropriété, ansam' },
  common: {
    save: 'Enregistrer', cancel: 'Annuler', create: 'Créer', edit: 'Modifier', back: 'Retour', loading: 'Chargement…',
    name: 'Nom', email: 'E-mail', phone: 'Téléphone', address: 'Adresse', status: 'Statut', role: 'Rôle',
    actions: 'Actions', yes: 'Oui', no: 'Non', none: 'Aucun pour le moment', saved: 'Enregistré', created: 'Créé',
    active: 'Actif', disabled: 'Désactivé', suspended: 'Suspendu', closed: 'Fermé', archived: 'Archivé',
    language: 'Langue', signOut: 'Se déconnecter', changePassword: 'Changer le mot de passe', close: 'Fermer',
  },
  errors: {
    invalid_credentials: 'E-mail ou mot de passe incorrect.',
    account_locked: 'Trop de tentatives. Le compte est bloqué pendant 15 minutes.',
    invalid_code: 'Ce code n’est pas valide. Vérifiez l’heure de votre téléphone et réessayez.',
    password_too_short: 'Le mot de passe doit contenir au moins 10 caractères.',
    password_needs_letter_and_digit: 'Le mot de passe doit contenir des lettres et des chiffres.',
    password_must_differ: 'Le nouveau mot de passe doit être différent de l’actuel.',
    wrong_current_password: 'Le mot de passe actuel est incorrect.',
    staff_limit_reached: 'Limite d’utilisateurs atteinte. Contactez Digital Breez pour l’augmenter.',
    already_a_member: 'Cette personne a déjà accès à ce compte.',
    code_taken: 'Ce code est déjà utilisé par une autre propriété.',
    shared_login_contact_support: 'Cet identifiant est partagé avec un autre compte. Contactez le support Digital Breez.',
    validation: 'Veuillez vérifier le formulaire.',
    forbidden: 'Vous n’avez pas accès à cette page.',
    rate_limited: 'Trop de requêtes. Attendez une minute et réessayez.',
    server_error: 'Une erreur est survenue. Veuillez réessayer.',
  },
  auth: {
    signIn: 'Se connecter', password: 'Mot de passe', currentPassword: 'Mot de passe actuel', newPassword: 'Nouveau mot de passe',
    confirmPassword: 'Confirmer le mot de passe', passwordsDiffer: 'Les deux mots de passe diffèrent.',
    passwordRule: 'Au moins 10 caractères, avec des lettres et des chiffres.',
    mfaSetupTitle: 'Activer la vérification en deux étapes',
    mfaSetupText: 'Scannez ce QR code avec une application d’authentification (Google Authenticator, Microsoft Authenticator…), puis saisissez le code à 6 chiffres.',
    mfaManual: 'Impossible de scanner ? Saisissez cette clé :',
    mfaVerifyTitle: 'Vérification en deux étapes', mfaVerifyText: 'Saisissez le code à 6 chiffres de votre application.',
    code: 'Code', verify: 'Vérifier',
    changePasswordTitle: 'Choisissez votre mot de passe', changePasswordText: 'Vous êtes connecté avec un mot de passe temporaire. Choisissez-en un définitif.',
  },
  nav: {
    dashboard: 'Tableau de bord', properties: 'Propriétés', staff: 'Équipe', audit: 'Journal d’audit', settings: 'Paramètres du compte',
    operator: 'Console Digital Breez', customers: 'Gestionnaires', operatorAudit: 'Journal de sécurité', switchTo: 'Changer de compte',
  },
  roles: {
    manager_admin: 'Administrateur', property_officer: 'Gestionnaire de propriété', accountant: 'Comptable',
    read_only: 'Lecture seule', resident: 'Résident',
  },
  operator: {
    customers: 'Gestionnaires immobiliers', newCustomer: 'Nouveau gestionnaire', company: 'Raison sociale', brn: 'BRN',
    vat: 'N° TVA', staffLimit: 'Limite d’utilisateurs', adminName: 'Nom de l’administrateur', adminEmail: 'E-mail de l’administrateur',
    properties: 'Propriétés', units: 'Lots', staff: 'Équipe', monthlyFee: 'Abonnement mensuel (indicatif)',
    modules: 'Modules', phase: 'Phase', admins: 'Équipe de ce gestionnaire', addAdmin: 'Ajouter un administrateur',
    resetAccess: 'Réinitialiser mot de passe et 2FA', twoFactor: '2FA', lastLogin: 'Dernière connexion',
    tempPasswordTitle: 'Mot de passe temporaire', tempPasswordText: 'Transmettez ce mot de passe temporaire à {{email}} de façon sûre. Il ne s’affiche qu’une fois ; il devra le changer et activer la 2FA à la première connexion.',
    existingUser: 'Cette personne avait déjà un identifiant ; elle se connecte avec son mot de passe actuel.',
    suspend: 'Suspendre', reactivate: 'Réactiver', usage: 'Utilisation et facturation', feeNote: 'Progressif : lots 1–10 à Rs 200, 11–25 à Rs 175, 26–50 à Rs 150, 51–100 à Rs 100, 101+ à Rs 50 (indicatif).',
  },
  modules: {
    properties: 'Propriétés et lots', residents: 'Résidents et portail', finance: 'Appels de fonds et paiements',
    incidents: 'Incidents', documents: 'Documents', announcements: 'Annonces', recovery: 'Impayés et recouvrement',
    meetings: 'Assemblées générales et vote', council: 'Espace conseil syndical', zoho: 'Zoho Books', online_payments: 'Paiement MIPS / carte',
    messaging: 'WhatsApp et SMS', suppliers: 'Fournisseurs et factures', maintenance: 'Carnet d’entretien', rental: 'Gestion locative',
    field_service: 'Interventions terrain (photos)',
  },
  tenant: {
    welcome: 'Bienvenue, {{name}}', propertiesCount: 'Propriétés', staffCount: 'Équipe', soon: 'Prochains sprints : lots et tantièmes, invitations des résidents, appels de fonds et paiements.',
    newProperty: 'Nouvelle propriété', code: 'Code', codeHelp: '2 à 12 lettres, chiffres ou tirets, ex. PALM-PLAZA',
    addStaff: 'Ajouter un membre', staffLimitInfo: '{{count}} sur {{limit}} identifiants utilisés',
    disable: 'Désactiver', enable: 'Activer', when: 'Quand', who: 'Qui', action: 'Action',
  },
};

i18n.use(initReactI18next).init({
  resources: { en: { translation: en }, fr: { translation: fr } },
  lng: localStorage.getItem('lang') ?? 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

export function setLanguage(lang: 'en' | 'fr') {
  localStorage.setItem('lang', lang);
  void i18n.changeLanguage(lang);
  document.documentElement.lang = lang;
}

export default i18n;
