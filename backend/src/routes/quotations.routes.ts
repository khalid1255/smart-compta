import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAdmin, requireClient } from '../middleware/auth.ts';
import type { PricingMode } from '../services/catalog.service.ts';
import { generateQuotationPdfBuffer } from '../services/pdf.service.ts';
import {
  changeQuotationStatus,
  createQuotation,
  decideClientQuotation,
  deleteDraftQuotation,
  duplicateQuotation,
  getAdminQuotationById,
  getClientQuotationById,
  listAdminQuotations,
  listClientQuotations,
  QuotationServiceError,
  updateQuotation,
  type QuotationStatus,
} from '../services/quotations.service.ts';
import { getBusinessSettings } from '../services/settings.service.ts';
import { FinanceServiceError } from '../services/financialSettings.service.ts';
import { convertQuotationToInvoice } from '../services/invoices.service.ts';

const QUOTATION_STATUS_ENUM = z.enum([
  'Brouillon',
  'Envoyé',
  'Accepté',
  'Refusé',
  'Expiré',
]);

const quotationItemSchema = z.object({
  serviceId: z.coerce.number().int().positive().optional().nullable(),
  categoryName: z.string().trim().max(100).optional().nullable(),
  label: z
    .string()
    .trim()
    .min(2, 'Chaque ligne doit comporter un libellé.')
    .max(200),
  description: z.string().trim().max(1000).optional().nullable(),
  quantity: z.coerce
    .number()
    .finite()
    .positive('La quantité doit être strictement positive.')
    .max(1_000_000),
  unitLabel: z.string().trim().max(40).optional().nullable(),
  pricingMode: z
    .enum(['FIXED', 'VARIABLE', 'MANUAL', 'ON_REQUEST'])
    .optional(),
  unitPrice: z.coerce
    .number()
    .finite()
    .min(0, 'Le prix unitaire ne peut pas être négatif.')
    .max(100_000_000),
  discountPercent: z.coerce.number().finite().min(0).max(100).optional(),
  tvaRate: z.coerce.number().finite().min(0).max(100).optional(),
  isTvaExempt: z.boolean().optional(),
});

const upsertQuotationSchema = z.object({
  companyId: z.coerce
    .number()
    .int()
    .positive('Veuillez sélectionner une entreprise cliente.'),
  issueDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Date d'émission invalide (AAAA-MM-JJ).")
    .optional(),
  validUntil: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date de validité invalide (AAAA-MM-JJ).')
    .optional()
    .nullable(),
  status: z.enum(['Brouillon', 'Envoyé']).optional(),
  discountPercent: z.coerce.number().finite().min(0).max(100).optional(),
  additionalFees: z.coerce.number().finite().min(0).max(100_000_000).optional(),
  additionalFeesTvaRate: z.coerce.number().finite().min(0).max(100).optional(),
  additionalFeesIsTvaExempt: z.boolean().optional(),
  additionalFeesLabel: z.string().trim().max(180).optional().nullable(),
  paymentTerms: z.string().trim().max(1000).optional().nullable(),
  conditions: z.string().trim().max(1500).optional().nullable(),
  notes: z.string().trim().max(1500).optional().nullable(),
  items: z
    .array(quotationItemSchema)
    .min(1, 'Veuillez ajouter au moins une prestation au devis.')
    .max(100),
});

const statusChangeSchema = z.object({
  status: QUOTATION_STATUS_ENUM,
});

const clientDecisionSchema = z.object({
  decision: z.enum(['Accepté', 'Refusé']),
});

const convertToInvoiceSchema = z
  .object({
    status: z.enum(['Brouillon', 'Émise', 'Envoyée']).optional(),
    issueDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Date d'émission invalide (AAAA-MM-JJ).")
      .optional(),
    dueDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Date d'échéance invalide (AAAA-MM-JJ).")
      .optional()
      .nullable()
      .or(z.literal('')),
  })
  .optional();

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

function sendPdfBuffer(
  res: Response,
  pdfBuffer: Buffer,
  reference: string,
  inline: boolean
): void {
  const safeRef = reference.replace(/[^A-Za-z0-9_-]/g, '_');
  const filename = `${safeRef}.pdf`;
  const disposition = inline ? 'inline' : 'attachment';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(pdfBuffer.length));
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  );
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(pdfBuffer);
}

export function createQuotationsRouter(): Router {
  const router = Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // ================= ADMIN QUOTATION ROUTES =================
  router.get('/admin/quotations', requireAdmin, (req, res) => {
    const companyIdParam = Number(req.query.companyId || 0);
    const result = listAdminQuotations({
      companyId:
        Number.isFinite(companyIdParam) && companyIdParam > 0
          ? companyIdParam
          : undefined,
      status:
        typeof req.query.status === 'string' ? req.query.status : undefined,
      dateFrom:
        typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo:
        typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      search:
        typeof req.query.search === 'string' ? req.query.search : undefined,
      page: Number(req.query.page || 1),
      pageSize: Number(req.query.pageSize || 15),
    });
    res.json(result);
  });

  router.get('/admin/quotations/:id', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    try {
      const quotation = getAdminQuotationById(id);
      res.json({ quotation });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors du chargement du devis.' });
    }
  });

  router.post('/admin/quotations', requireAdmin, (req, res) => {
    const parsed = upsertQuotationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Données du devis invalides.',
      });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const quotation = createQuotation({
        companyId: parsed.data.companyId,
        issueDate: parsed.data.issueDate,
        validUntil: parsed.data.validUntil,
        status: parsed.data.status,
        discountPercent: parsed.data.discountPercent,
        additionalFees: parsed.data.additionalFees,
        additionalFeesTvaRate: parsed.data.additionalFeesTvaRate,
        additionalFeesIsTvaExempt: parsed.data.additionalFeesIsTvaExempt,
        additionalFeesLabel: parsed.data.additionalFeesLabel,
        paymentTerms: parsed.data.paymentTerms,
        conditions: parsed.data.conditions,
        notes: parsed.data.notes,
        items: parsed.data.items.map((it) => ({
          ...it,
          pricingMode: it.pricingMode as PricingMode | undefined,
        })),
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ quotation });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors de la création du devis.' });
    }
  });

  router.put('/admin/quotations/:id', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    const parsed = upsertQuotationSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Données du devis invalides.',
      });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const quotation = updateQuotation({
        quotationId: id,
        companyId: parsed.data.companyId,
        issueDate: parsed.data.issueDate || new Date().toISOString().slice(0, 10),
        validUntil: parsed.data.validUntil,
        discountPercent: parsed.data.discountPercent,
        additionalFees: parsed.data.additionalFees,
        additionalFeesTvaRate: parsed.data.additionalFeesTvaRate,
        additionalFeesIsTvaExempt: parsed.data.additionalFeesIsTvaExempt,
        additionalFeesLabel: parsed.data.additionalFeesLabel,
        paymentTerms: parsed.data.paymentTerms,
        conditions: parsed.data.conditions,
        notes: parsed.data.notes,
        items: parsed.data.items.map((it) => ({
          ...it,
          pricingMode: it.pricingMode as PricingMode | undefined,
        })),
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.json({ quotation });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors de la modification du devis.' });
    }
  });

  router.patch('/admin/quotations/:id/status', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    const parsed = statusChangeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Statut de devis invalide.' });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const quotation = changeQuotationStatus({
        quotationId: id,
        status: parsed.data.status as QuotationStatus,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.json({ quotation });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors du changement de statut.' });
    }
  });

  router.post('/admin/quotations/:id/duplicate', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const quotation = duplicateQuotation({
        quotationId: id,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.status(201).json({ quotation });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors de la duplication du devis.' });
    }
  });

  router.post(
    '/admin/quotations/:id/convert-to-invoice',
    requireAdmin,
    (req, res) => {
      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant devis invalide.' });
        return;
      }

      const parsed = convertToInvoiceSchema.safeParse(req.body || {});
      if (!parsed.success) {
        res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Paramètres de conversion invalides.',
        });
        return;
      }

      const actor = getAdminActor(req);
      try {
        const invoice = convertQuotationToInvoice({
          quotationId: id,
          status: parsed.data?.status,
          issueDate: parsed.data?.issueDate,
          dueDate: parsed.data?.dueDate || null,
          actorId: actor.id,
          actorLabel: actor.label,
          ipAddress: getClientIp(req),
        });
        const quotation = getAdminQuotationById(id);
        res.status(201).json({ invoice, quotation });
      } catch (err) {
        if (
          err instanceof QuotationServiceError ||
          err instanceof FinanceServiceError
        ) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        const message = err instanceof Error ? err.message : '';
        if (message.includes('UNIQUE constraint failed')) {
          res.status(409).json({
            error: 'Ce devis a déjà été converti en facture.',
          });
          return;
        }
        res.status(500).json({
          error: 'Erreur lors de la conversion du devis en facture.',
        });
      }
    }
  );

  router.delete('/admin/quotations/:id', requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    const actor = getAdminActor(req);
    try {
      const deleted = deleteDraftQuotation({
        quotationId: id,
        actorId: actor.id,
        actorLabel: actor.label,
        ipAddress: getClientIp(req),
      });
      res.json({
        ok: true,
        deletedId: deleted.deletedId,
        reference: deleted.reference,
      });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors de la suppression du devis.' });
    }
  });

  router.get('/admin/quotations/:id/pdf', requireAdmin, async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    try {
      const quotation = getAdminQuotationById(id);
      const settings = getBusinessSettings();
      const pdfBuffer = await generateQuotationPdfBuffer(quotation, settings);
      const inline = req.query.inline === '1' || req.query.inline === 'true';
      sendPdfBuffer(res, pdfBuffer, quotation.reference, inline);
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors de la génération du PDF.' });
    }
  });

  // ================= CLIENT QUOTATION ROUTES (READ-ONLY & ISOLATED) =================
  router.get('/client/quotations', requireClient, (req, res) => {
    if (req.auth?.role !== 'CLIENT') {
      res.status(403).json({ error: 'Accès refusé.' });
      return;
    }

    const result = listClientQuotations(req.auth.companyId, {
      status:
        typeof req.query.status === 'string' ? req.query.status : undefined,
      dateFrom:
        typeof req.query.dateFrom === 'string' ? req.query.dateFrom : undefined,
      dateTo:
        typeof req.query.dateTo === 'string' ? req.query.dateTo : undefined,
      search:
        typeof req.query.search === 'string' ? req.query.search : undefined,
      page: Number(req.query.page || 1),
      pageSize: Number(req.query.pageSize || 20),
    });

    res.json(result);
  });

  router.get('/client/quotations/:id', requireClient, (req, res) => {
    if (req.auth?.role !== 'CLIENT') {
      res.status(403).json({ error: 'Accès refusé.' });
      return;
    }

    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    try {
      const quotation = getClientQuotationById(req.auth.companyId, id);
      res.json({ quotation });
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors du chargement du devis.' });
    }
  });

  router.get('/client/quotations/:id/pdf', requireClient, async (req, res) => {
    if (req.auth?.role !== 'CLIENT') {
      res.status(403).json({ error: 'Accès refusé.' });
      return;
    }

    const id = parseId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Identifiant devis invalide.' });
      return;
    }

    try {
      const quotation = getClientQuotationById(req.auth.companyId, id);
      const settings = getBusinessSettings();
      const pdfBuffer = await generateQuotationPdfBuffer(quotation, settings);
      const inline = req.query.inline === '1' || req.query.inline === 'true';
      sendPdfBuffer(res, pdfBuffer, quotation.reference, inline);
    } catch (err) {
      if (err instanceof QuotationServiceError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({ error: 'Erreur lors de la génération du PDF.' });
    }
  });

  router.post(
    '/client/quotations/:id/decision',
    requireClient,
    (req, res) => {
      if (req.auth?.role !== 'CLIENT') {
        res.status(403).json({ error: 'Accès refusé.' });
        return;
      }

      const id = parseId(req.params.id);
      if (!id) {
        res.status(400).json({ error: 'Identifiant devis invalide.' });
        return;
      }

      const parsed = clientDecisionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error:
            "Décision invalide. Veuillez choisir « Accepté » ou « Refusé ».",
        });
        return;
      }

      try {
        const quotation = decideClientQuotation({
          companyId: req.auth.companyId,
          quotationId: id,
          decision: parsed.data.decision,
          actorLabel: req.auth.client.companyName,
          ipAddress: getClientIp(req),
        });
        res.json({ quotation });
      } catch (err) {
        if (err instanceof QuotationServiceError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({
          error: 'Erreur serveur lors de l’enregistrement de la décision.',
        });
      }
    }
  );

  return router;
}
