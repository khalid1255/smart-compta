import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import zlib from 'node:zlib';
import {
  generateClientFeesReportPdfBuffer,
  generateClientStatementPdfBuffer,
  generateInvoicePdfBuffer,
  generatePaymentReceiptPdfBuffer,
} from '../services/financialPdf.service.ts';
import { generateQuotationPdfBuffer } from '../services/pdf.service.ts';
import type { ClientFeeDto } from '../services/clientFees.service.ts';
import type { FinancialSettingsDto } from '../services/financialSettings.service.ts';
import type { InvoiceDto, InvoiceItemDto } from '../services/invoices.service.ts';
import type { PaymentDto } from '../services/payments.service.ts';
import type { QuotationDto, QuotationItemDto } from '../services/quotations.service.ts';
import type { BusinessSettingsDto } from '../services/settings.service.ts';

function extractPdfPages(buffer: Buffer): {
  pageCount: number;
  pageStreams: string[];
} {
  const raw = buffer.toString('latin1');
  const pageMatches = raw.match(/\/Type\s*\/Page\b/g) || [];

  // Inflate every FlateDecode page content stream in PDF order
  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  const pageStreams: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(raw)) !== null) {
    const dict = match[1];
    const body = Buffer.from(match[2], 'latin1');
    if (
      dict.includes('/FlateDecode') &&
      !dict.includes('/Subtype /Image') &&
      !dict.includes('/Length1')
    ) {
      try {
        const inflated = zlib.inflateSync(body).toString('latin1');
        if (inflated.includes('BT') || inflated.includes('re\n')) {
          pageStreams.push(inflated);
        }
      } catch {
        // Ignore font/metadata streams that don't match plain zlib
      }
    }
  }

  return {
    pageCount: pageMatches.length,
    pageStreams,
  };
}

function assertNoBlankPages(buffer: Buffer, label: string): {
  pageCount: number;
  pageStreams: string[];
} {
  assert.equal(buffer.subarray(0, 5).toString('ascii'), '%PDF-');
  const { pageCount, pageStreams } = extractPdfPages(buffer);
  assert.ok(pageCount >= 1, `${label}: expected at least 1 page`);
  assert.equal(
    pageStreams.length,
    pageCount,
    `${label}: page stream count (${pageStreams.length}) must match /Type /Page count (${pageCount})`
  );

  for (let i = 0; i < pageStreams.length; i++) {
    const stream = pageStreams[i];
    const textOpsCount = (stream.match(/\bTj\b|\bTJ\b/g) || []).length;
    assert.ok(
      stream.length > 500 && textOpsCount >= 4,
      `${label}: page ${i + 1}/${pageCount} looks blank or footer-only (streamLen=${stream.length}, textOps=${textOpsCount})`
    );
  }

  return { pageCount, pageStreams };
}

const baseSettings: BusinessSettingsDto = {
  cabinetName: 'SMART COMPTA EXPERTISE & CONSEIL SARL',
  legalNotice:
    'Cabinet inscrit à l’Ordre des Experts-Comptables · RC 123456 · ICE 001122334455667 · IF 12345678\nLigne 2 ignorée proprement',
  logoUrl: null,
  address: '124 Boulevard Zerktouni, Résidence Al Amal, 4ème étage',
  city: 'Casablanca',
  phone: '+212 5 22 00 11 22',
  email: 'contact@smartcompta.ma',
  ifNumber: '12345678',
  iceNumber: '001122334455667',
  rcNumber: '123456',
  currency: 'MAD',
  timezone: 'Africa/Casablanca',
  defaultTvaRate: 20,
  quotationPrefix: 'DEV',
  quotationValidityDays: 30,
  defaultPaymentTerms: 'Paiement à 30 jours fin de mois par virement bancaire.',
  defaultConditions: 'Selon lettre de mission annuelle signée.',
  sessionTtlHours: 12,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const baseFinSettings: FinancialSettingsDto = {
  invoicePrefix: 'FAC',
  invoiceNumberPadding: 4,
  receiptPrefix: 'REC',
  feeReportPrefix: 'HON',
  statementPrefix: 'REL',
  bankName: 'Attijariwafa Bank',
  bankRib: '007 780 0001234567890123 45',
  bankIban: 'MA64007780000123456789012345',
  bankSwift: 'BCMAMAMC',
  defaultPaymentTerms: 'Paiement à 30 jours.',
  defaultPdfFooter:
    'Règlement par virement bancaire ou chèque barré à l’ordre du cabinet — Pénalités de retard applicables selon la loi 69-21.\nDeuxième ligne éventuelle.',
  showBankDetailsOnInvoice: true,
  showHeaderOnPdf: true,
  currencyDisplay: 'MAD',
  initialCashBalance: 0,
  initialCashBalanceCents: 0,
  allowOverpaymentWithConfirmation: false,
  updatedAt: '2026-01-01T00:00:00.000Z',
};

function makeQuotationItem(
  idx: number,
  overrides: Partial<QuotationItemDto> = {}
): QuotationItemDto {
  const unitPrice = overrides.unitPrice ?? 2500;
  const quantity = overrides.quantity ?? 1;
  const lineHt = overrides.lineHt ?? unitPrice * quantity;
  const lineTvaAmount = overrides.lineTvaAmount ?? Math.round(lineHt * 0.2);
  const lineTtc = overrides.lineTtc ?? lineHt + lineTvaAmount;
  return {
    id: idx + 1,
    quotationId: 1,
    serviceId: idx + 1,
    categoryName: 'Comptabilité générale',
    label: 'Tenue comptable mensuelle',
    description: 'Saisie des pièces, rapprochement bancaire et lettrage.',
    quantity,
    unitLabel: 'mois',
    pricingMode: 'FIXED',
    unitPrice,
    discountPercent: 0,
    tvaRate: 20,
    isTvaExempt: false,
    lineHtBeforeDiscount: unitPrice * quantity,
    lineDiscountAmount: 0,
    lineHt,
    lineTvaAmount,
    lineTtc,
    sortOrder: idx,
    ...overrides,
  };
}

function makeInvoiceItem(
  idx: number,
  overrides: Partial<InvoiceItemDto> = {}
): InvoiceItemDto {
  const unitPrice = overrides.unitPrice ?? 2500;
  const quantity = overrides.quantity ?? 1;
  const lineHt = overrides.lineHt ?? unitPrice * quantity;
  const lineTvaAmount = overrides.lineTvaAmount ?? Math.round(lineHt * 0.2);
  const lineTtc = overrides.lineTtc ?? lineHt + lineTvaAmount;
  return {
    id: idx + 1,
    invoiceId: 1,
    feeId: null,
    label: 'Tenue comptable mensuelle',
    description: 'Saisie des pièces, rapprochement bancaire et lettrage.',
    quantity,
    unitLabel: 'mois',
    unitPrice,
    unitPriceCents: Math.round(unitPrice * 100),
    discountPercent: 0,
    tvaRate: 20,
    isTvaExempt: false,
    lineHtBeforeDiscount: unitPrice * quantity,
    lineDiscountAmount: 0,
    lineHt,
    lineHtCents: Math.round(lineHt * 100),
    lineTvaAmount,
    lineTvaCents: Math.round(lineTvaAmount * 100),
    lineTtc,
    lineTtcCents: Math.round(lineTtc * 100),
    sortOrder: idx,
    ...overrides,
  };
}

function makeQuotation(overrides: Partial<QuotationDto> = {}): QuotationDto {
  return {
    id: 1,
    reference: 'DEV-2026-0001',
    companyId: 1,
    companyName: 'ATLAS IMPORT EXPORT SARL',
    companyIf: '44556677',
    status: 'Envoyé',
    issueDate: '2026-03-01',
    validUntil: '2026-03-31',
    discountPercent: 0,
    discountAmount: 0,
    subtotalHt: 2500,
    taxableBase: 2500,
    additionalFees: 0,
    additionalFeesTvaRate: 20,
    additionalFeesIsTvaExempt: false,
    additionalFeesLabel: null,
    tvaRate: 20,
    tvaAmount: 500,
    totalTtc: 3000,
    paymentTerms: 'Paiement à réception de facture.',
    conditions: 'Tarif valable pour un volume maximal de 100 écritures/mois.',
    notes: 'Prestation mensuelle de tenue comptable et déclarations fiscales.',
    clientSnapshot: {
      companyName: 'ATLAS IMPORT EXPORT SARL',
      legalForm: 'SARL',
      ifNumber: '44556677',
      iceNumber: '002233445566778',
      rcNumber: '98765',
      address: '45 Avenue Hassan II',
      city: 'Casablanca',
      phone: '+212 5 22 99 88 77',
      email: 'finance@atlas-import.ma',
    },
    linkedInvoice: null,
    decisionStatus: null,
    decisionAt: null,
    decisionByCompanyId: null,
    createdByAdminId: 1,
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    items: [makeQuotationItem(0)],
    ...overrides,
  };
}

function makeInvoice(overrides: Partial<InvoiceDto> = {}): InvoiceDto {
  return {
    id: 1,
    reference: 'FAC-2026-0001',
    quotationId: null,
    quotationReference: null,
    companyId: 1,
    companyName: 'ATLAS IMPORT EXPORT SARL',
    companyIf: '44556677',
    status: 'Émise',
    paymentStatus: 'Non payée',
    paymentProgressPercent: 0,
    issueDate: '2026-03-01',
    dueDate: '2026-03-31',
    discountPercent: 0,
    discountAmount: 0,
    discountAmountCents: 0,
    subtotalHt: 2500,
    subtotalHtCents: 250000,
    taxableBase: 2500,
    taxableBaseCents: 250000,
    additionalFees: 0,
    additionalFeesCents: 0,
    additionalFeesTvaRate: 20,
    additionalFeesIsTvaExempt: false,
    additionalFeesLabel: null,
    tvaAmount: 500,
    tvaAmountCents: 50000,
    totalTtc: 3000,
    totalTtcCents: 300000,
    amountPaid: 0,
    amountPaidCents: 0,
    remainingBalance: 3000,
    remainingCents: 300000,
    paymentTerms: 'Paiement par virement bancaire sous 30 jours.',
    observations:
      'Merci d’indiquer le numéro de facture sur votre ordre de virement.',
    clientSnapshot: {
      companyName: 'ATLAS IMPORT EXPORT SARL',
      legalForm: 'SARL',
      ifNumber: '44556677',
      iceNumber: '002233445566778',
      rcNumber: '98765',
      address: '45 Avenue Hassan II',
      city: 'Casablanca',
      phone: '+212 5 22 99 88 77',
      email: 'finance@atlas-import.ma',
    },
    cancellationReason: null,
    cancelledAt: null,
    createdByAdminId: 1,
    createdAt: '2026-03-01T10:00:00.000Z',
    updatedAt: '2026-03-01T10:00:00.000Z',
    items: [makeInvoiceItem(0)],
    payments: [],
    ...overrides,
  };
}

function makePayment(
  idx: number,
  overrides: Partial<PaymentDto> = {}
): PaymentDto {
  const amount = overrides.amount ?? 1000;
  return {
    id: idx + 1,
    receiptReference: `REC-2026-${String(idx + 1).padStart(4, '0')}`,
    invoiceId: 1,
    invoiceReference: 'FAC-2026-0001',
    invoiceStatus: 'Partiellement payée',
    invoicePaymentStatus: 'Partiellement payée',
    invoiceTotalTtc: 39600,
    invoiceAmountPaid: 12000,
    invoiceRemainingBalance: 27600,
    companyId: 1,
    companyName: 'ATLAS IMPORT EXPORT SARL',
    companyIf: '44556677',
    amount,
    amountCents: Math.round(amount * 100),
    paymentDate: `2026-03-${String((idx % 28) + 1).padStart(2, '0')}`,
    paymentMethod: 'Virement bancaire',
    paymentReference: `VIR-ATLAS-2026-${idx + 1}`,
    observation: null,
    isVoided: false,
    voidReason: null,
    voidedAt: null,
    correctedAt: null,
    lastCorrectionReason: null,
    updatedAt: null,
    createdByAdminId: 1,
    createdAt: '2026-03-01T10:00:00.000Z',
    ...overrides,
  };
}

describe('SMART COMPTA — PDF Pagination & Zero Blank Pages (Devis & Factures)', () => {
  it('1. Short 1-item quotation fits on strictly 1 page with no blank trailing pages', async () => {
    const buf = await generateQuotationPdfBuffer(makeQuotation(), baseSettings);
    const { pageCount } = assertNoBlankPages(buf, 'Short quotation');
    assert.equal(pageCount, 1);
  });

  it('2. Short 1-item invoice fits on strictly 1 page with no blank trailing pages', async () => {
    const buf = await generateInvoicePdfBuffer(
      makeInvoice(),
      baseSettings,
      baseFinSettings
    );
    const { pageCount } = assertNoBlankPages(buf, 'Short invoice');
    assert.equal(pageCount, 1);
  });

  it('3. Multi-line & multi-page quotation paginates cleanly without blank pages or cutoff', async () => {
    const items = Array.from({ length: 24 }, (_, idx) =>
      makeQuotationItem(idx, {
        categoryName: 'Mission Comptable & Fiscale',
        label: `Prestation détaillée numéro ${idx + 1} avec intitulé suffisamment long pour passer sur deux lignes`,
        description:
          'Vérification complète des pièces justificatives, établissement des déclarations fiscales mensuelles (TVA, IR, CNSS) et assistance lors du contrôle.',
        quantity: idx + 1,
        unitLabel: 'Forfait',
        unitPrice: 1200,
        discountPercent: idx % 3 === 0 ? 5 : 0,
        lineHtBeforeDiscount: 1200 * (idx + 1),
        lineHt: 1200 * (idx + 1),
        lineTvaAmount: 240 * (idx + 1),
        lineTtc: 1440 * (idx + 1),
      })
    );

    const buf = await generateQuotationPdfBuffer(
      makeQuotation({
        items,
        additionalFees: 450,
        additionalFeesLabel:
          'Frais de timbre, enregistrement et formalités administratives auprès du tribunal de commerce',
        notes: Array.from(
          { length: 12 },
          (_, i) =>
            `Note ${i + 1} : Le client s’engage à transmettre les relevés bancaires et factures avant le 5 de chaque mois.`
        ).join('\n'),
        conditions: Array.from(
          { length: 10 },
          (_, i) =>
            `Condition ${i + 1} : Toute prestation exceptionnelle hors forfait fera l’objet d’un avenant préalable.`
        ).join('\n'),
      }),
      baseSettings
    );

    const { pageCount } = assertNoBlankPages(buf, 'Long quotation');
    assert.ok(pageCount >= 2, `Expected multi-page quotation, got ${pageCount}`);
  });

  it('4. Multi-line & multi-page invoice with payments & long observations has zero blank pages', async () => {
    const items = Array.from({ length: 22 }, (_, idx) =>
      makeInvoiceItem(idx, {
        label: `Honoraires d’accompagnement comptable et social - Lot ${idx + 1} (intitulé long multi-lignes)`,
        description:
          'Tenue de la comptabilité générale, déclarations TVA et suivi administratif complet pour la période considérée.',
        quantity: 1,
        unitLabel: 'mois',
        unitPrice: 1500,
        unitPriceCents: 150000,
        lineHtBeforeDiscount: 1500,
        lineHt: 1500,
        lineHtCents: 150000,
        lineTvaAmount: 300,
        lineTvaCents: 30000,
        lineTtc: 1800,
        lineTtcCents: 180000,
      })
    );

    const payments: PaymentDto[] = Array.from({ length: 12 }, (_, idx) =>
      makePayment(idx)
    );

    const buf = await generateInvoicePdfBuffer(
      makeInvoice({
        items,
        subtotalHt: 33000,
        subtotalHtCents: 3300000,
        taxableBase: 33000,
        taxableBaseCents: 3300000,
        additionalFees: 300,
        additionalFeesCents: 30000,
        additionalFeesLabel: 'Frais de dossier juridique et timbres fiscaux',
        tvaAmount: 6660,
        tvaAmountCents: 666000,
        totalTtc: 39960,
        totalTtcCents: 3996000,
        observations: Array.from(
          { length: 14 },
          (_, i) =>
            `Observation ${i + 1} : Veuillez conserver ce justificatif pour vos archives comptables et déclarations de TVA.`
        ).join('\n'),
        payments,
        amountPaid: 12000,
        amountPaidCents: 1200000,
        remainingBalance: 27960,
        remainingCents: 2796000,
        paymentStatus: 'Partiellement payée',
        paymentProgressPercent: 30,
      }),
      baseSettings,
      baseFinSettings
    );

    const { pageCount } = assertNoBlankPages(buf, 'Long invoice');
    assert.ok(pageCount >= 2, `Expected multi-page invoice, got ${pageCount}`);
  });

  it('5. Boundary item counts (ending near page bottom) & oversized notes never spawn blank pages', async () => {
    for (const itemCount of [8, 10, 12, 14, 16, 18]) {
      const qItems = Array.from({ length: itemCount }, (_, idx) =>
        makeQuotationItem(idx, {
          categoryName: 'Fiscalité',
          label: `Ligne devis ${idx + 1}`,
          description: 'Description standard sur une ligne.',
          unitPrice: 1000,
          lineHtBeforeDiscount: 1000,
          lineHt: 1000,
          lineTvaAmount: 200,
          lineTtc: 1200,
        })
      );

      const qBuf = await generateQuotationPdfBuffer(
        makeQuotation({ items: qItems }),
        baseSettings
      );
      assertNoBlankPages(qBuf, `Boundary quotation (${itemCount} items)`);

      const iItems = Array.from({ length: itemCount }, (_, idx) =>
        makeInvoiceItem(idx, {
          label: `Ligne facture ${idx + 1}`,
          description: 'Description standard sur une ligne.',
          unitPrice: 1000,
          unitPriceCents: 100000,
          lineHtBeforeDiscount: 1000,
          lineHt: 1000,
          lineHtCents: 100000,
          lineTvaAmount: 200,
          lineTvaCents: 20000,
          lineTtc: 1200,
          lineTtcCents: 120000,
        })
      );

      const iBuf = await generateInvoicePdfBuffer(
        makeInvoice({ items: iItems }),
        baseSettings,
        baseFinSettings
      );
      assertNoBlankPages(iBuf, `Boundary invoice (${itemCount} items)`);
    }

    // Also verify long client details & long single-item description fit cleanly without cutoff or blank page
    const denseQuotation = makeQuotation({
      clientSnapshot: {
        companyName:
          'SOCIÉTÉ MAROCAINE DE DISTRIBUTION INDUSTRIELLE & LOGISTIQUE INTERNATIONALE SARL AU CAPITAL DE 5 000 000 DH',
        legalForm: 'SARL',
        ifNumber: '44556677',
        iceNumber: '002233445566778',
        rcNumber: '98765 / Casablanca',
        address:
          'Lotissement Industriel Sidi Maarouf, Boulevard Abdellah Ibrahim, Immeuble B, 6ème étage, Bureau 64',
        city: 'Casablanca',
        phone: '+212 5 22 99 88 77 / +212 6 61 00 11 22',
        email: 'direction.financiere@smdli-logistique.ma',
      },
      items: [
        makeQuotationItem(0, {
          label:
            'Assistance comptable, fiscale, sociale et juridique complète pour exercice annuel',
          description: Array.from(
            { length: 8 },
            (_, i) =>
              `Volet ${i + 1} : Révision mensuelle des comptes, cadrage TVA, états de synthèse, liasse fiscale et accompagnement commissariat aux comptes.`
          ).join(' '),
        }),
      ],
    });
    const denseBuf = await generateQuotationPdfBuffer(denseQuotation, baseSettings);
    assertNoBlankPages(denseBuf, 'Dense quotation');
  });

  it('6. Receipt, Client Fees Report, and Client Statement PDFs have no blank trailing pages', async () => {
    const receipt = makePayment(0, {
      amount: 3000,
      amountCents: 300000,
      paymentDate: '2026-03-10',
      paymentReference: 'VIR-998877',
      observation:
        'Règlement complet de la facture avec retenue prise en compte et validation du rapprochement bancaire.',
      invoiceTotalTtc: 3000,
      invoiceAmountPaid: 3000,
      invoiceRemainingBalance: 0,
      invoiceStatus: 'Payée',
      invoicePaymentStatus: 'Payée',
    });

    const rBuf = await generatePaymentReceiptPdfBuffer(
      receipt,
      baseSettings,
      baseFinSettings
    );
    const rPages = assertNoBlankPages(rBuf, 'Payment receipt');
    assert.equal(rPages.pageCount, 1);

    const fees: ClientFeeDto[] = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1,
      companyId: 1,
      companyName: 'ATLAS IMPORT EXPORT SARL',
      companyIf: '44556677',
      label: `Honoraire comptable récurrent ${i + 1}`,
      description: 'Mission comptable mensuelle',
      billingFrequency: 'MONTHLY',
      amountHt: 2000,
      amountHtCents: 200000,
      tvaRate: 20,
      isTvaExempt: false,
      amountTtc: 2400,
      amountTtcCents: 240000,
      startDate: '2026-01-01',
      endDate: null,
      internalNotes: null,
      isActive: true,
      createdByAdminId: 1,
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    }));
    const fBuf = await generateClientFeesReportPdfBuffer(
      {
        companyName: 'ATLAS IMPORT EXPORT SARL',
        legalForm: 'SARL',
        ifNumber: '44556677',
        iceNumber: '002233445566778',
        city: 'Casablanca',
      },
      fees,
      baseSettings,
      baseFinSettings
    );
    const fPages = assertNoBlankPages(fBuf, 'Client fees report');
    assert.equal(fPages.pageCount, 1);

    const sBuf = await generateClientStatementPdfBuffer(
      {
        companyName: 'ATLAS IMPORT EXPORT SARL',
        legalForm: 'SARL',
        ifNumber: '44556677',
        iceNumber: '002233445566778',
        city: 'Casablanca',
      },
      [makeInvoice()],
      [receipt],
      baseSettings,
      baseFinSettings
    );
    const sPages = assertNoBlankPages(sBuf, 'Client statement');
    assert.equal(sPages.pageCount, 1);
  });

  it('7. Trailing newlines, whitespace notes/observations, tall client headers, logo & 1..25 item sweep never create blank pages', async () => {
    // Minimal 1x1 PNG data URL to verify logo rendering preserves pagination
    const tinyPngBase64 =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const settingsWithLogo: BusinessSettingsDto = {
      ...baseSettings,
      cabinetName:
        'CABINET D’EXPERTISE COMPTABLE, AUDIT & CONSEIL JURIDIQUE SMART COMPTA MAROC SARL',
      logoUrl: tinyPngBase64,
    };

    // Sweep 1..25 items with trailing newlines & whitespace-only fields
    for (let count = 1; count <= 25; count += 2) {
      const qItems = Array.from({ length: count }, (_, idx) =>
        makeQuotationItem(idx, {
          label: `Prestation comptable ${idx + 1}`,
          description: 'Suivi mensuel et déclarations réglementaires.',
        })
      );
      const qBuf = await generateQuotationPdfBuffer(
        makeQuotation({
          items: qItems,
          paymentTerms: '   \n  ',
          notes:
            Array.from(
              { length: 24 },
              (_, i) => `Clause ${i + 1} : Respect des délais de transmission des pièces.`
            ).join('\n') + '\n\n\n\n',
          conditions: 'Conditions standard applicables.\n\n\n',
          additionalFees: 250,
          additionalFeesLabel: 'Débours administratifs & timbres fiscaux',
        }),
        settingsWithLogo
      );
      const qRes = assertNoBlankPages(qBuf, `Sweep quotation (${count} items)`);
      // Verify no page contains ONLY signature boxes without totals when totals+sig fit together
      for (let p = 0; p < qRes.pageStreams.length; p++) {
        const textOps = (qRes.pageStreams[p].match(/\bTj\b|\bTJ\b/g) || []).length;
        assert.ok(
          textOps >= 6,
          `Sweep quotation (${count} items) page ${p + 1} too sparse (textOps=${textOps})`
        );
      }

      const iItems = Array.from({ length: count }, (_, idx) =>
        makeInvoiceItem(idx, {
          label: `Honoraire mensuel ${idx + 1}`,
          description: 'Tenue comptable, TVA et déclarations sociales.',
        })
      );
      const iBuf = await generateInvoicePdfBuffer(
        makeInvoice({
          items: iItems,
          paymentTerms: '   \n\n',
          observations:
            Array.from(
              { length: 28 },
              (_, i) =>
                `Observation ${i + 1} : Facture payable à réception par virement bancaire sur notre compte.`
            ).join('\n') + '\n\n\n\n',
          payments: [
            makePayment(0, {
              paymentMethod: 'Virement bancaire',
              paymentReference: 'REF-TRES-LONGUE-POUR-TEST-MULTI-LIGNES-2026-0001',
            }),
          ],
        }),
        settingsWithLogo,
        baseFinSettings
      );
      assertNoBlankPages(iBuf, `Sweep invoice (${count} items)`);
    }

    // Very tall client box pushing table start near bottom of page 1
    const tallClient = {
      companyName:
        'GROUPEMENT INDUSTRIEL ET COMMERCIAL DE DÉVELOPPEMENT ÉCONOMIQUE DU GRAND CASABLANCA SARL AU',
      legalForm: 'Société à Responsabilité Limitée à Associé Unique',
      ifNumber: '99887766',
      iceNumber: '001122334455667',
      rcNumber: '123456 / Casablanca',
      address: Array.from(
        { length: 18 },
        (_, i) => `Ligne adresse détaillée n°${i + 1}, Zone Industrielle Bouskoura`
      ).join('\n'),
      city: 'Casablanca',
      phone: '+212 5 22 00 11 22',
      email: 'comptabilite@groupement-industriel.ma',
    };

    const tallQ = await generateQuotationPdfBuffer(
      makeQuotation({
        clientSnapshot: tallClient,
        items: Array.from({ length: 4 }, (_, i) => makeQuotationItem(i)),
      }),
      settingsWithLogo
    );
    assertNoBlankPages(tallQ, 'Tall client quotation');

    const tallI = await generateInvoicePdfBuffer(
      makeInvoice({
        clientSnapshot: tallClient,
        items: Array.from({ length: 4 }, (_, i) => makeInvoiceItem(i)),
        observations: 'Merci de votre confiance.\n\n\n',
      }),
      settingsWithLogo,
      baseFinSettings
    );
    assertNoBlankPages(tallI, 'Tall client invoice');
  });
});
