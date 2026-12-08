import { getAsyncDb, getDb } from '../database/connection.ts';
import { recordAuditLog, recordAuditLogAsync } from './audit.service.ts';
import { getCasablancaToday } from './deadlines.service.ts';
import {
  centsToAmount,
  FinanceServiceError,
} from './financialSettings.service.ts';
import {
  syncOverdueInvoices,
  syncOverdueInvoicesAsync,
} from './invoices.service.ts';
import {
  getBusinessSettings,
  getBusinessSettingsAsync,
} from './settings.service.ts';

export type PaymentReminderType = 'UPCOMING' | 'OVERDUE' | 'PARTIAL' | 'MANUAL';
export type PaymentReminderChannel =
  | 'INTERNAL'
  | 'EMAIL_PREPARED'
  | 'WHATSAPP_PREPARED';
export type PaymentReminderStatus = 'PREPARED' | 'COMPLETED' | 'CANCELLED';

export interface ReminderCandidateDto {
  invoiceId: number;
  invoiceReference: string;
  companyId: number;
  companyName: string;
  companyIf: string;
  companyEmail: string | null;
  companyPhone: string | null;
  status: string;
  issueDate: string;
  dueDate: string | null;
  totalTtc: number;
  amountPaid: number;
  remainingBalance: number;
  remainingCents: number;
  urgency: 'OVERDUE' | 'DUE_SOON' | 'PARTIAL' | 'OPEN';
  daysOverdue: number;
  suggestedType: PaymentReminderType;
  lastReminderAt: string | null;
  remindersCount: number;
}

export interface CompanyUnpaidBalanceDto {
  companyId: number;
  companyName: string;
  companyIf: string;
  openInvoicesCount: number;
  overdueInvoicesCount: number;
  totalInvoicedTtc: number;
  totalPaid: number;
  remainingBalance: number;
  remainingCents: number;
}

export interface PaymentReminderDto {
  id: number;
  invoiceId: number;
  invoiceReference: string;
  companyId: number;
  companyName: string;
  reminderType: PaymentReminderType;
  channel: PaymentReminderChannel;
  preparedText: string;
  status: PaymentReminderStatus;
  completedAt: string | null;
  createdByAdminId: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentRemindersOverviewDto {
  candidates: ReminderCandidateDto[];
  companyBalances: CompanyUnpaidBalanceDto[];
  history: PaymentReminderDto[];
  externalDeliveryConfigured: boolean;
  externalDeliveryNote: string;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function diffDaysIso(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso}T00:00:00Z`);
  const b = Date.parse(`${toIso}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function formatMadText(amount: number): string {
  return `${amount.toFixed(2).replace('.', ',')} DH`;
}

function formatFrDate(iso: string | null): string {
  if (!iso) return 'non précisée';
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

export function buildDefaultReminderMessage(params: {
  cabinetName: string;
  companyName: string;
  invoiceReference: string;
  issueDate: string;
  dueDate: string | null;
  totalTtc: number;
  amountPaid: number;
  remainingBalance: number;
  reminderType: PaymentReminderType;
}): string {
  const greeting = `Bonjour ${params.companyName},`;
  const closing = `Cordialement,\n${params.cabinetName || 'SMART COMPTA'}`;

  if (params.reminderType === 'UPCOMING') {
    return [
      greeting,
      '',
      `Nous vous rappelons à toutes fins utiles que la facture n° ${params.invoiceReference} du ${formatFrDate(params.issueDate)}, d’un montant TTC de ${formatMadText(params.totalTtc)}, arrive à échéance le ${formatFrDate(params.dueDate)}.`,
      `Reste à régler : ${formatMadText(params.remainingBalance)}.`,
      '',
      'Nous vous remercions par avance pour votre règlement.',
      '',
      closing,
    ].join('\n');
  }

  if (params.reminderType === 'PARTIAL') {
    return [
      greeting,
      '',
      `Nous accusons bonne réception de votre règlement partiel de ${formatMadText(params.amountPaid)} sur la facture n° ${params.invoiceReference} (Total TTC : ${formatMadText(params.totalTtc)}).`,
      `Sauf erreur de notre part, un solde de ${formatMadText(params.remainingBalance)} reste dû${params.dueDate ? ` (échéance : ${formatFrDate(params.dueDate)})` : ''}.`,
      '',
      'Merci de bien vouloir procéder au règlement du reliquat et de nous transmettre la référence de paiement.',
      '',
      closing,
    ].join('\n');
  }

  return [
    greeting,
    '',
    `Sauf erreur ou omission de notre part, la facture n° ${params.invoiceReference} émise le ${formatFrDate(params.issueDate)}${params.dueDate ? ` (échéance au ${formatFrDate(params.dueDate)})` : ''} demeure impayée à ce jour pour un montant restant de ${formatMadText(params.remainingBalance)}.`,
    '',
    'Nous vous prions de bien vouloir régulariser cette situation dans les meilleurs délais ou de nous contacter pour toute précision.',
    '',
    closing,
  ].join('\n');
}

export function getPaymentRemindersOverview(
  referenceDate?: string
): PaymentRemindersOverviewDto {
  syncOverdueInvoices(referenceDate);
  const db = getDb();
  const today = getCasablancaToday(referenceDate);
  const soonLimit = addDaysIso(today, 7);

  const openRows = db
    .prepare(
      `SELECT
        i.id AS invoice_id,
        i.reference AS invoice_reference,
        i.company_id,
        c.company_name,
        c.if_number,
        c.email AS company_email,
        c.phone AS company_phone,
        i.status,
        i.issue_date,
        i.due_date,
        i.total_ttc_cents,
        i.amount_paid_cents,
        i.remaining_cents,
        (SELECT MAX(pr.created_at) FROM payment_reminders pr WHERE pr.invoice_id = i.id) AS last_reminder_at,
        (SELECT COUNT(*) FROM payment_reminders pr WHERE pr.invoice_id = i.id) AS reminders_count
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.status IN ('Émise', 'Envoyée', 'Partiellement payée', 'En retard')
         AND i.remaining_cents > 0
       ORDER BY
         CASE WHEN i.due_date IS NOT NULL AND i.due_date < ? THEN 0
              WHEN i.due_date IS NOT NULL AND i.due_date <= ? THEN 1
              ELSE 2 END ASC,
         COALESCE(i.due_date, i.issue_date) ASC,
         i.id DESC`
    )
    .all(today, soonLimit) as Array<{
    invoice_id: number;
    invoice_reference: string;
    company_id: number;
    company_name: string;
    if_number: string;
    company_email: string | null;
    company_phone: string | null;
    status: string;
    issue_date: string;
    due_date: string | null;
    total_ttc_cents: number;
    amount_paid_cents: number;
    remaining_cents: number;
    last_reminder_at: string | null;
    reminders_count: number;
  }>;

  const candidates: ReminderCandidateDto[] = openRows.map((r) => {
    const isOverdue = Boolean(r.due_date && r.due_date < today) || r.status === 'En retard';
    const isDueSoon = !isOverdue && Boolean(r.due_date && r.due_date <= soonLimit);
    const isPartial = r.amount_paid_cents > 0;
    const daysOverdue =
      isOverdue && r.due_date ? Math.max(1, diffDaysIso(r.due_date, today)) : 0;

    let urgency: ReminderCandidateDto['urgency'] = 'OPEN';
    let suggestedType: PaymentReminderType = 'MANUAL';

    if (isOverdue) {
      urgency = 'OVERDUE';
      suggestedType = 'OVERDUE';
    } else if (isPartial) {
      urgency = 'PARTIAL';
      suggestedType = 'PARTIAL';
    } else if (isDueSoon) {
      urgency = 'DUE_SOON';
      suggestedType = 'UPCOMING';
    }

    return {
      invoiceId: r.invoice_id,
      invoiceReference: r.invoice_reference,
      companyId: r.company_id,
      companyName: r.company_name,
      companyIf: r.if_number,
      companyEmail: r.company_email,
      companyPhone: r.company_phone,
      status: r.status,
      issueDate: r.issue_date,
      dueDate: r.due_date,
      totalTtc: centsToAmount(r.total_ttc_cents),
      amountPaid: centsToAmount(r.amount_paid_cents),
      remainingBalance: centsToAmount(r.remaining_cents),
      remainingCents: r.remaining_cents,
      urgency,
      daysOverdue,
      suggestedType,
      lastReminderAt: r.last_reminder_at,
      remindersCount: Number(r.reminders_count || 0),
    };
  });

  const companyRows = db
    .prepare(
      `SELECT
        c.id AS company_id,
        c.company_name,
        c.if_number,
        COUNT(*) AS open_invoices_count,
        SUM(CASE WHEN i.status = 'En retard' OR (i.due_date IS NOT NULL AND i.due_date < ?) THEN 1 ELSE 0 END) AS overdue_invoices_count,
        SUM(i.total_ttc_cents) AS total_invoiced_cents,
        SUM(i.amount_paid_cents) AS total_paid_cents,
        SUM(i.remaining_cents) AS remaining_cents
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.status IN ('Émise', 'Envoyée', 'Partiellement payée', 'En retard')
         AND i.remaining_cents > 0
       GROUP BY c.id
       ORDER BY remaining_cents DESC, c.company_name ASC`
    )
    .all(today) as Array<{
    company_id: number;
    company_name: string;
    if_number: string;
    open_invoices_count: number;
    overdue_invoices_count: number;
    total_invoiced_cents: number;
    total_paid_cents: number;
    remaining_cents: number;
  }>;

  const companyBalances: CompanyUnpaidBalanceDto[] = companyRows.map((c) => ({
    companyId: c.company_id,
    companyName: c.company_name,
    companyIf: c.if_number,
    openInvoicesCount: Number(c.open_invoices_count || 0),
    overdueInvoicesCount: Number(c.overdue_invoices_count || 0),
    totalInvoicedTtc: centsToAmount(Number(c.total_invoiced_cents || 0)),
    totalPaid: centsToAmount(Number(c.total_paid_cents || 0)),
    remainingBalance: centsToAmount(Number(c.remaining_cents || 0)),
    remainingCents: Number(c.remaining_cents || 0),
  }));

  const historyRows = db
    .prepare(
      `SELECT
        pr.*,
        i.reference AS invoice_reference,
        c.company_name
       FROM payment_reminders pr
       INNER JOIN invoices i ON i.id = pr.invoice_id
       INNER JOIN companies c ON c.id = pr.company_id
       ORDER BY pr.id DESC
       LIMIT 100`
    )
    .all() as Array<{
    id: number;
    invoice_id: number;
    invoice_reference: string;
    company_id: number;
    company_name: string;
    reminder_type: PaymentReminderType;
    channel: PaymentReminderChannel;
    prepared_text: string;
    status: PaymentReminderStatus;
    completed_at: string | null;
    created_by_admin_id: number | null;
    created_at: string;
    updated_at: string;
  }>;

  const history: PaymentReminderDto[] = historyRows.map((h) => ({
    id: h.id,
    invoiceId: h.invoice_id,
    invoiceReference: h.invoice_reference,
    companyId: h.company_id,
    companyName: h.company_name,
    reminderType: h.reminder_type,
    channel: h.channel,
    preparedText: h.prepared_text,
    status: h.status,
    completedAt: h.completed_at,
    createdByAdminId: h.created_by_admin_id,
    createdAt: h.created_at,
    updatedAt: h.updated_at,
  }));

  return {
    candidates,
    companyBalances,
    history,
    externalDeliveryConfigured: false,
    externalDeliveryNote:
      'Aucun connecteur SMTP ou WhatsApp externe n’est configuré sur cet environnement. Les messages de relance sont générés et enregistrés pour copie et envoi manuel par l’administrateur.',
  };
}

export function preparePaymentReminder(input: {
  invoiceId: number;
  reminderType?: PaymentReminderType;
  channel?: PaymentReminderChannel;
  customText?: string | null;
  markCompleted?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): PaymentReminderDto {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT i.id, i.reference, i.company_id, c.company_name, i.status,
              i.issue_date, i.due_date, i.total_ttc_cents, i.amount_paid_cents, i.remaining_cents
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.id = ?`
    )
    .get(input.invoiceId) as
    | {
        id: number;
        reference: string;
        company_id: number;
        company_name: string;
        status: string;
        issue_date: string;
        due_date: string | null;
        total_ttc_cents: number;
        amount_paid_cents: number;
        remaining_cents: number;
      }
    | undefined;

  if (!row) {
    throw new FinanceServiceError('Facture introuvable.', 404);
  }
  if (row.status === 'Brouillon' || row.status === 'Annulée') {
    throw new FinanceServiceError(
      'Impossible de préparer une relance pour une facture brouillon ou annulée.',
      400
    );
  }

  const reminderType: PaymentReminderType =
    input.reminderType &&
    ['UPCOMING', 'OVERDUE', 'PARTIAL', 'MANUAL'].includes(input.reminderType)
      ? input.reminderType
      : row.amount_paid_cents > 0
        ? 'PARTIAL'
        : 'OVERDUE';

  const channel: PaymentReminderChannel =
    input.channel &&
    ['INTERNAL', 'EMAIL_PREPARED', 'WHATSAPP_PREPARED'].includes(input.channel)
      ? input.channel
      : 'INTERNAL';

  const settings = getBusinessSettings();
  const preparedText =
    input.customText && input.customText.trim().length >= 5
      ? input.customText.trim()
      : buildDefaultReminderMessage({
          cabinetName: settings.cabinetName,
          companyName: row.company_name,
          invoiceReference: row.reference,
          issueDate: row.issue_date,
          dueDate: row.due_date,
          totalTtc: centsToAmount(row.total_ttc_cents),
          amountPaid: centsToAmount(row.amount_paid_cents),
          remainingBalance: centsToAmount(row.remaining_cents),
          reminderType,
        });

  const status: PaymentReminderStatus = input.markCompleted
    ? 'COMPLETED'
    : 'PREPARED';

  const info = db
    .prepare(
      `INSERT INTO payment_reminders (
        invoice_id, company_id, reminder_type, channel, prepared_text,
        status, completed_at, created_by_admin_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.id,
      row.company_id,
      reminderType,
      channel,
      preparedText,
      status,
      input.markCompleted ? new Date().toISOString() : null,
      input.actorId
    );

  const createdId = Number(info.lastInsertRowid);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    action: 'PAYMENT_REMINDER_PREPARE',
    targetType: 'PAYMENT_REMINDER',
    targetId: createdId,
    details: {
      invoiceId: row.id,
      invoiceReference: row.reference,
      reminderType,
      channel,
      status,
    },
    ipAddress: input.ipAddress,
  });

  const created = db
    .prepare(
      `SELECT pr.*, i.reference AS invoice_reference, c.company_name
       FROM payment_reminders pr
       INNER JOIN invoices i ON i.id = pr.invoice_id
       INNER JOIN companies c ON c.id = pr.company_id
       WHERE pr.id = ?`
    )
    .get(createdId) as {
    id: number;
    invoice_id: number;
    invoice_reference: string;
    company_id: number;
    company_name: string;
    reminder_type: PaymentReminderType;
    channel: PaymentReminderChannel;
    prepared_text: string;
    status: PaymentReminderStatus;
    completed_at: string | null;
    created_by_admin_id: number | null;
    created_at: string;
    updated_at: string;
  };

  return {
    id: created.id,
    invoiceId: created.invoice_id,
    invoiceReference: created.invoice_reference,
    companyId: created.company_id,
    companyName: created.company_name,
    reminderType: created.reminder_type,
    channel: created.channel,
    preparedText: created.prepared_text,
    status: created.status,
    completedAt: created.completed_at,
    createdByAdminId: created.created_by_admin_id,
    createdAt: created.created_at,
    updatedAt: created.updated_at,
  };
}

export function markPaymentReminderCompleted(input: {
  reminderId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): PaymentReminderDto {
  const db = getDb();
  const existing = db
    .prepare('SELECT id, status FROM payment_reminders WHERE id = ?')
    .get(input.reminderId) as { id: number; status: string } | undefined;

  if (!existing) {
    throw new FinanceServiceError('Relance introuvable.', 404);
  }

  db.prepare(
    `UPDATE payment_reminders SET
      status = 'COMPLETED',
      completed_at = COALESCE(completed_at, datetime('now')),
      updated_at = datetime('now')
     WHERE id = ?`
  ).run(input.reminderId);

  recordAuditLog({
    actorRole: 'ADMIN',
    actorId: input.actorId,
    actorLabel: input.actorLabel,
    action: 'PAYMENT_REMINDER_COMPLETE',
    targetType: 'PAYMENT_REMINDER',
    targetId: input.reminderId,
    ipAddress: input.ipAddress,
  });

  const updated = db
    .prepare(
      `SELECT pr.*, i.reference AS invoice_reference, c.company_name
       FROM payment_reminders pr
       INNER JOIN invoices i ON i.id = pr.invoice_id
       INNER JOIN companies c ON c.id = pr.company_id
       WHERE pr.id = ?`
    )
    .get(input.reminderId) as {
    id: number;
    invoice_id: number;
    invoice_reference: string;
    company_id: number;
    company_name: string;
    reminder_type: PaymentReminderType;
    channel: PaymentReminderChannel;
    prepared_text: string;
    status: PaymentReminderStatus;
    completed_at: string | null;
    created_by_admin_id: number | null;
    created_at: string;
    updated_at: string;
  };

  return {
    id: updated.id,
    invoiceId: updated.invoice_id,
    invoiceReference: updated.invoice_reference,
    companyId: updated.company_id,
    companyName: updated.company_name,
    reminderType: updated.reminder_type,
    channel: updated.channel,
    preparedText: updated.prepared_text,
    status: updated.status,
    completedAt: updated.completed_at,
    createdByAdminId: updated.created_by_admin_id,
    createdAt: updated.created_at,
    updatedAt: updated.updated_at,
  };
}

export async function getPaymentRemindersOverviewAsync(
  referenceDate?: string
): Promise<PaymentRemindersOverviewDto> {
  await syncOverdueInvoicesAsync(referenceDate);
  const db = await getAsyncDb();
  const today = getCasablancaToday(referenceDate);
  const soonLimit = addDaysIso(today, 7);

  const openRows = await db.queryAll<{
    invoice_id: number;
    invoice_reference: string;
    company_id: number;
    company_name: string;
    if_number: string;
    company_email: string | null;
    company_phone: string | null;
    status: string;
    issue_date: string;
    due_date: string | null;
    total_ttc_cents: number | string;
    amount_paid_cents: number | string;
    remaining_cents: number | string;
    last_reminder_at: string | null;
    reminders_count: number | string;
  }>(
    `SELECT
      i.id AS invoice_id,
      i.reference AS invoice_reference,
      i.company_id,
      c.company_name,
      c.if_number,
      c.email AS company_email,
      c.phone AS company_phone,
      i.status,
      i.issue_date,
      i.due_date,
      i.total_ttc_cents,
      i.amount_paid_cents,
      i.remaining_cents,
      (SELECT MAX(pr.created_at) FROM payment_reminders pr WHERE pr.invoice_id = i.id) AS last_reminder_at,
      (SELECT COUNT(*) FROM payment_reminders pr WHERE pr.invoice_id = i.id) AS reminders_count
     FROM invoices i
     INNER JOIN companies c ON c.id = i.company_id
     WHERE i.status IN ('Émise', 'Envoyée', 'Partiellement payée', 'En retard')
       AND i.remaining_cents > 0
     ORDER BY
       CASE WHEN i.due_date IS NOT NULL AND i.due_date < ? THEN 0
            WHEN i.due_date IS NOT NULL AND i.due_date <= ? THEN 1
            ELSE 2 END ASC,
       COALESCE(i.due_date, i.issue_date) ASC,
       i.id DESC`,
    [today, soonLimit]
  );

  const candidates: ReminderCandidateDto[] = openRows.map((r) => {
    const totalTtcCents = Number(r.total_ttc_cents || 0);
    const amountPaidCents = Number(r.amount_paid_cents || 0);
    const remainingCents = Number(r.remaining_cents || 0);
    const isOverdue =
      Boolean(r.due_date && r.due_date < today) || r.status === 'En retard';
    const isDueSoon = !isOverdue && Boolean(r.due_date && r.due_date <= soonLimit);
    const isPartial = amountPaidCents > 0;
    const daysOverdue =
      isOverdue && r.due_date ? Math.max(1, diffDaysIso(r.due_date, today)) : 0;

    let urgency: ReminderCandidateDto['urgency'] = 'OPEN';
    let suggestedType: PaymentReminderType = 'MANUAL';

    if (isOverdue) {
      urgency = 'OVERDUE';
      suggestedType = 'OVERDUE';
    } else if (isPartial) {
      urgency = 'PARTIAL';
      suggestedType = 'PARTIAL';
    } else if (isDueSoon) {
      urgency = 'DUE_SOON';
      suggestedType = 'UPCOMING';
    }

    return {
      invoiceId: Number(r.invoice_id),
      invoiceReference: r.invoice_reference,
      companyId: Number(r.company_id),
      companyName: r.company_name,
      companyIf: r.if_number,
      companyEmail: r.company_email,
      companyPhone: r.company_phone,
      status: r.status,
      issueDate: r.issue_date,
      dueDate: r.due_date,
      totalTtc: centsToAmount(totalTtcCents),
      amountPaid: centsToAmount(amountPaidCents),
      remainingBalance: centsToAmount(remainingCents),
      remainingCents,
      urgency,
      daysOverdue,
      suggestedType,
      lastReminderAt: r.last_reminder_at,
      remindersCount: Number(r.reminders_count || 0),
    };
  });

  const companyRows = await db.queryAll<{
    company_id: number;
    company_name: string;
    if_number: string;
    open_invoices_count: number | string;
    overdue_invoices_count: number | string;
    total_invoiced_cents: number | string;
    total_paid_cents: number | string;
    remaining_cents: number | string;
  }>(
    `SELECT
      c.id AS company_id,
      c.company_name,
      c.if_number,
      COUNT(*) AS open_invoices_count,
      SUM(CASE WHEN i.status = 'En retard' OR (i.due_date IS NOT NULL AND i.due_date < ?) THEN 1 ELSE 0 END) AS overdue_invoices_count,
      SUM(i.total_ttc_cents) AS total_invoiced_cents,
      SUM(i.amount_paid_cents) AS total_paid_cents,
      SUM(i.remaining_cents) AS remaining_cents
     FROM invoices i
     INNER JOIN companies c ON c.id = i.company_id
     WHERE i.status IN ('Émise', 'Envoyée', 'Partiellement payée', 'En retard')
       AND i.remaining_cents > 0
     GROUP BY c.id, c.company_name, c.if_number
     ORDER BY remaining_cents DESC, c.company_name ASC`,
    [today]
  );

  const companyBalances: CompanyUnpaidBalanceDto[] = companyRows.map((c) => {
    const remainingCents = Number(c.remaining_cents || 0);
    return {
      companyId: Number(c.company_id),
      companyName: c.company_name,
      companyIf: c.if_number,
      openInvoicesCount: Number(c.open_invoices_count || 0),
      overdueInvoicesCount: Number(c.overdue_invoices_count || 0),
      totalInvoicedTtc: centsToAmount(Number(c.total_invoiced_cents || 0)),
      totalPaid: centsToAmount(Number(c.total_paid_cents || 0)),
      remainingBalance: centsToAmount(remainingCents),
      remainingCents,
    };
  });

  const historyRows = await db.queryAll<{
    id: number;
    invoice_id: number;
    invoice_reference: string;
    company_id: number;
    company_name: string;
    reminder_type: PaymentReminderType;
    channel: PaymentReminderChannel;
    prepared_text: string;
    status: PaymentReminderStatus;
    completed_at: string | null;
    created_by_admin_id: number | null;
    created_at: string;
    updated_at: string;
  }>(
    `SELECT
      pr.*,
      i.reference AS invoice_reference,
      c.company_name
     FROM payment_reminders pr
     INNER JOIN invoices i ON i.id = pr.invoice_id
     INNER JOIN companies c ON c.id = pr.company_id
     ORDER BY pr.id DESC
     LIMIT 100`
  );

  const history: PaymentReminderDto[] = historyRows.map((h) => ({
    id: Number(h.id),
    invoiceId: Number(h.invoice_id),
    invoiceReference: h.invoice_reference,
    companyId: Number(h.company_id),
    companyName: h.company_name,
    reminderType: h.reminder_type,
    channel: h.channel,
    preparedText: h.prepared_text,
    status: h.status,
    completedAt: h.completed_at,
    createdByAdminId:
      h.created_by_admin_id !== null && h.created_by_admin_id !== undefined
        ? Number(h.created_by_admin_id)
        : null,
    createdAt: h.created_at,
    updatedAt: h.updated_at,
  }));

  return {
    candidates,
    companyBalances,
    history,
    externalDeliveryConfigured: false,
    externalDeliveryNote:
      'Aucun connecteur SMTP ou WhatsApp externe n’est configuré sur cet environnement. Les messages de relance sont générés et enregistrés pour copie et envoi manuel par l’administrateur.',
  };
}

export async function preparePaymentReminderAsync(input: {
  invoiceId: number;
  reminderType?: PaymentReminderType;
  channel?: PaymentReminderChannel;
  customText?: string | null;
  markCompleted?: boolean;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<PaymentReminderDto> {
  const settings = await getBusinessSettingsAsync();
  const db = await getAsyncDb();

  return db.transaction(async (tx) => {
    const row = await tx.queryOne<{
      id: number;
      reference: string;
      company_id: number;
      company_name: string;
      status: string;
      issue_date: string;
      due_date: string | null;
      total_ttc_cents: number | string;
      amount_paid_cents: number | string;
      remaining_cents: number | string;
    }>(
      `SELECT i.id, i.reference, i.company_id, c.company_name, i.status,
              i.issue_date, i.due_date, i.total_ttc_cents, i.amount_paid_cents, i.remaining_cents
       FROM invoices i
       INNER JOIN companies c ON c.id = i.company_id
       WHERE i.id = ?`,
      [input.invoiceId]
    );

    if (!row) {
      throw new FinanceServiceError('Facture introuvable.', 404);
    }
    if (row.status === 'Brouillon' || row.status === 'Annulée') {
      throw new FinanceServiceError(
        'Impossible de préparer une relance pour une facture brouillon ou annulée.',
        400
      );
    }

    const totalTtcCents = Number(row.total_ttc_cents || 0);
    const amountPaidCents = Number(row.amount_paid_cents || 0);
    const remainingCents = Number(row.remaining_cents || 0);

    const reminderType: PaymentReminderType =
      input.reminderType &&
      ['UPCOMING', 'OVERDUE', 'PARTIAL', 'MANUAL'].includes(input.reminderType)
        ? input.reminderType
        : amountPaidCents > 0
          ? 'PARTIAL'
          : 'OVERDUE';

    const channel: PaymentReminderChannel =
      input.channel &&
      ['INTERNAL', 'EMAIL_PREPARED', 'WHATSAPP_PREPARED'].includes(input.channel)
        ? input.channel
        : 'INTERNAL';

    const preparedText =
      input.customText && input.customText.trim().length >= 5
        ? input.customText.trim()
        : buildDefaultReminderMessage({
            cabinetName: settings.cabinetName,
            companyName: row.company_name,
            invoiceReference: row.reference,
            issueDate: row.issue_date,
            dueDate: row.due_date,
            totalTtc: centsToAmount(totalTtcCents),
            amountPaid: centsToAmount(amountPaidCents),
            remainingBalance: centsToAmount(remainingCents),
            reminderType,
          });

    const status: PaymentReminderStatus = input.markCompleted
      ? 'COMPLETED'
      : 'PREPARED';

    const res = await tx.execute(
      `INSERT INTO payment_reminders (
        invoice_id, company_id, reminder_type, channel, prepared_text,
        status, completed_at, created_by_admin_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      RETURNING id`,
      [
        Number(row.id),
        Number(row.company_id),
        reminderType,
        channel,
        preparedText,
        status,
        input.markCompleted ? new Date().toISOString() : null,
        input.actorId,
      ]
    );

    const createdId = res.lastInsertId;
    if (!createdId) {
      throw new FinanceServiceError(
        'Impossible d’enregistrer la relance.',
        500
      );
    }

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'PAYMENT_REMINDER_PREPARE',
        targetType: 'PAYMENT_REMINDER',
        targetId: createdId,
        details: {
          invoiceId: Number(row.id),
          invoiceReference: row.reference,
          reminderType,
          channel,
          status,
        },
        ipAddress: input.ipAddress,
      },
      tx
    );

    const created = await tx.queryOne<{
      id: number;
      invoice_id: number;
      invoice_reference: string;
      company_id: number;
      company_name: string;
      reminder_type: PaymentReminderType;
      channel: PaymentReminderChannel;
      prepared_text: string;
      status: PaymentReminderStatus;
      completed_at: string | null;
      created_by_admin_id: number | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT pr.*, i.reference AS invoice_reference, c.company_name
       FROM payment_reminders pr
       INNER JOIN invoices i ON i.id = pr.invoice_id
       INNER JOIN companies c ON c.id = pr.company_id
       WHERE pr.id = ?`,
      [createdId]
    );
    if (!created) {
      throw new FinanceServiceError('Relance créée introuvable.', 500);
    }

    return {
      id: Number(created.id),
      invoiceId: Number(created.invoice_id),
      invoiceReference: created.invoice_reference,
      companyId: Number(created.company_id),
      companyName: created.company_name,
      reminderType: created.reminder_type,
      channel: created.channel,
      preparedText: created.prepared_text,
      status: created.status,
      completedAt: created.completed_at,
      createdByAdminId:
        created.created_by_admin_id !== null &&
        created.created_by_admin_id !== undefined
          ? Number(created.created_by_admin_id)
          : null,
      createdAt: created.created_at,
      updatedAt: created.updated_at,
    };
  });
}

export async function markPaymentReminderCompletedAsync(input: {
  reminderId: number;
  actorId: number | null;
  actorLabel: string;
  ipAddress: string | null;
}): Promise<PaymentReminderDto> {
  const db = await getAsyncDb();
  return db.transaction(async (tx) => {
    const existing = await tx.queryOne<{ id: number; status: string }>(
      'SELECT id, status FROM payment_reminders WHERE id = ?',
      [input.reminderId]
    );

    if (!existing) {
      throw new FinanceServiceError('Relance introuvable.', 404);
    }

    await tx.execute(
      `UPDATE payment_reminders SET
        status = 'COMPLETED',
        completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
        updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [input.reminderId]
    );

    await recordAuditLogAsync(
      {
        actorRole: 'ADMIN',
        actorId: input.actorId,
        actorLabel: input.actorLabel,
        action: 'PAYMENT_REMINDER_COMPLETE',
        targetType: 'PAYMENT_REMINDER',
        targetId: input.reminderId,
        ipAddress: input.ipAddress,
      },
      tx
    );

    const updated = await tx.queryOne<{
      id: number;
      invoice_id: number;
      invoice_reference: string;
      company_id: number;
      company_name: string;
      reminder_type: PaymentReminderType;
      channel: PaymentReminderChannel;
      prepared_text: string;
      status: PaymentReminderStatus;
      completed_at: string | null;
      created_by_admin_id: number | null;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT pr.*, i.reference AS invoice_reference, c.company_name
       FROM payment_reminders pr
       INNER JOIN invoices i ON i.id = pr.invoice_id
       INNER JOIN companies c ON c.id = pr.company_id
       WHERE pr.id = ?`,
      [input.reminderId]
    );
    if (!updated) {
      throw new FinanceServiceError('Relance introuvable.', 404);
    }

    return {
      id: Number(updated.id),
      invoiceId: Number(updated.invoice_id),
      invoiceReference: updated.invoice_reference,
      companyId: Number(updated.company_id),
      companyName: updated.company_name,
      reminderType: updated.reminder_type,
      channel: updated.channel,
      preparedText: updated.prepared_text,
      status: updated.status,
      completedAt: updated.completed_at,
      createdByAdminId:
        updated.created_by_admin_id !== null &&
        updated.created_by_admin_id !== undefined
          ? Number(updated.created_by_admin_id)
          : null,
      createdAt: updated.created_at,
      updatedAt: updated.updated_at,
    };
  });
}
