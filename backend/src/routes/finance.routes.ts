import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { getAppConfig } from '../config/env.ts';
import { DatabaseBusyError } from '../database/types.ts';
import { asyncHandler } from '../middleware/asyncHandler.ts';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import {
  createClientFeeAsync,
  FEE_BILLING_FREQUENCIES,
  getClientFeeHistoryAsync,
  listClientFeesAsync,
  updateClientFeeAsync,
} from '../services/clientFees.service.ts';
import { getCompanyDetailsAsync } from '../services/clients.service.ts';
import {
  createExpenseAsync,
  deleteExpenseAsync,
  getExpenseAttachmentForDownloadAsync,
  getExpenseByIdAsync,
  listExpensesAsync,
  updateExpenseAsync,
} from '../services/expenses.service.ts';
import { getFinancialDashboardAsync } from '../services/financialDashboard.service.ts';
import {
  generateClientFeesReportPdfBuffer,
  generateClientStatementPdfBuffer,
  generateInvoicePdfBuffer,
  generatePaymentReceiptPdfBuffer,
} from '../services/financialPdf.service.ts';
import {
  createExpenseCategoryAsync,
  deleteExpenseCategoryAsync,
  FinanceServiceError,
  getFinancialSettingsAsync,
  listExpenseCategoriesAsync,
  renameExpenseCategoryAsync,
  updateFinancialSettingsAsync,
} from '../services/financialSettings.service.ts';
import {
  cancelInvoiceAsync,
  changeInvoiceStatusAsync,
  createInvoiceAsync,
  duplicateInvoiceAsync,
  getAdminInvoiceByIdAsync,
  getClientInvoiceByIdAsync,
  listAdminInvoicesAsync,
  listClientInvoicesAsync,
  updateInvoiceAsync,
} from '../services/invoices.service.ts';
import {
  getPaymentRemindersOverviewAsync,
  markPaymentReminderCompletedAsync,
  preparePaymentReminderAsync,
} from '../services/paymentReminders.service.ts';
import {
  getAdminPaymentByIdAsync,
  getAdminPaymentsOverviewAsync,
  getClientPaymentByIdAsync,
  getClientPaymentsOverviewAsync,
  getPaymentHistoryAsync,
  listAdminPaymentsAsync,
  PAYMENT_METHODS,
  recordPaymentAsync,
  updatePaymentAsync,
  voidPaymentAsync,
} from '../services/payments.service.ts';
import { getBusinessSettingsAsync } from '../services/settings.service.ts';
import {
  addCashCorrectionAsync,
  getTreasuryOverviewAsync,
} from '../services/treasury.service.ts';

function getClientIp(req: Request): string | null {
  const forwarded = req.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.ip || null;
}

function getAdminActor(req: Request): { id: number | null; label: string } {
  if (req.auth?.role === 'ADMIN') {
    return { id: req.auth.admin.id, label: req.auth.admin.email };
  }
  return { id: null, label: 'admin' };
}

function parseId(raw: string | string[]): number | null {
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (!/^\d+$/.test(val)) return null;
  const num = Number(val);
  return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function sendFinanceError(
  res: Response,
  next: NextFunction,
  err: unknown,
  fallbackMsg: string
): void {
  if (err instanceof FinanceServiceError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  if (err instanceof DatabaseBusyError) {
    next(err);
    return;
  }
  res.status(500).json({ error: fallbackMsg });
}

function handleOptionalUploadMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = (req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('multipart/form-data')) {
    next();
    return;
  }
  const config = getAppConfig();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: config.maxUploadSizeBytes,
      files: 1,
    },
  }).single('file');

  upload(req, res, (err: unknown) => {
    if (!err) {
      next();
      return;
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      const maxMb = Math.round(config.maxUploadSizeBytes / (1024 * 1024));
      res.status(400).json({
        error: `Fichier trop volumineux. Taille maximale autorisée : ${maxMb} Mo.`,
      });
      return;
    }
    res.status(400).json({ error: 'Erreur lors de la réception du justificatif.' });
  });
}

function sendPdfBuffer(
  res: Response,
  buffer: Buffer,
  filename: string,
  inline: boolean
): void {
  const disposition = inline ? 'inline' : 'attachment';
  const safeName = filename.replace(/[^a-zA-Z0-9_.-]/g, '_');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('Content-Disposition', `${disposition}; filename="${safeName}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buffer);
}

// ================= ZOD SCHEMAS =================

const settingsSchema = z.object({
  invoicePrefix: z.string().trim().min(2).max(12).optional(),
  invoiceNumberPadding: z.coerce.number().int().min(3).max(8).optional(),
  receiptPrefix: z.string().trim().min(2).max(12).optional(),
  feeReportPrefix: z.string().trim().min(2).max(12).optional(),
  statementPrefix: z.string().trim().min(2).max(12).optional(),
  bankName: z.string().trim().max(160).optional().nullable(),
  bankRib: z.string().trim().max(80).optional().nullable(),
  bankIban: z.string().trim().max(80).optional().nullable(),
  bankSwift: z.string().trim().max(40).optional().nullable(),
  defaultPaymentTerms: z.string().trim().max(1000).optional().nullable(),
  defaultPdfFooter: z.string().trim().max(1000).optional().nullable(),
  showBankDetailsOnInvoice: z.boolean().optional(),
  showHeaderOnPdf: z.boolean().optional(),
  currencyDisplay: z.string().trim().max(10).optional(),
  initialCashBalance: z.coerce.number().optional(),
  allowOverpaymentWithConfirmation: z.boolean().optional(),
});

const feeSchema = z.object({
  companyId: z.coerce.number().int().positive(),
  label: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1000).optional().nullable(),
  billingFrequency: z.enum(FEE_BILLING_FREQUENCIES as [string, ...string[]]),
  amountHt: z.coerce.number().min(0),
  tvaRate: z.coerce.number().min(0).max(100).optional(),
  isTvaExempt: z.boolean().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable()
    .or(z.literal('')),
  internalNotes: z.string().trim().max(1500).optional().nullable(),
  isActive: z.boolean().optional(),
});

const feeUpdateSchema = feeSchema.partial().omit({ companyId: true });

const invoiceItemSchema = z.object({
  feeId: z.coerce.number().int().positive().optional().nullable(),
  label: z.string().trim().min(2).max(220),
  description: z.string().trim().max(1000).optional().nullable(),
  quantity: z.coerce.number().positive(),
  unitLabel: z.string().trim().max(40).optional().nullable(),
  unitPrice: z.coerce.number().min(0),
  discountPercent: z.coerce.number().min(0).max(100).optional(),
  tvaRate: z.coerce.number().min(0).max(100).optional(),
  isTvaExempt: z.boolean().optional(),
});

const createInvoiceSchema = z.object({
  companyId: z.coerce.number().int().positive(),
  status: z.enum(['Brouillon', 'Émise', 'Envoyée']).optional(),
  issueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable()
    .or(z.literal('')),
  discountPercent: z.coerce.number().min(0).max(100).optional(),
  additionalFees: z.coerce.number().min(0).optional(),
  additionalFeesTvaRate: z.coerce.number().min(0).max(100).optional(),
  additionalFeesIsTvaExempt: z.boolean().optional(),
  additionalFeesLabel: z.string().trim().max(200).optional().nullable(),
  paymentTerms: z.string().trim().max(1000).optional().nullable(),
  observations: z.string().trim().max(2000).optional().nullable(),
  internalNotes: z.string().trim().max(2000).optional().nullable(),
  items: z.array(invoiceItemSchema).min(1),
});

const updateInvoiceSchema = createInvoiceSchema
  .omit({ companyId: true, status: true })
  .extend({
    editReason: z.string().trim().max(500).optional().nullable(),
  });

const recordPaymentSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
  amount: z.coerce.number().positive(),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS as [string, ...string[]]),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  observation: z.string().trim().max(1000).optional().nullable(),
  idempotencyKey: z.string().trim().max(120).optional().nullable(),
  allowOverpaymentConfirmed: z.boolean().optional(),
});

const updatePaymentSchema = z.object({
  amount: z.coerce.number().positive().optional(),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS as [string, ...string[]]).optional(),
  paymentReference: z.string().trim().max(120).optional().nullable(),
  observation: z.string().trim().max(1000).optional().nullable(),
  editReason: z.string().trim().min(3).max(500),
  allowOverpaymentConfirmed: z.boolean().optional(),
});

const prepareReminderSchema = z.object({
  invoiceId: z.coerce.number().int().positive(),
  reminderType: z.enum(['UPCOMING', 'OVERDUE', 'PARTIAL', 'MANUAL']).optional(),
  channel: z
    .enum(['INTERNAL', 'EMAIL_PREPARED', 'WHATSAPP_PREPARED'])
    .optional(),
  customText: z.string().trim().max(4000).optional().nullable(),
  markCompleted: z.boolean().optional(),
});

const expenseBodySchema = z.object({
  categoryId: z.coerce.number().int().positive().optional(),
  categoryName: z.string().trim().min(2).max(80).optional(),
  description: z.string().trim().min(2).max(250),
  supplier: z.string().trim().max(150).optional().nullable(),
  reference: z.string().trim().max(120).optional().nullable(),
  amount: z.coerce.number().positive(),
  expenseDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  paymentStatus: z.enum(['PAYÉE', 'NON PAYÉE']).optional(),
  paymentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .nullable()
    .or(z.literal('')),
  paymentMethod: z
    .enum(PAYMENT_METHODS as [string, ...string[]])
    .optional()
    .nullable()
    .or(z.literal('')),
  notes: z.string().trim().max(1500).optional().nullable(),
  removeAttachment: z
    .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
    .optional(),
});

const cashCorrectionSchema = z.object({
  direction: z.enum(['IN', 'OUT']),
  amount: z.coerce.number().positive(),
  movementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS as [string, ...string[]]).optional().nullable(),
  reference: z.string().trim().max(120).optional().nullable(),
  label: z.string().trim().min(3).max(200),
  notes: z.string().trim().min(3).max(1000),
});

export function createFinanceRouter(): Router {
  const router = Router();

  // ================= ADMIN: FINANCIAL DASHBOARD =================
  router.get(
    '/admin/finance/dashboard',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      try {
        const dashboard = await getFinancialDashboardAsync({
          preset:
            typeof req.query.preset === 'string' ? req.query.preset : 'MONTH',
          dateFrom:
            typeof req.query.dateFrom === 'string'
              ? req.query.dateFrom
              : undefined,
          dateTo:
            typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          referenceDate:
            typeof req.query.referenceDate === 'string'
              ? req.query.referenceDate
              : undefined,
        });
        res.json(dashboard);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du calcul du tableau de bord financier.'
        );
      }
    })
  );

  // ================= ADMIN: FINANCIAL SETTINGS & EXPENSE CATEGORIES =================
  router.get(
    '/admin/finance/settings',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      const settings = await getFinancialSettingsAsync();
      const expenseCategories = await listExpenseCategoriesAsync();
      res.json({
        settings,
        expenseCategories,
      });
    })
  );

  router.put(
    '/admin/finance/settings',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = settingsSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Paramètres financiers invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const settings = await updateFinancialSettingsAsync({
          ...parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ settings });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la mise à jour des paramètres financiers.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/expense-categories',
    requireAdmin,
    asyncHandler(async (_req, res) => {
      res.json({ categories: await listExpenseCategoriesAsync() });
    })
  );

  router.post(
    '/admin/finance/expense-categories',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const actor = getAdminActor(req);
      try {
        const category = await createExpenseCategoryAsync({
          name,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ category });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la création de catégorie.'
        );
      }
    })
  );

  router.put(
    '/admin/finance/expense-categories/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant catégorie invalide.' });
        return;
      }
      const name = typeof req.body?.name === 'string' ? req.body.name : '';
      const actor = getAdminActor(req);
      try {
        const category = await renameExpenseCategoryAsync({
          id,
          name,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ category });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la modification de catégorie.'
        );
      }
    })
  );

  router.delete(
    '/admin/finance/expense-categories/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant catégorie invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        await deleteExpenseCategoryAsync({
          id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la suppression de catégorie.'
        );
      }
    })
  );

  // ================= ADMIN: CLIENT FEES =================
  router.get(
    '/admin/finance/fees',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const companyId = Number(req.query.companyId || 0);
      const activeOnly =
        req.query.activeOnly === 'true'
          ? true
          : req.query.activeOnly === 'false'
            ? false
            : undefined;
      const items = await listClientFeesAsync({
        companyId:
          Number.isFinite(companyId) && companyId > 0 ? companyId : undefined,
        frequency:
          typeof req.query.frequency === 'string'
            ? req.query.frequency
            : undefined,
        activeOnly,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.post(
    '/admin/finance/fees',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = feeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données d’honoraire invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const fee = await createClientFeeAsync({
          ...parsed.data,
          billingFrequency: parsed.data.billingFrequency as any,
          endDate: parsed.data.endDate || null,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ fee });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la création de l’honoraire.'
        );
      }
    })
  );

  router.put(
    '/admin/finance/fees/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant honoraire invalide.' });
        return;
      }
      const parsed = feeUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données d’honoraire invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const fee = await updateClientFeeAsync({
          feeId: id,
          ...parsed.data,
          billingFrequency: parsed.data.billingFrequency as any,
          endDate:
            parsed.data.endDate !== undefined
              ? parsed.data.endDate || null
              : undefined,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ fee });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la mise à jour de l’honoraire.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/fees/:id/history',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant honoraire invalide.' });
        return;
      }
      try {
        res.json({ history: await getClientFeeHistoryAsync(id) });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de l’historique.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/companies/:companyId/fees-pdf',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = parseId(req.params.companyId);
      if (!companyId) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }
      try {
        const details = await getCompanyDetailsAsync(companyId);
        if (!details) {
          res.status(404).json({ error: 'Entreprise introuvable.' });
          return;
        }
        const company = details.company;
        const fees = await listClientFeesAsync({ companyId });
        const settings = await getBusinessSettingsAsync();
        const finSettings = await getFinancialSettingsAsync();
        const pdfBuffer = await generateClientFeesReportPdfBuffer(
          company,
          fees,
          settings,
          finSettings
        );
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        sendPdfBuffer(
          res,
          pdfBuffer,
          `Etat_Honoraires_${company.companyName}.pdf`,
          inline
        );
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la génération du PDF.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/companies/:companyId/statement-pdf',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = parseId(req.params.companyId);
      if (!companyId) {
        res.status(400).json({ error: 'Identifiant entreprise invalide.' });
        return;
      }
      try {
        const details = await getCompanyDetailsAsync(companyId);
        if (!details) {
          res.status(404).json({ error: 'Entreprise introuvable.' });
          return;
        }
        const company = details.company;
        const invoices = await listAdminInvoicesAsync({ companyId });
        const payments = await listAdminPaymentsAsync({
          companyId,
          includeVoided: false,
        });
        const settings = await getBusinessSettingsAsync();
        const finSettings = await getFinancialSettingsAsync();
        const pdfBuffer = await generateClientStatementPdfBuffer(
          company,
          invoices,
          payments,
          settings,
          finSettings
        );
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        sendPdfBuffer(
          res,
          pdfBuffer,
          `Releve_Compte_${company.companyName}.pdf`,
          inline
        );
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la génération du relevé PDF.'
        );
      }
    })
  );

  // ================= ADMIN: INVOICES =================
  router.get(
    '/admin/finance/invoices',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const companyId = Number(req.query.companyId || 0);
      const items = await listAdminInvoicesAsync({
        companyId:
          Number.isFinite(companyId) && companyId > 0 ? companyId : undefined,
        status:
          typeof req.query.status === 'string' ? req.query.status : undefined,
        dateFrom:
          typeof req.query.dateFrom === 'string'
            ? req.query.dateFrom
            : undefined,
        dateTo:
          typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        referenceDate:
          typeof req.query.referenceDate === 'string'
            ? req.query.referenceDate
            : undefined,
      });
      res.json({ items });
    })
  );

  router.post(
    '/admin/finance/invoices',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = createInvoiceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de facture invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const invoice = await createInvoiceAsync({
          ...parsed.data,
          dueDate: parsed.data.dueDate || null,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la création de la facture.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/invoices/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      try {
        const invoice = await getAdminInvoiceByIdAsync(
          id,
          typeof req.query.referenceDate === 'string'
            ? req.query.referenceDate
            : undefined
        );
        res.json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de la facture.'
        );
      }
    })
  );

  router.put(
    '/admin/finance/invoices/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      const parsed = updateInvoiceSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de facture invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const invoice = await updateInvoiceAsync({
          invoiceId: id,
          ...parsed.data,
          dueDate:
            parsed.data.dueDate !== undefined
              ? parsed.data.dueDate || null
              : undefined,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la modification de la facture.'
        );
      }
    })
  );

  router.patch(
    '/admin/finance/invoices/:id/status',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      const status = req.body?.status;
      if (status !== 'Émise' && status !== 'Envoyée') {
        res.status(400).json({ error: 'Statut cible invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const invoice = await changeInvoiceStatusAsync({
          invoiceId: id,
          status,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du changement de statut.'
        );
      }
    })
  );

  router.post(
    '/admin/finance/invoices/:id/duplicate',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const invoice = await duplicateInvoiceAsync({
          invoiceId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la duplication de facture.'
        );
      }
    })
  );

  router.post(
    '/admin/finance/invoices/:id/cancel',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
      const actor = getAdminActor(req);
      try {
        const invoice = await cancelInvoiceAsync({
          invoiceId: id,
          reason,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de l’annulation de la facture.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/invoices/:id/pdf',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      try {
        const invoice = await getAdminInvoiceByIdAsync(id);
        const settings = await getBusinessSettingsAsync();
        const finSettings = await getFinancialSettingsAsync();
        const pdfBuffer = await generateInvoicePdfBuffer(
          invoice,
          settings,
          finSettings
        );
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        sendPdfBuffer(res, pdfBuffer, `${invoice.reference}.pdf`, inline);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la génération du PDF facture.'
        );
      }
    })
  );

  // ================= ADMIN: PAYMENTS =================
  router.get(
    '/admin/finance/payments/overview',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const companyId = Number(req.query.companyId || 0);
      try {
        const overview = await getAdminPaymentsOverviewAsync({
          companyId:
            Number.isFinite(companyId) && companyId > 0 ? companyId : undefined,
          dateFrom:
            typeof req.query.dateFrom === 'string'
              ? req.query.dateFrom
              : undefined,
          dateTo:
            typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          paymentStatus:
            typeof req.query.paymentStatus === 'string'
              ? req.query.paymentStatus
              : undefined,
        });
        res.json(overview);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de la synthèse des paiements.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/payments',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const companyId = Number(req.query.companyId || 0);
      const invoiceId = Number(req.query.invoiceId || 0);
      const items = await listAdminPaymentsAsync({
        companyId:
          Number.isFinite(companyId) && companyId > 0 ? companyId : undefined,
        invoiceId:
          Number.isFinite(invoiceId) && invoiceId > 0 ? invoiceId : undefined,
        paymentMethod:
          typeof req.query.paymentMethod === 'string'
            ? req.query.paymentMethod
            : undefined,
        paymentStatus:
          typeof req.query.paymentStatus === 'string'
            ? req.query.paymentStatus
            : undefined,
        dateFrom:
          typeof req.query.dateFrom === 'string'
            ? req.query.dateFrom
            : undefined,
        dateTo:
          typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        includeVoided: req.query.includeVoided === 'true',
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.post(
    '/admin/finance/payments',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = recordPaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Données de paiement invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const payment = await recordPaymentAsync({
          ...parsed.data,
          paymentMethod: parsed.data.paymentMethod as any,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ payment });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de l’enregistrement du paiement.'
        );
      }
    })
  );

  router.put(
    '/admin/finance/payments/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant paiement invalide.' });
        return;
      }
      const parsed = updatePaymentSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Données de correction du paiement invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const payment = await updatePaymentAsync({
          paymentId: id,
          amount: parsed.data.amount,
          paymentDate: parsed.data.paymentDate,
          paymentMethod: parsed.data.paymentMethod as any,
          paymentReference: parsed.data.paymentReference,
          observation: parsed.data.observation,
          editReason: parsed.data.editReason,
          allowOverpaymentConfirmed: parsed.data.allowOverpaymentConfirmed,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ payment });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la correction du paiement.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/payments/:id/history',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant paiement invalide.' });
        return;
      }
      try {
        const history = await getPaymentHistoryAsync(id);
        res.json({ history });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de l’historique du paiement.'
        );
      }
    })
  );

  router.post(
    '/admin/finance/payments/:id/void',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant paiement invalide.' });
        return;
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
      const actor = getAdminActor(req);
      try {
        const payment = await voidPaymentAsync({
          paymentId: id,
          reason,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ payment });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de l’annulation du paiement.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/payments/:id/receipt-pdf',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant paiement invalide.' });
        return;
      }
      try {
        const payment = await getAdminPaymentByIdAsync(id);
        const settings = await getBusinessSettingsAsync();
        const finSettings = await getFinancialSettingsAsync();
        const pdfBuffer = await generatePaymentReceiptPdfBuffer(
          payment,
          settings,
          finSettings
        );
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        sendPdfBuffer(res, pdfBuffer, `${payment.receiptReference}.pdf`, inline);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la génération du reçu PDF.'
        );
      }
    })
  );

  // ================= ADMIN: PAYMENT REMINDERS =================
  router.get(
    '/admin/finance/reminders',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      try {
        const overview = await getPaymentRemindersOverviewAsync(
          typeof req.query.referenceDate === 'string'
            ? req.query.referenceDate
            : undefined
        );
        res.json(overview);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement des relances.'
        );
      }
    })
  );

  router.post(
    '/admin/finance/reminders',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = prepareReminderSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de relance invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const reminder = await preparePaymentReminderAsync({
          ...parsed.data,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ reminder });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la préparation de la relance.'
        );
      }
    })
  );

  router.post(
    '/admin/finance/reminders/:id/complete',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant relance invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const reminder = await markPaymentReminderCompletedAsync({
          reminderId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ reminder });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du traitement de la relance.'
        );
      }
    })
  );

  // ================= ADMIN: CABINET EXPENSES =================
  router.get(
    '/admin/finance/expenses',
    requireAdmin,
    asyncHandler(async (req, res) => {
      const categoryId = Number(req.query.categoryId || 0);
      const items = await listExpensesAsync({
        categoryId:
          Number.isFinite(categoryId) && categoryId > 0
            ? categoryId
            : undefined,
        paymentStatus:
          typeof req.query.paymentStatus === 'string'
            ? req.query.paymentStatus
            : undefined,
        dateFrom:
          typeof req.query.dateFrom === 'string'
            ? req.query.dateFrom
            : undefined,
        dateTo:
          typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.post(
    '/admin/finance/expenses',
    requireAdmin,
    handleOptionalUploadMiddleware,
    asyncHandler(async (req, res, next) => {
      const parsed = expenseBodySchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de dépense invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const expense = await createExpenseAsync({
          categoryId: parsed.data.categoryId,
          categoryName: parsed.data.categoryName,
          description: parsed.data.description,
          supplier: parsed.data.supplier,
          reference: parsed.data.reference,
          amount: parsed.data.amount,
          expenseDate: parsed.data.expenseDate,
          paymentStatus: parsed.data.paymentStatus,
          paymentDate: parsed.data.paymentDate || null,
          paymentMethod: (parsed.data.paymentMethod || null) as any,
          notes: parsed.data.notes,
          file: req.file
            ? {
                originalname: req.file.originalname,
                mimetype: req.file.mimetype,
                buffer: req.file.buffer,
              }
            : null,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ expense });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la création de la dépense.'
        );
      }
    })
  );

  router.put(
    '/admin/finance/expenses/:id',
    requireAdmin,
    handleOptionalUploadMiddleware,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant dépense invalide.' });
        return;
      }
      const parsed = expenseBodySchema.partial().safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Données de dépense invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      const removeAttachment =
        parsed.data.removeAttachment === true ||
        parsed.data.removeAttachment === 'true' ||
        parsed.data.removeAttachment === '1';

      try {
        const expense = await updateExpenseAsync({
          expenseId: id,
          categoryId: parsed.data.categoryId,
          categoryName: parsed.data.categoryName,
          description: parsed.data.description,
          supplier: parsed.data.supplier,
          reference: parsed.data.reference,
          amount: parsed.data.amount,
          expenseDate: parsed.data.expenseDate,
          paymentStatus: parsed.data.paymentStatus,
          paymentDate:
            parsed.data.paymentDate !== undefined
              ? parsed.data.paymentDate || null
              : undefined,
          paymentMethod:
            parsed.data.paymentMethod !== undefined
              ? ((parsed.data.paymentMethod || null) as any)
              : undefined,
          notes: parsed.data.notes,
          file: req.file
            ? {
                originalname: req.file.originalname,
                mimetype: req.file.mimetype,
                buffer: req.file.buffer,
              }
            : null,
          removeAttachment,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ expense });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la mise à jour de la dépense.'
        );
      }
    })
  );

  router.delete(
    '/admin/finance/expenses/:id',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant dépense invalide.' });
        return;
      }
      const actor = getAdminActor(req);
      try {
        await deleteExpenseAsync({
          expenseId: id,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.json({ ok: true });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la suppression de la dépense.'
        );
      }
    })
  );

  router.get(
    '/admin/finance/expenses/:id/attachment',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant dépense invalide.' });
        return;
      }
      try {
        const fileInfo = await getExpenseAttachmentForDownloadAsync(id);
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        const encodedName = encodeURIComponent(fileInfo.originalFilename);
        const disposition = inline ? 'inline' : 'attachment';
        res.setHeader('Content-Type', fileInfo.mimeType);
        res.setHeader('Content-Length', String(fileInfo.fileSize));
        res.setHeader(
          'Content-Disposition',
          `${disposition}; filename="${fileInfo.originalFilename.replace(/"/g, '')}"; filename*=UTF-8''${encodedName}`
        );
        res.setHeader('Cache-Control', 'private, no-store');
        res.sendFile(fileInfo.filePath);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du téléchargement du justificatif.'
        );
      }
    })
  );

  // ================= ADMIN: TREASURY =================
  router.get(
    '/admin/finance/treasury',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      try {
        const overview = await getTreasuryOverviewAsync({
          dateFrom:
            typeof req.query.dateFrom === 'string'
              ? req.query.dateFrom
              : undefined,
          dateTo:
            typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
          direction:
            typeof req.query.direction === 'string'
              ? req.query.direction
              : undefined,
          search:
            typeof req.query.search === 'string' ? req.query.search : undefined,
        });
        res.json(overview);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de la trésorerie.'
        );
      }
    })
  );

  router.post(
    '/admin/finance/treasury/corrections',
    requireAdmin,
    asyncHandler(async (req, res, next) => {
      const parsed = cashCorrectionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Données de correction invalides.',
        });
        return;
      }
      const actor = getAdminActor(req);
      try {
        const movement = await addCashCorrectionAsync({
          ...parsed.data,
          paymentMethod: (parsed.data.paymentMethod || null) as any,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        res.status(201).json({ movement });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la saisie de correction.'
        );
      }
    })
  );

  // ================= CLIENT ROUTES (READ-ONLY & STRICTLY ISOLATED) =================
  router.get(
    '/client/payments/overview',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      try {
        const overview = await getClientPaymentsOverviewAsync(req.auth.companyId);
        res.json(overview);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de votre suivi des règlements.'
        );
      }
    })
  );

  router.get(
    '/client/invoices',
    requireClient,
    asyncHandler(async (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const items = await listClientInvoicesAsync(req.auth.companyId, {
        status:
          typeof req.query.status === 'string' ? req.query.status : undefined,
        paymentStatus:
          typeof req.query.paymentStatus === 'string'
            ? req.query.paymentStatus
            : undefined,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json({ items });
    })
  );

  router.get(
    '/client/invoices/:id',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      try {
        const invoice = await getClientInvoiceByIdAsync(req.auth.companyId, id);
        res.json({ invoice });
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors du chargement de la facture.'
        );
      }
    })
  );

  router.get(
    '/client/invoices/:id/pdf',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant facture invalide.' });
        return;
      }
      try {
        const invoice = await getClientInvoiceByIdAsync(req.auth.companyId, id);
        const settings = await getBusinessSettingsAsync();
        const finSettings = await getFinancialSettingsAsync();
        const pdfBuffer = await generateInvoicePdfBuffer(
          invoice,
          settings,
          finSettings
        );
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        sendPdfBuffer(res, pdfBuffer, `${invoice.reference}.pdf`, inline);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la génération du PDF facture.'
        );
      }
    })
  );

  router.get(
    '/client/payments/:id/receipt-pdf',
    requireClient,
    asyncHandler(async (req, res, next) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant paiement invalide.' });
        return;
      }
      try {
        const payment = await getClientPaymentByIdAsync(req.auth.companyId, id);
        const settings = await getBusinessSettingsAsync();
        const finSettings = await getFinancialSettingsAsync();
        const pdfBuffer = await generatePaymentReceiptPdfBuffer(
          payment,
          settings,
          finSettings
        );
        const inline = req.query.inline === '1' || req.query.inline === 'true';
        sendPdfBuffer(res, pdfBuffer, `${payment.receiptReference}.pdf`, inline);
      } catch (err) {
        sendFinanceError(
          res,
          next,
          err,
          'Erreur lors de la génération du reçu PDF.'
        );
      }
    })
  );

  // Ensure getExpenseByIdAsync is kept usable cleanly
  void getExpenseByIdAsync;

  return router;
}
