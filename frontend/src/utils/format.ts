const CASABLANCA_TZ = 'Africa/Casablanca';

export function formatMad(amount: number): string {
  return (
    new Intl.NumberFormat('fr-MA', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount) + ' DH'
  );
}

export function formatDateTimeCasablanca(isoOrSqliteDate: string | null | undefined): string {
  if (!isoOrSqliteDate) return '—';
  // SQLite datetime('now') produces 'YYYY-MM-DD HH:MM:SS' in UTC
  const normalized = isoOrSqliteDate.includes('T')
    ? isoOrSqliteDate
    : isoOrSqliteDate.replace(' ', 'T') + 'Z';
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return isoOrSqliteDate;

  return new Intl.DateTimeFormat('fr-MA', {
    timeZone: CASABLANCA_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDateCasablanca(dateString: string | null | undefined): string {
  if (!dateString) return '—';
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return dateString;
  return new Intl.DateTimeFormat('fr-MA', {
    timeZone: CASABLANCA_TZ,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}

export function getCasablancaTodayIso(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: CASABLANCA_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  ADMIN_BOOTSTRAP: 'Initialisation du compte administrateur',
  ADMIN_LOGIN_SUCCESS: 'Connexion administrateur réussie',
  ADMIN_LOGIN_FAILED: 'Tentative de connexion administrateur échouée',
  CLIENT_LOGIN_SUCCESS: 'Connexion espace entreprise réussie',
  CLIENT_LOGIN_FAILED: 'Tentative de connexion entreprise échouée',
  CLIENT_LOGIN_BLOCKED_SUSPENDED: 'Connexion bloquée (compte suspendu)',
  CLIENT_CREATE: 'Création dossier entreprise',
  CLIENT_UPDATE: 'Mise à jour fiche entreprise',
  CLIENT_ACTIVATE: 'Réactivation compte entreprise',
  CLIENT_SUSPEND: 'Suspension compte entreprise',
  CLIENT_ACCESS_CODE_RESET: "Réinitialisation du code d'accès client",
  CLIENT_ARCHIVE: 'Archivage dossier entreprise',
  CLIENT_DELETE: 'Suppression définitive dossier entreprise',
  DOCUMENT_CATEGORY_CREATE: 'Création catégorie documentaire',
  DOCUMENT_UPLOAD: 'Téléversement de document',
  DOCUMENT_UPDATE: 'Modification métadonnées document',
  DOCUMENT_RENAME: 'Renommage de document',
  DOCUMENT_MOVE: 'Déplacement / classement de document',
  DOCUMENT_ARCHIVE: 'Archivage de document',
  DOCUMENT_RESTORE: 'Restauration de document archivé',
  DOCUMENT_COMMENT_UPDATE: 'Mise à jour commentaire / note interne document',
  DOCUMENT_DELETE: 'Suppression de document',
  CLIENT_DOCUMENT_SUBMIT: 'Transmission de document par le client',
  CLIENT_DOCUMENT_DELETE: 'Suppression de brouillon client',
  DOCUMENT_SUBMISSION_REVIEW: 'Validation / révision de pièce client',
  DOCUMENT_REQUEST_CREATE: 'Création demande de pièce manquante',
  DOCUMENT_REQUEST_UPDATE: 'Mise à jour demande de pièce manquante',
  DOCUMENT_FOLDER_INIT: 'Initialisation arborescence dossier entreprise',
  DOCUMENT_FOLDER_CREATE: 'Création de dossier numérique',
  DOCUMENT_FOLDER_RENAME: 'Renommage de dossier numérique',
  DOCUMENT_FOLDER_DELETE: 'Suppression de dossier numérique',
  GED_CATEGORY_CREATE: 'Création catégorie / sous-catégorie GED',
  GED_CATEGORY_UPDATE: 'Modification catégorie GED',
  GED_CATEGORY_DELETE: 'Suppression catégorie GED',
  DEADLINE_CREATE: 'Création échéance fiscale',
  DEADLINE_UPDATE: 'Modification échéance fiscale',
  DEADLINE_STATUS_CHANGE: "Changement statut d'échéance fiscale",
  DEADLINE_DUPLICATE: 'Duplication échéance fiscale',
  DEADLINE_DELETE: 'Suppression échéance fiscale',
  TAX_TEMPLATE_CREATE: 'Création modèle fiscal récurrent',
  TAX_TEMPLATE_UPDATE: 'Modification modèle fiscal récurrent',
  TAX_TEMPLATE_DELETE: 'Suppression modèle fiscal récurrent',
  TAX_TEMPLATE_GENERATE: 'Génération échéances depuis modèle',
  REMINDER_SETTING_UPDATE: 'Configuration règle de rappel fiscal',
  REMINDER_AUTOMATION_RUN: 'Exécution moteur de rappels fiscaux',
  REMINDER_LOG_TREATED: 'Traitement manuel d’un rappel fiscal',
  NOTIFICATION_MARK_READ: 'Lecture notification fiscale',
  NOTIFICATIONS_READ_ALL: 'Lecture groupée des notifications',
  CATALOG_CATEGORY_CREATE: 'Création catégorie du catalogue',
  CATALOG_CATEGORY_UPDATE: 'Modification catégorie du catalogue',
  CATALOG_CATEGORY_DELETE: 'Suppression catégorie du catalogue',
  CATALOG_SERVICE_CREATE: 'Ajout prestation au catalogue',
  CATALOG_SERVICE_UPDATE: 'Modification prestation du catalogue',
  CATALOG_SERVICE_ARCHIVE: 'Archivage prestation du catalogue',
  CATALOG_SERVICE_RESTORE: 'Restauration prestation du catalogue',
  CATALOG_SERVICE_DELETE: 'Suppression prestation du catalogue',
  SETTINGS_UPDATE: 'Mise à jour paramètres du cabinet',
  SETTINGS_SECURITY_UPDATE: 'Mise à jour paramètres de sécurité et sessions',
  CSV_EXPORT: 'Export CSV sécurisé',
  DATABASE_BACKUP_CREATE: 'Création sauvegarde base de données',
  DATABASE_BACKUP_DOWNLOAD: 'Téléchargement sauvegarde base de données',
  DATABASE_RESTORE: 'Restauration de la base de données',
  QUOTATION_CREATE: 'Création de devis',
  QUOTATION_UPDATE: 'Modification de devis brouillon',
  QUOTATION_STATUS_CHANGE: 'Changement de statut de devis',
  QUOTATION_DUPLICATE: 'Duplication de devis',
  QUOTATION_DELETE: 'Suppression de devis brouillon',
  QUOTATION_CONVERT_TO_INVOICE: 'Conversion d’un devis en facture',
  QUOTATION_CLIENT_ACCEPT: 'Acceptation de devis par le client',
  QUOTATION_CLIENT_REJECT: 'Refus de devis par le client',
  CLIENT_DOCUMENT_UPLOAD: 'Dépôt de document par le client',
  CLIENT_NOTIFICATION_MARK_READ: 'Lecture notification client',
  CLIENT_NOTIFICATIONS_READ_ALL: 'Lecture groupée des notifications client',
  AI_SETTINGS_UPDATE: "Mise à jour configuration de l'Assistant IA",
  AI_DOCUMENT_ANALYSIS: 'Analyse de document via Assistant IA',
  FIN_SETTINGS_UPDATE: 'Mise à jour des paramètres financiers',
  CASH_INITIAL_BALANCE_UPDATE: 'Modification du solde initial de trésorerie',
  EXPENSE_CATEGORY_CREATE: 'Création catégorie de dépense',
  EXPENSE_CATEGORY_UPDATE: 'Renommage catégorie de dépense',
  EXPENSE_CATEGORY_DELETE: 'Suppression catégorie de dépense',
  CLIENT_FEE_CREATE: 'Création honoraire client',
  CLIENT_FEE_UPDATE: 'Modification honoraire client',
  INVOICE_CREATE: 'Création de facture client',
  INVOICE_UPDATE: 'Modification de facture brouillon',
  INVOICE_ISSUED_UPDATE: 'Modification contrôlée de facture émise',
  INVOICE_STATUS_CHANGE: 'Changement de statut de facture',
  INVOICE_DUPLICATE: 'Duplication de facture',
  INVOICE_CANCEL: 'Annulation de facture client',
  PAYMENT_RECORD: 'Enregistrement de paiement client',
  PAYMENT_UPDATE: 'Correction d’un paiement client',
  PAYMENT_VOID: 'Annulation d’un paiement client',
  PAYMENT_REMINDER_PREPARE: 'Préparation relance client',
  PAYMENT_REMINDER_COMPLETE: 'Traitement de relance client',
  EXPENSE_CREATE: 'Enregistrement de dépense cabinet',
  EXPENSE_UPDATE: 'Modification de dépense cabinet',
  EXPENSE_DELETE: 'Suppression de dépense cabinet',
  CASH_CORRECTION: 'Correction manuelle de trésorerie',
  DRIVE_OAUTH_START: 'Initialisation connexion OAuth Google Drive',
  DRIVE_OAUTH_CONNECT: 'Connexion Google Drive cabinet réussie',
  DRIVE_OAUTH_DISCONNECT: 'Déconnexion Google Drive cabinet',
  DRIVE_CONFIG_UPDATE: 'Configuration dossier partagé Google Drive',
  LEGAL_DRIVE_SYNC: 'Synchronisation Dossier juridique Google Drive',
  LEGAL_DOC_ASSIGN: 'Classement / affectation document juridique',
  LEGAL_DOC_UPLOAD: 'Téléversement document juridique vers Drive',
  LEGAL_DOC_DOWNLOAD: 'Téléchargement document juridique depuis Drive',
  LEGAL_ALIAS_CREATE: 'Ajout alias Google Drive entreprise',
  LEGAL_ALIAS_DELETE: 'Suppression alias Google Drive entreprise',
  LOGOUT: 'Déconnexion de session',
};

export function formatAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] || action;
}

export function formatFeeFrequency(freq: string): string {
  const labels: Record<string, string> = {
    MONTHLY: 'Mensuel',
    QUARTERLY: 'Trimestriel',
    ANNUAL: 'Annuel',
    PONCTUEL: 'Ponctuel',
    CUSTOM: 'Personnalisé',
  };
  return labels[freq] || freq;
}

export function formatPricingMode(mode: string): string {
  const labels: Record<string, string> = {
    FIXED: 'Prix fixe',
    VARIABLE: 'Prix variable',
    ON_REQUEST: 'Prix sur demande',
    MANUAL: 'Prix personnalisé par devis',
  };
  return labels[mode] || mode;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}
