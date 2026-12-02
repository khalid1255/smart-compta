import fs from 'node:fs';
import PDFDocument from 'pdfkit';
import type { QuotationDto } from './quotations.service.ts';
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
  white: '#FFFFFF',
};

function formatMadPdf(amount: number): string {
  const fixed = amount.toFixed(2);
  const [intPart, decPart] = fixed.split('.');
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${formattedInt},${decPart} DH`;
}

function formatDateFr(dateString: string | null | undefined): string {
  if (!dateString) return '—';
  const parts = dateString.split('-');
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
          // Single very long token: chunk by characters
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

export async function generateQuotationPdfBuffer(
  quotation: QuotationDto,
  settings: BusinessSettingsDto
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 40,
      bufferPages: true,
      info: {
        Title: `Devis ${quotation.reference} - ${settings.cabinetName}`,
        Author: settings.cabinetName,
        Subject: `Devis comptable et prestations - ${quotation.clientSnapshot.companyName}`,
        Creator: 'SMART COMPTA',
        Producer: 'SMART COMPTA',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (err) => reject(err));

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

    const pageWidth = doc.page.width; // 595.28
    const pageHeight = doc.page.height; // 841.89
    const margin = 40;
    const contentWidth = pageWidth - margin * 2; // 515.28
    const PAGE_TOP_Y = 44;
    const CONTENT_BOTTOM_LIMIT = pageHeight - 62; // Safe margin above footer & PDFKit maxY

    // Top Navy Header Band
    doc.rect(0, 0, pageWidth, 112).fill(COLORS.navy);
    doc.rect(0, 112, pageWidth, 3).fill(COLORS.gold);

    const logoBuf = parseSafeLogoBuffer(settings.logoUrl);
    let cabinetTextX = margin;

    if (logoBuf) {
      try {
        doc.image(logoBuf, margin, 22, { fit: [64, 64] });
        cabinetTextX = margin + 76;
      } catch {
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
        cabinetTextX = margin + 62;
      }
    } else {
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
      cabinetTextX = margin + 62;
    }

    // Left header: Cabinet info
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

    const cabinetMetaLines: string[] = [];
    if (settings.address || settings.city) {
      cabinetMetaLines.push(
        [settings.address, settings.city].filter(Boolean).join(', ')
      );
    }
    if (settings.phone || settings.email) {
      cabinetMetaLines.push(
        [settings.phone, settings.email].filter(Boolean).join(' · ')
      );
    }
    const taxIds = [
      settings.ifNumber ? `IF : ${settings.ifNumber}` : null,
      settings.iceNumber ? `ICE : ${settings.iceNumber}` : null,
      settings.rcNumber ? `RC : ${settings.rcNumber}` : null,
    ].filter(Boolean);
    if (taxIds.length > 0) {
      cabinetMetaLines.push(taxIds.join(' · '));
    }

    const metaY = Math.min(64, Math.max(46, 24 + Math.min(cabinetNameHeight, 36) + 4));
    doc
      .font(FONT_REGULAR)
      .fontSize(8)
      .fillColor('#CBD5E1')
      .text(cabinetMetaLines.join('\n'), cabinetTextX, metaY, {
        width: 255,
        height: Math.max(20, 108 - metaY),
        lineGap: 2,
        ellipsis: true,
      });

    // Right header: DEVIS + Reference + Dates
    doc
      .font(FONT_BOLD)
      .fontSize(18)
      .fillColor(COLORS.gold)
      .text('DEVIS', margin, 22, {
        width: contentWidth,
        align: 'right',
        lineBreak: false,
      });

    doc
      .font(FONT_MONO)
      .fontSize(11)
      .fillColor(COLORS.white)
      .text(quotation.reference, margin, 44, {
        width: contentWidth,
        align: 'right',
        lineBreak: false,
      });

    doc
      .font(FONT_REGULAR)
      .fontSize(8.5)
      .fillColor('#E2E8F0')
      .text(
        `Date d'émission : ${formatDateFr(quotation.issueDate)}\nValable jusqu'au : ${formatDateFr(quotation.validUntil)}\nStatut : ${quotation.status}`,
        margin,
        62,
        {
          width: contentWidth,
          align: 'right',
          lineGap: 2,
          height: 46,
          ellipsis: true,
        }
      );

    // Client Information Box (dynamic height to avoid text overflow/overlap)
    let cursorY = 132;
    const client = quotation.clientSnapshot;
    const clientHeading = `${client.companyName}${client.legalForm ? ` (${client.legalForm})` : ''}`;

    const leftClientInfo =
      [
        [client.address, client.city].filter(Boolean).join(', ') || null,
        [client.phone, client.email].filter(Boolean).join(' · ') || null,
      ]
        .filter(Boolean)
        .join('\n') || 'Coordonnées non renseignées';

    const rightClientIds = [
      client.ifNumber ? `IF : ${client.ifNumber}` : null,
      client.iceNumber ? `ICE : ${client.iceNumber}` : null,
      client.rcNumber ? `RC : ${client.rcNumber}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    doc.font(FONT_BOLD).fontSize(11);
    const clientTitleH = doc.heightOfString(clientHeading, {
      width: contentWidth - 28,
    });
    doc.font(FONT_REGULAR).fontSize(8.5);
    const leftInfoH = doc.heightOfString(leftClientInfo, {
      width: 270,
      lineGap: 2,
    });
    doc.font(FONT_MONO).fontSize(8.5);
    const rightIdsH = rightClientIds
      ? doc.heightOfString(rightClientIds, {
          width: contentWidth - 304,
          lineGap: 2,
        })
      : 0;

    const detailsTopOffset = 23 + clientTitleH + 6;
    const clientBoxHeight = Math.max(
      84,
      detailsTopOffset + Math.max(leftInfoH, rightIdsH) + 12
    );

    doc
      .roundedRect(margin, cursorY, contentWidth, clientBoxHeight, 4)
      .lineWidth(0.75)
      .fillAndStroke(COLORS.slate50, COLORS.slate200);

    doc
      .font(FONT_BOLD)
      .fontSize(8)
      .fillColor(COLORS.navy)
      .text('DESTINATAIRE / CLIENT', margin + 14, cursorY + 10);

    doc
      .font(FONT_BOLD)
      .fontSize(11)
      .fillColor(COLORS.slate900)
      .text(clientHeading, margin + 14, cursorY + 23, {
        width: contentWidth - 28,
      });

    doc
      .font(FONT_REGULAR)
      .fontSize(8.5)
      .fillColor(COLORS.slate700)
      .text(leftClientInfo, margin + 14, cursorY + detailsTopOffset, {
        width: 270,
        lineGap: 2,
      });

    if (rightClientIds) {
      doc
        .font(FONT_MONO)
        .fontSize(8.5)
        .fillColor(COLORS.slate700)
        .text(rightClientIds, margin + 290, cursorY + detailsTopOffset, {
          width: contentWidth - 304,
          align: 'right',
          lineGap: 2,
        });
    }

    cursorY += clientBoxHeight + 18;

    // Table column layout (total width = 515.28)
    const cols = {
      desc: { x: margin, w: 220 },
      qty: { x: margin + 220, w: 58 },
      pu: { x: margin + 278, w: 74 },
      remise: { x: margin + 352, w: 46 },
      tva: { x: margin + 398, w: 45 },
      total: { x: margin + 443, w: 72.28 },
    };

    const drawTableHeader = (y: number): number => {
      doc.rect(margin, y, contentWidth, 24).fill(COLORS.navy);
      doc.font(FONT_BOLD).fontSize(8).fillColor(COLORS.white);
      doc.text('Désignation', cols.desc.x + 8, y + 7, {
        width: cols.desc.w - 12,
        lineBreak: false,
      });
      doc.text('Qté', cols.qty.x, y + 7, {
        width: cols.qty.w - 4,
        align: 'right',
        lineBreak: false,
      });
      doc.text('P.U. HT', cols.pu.x, y + 7, {
        width: cols.pu.w - 4,
        align: 'right',
        lineBreak: false,
      });
      doc.text('Remise', cols.remise.x, y + 7, {
        width: cols.remise.w - 4,
        align: 'right',
        lineBreak: false,
      });
      doc.text('TVA', cols.tva.x, y + 7, {
        width: cols.tva.w - 4,
        align: 'right',
        lineBreak: false,
      });
      doc.text('Total HT', cols.total.x, y + 7, {
        width: cols.total.w - 8,
        align: 'right',
        lineBreak: false,
      });
      return y + 24;
    };

    let currentPageIdx = 0;
    const addNewPage = (): number => {
      doc.addPage();
      currentPageIdx += 1;
      return PAGE_TOP_Y;
    };

    const ensureTableSpace = (neededHeight: number) => {
      if (cursorY + neededHeight > CONTENT_BOTTOM_LIMIT) {
        cursorY = drawTableHeader(addNewPage());
      }
    };

    const items = quotation.items || [];
    const minFirstRowH =
      items.length > 0 || quotation.additionalFees > 0 ? 26 : 0;
    if (cursorY + 24 + minFirstRowH > CONTENT_BOTTOM_LIMIT) {
      cursorY = addNewPage();
    }
    cursorY = drawTableHeader(cursorY);

    items.forEach((item, index) => {
      const descText = [
        item.categoryName ? `[${item.categoryName}]` : null,
        item.description,
      ]
        .filter(Boolean)
        .join(' — ');

      doc.font(FONT_BOLD).fontSize(8.5);
      const labelHeight = doc.heightOfString(item.label, {
        width: cols.desc.w - 14,
      });
      doc.font(FONT_REGULAR).fontSize(7.5);
      const subHeight = descText
        ? doc.heightOfString(descText, { width: cols.desc.w - 14 }) + 2
        : 0;

      const maxRowHeight = CONTENT_BOTTOM_LIMIT - (PAGE_TOP_Y + 24);
      const rawRowHeight = Math.max(26, labelHeight + subHeight + 14);
      const rowHeight = Math.min(rawRowHeight, maxRowHeight);
      ensureTableSpace(rowHeight);

      if (index % 2 === 1) {
        doc.rect(margin, cursorY, contentWidth, rowHeight).fill(COLORS.slate50);
      }

      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(item.label, cols.desc.x + 8, cursorY + 6, {
          width: cols.desc.w - 14,
          height: rowHeight - 10,
          ellipsis: rawRowHeight > maxRowHeight,
        });

      if (descText && labelHeight + 14 < rowHeight) {
        doc
          .font(FONT_REGULAR)
          .fontSize(7.5)
          .fillColor(COLORS.slate500)
          .text(descText, cols.desc.x + 8, cursorY + 8 + labelHeight, {
            width: cols.desc.w - 14,
            height: Math.max(12, rowHeight - labelHeight - 10),
            ellipsis: rawRowHeight > maxRowHeight,
          });
      }

      doc.font(FONT_MONO).fontSize(8).fillColor(COLORS.slate700);
      doc.text(
        `${item.quantity} ${item.unitLabel === 'Forfait' ? '' : item.unitLabel}`.trim(),
        cols.qty.x,
        cursorY + 7,
        { width: cols.qty.w - 4, align: 'right', lineBreak: false }
      );
      doc.text(formatMadPdf(item.unitPrice), cols.pu.x, cursorY + 7, {
        width: cols.pu.w - 4,
        align: 'right',
        lineBreak: false,
      });
      doc.text(
        item.discountPercent > 0 ? `${item.discountPercent}%` : '—',
        cols.remise.x,
        cursorY + 7,
        { width: cols.remise.w - 4, align: 'right', lineBreak: false }
      );
      doc.text(
        item.isTvaExempt ? 'Exon.' : `${item.tvaRate}%`,
        cols.tva.x,
        cursorY + 7,
        { width: cols.tva.w - 4, align: 'right', lineBreak: false }
      );
      doc
        .font(FONT_BOLD)
        .fillColor(COLORS.slate900)
        .text(formatMadPdf(item.lineHt), cols.total.x, cursorY + 7, {
          width: cols.total.w - 8,
          align: 'right',
          lineBreak: false,
        });

      doc
        .moveTo(margin, cursorY + rowHeight)
        .lineTo(margin + contentWidth, cursorY + rowHeight)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();

      cursorY += rowHeight;
    });

    // Additional fees row if > 0
    if (quotation.additionalFees > 0) {
      const feeLabel =
        quotation.additionalFeesLabel || 'Frais administratifs et débours';
      doc.font(FONT_BOLD).fontSize(8.5);
      const feeLabelH = doc.heightOfString(feeLabel, {
        width: cols.desc.w - 14,
      });
      const maxFeeRowH = CONTENT_BOTTOM_LIMIT - (PAGE_TOP_Y + 24);
      const rawFeeRowH = Math.max(26, feeLabelH + 14);
      const feeRowH = Math.min(rawFeeRowH, maxFeeRowH);
      ensureTableSpace(feeRowH);

      doc.rect(margin, cursorY, contentWidth, feeRowH).fill('#FEFCE8');
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(feeLabel, cols.desc.x + 8, cursorY + 7, {
          width: cols.desc.w - 14,
          height: feeRowH - 10,
          ellipsis: rawFeeRowH > maxFeeRowH,
        });
      doc
        .font(FONT_MONO)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text('1', cols.qty.x, cursorY + 8, {
          width: cols.qty.w - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(formatMadPdf(quotation.additionalFees), cols.pu.x, cursorY + 8, {
          width: cols.pu.w - 4,
          align: 'right',
          lineBreak: false,
        })
        .text('—', cols.remise.x, cursorY + 8, {
          width: cols.remise.w - 4,
          align: 'right',
          lineBreak: false,
        })
        .text(
          quotation.additionalFeesIsTvaExempt
            ? 'Exon.'
            : `${quotation.additionalFeesTvaRate}%`,
          cols.tva.x,
          cursorY + 8,
          { width: cols.tva.w - 4, align: 'right', lineBreak: false }
        );
      doc
        .font(FONT_BOLD)
        .fillColor(COLORS.slate900)
        .text(formatMadPdf(quotation.additionalFees), cols.total.x, cursorY + 8, {
          width: cols.total.w - 8,
          align: 'right',
          lineBreak: false,
        });

      doc
        .moveTo(margin, cursorY + feeRowH)
        .lineTo(margin + contentWidth, cursorY + feeRowH)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();

      cursorY += feeRowH;
    }

    // Summary & Totals block
    const summaryWidth = 230;
    const summaryX = margin + contentWidth - summaryWidth;

    const summaryRows: Array<{ label: string; value: string; bold?: boolean }> = [
      { label: 'Total HT brut', value: formatMadPdf(quotation.subtotalHt) },
    ];
    if (quotation.discountAmount > 0) {
      summaryRows.push({
        label:
          quotation.discountPercent > 0
            ? `Remises (dont ${quotation.discountPercent}% global)`
            : 'Remises lignes',
        value: `- ${formatMadPdf(quotation.discountAmount)}`,
      });
    }
    summaryRows.push({
      label: 'Base imposable HT',
      value: formatMadPdf(quotation.taxableBase),
      bold: true,
    });
    summaryRows.push({
      label: 'Total TVA',
      value: formatMadPdf(quotation.tvaAmount),
    });

    const boxHeight = summaryRows.length * 20 + 40;
    const leftWidth = contentWidth - summaryWidth - 20;

    const leftSections: Array<{ title: string; text: string }> = [];
    const paymentTermsText = quotation.paymentTerms?.trim();
    const notesText = quotation.notes?.trim();
    const conditionsText = quotation.conditions?.trim();

    if (paymentTermsText) {
      leftSections.push({
        title: 'Modalités de règlement',
        text: paymentTermsText,
      });
    }
    if (notesText) {
      leftSections.push({
        title: 'Notes et précisions',
        text: notesText,
      });
    }
    if (conditionsText) {
      leftSections.push({
        title: 'Conditions particulières',
        text: conditionsText,
      });
    }

    doc.font(FONT_REGULAR).fontSize(8);
    let totalLeftHeight = 0;
    for (const sec of leftSections) {
      totalLeftHeight +=
        12 +
        doc.heightOfString(sec.text, { width: leftWidth, lineGap: 2 }) +
        14;
    }

    const maxPageBodyHeight = CONTENT_BOTTOM_LIMIT - PAGE_TOP_Y;
    const totalsAndNotesHeight =
      totalLeftHeight <= maxPageBodyHeight
        ? Math.max(boxHeight, totalLeftHeight)
        : boxHeight;
    const signatureHeightWithGap = 18 + 68;
    const canKeepSignatureWithTotals =
      totalLeftHeight <= maxPageBodyHeight &&
      totalsAndNotesHeight + signatureHeightWithGap <= maxPageBodyHeight - 36;
    const neededBlockHeight = canKeepSignatureWithTotals
      ? totalsAndNotesHeight + signatureHeightWithGap
      : totalsAndNotesHeight;

    cursorY += 12;
    if (cursorY + neededBlockHeight > CONTENT_BOTTOM_LIMIT) {
      cursorY = addNewPage();
    }

    const totalsStartPageIdx = currentPageIdx;
    const totalsBottomY = cursorY + boxHeight;

    doc
      .roundedRect(summaryX, cursorY, summaryWidth, boxHeight, 4)
      .lineWidth(0.75)
      .fillAndStroke(COLORS.white, COLORS.slate200);

    let sy = cursorY + 10;
    for (const srow of summaryRows) {
      doc
        .font(srow.bold ? FONT_BOLD : FONT_REGULAR)
        .fontSize(8.5)
        .fillColor(COLORS.slate700)
        .text(srow.label, summaryX + 12, sy, { width: 120, lineBreak: false });
      doc
        .font(srow.bold ? FONT_BOLD : FONT_MONO)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(srow.value, summaryX + 125, sy, {
          width: summaryWidth - 137,
          align: 'right',
          lineBreak: false,
        });
      sy += 20;
    }

    // Total TTC highlighted bar
    doc.rect(summaryX, sy + 2, summaryWidth, 28).fill(COLORS.navy);
    doc
      .font(FONT_BOLD)
      .fontSize(9.5)
      .fillColor(COLORS.gold)
      .text('TOTAL TTC', summaryX + 12, sy + 10, { width: 90, lineBreak: false });
    doc
      .font(FONT_BOLD)
      .fontSize(10.5)
      .fillColor(COLORS.white)
      .text(formatMadPdf(quotation.totalTtc), summaryX + 95, sy + 9, {
        width: summaryWidth - 107,
        align: 'right',
        lineBreak: false,
      });

    // Left column next to Totals: Payment Terms, Notes & Conditions (paginated safely)
    let notesY = cursorY;
    for (const sec of leftSections) {
      doc.font(FONT_REGULAR).fontSize(8);
      const secTextHeight = doc.heightOfString(sec.text, {
        width: leftWidth,
        lineGap: 2,
      });
      const secFullHeight = 12 + secTextHeight + 14;

      if (notesY + secFullHeight <= CONTENT_BOTTOM_LIMIT) {
        doc
          .font(FONT_BOLD)
          .fontSize(8.5)
          .fillColor(COLORS.navy)
          .text(sec.title, margin, notesY);
        notesY += 12;
        doc
          .font(FONT_REGULAR)
          .fontSize(8)
          .fillColor(COLORS.slate700)
          .text(sec.text, margin, notesY, {
            width: leftWidth,
            lineGap: 2,
          });
        notesY += secTextHeight + 10;
      } else if (secFullHeight <= maxPageBodyHeight) {
        notesY = addNewPage();
        doc
          .font(FONT_BOLD)
          .fontSize(8.5)
          .fillColor(COLORS.navy)
          .text(sec.title, margin, notesY);
        notesY += 12;
        doc
          .font(FONT_REGULAR)
          .fontSize(8)
          .fillColor(COLORS.slate700)
          .text(sec.text, margin, notesY, {
            width: leftWidth,
            lineGap: 2,
          });
        notesY += secTextHeight + 10;
      } else {
        // Multi-page section: render line-by-line across pages cleanly
        doc.font(FONT_REGULAR).fontSize(8);
        const lineStep = doc.currentLineHeight(false) + 2;
        const wrappedLines = splitTextToFitLines(doc, sec.text, leftWidth);
        if (wrappedLines.length === 0) {
          continue;
        }
        if (notesY + 12 + lineStep > CONTENT_BOTTOM_LIMIT) {
          notesY = addNewPage();
        }
        doc
          .font(FONT_BOLD)
          .fontSize(8.5)
          .fillColor(COLORS.navy)
          .text(sec.title, margin, notesY);
        notesY += 12;

        for (let li = 0; li < wrappedLines.length; li++) {
          const line = wrappedLines[li];
          if (line.length === 0) {
            const hasMoreText = wrappedLines
              .slice(li + 1)
              .some((l) => l.length > 0);
            if (hasMoreText && notesY + lineStep <= CONTENT_BOTTOM_LIMIT) {
              notesY += lineStep;
            }
            continue;
          }
          if (notesY + lineStep > CONTENT_BOTTOM_LIMIT) {
            notesY = addNewPage();
          }
          doc
            .font(FONT_REGULAR)
            .fontSize(8)
            .fillColor(COLORS.slate700)
            .text(line, margin, notesY, { width: leftWidth, lineBreak: false });
          notesY += lineStep;
        }
        notesY += 10;
      }
    }

    // Signature Area
    const afterTotalsY =
      currentPageIdx > totalsStartPageIdx
        ? notesY + 14
        : Math.max(totalsBottomY + 18, notesY + 14);

    if (afterTotalsY + 68 > CONTENT_BOTTOM_LIMIT) {
      cursorY = addNewPage();
    } else {
      cursorY = afterTotalsY;
    }

    const sigBoxW = (contentWidth - 20) / 2;
    doc
      .roundedRect(margin, cursorY, sigBoxW, 68, 4)
      .lineWidth(0.75)
      .strokeColor(COLORS.slate200)
      .stroke();
    doc
      .font(FONT_BOLD)
      .fontSize(8)
      .fillColor(COLORS.navy)
      .text(`Pour ${settings.cabinetName}`, margin + 12, cursorY + 10, {
        width: sigBoxW - 24,
        height: 14,
        ellipsis: true,
      });
    doc
      .font(FONT_REGULAR)
      .fontSize(7.5)
      .fillColor(COLORS.slate500)
      .text('Cachet et signature du cabinet', margin + 12, cursorY + 24, {
        width: sigBoxW - 24,
        height: 24,
      });

    const rightSigX = margin + sigBoxW + 20;
    doc
      .roundedRect(rightSigX, cursorY, sigBoxW, 68, 4)
      .lineWidth(0.75)
      .strokeColor(COLORS.slate200)
      .stroke();
    doc
      .font(FONT_BOLD)
      .fontSize(8)
      .fillColor(COLORS.navy)
      .text('Bon pour accord — Le Client', rightSigX + 12, cursorY + 10, {
        width: sigBoxW - 24,
        height: 14,
        ellipsis: true,
      });
    doc
      .font(FONT_REGULAR)
      .fontSize(7.5)
      .fillColor(COLORS.slate500)
      .text(
        'Date, mention « Lu et approuvé », signature et cachet',
        rightSigX + 12,
        cursorY + 24,
        {
          width: sigBoxW - 24,
          height: 24,
        }
      );

    // Page footers across all buffered pages (bottom margin temporarily 0 to prevent implicit page breaks)
    const range = doc.bufferedPageRange();
    const footerLeft = (
      settings.legalNotice ||
      `${settings.cabinetName} · ${settings.city || 'Casablanca'} · Devis ${quotation.reference}`
    )
      .replace(/\s+/g, ' ')
      .trim();

    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      const prevBottomMargin = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;

      doc
        .moveTo(margin, pageHeight - 44)
        .lineTo(margin + contentWidth, pageHeight - 44)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();

      doc
        .font(FONT_REGULAR)
        .fontSize(7.5)
        .fillColor(COLORS.slate500)
        .text(footerLeft, margin, pageHeight - 36, {
          width: contentWidth - 80,
          ellipsis: true,
          lineBreak: false,
        });

      doc
        .font(FONT_MONO)
        .fontSize(7.5)
        .fillColor(COLORS.slate500)
        .text(`Page ${i + 1} / ${range.count}`, margin + contentWidth - 75, pageHeight - 36, {
          width: 75,
          align: 'right',
          lineBreak: false,
        });

      doc.page.margins.bottom = prevBottomMargin;
    }

    doc.end();
  });
}
