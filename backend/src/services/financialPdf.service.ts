import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type { ClientFeeDto } from './clientFees.service.ts';
import type { FinancialSettingsDto } from './financialSettings.service.ts';
import type { ClientInvoiceDto, InvoiceDto } from './invoices.service.ts';
import type { PaymentDto } from './payments.service.ts';
import type { BusinessSettingsDto } from './settings.service.ts';

const DEJAVU_REGULAR = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const DEJAVU_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const DEJAVU_MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';

const COLORS = {
  navy: '#0F213E',
  navyMid: '#1D3557',
  gold: '#C69D45',
  slate900: '#0F172A',
  slate700: '#334155',
  slate500: '#64748B',
  slate200: '#E2E8F0',
  slate50: '#F8FAFC',
  emerald700: '#047857',
  white: '#FFFFFF',
};

const PAGE_TOP_Y = 44;

function formatMadPdf(amount: number, currencyLabel = 'DH'): string {
  const fixed = amount.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${formattedInt},${decPart} ${currencyLabel}`;
}

function formatDateFr(dateString: string | null | undefined): string {
  if (!dateString) return '—';
  const parts = dateString.slice(0, 10).split('-');
  if (parts.length === 3) {
    return `${parts[2]}/${parts[1]}/${parts[0]}`;
  }
  return dateString;
}

function parseSafeLogoBuffer(logoUrl: string | null | undefined): Buffer | null {
  if (!logoUrl) return null;
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/i.exec(
    logoUrl.trim()
  );
  if (!match) return null;
  try {
    return Buffer.from(match[2], 'base64');
  } catch {
    return null;
  }
}

function splitTextToFitLines(
  doc: PDFKit.PDFDocument,
  text: string,
  width: number
): string[] {
  const paragraphs = text.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (doc.widthOfString(candidate) <= width) {
        current = candidate;
      } else {
        if (current) {
          lines.push(current);
          current = word;
        } else {
          let chunk = '';
          for (const ch of word) {
            if (doc.widthOfString(chunk + ch) <= width) {
              chunk += ch;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        }
      }
    }
    if (current) {
      lines.push(current);
    }
  }

  while (lines.length > 0 && lines[0] === '') {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  return lines;
}

interface PdfContext {
  doc: PDFKit.PDFDocument;
  FONT_REGULAR: string;
  FONT_BOLD: string;
  FONT_MONO: string;
  pageWidth: number;
  pageHeight: number;
  margin: number;
  contentWidth: number;
  contentBottomLimit: number;
}

function createStyledPdfDoc(meta: {
  title: string;
  author: string;
  subject: string;
}): { doc: PDFKit.PDFDocument; chunks: Buffer[]; ctx: PdfContext } {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    bufferPages: true,
    info: {
      Title: meta.title,
      Author: meta.author,
      Subject: meta.subject,
      Creator: 'SMART COMPTA',
      Producer: 'SMART COMPTA',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const hasDejaVu =
    fs.existsSync(DEJAVU_REGULAR) &&
    fs.existsSync(DEJAVU_BOLD) &&
    fs.existsSync(DEJAVU_MONO);

  const FONT_REGULAR = hasDejaVu ? 'DejaVu' : 'Helvetica';
  const FONT_BOLD = hasDejaVu ? 'DejaVuBold' : 'Helvetica-Bold';
  const FONT_MONO = hasDejaVu ? 'DejaVuMono' : 'Courier';

  if (hasDejaVu) {
    doc.registerFont('DejaVu', DEJAVU_REGULAR);
    doc.registerFont('DejaVuBold', DEJAVU_BOLD);
    doc.registerFont('DejaVuMono', DEJAVU_MONO);
  }

  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const margin = 40;
  const contentWidth = pageWidth - margin * 2;
  const contentBottomLimit = pageHeight - 62; // Safely above footer divider (pageHeight - 52) & PDFKit maxY (pageHeight - 40)

  return {
    doc,
    chunks,
    ctx: {
      doc,
      FONT_REGULAR,
      FONT_BOLD,
      FONT_MONO,
      pageWidth,
      pageHeight,
      margin,
      contentWidth,
      contentBottomLimit,
    },
  };
}

function drawCabinetHeader(
  ctx: PdfContext,
  settings: BusinessSettingsDto,
  finSettings: FinancialSettingsDto,
  rightTitle: string,
  rightRef: string,
  rightMetaLines: string[]
): void {
  const { doc, FONT_REGULAR, FONT_BOLD, FONT_MONO, pageWidth, margin } = ctx;

  doc.rect(0, 0, pageWidth, 112).fill(COLORS.navy);
  doc.rect(0, 112, pageWidth, 3).fill(COLORS.gold);

  let cabinetTextX = margin;
  if (finSettings.showHeaderOnPdf) {
    const logoBuf = parseSafeLogoBuffer(settings.logoUrl);
    if (logoBuf) {
      try {
        doc.image(logoBuf, margin, 22, { fit: [64, 64] });
        cabinetTextX = margin + 76;
      } catch {
        drawMonogram(ctx);
        cabinetTextX = margin + 62;
      }
    } else {
      drawMonogram(ctx);
      cabinetTextX = margin + 62;
    }

    const cabinetName = settings.cabinetName || 'SMART COMPTA';
    doc.font(FONT_BOLD).fontSize(15);
    const cabinetNameHeight = doc.heightOfString(cabinetName, { width: 245 });
    doc
      .fillColor(COLORS.white)
      .text(cabinetName, cabinetTextX, 24, {
        width: 245,
        height: 40,
        ellipsis: true,
      });

    const lines: string[] = [];
    if (settings.address || settings.city) {
      lines.push([settings.address, settings.city].filter(Boolean).join(', '));
    }
    if (settings.phone || settings.email) {
      lines.push([settings.phone, settings.email].filter(Boolean).join(' · '));
    }
    const taxIds = [
      settings.ifNumber ? `IF : ${settings.ifNumber}` : null,
      settings.iceNumber ? `ICE : ${settings.iceNumber}` : null,
      settings.rcNumber ? `RC : ${settings.rcNumber}` : null,
    ].filter(Boolean);
    if (taxIds.length > 0) {
      lines.push(taxIds.join(' · '));
    }

    const metaY = Math.min(64, Math.max(46, 24 + Math.min(cabinetNameHeight, 36) + 4));
    doc
      .font(FONT_REGULAR)
      .fontSize(8)
      .fillColor('#CBD5E1')
      .text(lines.join('\n'), cabinetTextX, metaY, {
        width: 255,
        height: Math.max(20, 108 - metaY),
        lineGap: 2,
        ellipsis: true,
      });
  }

  doc
    .font(FONT_BOLD)
    .fontSize(17)
    .fillColor(COLORS.gold)
    .text(rightTitle, pageWidth - margin - 210, 22, {
      width: 210,
      align: 'right',
      lineBreak: false,
    });

  doc
    .font(FONT_MONO)
    .fontSize(10.5)
    .fillColor(COLORS.white)
    .text(rightRef, pageWidth - margin - 210, 44, {
      width: 210,
      align: 'right',
      lineBreak: false,
    });

  doc
    .font(FONT_REGULAR)
    .fontSize(8.5)
    .fillColor('#E2E8F0')
    .text(rightMetaLines.join('\n'), pageWidth - margin - 210, 62, {
      width: 210,
      align: 'right',
      lineGap: 2,
      height: 46,
      ellipsis: true,
    });
}

function drawMonogram(ctx: PdfContext): void {
  const { doc, FONT_BOLD, margin } = ctx;
  doc
    .roundedRect(margin, 24, 48, 48, 4)
    .lineWidth(1)
    .strokeColor(COLORS.gold)
    .fillAndStroke('#172E54', COLORS.gold);
  doc
    .font(FONT_BOLD)
    .fontSize(16)
    .fillColor(COLORS.gold)
    .text('SC', margin, 40, { width: 48, align: 'center' });
}

function applyPageFooters(
  ctx: PdfContext,
  settings: BusinessSettingsDto,
  finSettings: FinancialSettingsDto,
  docLabel: string
): void {
  const { doc, FONT_REGULAR, FONT_MONO, margin, contentWidth, pageHeight } = ctx;
  const range = doc.bufferedPageRange();
  const cabinetLegal = [
    settings.cabinetName,
    settings.ifNumber ? `IF ${settings.ifNumber}` : null,
    settings.iceNumber ? `ICE ${settings.iceNumber}` : null,
    settings.rcNumber ? `RC ${settings.rcNumber}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim();

  const extraFooter = (finSettings.defaultPdfFooter || settings.legalNotice || '')
    .replace(/\s+/g, ' ')
    .trim();

  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // Temporarily clear bottom margin so writing footer coordinates never triggers PDFKit auto-pagination
    const prevBottomMargin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;

    const footerY = pageHeight - 44;
    doc
      .moveTo(margin, footerY - 8)
      .lineTo(margin + contentWidth, footerY - 8)
      .lineWidth(0.5)
      .strokeColor(COLORS.slate200)
      .stroke();

    if (extraFooter) {
      doc
        .font(FONT_REGULAR)
        .fontSize(7.2)
        .fillColor(COLORS.slate500)
        .text(extraFooter.slice(0, 140), margin, footerY - 3, {
          width: contentWidth,
          align: 'center',
          ellipsis: true,
          lineBreak: false,
        });
    }

    doc
      .font(FONT_REGULAR)
      .fontSize(7.5)
      .fillColor(COLORS.slate500)
      .text(cabinetLegal || docLabel, margin, footerY + 10, {
        width: contentWidth - 85,
        ellipsis: true,
        lineBreak: false,
      });

    doc
      .font(FONT_MONO)
      .fontSize(7.5)
      .fillColor(COLORS.slate500)
      .text(
        `Page ${i + 1} / ${range.count}`,
        margin + contentWidth - 80,
        footerY + 10,
        { width: 80, align: 'right', lineBreak: false }
      );

    doc.page.margins.bottom = prevBottomMargin;
  }
}

function formatFrequencyLabel(freq: string): string {
  switch (freq) {
    case 'MONTHLY':
      return 'Mensuel';
    case 'QUARTERLY':
      return 'Trimestriel';
    case 'ANNUAL':
      return 'Annuel';
    case 'PONCTUEL':
      return 'Ponctuel';
    case 'CUSTOM':
      return 'Personnalisé';
    default:
      return freq;
  }
}

// ================= 1. FACTURE PDF =================
export async function generateInvoicePdfBuffer(
  invoice: InvoiceDto | ClientInvoiceDto,
  settings: BusinessSettingsDto,
  finSettings: FinancialSettingsDto
): Promise<Buffer> {
  const { doc, chunks, ctx } = createStyledPdfDoc({
    title: `Facture ${invoice.reference} - ${settings.cabinetName}`,
    author: settings.cabinetName,
    subject: `Facture ${invoice.reference} - ${invoice.clientSnapshot.companyName}`,
  });

  return new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const {
      FONT_REGULAR,
      FONT_BOLD,
      FONT_MONO,
      margin,
      contentWidth,
      contentBottomLimit,
    } = ctx;
    const currency =
      finSettings.currencyDisplay === 'MAD' ? 'DH' : finSettings.currencyDisplay;

    const paymentStatusLabel =
      invoice.paymentStatus ||
      (invoice.amountPaid >= invoice.totalTtc && invoice.totalTtc > 0
        ? 'Payée'
        : invoice.amountPaid > 0
          ? 'Partiellement payée'
          : 'Non payée');

    drawCabinetHeader(ctx, settings, finSettings, 'FACTURE', invoice.reference, [
      `Date d’émission : ${formatDateFr(invoice.issueDate)}`,
      invoice.dueDate
        ? `Échéance : ${formatDateFr(invoice.dueDate)}`
        : 'Échéance : À réception',
      `Statut : ${invoice.status}`,
      `Règlement : ${paymentStatusLabel}`,
    ]);

    // Client box (dynamic height so wrapped names/addresses never overlap or clip)
    let y = 132;
    const snap = invoice.clientSnapshot;
    const clientLines: string[] = [];
    if (snap.legalForm) clientLines.push(`Forme juridique : ${snap.legalForm}`);
    if (snap.ifNumber) clientLines.push(`IF : ${snap.ifNumber}`);
    if (snap.iceNumber) clientLines.push(`ICE : ${snap.iceNumber}`);
    if (snap.rcNumber) clientLines.push(`RC : ${snap.rcNumber}`);
    if (snap.address || snap.city) {
      clientLines.push([snap.address, snap.city].filter(Boolean).join(', '));
    }
    if (snap.phone || snap.email) {
      clientLines.push([snap.phone, snap.email].filter(Boolean).join(' · '));
    }
    const clientText = clientLines.join('\n');

    doc.font(FONT_BOLD).fontSize(11);
    const companyNameH = doc.heightOfString(snap.companyName, {
      width: contentWidth - 24,
    });
    doc.font(FONT_REGULAR).fontSize(8.5);
    const clientLinesH = clientText
      ? doc.heightOfString(clientText, {
          width: contentWidth - 24,
          lineGap: 2,
        })
      : 0;

    const clientDetailsTopOffset = 23 + companyNameH + 4;
    const boxHeight = Math.max(
      82,
      clientDetailsTopOffset + clientLinesH + 10
    );

    doc
      .roundedRect(margin, y, contentWidth, boxHeight, 4)
      .lineWidth(0.75)
      .strokeColor(COLORS.slate200)
      .fillAndStroke(COLORS.slate50, COLORS.slate200);

    doc
      .font(FONT_BOLD)
      .fontSize(8)
      .fillColor(COLORS.gold)
      .text('FACTURÉ À :', margin + 12, y + 10);

    doc
      .font(FONT_BOLD)
      .fontSize(11)
      .fillColor(COLORS.navy)
      .text(snap.companyName, margin + 12, y + 23, {
        width: contentWidth - 24,
      });

    if (clientText) {
      doc
        .font(FONT_REGULAR)
        .fontSize(8.5)
        .fillColor(COLORS.slate700)
        .text(clientText, margin + 12, y + clientDetailsTopOffset, {
          width: contentWidth - 24,
          lineGap: 2,
        });
    }

    y += boxHeight + 18;

    let currentPageIdx = 0;
    const addNewPage = (): number => {
      doc.addPage();
      currentPageIdx += 1;
      return PAGE_TOP_Y;
    };

    // Items table header
    const colLabelW = 225;
    const colQtyW = 55;
    const colPuW = 75;
    const colDiscW = 45;
    const colTvaW = 45;
    const colTotalW =
      contentWidth - (colLabelW + colQtyW + colPuW + colDiscW + colTvaW);

    const drawTableHeader = (topY: number) => {
      doc.rect(margin, topY, contentWidth, 22).fill(COLORS.navy);
      doc
        .font(FONT_BOLD)
        .fontSize(8)
        .fillColor(COLORS.white)
        .text('Désignation', margin + 8, topY + 7, {
          width: colLabelW - 10,
          lineBreak: false,
        })
        .text('Qté', margin + colLabelW, topY + 7, {
          width: colQtyW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text('P.U. HT', margin + colLabelW + colQtyW, topY + 7, {
          width: colPuW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text('Rem.', margin + colLabelW + colQtyW + colPuW, topY + 7, {
          width: colDiscW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(
          'TVA',
          margin + colLabelW + colQtyW + colPuW + colDiscW,
          topY + 7,
          {
            width: colTvaW - 4,
            align: 'right',
            lineBreak: false,
          }
        )
        .text(
          'Total HT',
          margin + colLabelW + colQtyW + colPuW + colDiscW + colTvaW,
          topY + 7,
          { width: colTotalW - 8, align: 'right', lineBreak: false }
        );
      return topY + 22;
    };

    const items = invoice.items || [];
    const minFirstRowH =
      items.length > 0 || invoice.additionalFees > 0 ? 24 : 0;
    if (y + 22 + minFirstRowH > contentBottomLimit) {
      y = addNewPage();
    }
    y = drawTableHeader(y);

    const maxItemRowH = contentBottomLimit - (PAGE_TOP_Y + 22);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      doc.font(FONT_BOLD).fontSize(8.5);
      const labelHeight = doc.heightOfString(it.label, {
        width: colLabelW - 12,
      });
      doc.font(FONT_REGULAR).fontSize(7.5);
      const descHeight = it.description
        ? doc.heightOfString(it.description, { width: colLabelW - 12 }) + 2
        : 0;
      const rawRowHeight = Math.max(24, labelHeight + descHeight + 14);
      const rowHeight = Math.min(rawRowHeight, maxItemRowH);

      if (y + rowHeight > contentBottomLimit) {
        y = drawTableHeader(addNewPage());
      }

      if (i % 2 === 1) {
        doc.rect(margin, y, contentWidth, rowHeight).fill(COLORS.slate50);
      }

      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(it.label, margin + 8, y + 6, {
          width: colLabelW - 12,
          height: rowHeight - 10,
          ellipsis: rawRowHeight > maxItemRowH,
        });

      if (it.description && labelHeight + 14 < rowHeight) {
        doc
          .font(FONT_REGULAR)
          .fontSize(7.5)
          .fillColor(COLORS.slate500)
          .text(it.description, margin + 8, y + 8 + labelHeight, {
            width: colLabelW - 12,
            height: Math.max(12, rowHeight - labelHeight - 10),
            ellipsis: rawRowHeight > maxItemRowH,
          });
      }

      doc
        .font(FONT_MONO)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text(String(it.quantity), margin + colLabelW, y + 7, {
          width: colQtyW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(formatMadPdf(it.unitPrice, currency), margin + colLabelW + colQtyW, y + 7, {
          width: colPuW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(
          it.discountPercent > 0 ? `${it.discountPercent}%` : '—',
          margin + colLabelW + colQtyW + colPuW,
          y + 7,
          { width: colDiscW - 4, align: 'right', lineBreak: false }
        )
        .text(
          it.isTvaExempt ? 'Exon.' : `${it.tvaRate}%`,
          margin + colLabelW + colQtyW + colPuW + colDiscW,
          y + 7,
          { width: colTvaW - 4, align: 'right', lineBreak: false }
        )
        .font(FONT_BOLD)
        .fillColor(COLORS.slate900)
        .text(
          formatMadPdf(it.lineHt, currency),
          margin + colLabelW + colQtyW + colPuW + colDiscW + colTvaW,
          y + 7,
          { width: colTotalW - 8, align: 'right', lineBreak: false }
        );

      doc
        .moveTo(margin, y + rowHeight)
        .lineTo(margin + contentWidth, y + rowHeight)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();

      y += rowHeight;
    }

    if (invoice.additionalFees > 0) {
      const feeLabel = invoice.additionalFeesLabel || 'Frais additionnels';
      doc.font(FONT_BOLD).fontSize(8.5);
      const feeLabelH = doc.heightOfString(feeLabel, {
        width: colLabelW - 12,
      });
      const rawFeeRowH = Math.max(24, feeLabelH + 14);
      const feeRowH = Math.min(rawFeeRowH, maxItemRowH);
      if (y + feeRowH > contentBottomLimit) {
        y = drawTableHeader(addNewPage());
      }
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(feeLabel, margin + 8, y + 7, {
          width: colLabelW - 12,
          height: feeRowH - 10,
          ellipsis: rawFeeRowH > maxItemRowH,
        });
      doc
        .font(FONT_MONO)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text('1', margin + colLabelW, y + 7, {
          width: colQtyW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(
          formatMadPdf(invoice.additionalFees, currency),
          margin + colLabelW + colQtyW,
          y + 7,
          { width: colPuW - 4, align: 'right', lineBreak: false }
        )
        .text('—', margin + colLabelW + colQtyW + colPuW, y + 7, {
          width: colDiscW - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(
          invoice.additionalFeesIsTvaExempt
            ? 'Exon.'
            : `${invoice.additionalFeesTvaRate}%`,
          margin + colLabelW + colQtyW + colPuW + colDiscW,
          y + 7,
          { width: colTvaW - 4, align: 'right', lineBreak: false }
        )
        .font(FONT_BOLD)
        .text(
          formatMadPdf(invoice.additionalFees, currency),
          margin + colLabelW + colQtyW + colPuW + colDiscW + colTvaW,
          y + 7,
          { width: colTotalW - 8, align: 'right', lineBreak: false }
        );
      doc
        .moveTo(margin, y + feeRowH)
        .lineTo(margin + contentWidth, y + feeRowH)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();
      y += feeRowH;
    }

    // Build Summary box + Left column blocks and measure exact heights before placing
    const summaryRows: Array<{
      label: string;
      value: string;
      bold?: boolean;
      accent?: 'paid' | 'remaining' | 'status';
      dividerBefore?: boolean;
    }> = [
      { label: 'Total HT brut', value: formatMadPdf(invoice.subtotalHt, currency) },
    ];
    if (invoice.discountAmount > 0) {
      summaryRows.push({
        label: 'Remises accordées',
        value: `- ${formatMadPdf(invoice.discountAmount, currency)}`,
      });
    }
    summaryRows.push({
      label: 'Base imposable HT',
      value: formatMadPdf(invoice.taxableBase, currency),
    });
    summaryRows.push({
      label: 'TVA',
      value: formatMadPdf(invoice.tvaAmount, currency),
    });
    summaryRows.push({
      label: 'Total TTC',
      value: formatMadPdf(invoice.totalTtc, currency),
      bold: true,
      dividerBefore: true,
    });
    summaryRows.push({
      label: 'Montant déjà payé',
      value: formatMadPdf(invoice.amountPaid, currency),
      accent: 'paid',
    });
    summaryRows.push({
      label: 'Reste à payer',
      value: formatMadPdf(invoice.remainingBalance, currency),
      bold: true,
      accent: 'remaining',
    });
    summaryRows.push({
      label: 'Statut de règlement',
      value: paymentStatusLabel,
      bold: true,
      accent: 'status',
    });

    const boxH = summaryRows.length * 19 + 14;
    const leftWidth = 265;
    const rightX = margin + leftWidth + 20;
    const rightW = contentWidth - leftWidth - 20;

    interface LeftBlock {
      title: string;
      text: string;
      font: string;
      fontSize: number;
      lineGap: number;
    }
    const leftBlocks: LeftBlock[] = [];
    const paymentTermsText = invoice.paymentTerms?.trim();
    const observationsText = invoice.observations?.trim();
    if (paymentTermsText) {
      leftBlocks.push({
        title: 'Modalités de règlement :',
        text: paymentTermsText,
        font: FONT_REGULAR,
        fontSize: 8,
        lineGap: 0,
      });
    }
    if (
      finSettings.showBankDetailsOnInvoice &&
      (finSettings.bankName || finSettings.bankRib || finSettings.bankIban)
    ) {
      const bankLines = [
        finSettings.bankName ? `Banque : ${finSettings.bankName}` : null,
        finSettings.bankRib ? `RIB : ${finSettings.bankRib}` : null,
        finSettings.bankIban ? `IBAN : ${finSettings.bankIban}` : null,
        finSettings.bankSwift ? `SWIFT / BIC : ${finSettings.bankSwift}` : null,
      ].filter(Boolean);
      leftBlocks.push({
        title: 'Coordonnées bancaires :',
        text: bankLines.join('\n'),
        font: FONT_MONO,
        fontSize: 7.5,
        lineGap: 1.5,
      });
    }
    if (observationsText) {
      leftBlocks.push({
        title: 'Observations :',
        text: observationsText,
        font: FONT_REGULAR,
        fontSize: 8,
        lineGap: 0,
      });
    }

    let totalLeftH = 0;
    for (const blk of leftBlocks) {
      doc.font(blk.font).fontSize(blk.fontSize);
      const textH = doc.heightOfString(blk.text, {
        width: leftWidth,
        lineGap: blk.lineGap,
      });
      totalLeftH += 12 + textH + 14;
    }

    const maxPageBodyHeight = contentBottomLimit - PAGE_TOP_Y;
    const neededTotalsH =
      totalLeftH <= maxPageBodyHeight ? Math.max(boxH, totalLeftH) : boxH;

    y += 14;
    if (y + neededTotalsH > contentBottomLimit) {
      y = addNewPage();
    }

    const totalsPageIdx = currentPageIdx;
    const totalsBottomY = y + boxH;

    // Summary box on right
    doc
      .roundedRect(rightX, y, rightW, boxH, 4)
      .lineWidth(0.75)
      .strokeColor(COLORS.slate200)
      .fillAndStroke(COLORS.slate50, COLORS.slate200);

    let sy = y + 9;
    for (let idx = 0; idx < summaryRows.length; idx++) {
      const sr = summaryRows[idx];
      if (sr.dividerBefore) {
        doc
          .moveTo(rightX + 8, sy - 3)
          .lineTo(rightX + rightW - 8, sy - 3)
          .lineWidth(0.75)
          .strokeColor(COLORS.gold)
          .stroke();
      }
      const valueColor =
        sr.accent === 'paid' ||
        (sr.accent === 'status' && paymentStatusLabel === 'Payée')
          ? COLORS.emerald700
          : sr.bold
            ? COLORS.navy
            : COLORS.slate900;

      doc
        .font(sr.bold ? FONT_BOLD : FONT_REGULAR)
        .fontSize(sr.bold ? 8.8 : 8.1)
        .fillColor(sr.bold ? COLORS.navy : COLORS.slate700)
        .text(sr.label, rightX + 10, sy, {
          width: rightW * 0.54,
          lineBreak: false,
        });
      doc
        .font(sr.bold ? FONT_BOLD : FONT_MONO)
        .fontSize(sr.bold ? 8.8 : 8.1)
        .fillColor(valueColor)
        .text(sr.value, rightX + rightW * 0.52, sy, {
          width: rightW * 0.48 - 10,
          align: 'right',
          lineBreak: false,
        });
      sy += 19;
    }

    // Left column blocks (paginated cleanly if observations are multi-page)
    let leftY = y;
    for (const blk of leftBlocks) {
      doc.font(blk.font).fontSize(blk.fontSize);
      const textH = doc.heightOfString(blk.text, {
        width: leftWidth,
        lineGap: blk.lineGap,
      });
      const fullBlkH = 12 + textH + 14;

      if (leftY + fullBlkH <= contentBottomLimit) {
        doc
          .font(FONT_BOLD)
          .fontSize(8.5)
          .fillColor(COLORS.navy)
          .text(blk.title, margin, leftY);
        leftY += 12;
        doc
          .font(blk.font)
          .fontSize(blk.fontSize)
          .fillColor(COLORS.slate700)
          .text(blk.text, margin, leftY, {
            width: leftWidth,
            lineGap: blk.lineGap,
          });
        leftY += textH + 10;
      } else if (fullBlkH <= maxPageBodyHeight) {
        leftY = addNewPage();
        doc
          .font(FONT_BOLD)
          .fontSize(8.5)
          .fillColor(COLORS.navy)
          .text(blk.title, margin, leftY);
        leftY += 12;
        doc
          .font(blk.font)
          .fontSize(blk.fontSize)
          .fillColor(COLORS.slate700)
          .text(blk.text, margin, leftY, {
            width: leftWidth,
            lineGap: blk.lineGap,
          });
        leftY += textH + 10;
      } else {
        doc.font(blk.font).fontSize(blk.fontSize);
        const lineStep = doc.currentLineHeight(false) + blk.lineGap;
        const wrappedLines = splitTextToFitLines(doc, blk.text, leftWidth);
        if (wrappedLines.length === 0) {
          continue;
        }
        if (leftY + 12 + lineStep > contentBottomLimit) {
          leftY = addNewPage();
        }
        doc
          .font(FONT_BOLD)
          .fontSize(8.5)
          .fillColor(COLORS.navy)
          .text(blk.title, margin, leftY);
        leftY += 12;

        for (let li = 0; li < wrappedLines.length; li++) {
          const line = wrappedLines[li];
          if (line.length === 0) {
            const hasMoreText = wrappedLines
              .slice(li + 1)
              .some((l) => l.length > 0);
            if (hasMoreText && leftY + lineStep <= contentBottomLimit) {
              leftY += lineStep;
            }
            continue;
          }
          if (leftY + lineStep > contentBottomLimit) {
            leftY = addNewPage();
          }
          doc
            .font(blk.font)
            .fontSize(blk.fontSize)
            .fillColor(COLORS.slate700)
            .text(line, margin, leftY, { width: leftWidth, lineBreak: false });
          leftY += lineStep;
        }
        leftY += 10;
      }
    }

    const afterTotalsY =
      currentPageIdx > totalsPageIdx
        ? leftY + 8
        : Math.max(leftY + 8, totalsBottomY + 18);

    // Payment history section (active non-voided payments only; never internal Admin notes)
    const activePayments = (invoice.payments || []).filter((p) => !p.isVoided);
    if (activePayments.length > 0) {
      const pColDate = 78;
      const pColReceipt = 108;
      const pColMethod = 120;
      const pColRef = 112;
      const pColAmount =
        contentWidth - pColDate - pColReceipt - pColMethod - pColRef;

      const orderedPayments = [...activePayments].sort(
        (a, b) => a.paymentDate.localeCompare(b.paymentDate) || a.id - b.id
      );

      const maxPayRowH = contentBottomLimit - (PAGE_TOP_Y + 20);
      const measurePayRowH = (pay: {
        paymentMethod: string;
        paymentReference: string | null;
      }) => {
        doc.font(FONT_REGULAR).fontSize(7.8);
        const methodH = doc.heightOfString(pay.paymentMethod, {
          width: pColMethod - 6,
        });
        doc.font(FONT_MONO).fontSize(7.8);
        const refText = pay.paymentReference || '—';
        const refH = doc.heightOfString(refText, { width: pColRef - 6 });
        return Math.min(
          Math.max(20, Math.max(methodH, refH) + 10),
          maxPayRowH
        );
      };

      const firstPayRowH = measurePayRowH(orderedPayments[0]);
      let py = afterTotalsY;
      if (py + 15 + 20 + firstPayRowH > contentBottomLimit) {
        py = addNewPage();
      }

      doc
        .font(FONT_BOLD)
        .fontSize(9.5)
        .fillColor(COLORS.navy)
        .text('Historique des règlements reçus', margin, py);
      py += 15;

      const drawPaymentsHeader = (topY: number) => {
        doc.rect(margin, topY, contentWidth, 20).fill(COLORS.navyMid);
        doc
          .font(FONT_BOLD)
          .fontSize(7.6)
          .fillColor(COLORS.white)
          .text('Date', margin + 8, topY + 6, {
            width: pColDate - 8,
            lineBreak: false,
          })
          .text('N° Reçu', margin + pColDate, topY + 6, {
            width: pColReceipt - 6,
            lineBreak: false,
          })
          .text('Mode de paiement', margin + pColDate + pColReceipt, topY + 6, {
            width: pColMethod - 6,
            lineBreak: false,
          })
          .text(
            'Référence',
            margin + pColDate + pColReceipt + pColMethod,
            topY + 6,
            { width: pColRef - 6, lineBreak: false }
          )
          .text(
            'Montant',
            margin + pColDate + pColReceipt + pColMethod + pColRef,
            topY + 6,
            { width: pColAmount - 8, align: 'right', lineBreak: false }
          );
        return topY + 20;
      };

      py = drawPaymentsHeader(py);

      for (let idx = 0; idx < orderedPayments.length; idx++) {
        const pay = orderedPayments[idx];
        const refText = pay.paymentReference || '—';
        const rowH = measurePayRowH(pay);

        if (py + rowH > contentBottomLimit) {
          py = drawPaymentsHeader(addNewPage());
        }
        if (idx % 2 === 1) {
          doc.rect(margin, py, contentWidth, rowH).fill(COLORS.slate50);
        }
        doc
          .font(FONT_MONO)
          .fontSize(7.8)
          .fillColor(COLORS.slate700)
          .text(formatDateFr(pay.paymentDate), margin + 8, py + 6, {
            width: pColDate - 8,
            lineBreak: false,
          })
          .fillColor(COLORS.navy)
          .text(pay.receiptReference, margin + pColDate, py + 6, {
            width: pColReceipt - 6,
            lineBreak: false,
          })
          .font(FONT_REGULAR)
          .fillColor(COLORS.slate700)
          .text(pay.paymentMethod, margin + pColDate + pColReceipt, py + 6, {
            width: pColMethod - 6,
            height: rowH - 8,
            ellipsis: true,
          })
          .font(FONT_MONO)
          .text(refText, margin + pColDate + pColReceipt + pColMethod, py + 6, {
            width: pColRef - 6,
            height: rowH - 8,
            ellipsis: true,
          })
          .font(FONT_BOLD)
          .fillColor(COLORS.emerald700)
          .text(
            formatMadPdf(pay.amount, currency),
            margin + pColDate + pColReceipt + pColMethod + pColRef,
            py + 6,
            { width: pColAmount - 8, align: 'right', lineBreak: false }
          );

        doc
          .moveTo(margin, py + rowH)
          .lineTo(margin + contentWidth, py + rowH)
          .lineWidth(0.5)
          .strokeColor(COLORS.slate200)
          .stroke();

        py += rowH;
      }
    }

    applyPageFooters(ctx, settings, finSettings, `Facture ${invoice.reference}`);
    doc.end();
  });
}

// ================= 2. REÇU DE PAIEMENT PDF =================
export async function generatePaymentReceiptPdfBuffer(
  payment: PaymentDto,
  settings: BusinessSettingsDto,
  finSettings: FinancialSettingsDto
): Promise<Buffer> {
  const { doc, chunks, ctx } = createStyledPdfDoc({
    title: `Reçu de paiement ${payment.receiptReference} - ${settings.cabinetName}`,
    author: settings.cabinetName,
    subject: `Reçu de paiement ${payment.receiptReference}`,
  });

  return new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const {
      FONT_REGULAR,
      FONT_BOLD,
      FONT_MONO,
      margin,
      contentWidth,
      contentBottomLimit,
    } = ctx;
    const currency =
      finSettings.currencyDisplay === 'MAD' ? 'DH' : finSettings.currencyDisplay;

    drawCabinetHeader(
      ctx,
      settings,
      finSettings,
      'REÇU DE PAIEMENT',
      payment.receiptReference,
      [
        `Date d’encaissement : ${formatDateFr(payment.paymentDate)}`,
        `Facture concernée : ${payment.invoiceReference}`,
        `Mode : ${payment.paymentMethod}`,
      ]
    );

    let y = 140;

    doc
      .roundedRect(margin, y, contentWidth, 72, 4)
      .lineWidth(1)
      .strokeColor(COLORS.gold)
      .fillAndStroke('#F8FAFC', COLORS.gold);

    doc
      .font(FONT_BOLD)
      .fontSize(9)
      .fillColor(COLORS.slate500)
      .text('MONTANT ENCAISSÉ', margin + 16, y + 14);

    doc
      .font(FONT_MONO)
      .fontSize(20)
      .fillColor(COLORS.navy)
      .text(formatMadPdf(payment.amount, currency), margin + 16, y + 32);

    doc
      .font(FONT_BOLD)
      .fontSize(9)
      .fillColor(COLORS.emerald700)
      .text('RÈGLEMENT ENREGISTRÉ', margin + 260, y + 28, {
        width: contentWidth - 276,
        align: 'right',
      });

    y += 96;

    const details: Array<[string, string]> = [
      ['Client / Entreprise', `${payment.companyName} (IF : ${payment.companyIf})`],
      ['Numéro de reçu', payment.receiptReference],
      ['Facture rattachée', payment.invoiceReference],
      ['Date du paiement', formatDateFr(payment.paymentDate)],
      ['Mode de règlement', payment.paymentMethod],
      ['Référence bancaire / chèque', payment.paymentReference || '—'],
      ['Montant total facture TTC', formatMadPdf(payment.invoiceTotalTtc, currency)],
      [
        'Solde restant dû sur facture',
        formatMadPdf(payment.invoiceRemainingBalance, currency),
      ],
      ['Statut actuel de la facture', payment.invoiceStatus],
    ];
    if (payment.observation) {
      details.push(['Observation', payment.observation]);
    }

    doc
      .font(FONT_BOLD)
      .fontSize(10)
      .fillColor(COLORS.navy)
      .text('Détails du règlement', margin, y);
    y += 18;

    for (let i = 0; i < details.length; i++) {
      const [label, val] = details[i];
      doc.font(FONT_REGULAR).fontSize(8.5);
      const valH = doc.heightOfString(val, { width: contentWidth - 225 });
      const rowH = Math.max(24, valH + 14);

      if (y + rowH > contentBottomLimit) {
        doc.addPage();
        y = PAGE_TOP_Y;
      }

      if (i % 2 === 0) {
        doc.rect(margin, y, contentWidth, rowH).fill(COLORS.slate50);
      }
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate700)
        .text(label, margin + 10, y + 7, { width: 200 });
      doc
        .font(FONT_REGULAR)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(val, margin + 215, y + 7, { width: contentWidth - 225 });
      doc
        .moveTo(margin, y + rowH)
        .lineTo(margin + contentWidth, y + rowH)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();
      y += rowH;
    }

    y += 28;
    const noteText = `Document délivré par ${settings.cabinetName || 'SMART COMPTA'} pour valoir justificatif de règlement.`;
    doc.font(FONT_REGULAR).fontSize(8.5);
    const noteH = doc.heightOfString(noteText, { width: contentWidth });
    if (y + noteH > contentBottomLimit) {
      doc.addPage();
      y = PAGE_TOP_Y;
    }
    doc
      .font(FONT_REGULAR)
      .fontSize(8.5)
      .fillColor(COLORS.slate500)
      .text(noteText, margin, y, { width: contentWidth });

    applyPageFooters(
      ctx,
      settings,
      finSettings,
      `Reçu ${payment.receiptReference}`
    );
    doc.end();
  });
}

// ================= 3. ÉTAT DES HONORAIRES PDF =================
export async function generateClientFeesReportPdfBuffer(
  company: {
    companyName: string;
    legalForm: string;
    ifNumber: string;
    iceNumber: string | null;
    city: string | null;
  },
  fees: ClientFeeDto[],
  settings: BusinessSettingsDto,
  finSettings: FinancialSettingsDto
): Promise<Buffer> {
  const { doc, chunks, ctx } = createStyledPdfDoc({
    title: `État des honoraires - ${company.companyName}`,
    author: settings.cabinetName,
    subject: `État des honoraires - ${company.companyName}`,
  });

  return new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const {
      FONT_REGULAR,
      FONT_BOLD,
      FONT_MONO,
      margin,
      contentWidth,
      contentBottomLimit,
    } = ctx;
    const currency =
      finSettings.currencyDisplay === 'MAD' ? 'DH' : finSettings.currencyDisplay;
    const todayIso = new Date().toISOString().slice(0, 10);
    const refLabel = `${finSettings.feeReportPrefix}-${todayIso.slice(0, 4)}`;

    drawCabinetHeader(ctx, settings, finSettings, 'ÉTAT DES HONORAIRES', refLabel, [
      `Client : ${company.companyName}`,
      `IF : ${company.ifNumber}`,
      `Édité le : ${formatDateFr(todayIso)}`,
    ]);

    let y = 132;
    doc
      .font(FONT_BOLD)
      .fontSize(10)
      .fillColor(COLORS.navy)
      .text(`Convention et barème d’honoraires — ${company.companyName}`, margin, y);
    y += 18;

    const colLabel = 195;
    const colFreq = 75;
    const colPeriod = 95;
    const colHt = 65;
    const colTtc = contentWidth - colLabel - colFreq - colPeriod - colHt;

    const drawHeader = (topY: number) => {
      doc.rect(margin, topY, contentWidth, 22).fill(COLORS.navy);
      doc
        .font(FONT_BOLD)
        .fontSize(8)
        .fillColor(COLORS.white)
        .text('Prestation / Honoraire', margin + 8, topY + 7, { width: colLabel - 8 })
        .text('Fréquence', margin + colLabel, topY + 7, { width: colFreq })
        .text('Période', margin + colLabel + colFreq, topY + 7, { width: colPeriod })
        .text('Montant HT', margin + colLabel + colFreq + colPeriod, topY + 7, {
          width: colHt - 4,
          align: 'right',
        })
        .text(
          'Montant TTC',
          margin + colLabel + colFreq + colPeriod + colHt,
          topY + 7,
          { width: colTtc - 8, align: 'right' }
        );
      return topY + 22;
    };

    y = drawHeader(y);

    if (fees.length === 0) {
      doc
        .font(FONT_REGULAR)
        .fontSize(9)
        .fillColor(COLORS.slate500)
        .text('Aucun honoraire configuré pour ce client.', margin, y + 16);
    } else {
      for (let i = 0; i < fees.length; i++) {
        const fee = fees[i];
        const feeTitle = `${fee.label}${fee.isActive ? '' : ' (Inactif)'}`;
        doc.font(FONT_BOLD).fontSize(8.2);
        const labelH = doc.heightOfString(feeTitle, { width: colLabel - 10 });
        const rowH = Math.max(30, labelH + 14);
        if (y + rowH > contentBottomLimit) {
          doc.addPage();
          y = drawHeader(PAGE_TOP_Y);
        }
        if (i % 2 === 1) {
          doc.rect(margin, y, contentWidth, rowH).fill(COLORS.slate50);
        }
        doc
          .font(FONT_BOLD)
          .fontSize(8.2)
          .fillColor(COLORS.slate900)
          .text(feeTitle, margin + 8, y + 6, { width: colLabel - 10 });
        doc
          .font(FONT_REGULAR)
          .fontSize(8)
          .fillColor(COLORS.slate700)
          .text(formatFrequencyLabel(fee.billingFrequency), margin + colLabel, y + 9, {
            width: colFreq,
            lineBreak: false,
          })
          .text(
            `${formatDateFr(fee.startDate)}${fee.endDate ? ` → ${formatDateFr(fee.endDate)}` : ''}`,
            margin + colLabel + colFreq,
            y + 9,
            { width: colPeriod }
          );
        doc
          .font(FONT_MONO)
          .fontSize(8)
          .fillColor(COLORS.slate900)
          .text(
            formatMadPdf(fee.amountHt, currency),
            margin + colLabel + colFreq + colPeriod,
            y + 9,
            { width: colHt - 4, align: 'right', lineBreak: false }
          )
          .font(FONT_BOLD)
          .text(
            formatMadPdf(fee.amountTtc, currency),
            margin + colLabel + colFreq + colPeriod + colHt,
            y + 9,
            { width: colTtc - 8, align: 'right', lineBreak: false }
          );
        doc
          .moveTo(margin, y + rowH)
          .lineTo(margin + contentWidth, y + rowH)
          .lineWidth(0.5)
          .strokeColor(COLORS.slate200)
          .stroke();
        y += rowH;
      }
    }

    applyPageFooters(
      ctx,
      settings,
      finSettings,
      `État des honoraires - ${company.companyName}`
    );
    doc.end();
  });
}

// ================= 4. RELEVÉ DE COMPTE CLIENT PDF =================
export async function generateClientStatementPdfBuffer(
  company: {
    companyName: string;
    legalForm: string;
    ifNumber: string;
    iceNumber: string | null;
    city: string | null;
  },
  invoices: Array<
    Pick<
      InvoiceDto | ClientInvoiceDto,
      | 'reference'
      | 'issueDate'
      | 'dueDate'
      | 'status'
      | 'totalTtc'
      | 'amountPaid'
      | 'remainingBalance'
    >
  >,
  payments: PaymentDto[],
  settings: BusinessSettingsDto,
  finSettings: FinancialSettingsDto
): Promise<Buffer> {
  const { doc, chunks, ctx } = createStyledPdfDoc({
    title: `Relevé de compte client - ${company.companyName}`,
    author: settings.cabinetName,
    subject: `Relevé de compte - ${company.companyName}`,
  });

  return new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const {
      FONT_REGULAR,
      FONT_BOLD,
      FONT_MONO,
      margin,
      contentWidth,
      contentBottomLimit,
    } = ctx;
    const currency =
      finSettings.currencyDisplay === 'MAD' ? 'DH' : finSettings.currencyDisplay;
    const todayIso = new Date().toISOString().slice(0, 10);
    const refLabel = `${finSettings.statementPrefix}-${todayIso.slice(0, 4)}`;

    drawCabinetHeader(ctx, settings, finSettings, 'RELEVÉ DE COMPTE', refLabel, [
      `Client : ${company.companyName}`,
      `IF : ${company.ifNumber}`,
      `Arrêté au : ${formatDateFr(todayIso)}`,
    ]);

    const activeInvoices = invoices.filter(
      (i) => i.status !== 'Brouillon' && i.status !== 'Annulée'
    );
    const totalInvoiced =
      activeInvoices.reduce((s, i) => s + Math.round(i.totalTtc * 100), 0) / 100;
    const totalPaid =
      payments
        .filter((p) => !p.isVoided)
        .reduce((s, p) => s + Math.round(p.amount * 100), 0) / 100;
    const totalRemaining =
      activeInvoices.reduce(
        (s, i) => s + Math.round(i.remainingBalance * 100),
        0
      ) / 100;

    let y = 132;
    const cardW = (contentWidth - 20) / 3;
    const cards = [
      { label: 'Total facturé TTC', value: formatMadPdf(totalInvoiced, currency) },
      { label: 'Total encaissé', value: formatMadPdf(totalPaid, currency) },
      { label: 'Solde restant dû', value: formatMadPdf(totalRemaining, currency) },
    ];
    cards.forEach((c, idx) => {
      const cx = margin + idx * (cardW + 10);
      doc
        .roundedRect(cx, y, cardW, 48, 4)
        .lineWidth(0.75)
        .strokeColor(idx === 2 ? COLORS.gold : COLORS.slate200)
        .fillAndStroke(COLORS.slate50, idx === 2 ? COLORS.gold : COLORS.slate200);
      doc
        .font(FONT_REGULAR)
        .fontSize(8)
        .fillColor(COLORS.slate500)
        .text(c.label, cx + 10, y + 9, { width: cardW - 20 });
      doc
        .font(FONT_MONO)
        .fontSize(11)
        .fillColor(COLORS.navy)
        .text(c.value, cx + 10, y + 24, { width: cardW - 20 });
    });

    y += 66;

    doc
      .font(FONT_BOLD)
      .fontSize(10)
      .fillColor(COLORS.navy)
      .text('Situation des factures', margin, y);
    y += 16;

    const cRef = 95;
    const cDate = 68;
    const cDue = 68;
    const cStat = 90;
    const cTtc = 64;
    const cPaid = 64;
    const cRem = contentWidth - cRef - cDate - cDue - cStat - cTtc - cPaid;

    const drawInvoicesHeader = (topY: number) => {
      doc.rect(margin, topY, contentWidth, 20).fill(COLORS.navy);
      doc
        .font(FONT_BOLD)
        .fontSize(7.5)
        .fillColor(COLORS.white)
        .text('Facture', margin + 6, topY + 6, { width: cRef })
        .text('Émission', margin + cRef, topY + 6, { width: cDate })
        .text('Échéance', margin + cRef + cDate, topY + 6, { width: cDue })
        .text('Statut', margin + cRef + cDate + cDue, topY + 6, { width: cStat })
        .text('Total TTC', margin + cRef + cDate + cDue + cStat, topY + 6, {
          width: cTtc - 2,
          align: 'right',
        })
        .text('Payé', margin + cRef + cDate + cDue + cStat + cTtc, topY + 6, {
          width: cPaid - 2,
          align: 'right',
        })
        .text(
          'Reste',
          margin + cRef + cDate + cDue + cStat + cTtc + cPaid,
          topY + 6,
          { width: cRem - 6, align: 'right' }
        );
      return topY + 20;
    };

    y = drawInvoicesHeader(y);

    for (let i = 0; i < activeInvoices.length; i++) {
      const inv = activeInvoices[i];
      if (y + 22 > contentBottomLimit) {
        doc.addPage();
        y = drawInvoicesHeader(PAGE_TOP_Y);
      }
      if (i % 2 === 1) {
        doc.rect(margin, y, contentWidth, 22).fill(COLORS.slate50);
      }
      doc
        .font(FONT_MONO)
        .fontSize(7.5)
        .fillColor(COLORS.slate900)
        .text(inv.reference, margin + 6, y + 7, { width: cRef - 4, lineBreak: false })
        .text(formatDateFr(inv.issueDate), margin + cRef, y + 7, {
          width: cDate,
          lineBreak: false,
        })
        .text(formatDateFr(inv.dueDate), margin + cRef + cDate, y + 7, {
          width: cDue,
          lineBreak: false,
        })
        .font(FONT_REGULAR)
        .text(inv.status, margin + cRef + cDate + cDue, y + 7, {
          width: cStat,
          lineBreak: false,
        })
        .font(FONT_MONO)
        .text(
          formatMadPdf(inv.totalTtc, currency),
          margin + cRef + cDate + cDue + cStat,
          y + 7,
          { width: cTtc - 2, align: 'right', lineBreak: false }
        )
        .text(
          formatMadPdf(inv.amountPaid, currency),
          margin + cRef + cDate + cDue + cStat + cTtc,
          y + 7,
          { width: cPaid - 2, align: 'right', lineBreak: false }
        )
        .font(FONT_BOLD)
        .text(
          formatMadPdf(inv.remainingBalance, currency),
          margin + cRef + cDate + cDue + cStat + cTtc + cPaid,
          y + 7,
          { width: cRem - 6, align: 'right', lineBreak: false }
        );
      y += 22;
    }

    y += 20;
    if (y + 36 > contentBottomLimit) {
      doc.addPage();
      y = PAGE_TOP_Y;
    }
    doc
      .font(FONT_BOLD)
      .fontSize(10)
      .fillColor(COLORS.navy)
      .text('Historique des paiements reçus', margin, y);
    y += 16;

    const activePayments = payments.filter((p) => !p.isVoided);
    if (activePayments.length === 0) {
      doc
        .font(FONT_REGULAR)
        .fontSize(8.5)
        .fillColor(COLORS.slate500)
        .text('Aucun paiement enregistré à ce jour.', margin, y);
    } else {
      for (const p of activePayments) {
        const payLine = `${formatDateFr(p.paymentDate)} · ${p.receiptReference} (${p.invoiceReference}) · ${p.paymentMethod}${p.paymentReference ? ` [${p.paymentReference}]` : ''}`;
        doc.font(FONT_MONO).fontSize(8);
        const lineH = doc.heightOfString(payLine, { width: contentWidth - 110 });
        const rowH = Math.max(18, lineH + 6);
        if (y + rowH > contentBottomLimit) {
          doc.addPage();
          y = PAGE_TOP_Y;
        }
        doc
          .font(FONT_MONO)
          .fontSize(8)
          .fillColor(COLORS.slate700)
          .text(payLine, margin, y, { width: contentWidth - 110 })
          .font(FONT_BOLD)
          .fillColor(COLORS.navy)
          .text(
            formatMadPdf(p.amount, currency),
            margin + contentWidth - 105,
            y,
            { width: 105, align: 'right', lineBreak: false }
          );
        y += rowH;
      }
    }

    applyPageFooters(
      ctx,
      settings,
      finSettings,
      `Relevé client - ${company.companyName}`
    );
    doc.end();
  });
}
