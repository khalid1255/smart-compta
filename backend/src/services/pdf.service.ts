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
        // Fallback monogram if corrupt image buffer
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
    doc
      .font(FONT_BOLD)
      .fontSize(15)
      .fillColor(COLORS.white)
      .text(settings.cabinetName || 'SMART COMPTA', cabinetTextX, 24, {
        width: 245,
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

    doc
      .font(FONT_REGULAR)
      .fontSize(8)
      .fillColor('#CBD5E1')
      .text(cabinetMetaLines.join('\n'), cabinetTextX, 46, {
        width: 255,
        lineGap: 2,
      });

    // Right header: DEVIS + Reference + Dates
    doc
      .font(FONT_BOLD)
      .fontSize(18)
      .fillColor(COLORS.gold)
      .text('DEVIS', margin, 22, { width: contentWidth, align: 'right' });

    doc
      .font(FONT_MONO)
      .fontSize(11)
      .fillColor(COLORS.white)
      .text(quotation.reference, margin, 44, {
        width: contentWidth,
        align: 'right',
      });

    doc
      .font(FONT_REGULAR)
      .fontSize(8.5)
      .fillColor('#E2E8F0')
      .text(
        `Date d'émission : ${formatDateFr(quotation.issueDate)}\nValable jusqu'au : ${formatDateFr(quotation.validUntil)}\nStatut : ${quotation.status}`,
        margin,
        62,
        { width: contentWidth, align: 'right', lineGap: 2 }
      );

    // Client Information Box
    let cursorY = 132;
    const client = quotation.clientSnapshot;

    doc
      .roundedRect(margin, cursorY, contentWidth, 84, 4)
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
      .text(
        `${client.companyName}${client.legalForm ? ` (${client.legalForm})` : ''}`,
        margin + 14,
        cursorY + 23,
        { width: contentWidth - 28 }
      );

    const leftClientInfo = [
      [client.address, client.city].filter(Boolean).join(', ') || null,
      [client.phone, client.email].filter(Boolean).join(' · ') || null,
    ]
      .filter(Boolean)
      .join('\n');

    const rightClientIds = [
      client.ifNumber ? `IF : ${client.ifNumber}` : null,
      client.iceNumber ? `ICE : ${client.iceNumber}` : null,
      client.rcNumber ? `RC : ${client.rcNumber}` : null,
    ]
      .filter(Boolean)
      .join('\n');

    doc
      .font(FONT_REGULAR)
      .fontSize(8.5)
      .fillColor(COLORS.slate700)
      .text(leftClientInfo || 'Coordonnées non renseignées', margin + 14, cursorY + 42, {
        width: 270,
        lineGap: 2,
      });

    doc
      .font(FONT_MONO)
      .fontSize(8.5)
      .fillColor(COLORS.slate700)
      .text(rightClientIds, margin + 290, cursorY + 42, {
        width: contentWidth - 304,
        align: 'right',
        lineGap: 2,
      });

    cursorY += 102;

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
      doc.text('Désignation', cols.desc.x + 8, y + 7, { width: cols.desc.w - 12 });
      doc.text('Qté', cols.qty.x, y + 7, { width: cols.qty.w - 4, align: 'right' });
      doc.text('P.U. HT', cols.pu.x, y + 7, { width: cols.pu.w - 4, align: 'right' });
      doc.text('Remise', cols.remise.x, y + 7, {
        width: cols.remise.w - 4,
        align: 'right',
      });
      doc.text('TVA', cols.tva.x, y + 7, { width: cols.tva.w - 4, align: 'right' });
      doc.text('Total HT', cols.total.x, y + 7, {
        width: cols.total.w - 8,
        align: 'right',
      });
      return y + 24;
    };

    const ensureSpace = (neededHeight: number) => {
      if (cursorY + neededHeight > pageHeight - 70) {
        doc.addPage();
        cursorY = 44;
        cursorY = drawTableHeader(cursorY);
      }
    };

    cursorY = drawTableHeader(cursorY);

    const items = quotation.items || [];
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

      const rowHeight = Math.max(26, labelHeight + subHeight + 12);
      ensureSpace(rowHeight);

      if (index % 2 === 1) {
        doc.rect(margin, cursorY, contentWidth, rowHeight).fill(COLORS.slate50);
      }

      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(item.label, cols.desc.x + 8, cursorY + 6, {
          width: cols.desc.w - 14,
        });

      if (descText) {
        doc
          .font(FONT_REGULAR)
          .fontSize(7.5)
          .fillColor(COLORS.slate500)
          .text(descText, cols.desc.x + 8, cursorY + 8 + labelHeight, {
            width: cols.desc.w - 14,
          });
      }

      doc.font(FONT_MONO).fontSize(8).fillColor(COLORS.slate700);
      doc.text(
        `${item.quantity} ${item.unitLabel === 'Forfait' ? '' : item.unitLabel}`.trim(),
        cols.qty.x,
        cursorY + 7,
        { width: cols.qty.w - 4, align: 'right' }
      );
      doc.text(formatMadPdf(item.unitPrice), cols.pu.x, cursorY + 7, {
        width: cols.pu.w - 4,
        align: 'right',
      });
      doc.text(
        item.discountPercent > 0 ? `${item.discountPercent}%` : '—',
        cols.remise.x,
        cursorY + 7,
        { width: cols.remise.w - 4, align: 'right' }
      );
      doc.text(
        item.isTvaExempt ? 'Exon.' : `${item.tvaRate}%`,
        cols.tva.x,
        cursorY + 7,
        { width: cols.tva.w - 4, align: 'right' }
      );
      doc
        .font(FONT_BOLD)
        .fillColor(COLORS.slate900)
        .text(formatMadPdf(item.lineHt), cols.total.x, cursorY + 7, {
          width: cols.total.w - 8,
          align: 'right',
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
      ensureSpace(26);
      const feeLabel =
        quotation.additionalFeesLabel || 'Frais administratifs et débours';
      doc.rect(margin, cursorY, contentWidth, 26).fill('#FEFCE8');
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(feeLabel, cols.desc.x + 8, cursorY + 8, {
          width: cols.desc.w - 14,
        });
      doc
        .font(FONT_MONO)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text('1', cols.qty.x, cursorY + 8, {
          width: cols.qty.w - 4,
          align: 'right',
        })
        .text(formatMadPdf(quotation.additionalFees), cols.pu.x, cursorY + 8, {
          width: cols.pu.w - 4,
          align: 'right',
        })
        .text('—', cols.remise.x, cursorY + 8, {
          width: cols.remise.w - 4,
          align: 'right',
        })
        .text(
          quotation.additionalFeesIsTvaExempt
            ? 'Exon.'
            : `${quotation.additionalFeesTvaRate}%`,
          cols.tva.x,
          cursorY + 8,
          { width: cols.tva.w - 4, align: 'right' }
        );
      doc
        .font(FONT_BOLD)
        .fillColor(COLORS.slate900)
        .text(formatMadPdf(quotation.additionalFees), cols.total.x, cursorY + 8, {
          width: cols.total.w - 8,
          align: 'right',
        });
      cursorY += 26;
    }

    // Summary & Totals block
    cursorY += 16;
    if (cursorY + 210 > pageHeight - 60) {
      doc.addPage();
      cursorY = 48;
    }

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
        .text(srow.label, summaryX + 12, sy, { width: 120 });
      doc
        .font(srow.bold ? FONT_BOLD : FONT_MONO)
        .fontSize(8.5)
        .fillColor(COLORS.slate900)
        .text(srow.value, summaryX + 125, sy, {
          width: summaryWidth - 137,
          align: 'right',
        });
      sy += 20;
    }

    // Total TTC highlighted bar
    doc.rect(summaryX, sy + 2, summaryWidth, 28).fill(COLORS.navy);
    doc
      .font(FONT_BOLD)
      .fontSize(9.5)
      .fillColor(COLORS.gold)
      .text('TOTAL TTC', summaryX + 12, sy + 10, { width: 90 });
    doc
      .font(FONT_BOLD)
      .fontSize(10.5)
      .fillColor(COLORS.white)
      .text(formatMadPdf(quotation.totalTtc), summaryX + 95, sy + 9, {
        width: summaryWidth - 107,
        align: 'right',
      });

    // Left column next to Totals: Payment Terms & Notes
    const leftWidth = contentWidth - summaryWidth - 20;
    let notesY = cursorY;

    if (quotation.paymentTerms) {
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.navy)
        .text('Modalités de règlement', margin, notesY);
      notesY += 12;
      doc
        .font(FONT_REGULAR)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text(quotation.paymentTerms, margin, notesY, {
          width: leftWidth,
          lineGap: 2,
        });
      notesY +=
        doc.heightOfString(quotation.paymentTerms, {
          width: leftWidth,
          lineGap: 2,
        }) + 10;
    }

    if (quotation.notes) {
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.navy)
        .text('Notes et précisions', margin, notesY);
      notesY += 12;
      doc
        .font(FONT_REGULAR)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text(quotation.notes, margin, notesY, {
          width: leftWidth,
          lineGap: 2,
        });
      notesY +=
        doc.heightOfString(quotation.notes, {
          width: leftWidth,
          lineGap: 2,
        }) + 10;
    }

    if (quotation.conditions) {
      doc
        .font(FONT_BOLD)
        .fontSize(8.5)
        .fillColor(COLORS.navy)
        .text('Conditions particulières', margin, notesY);
      notesY += 12;
      doc
        .font(FONT_REGULAR)
        .fontSize(8)
        .fillColor(COLORS.slate700)
        .text(quotation.conditions, margin, notesY, {
          width: leftWidth,
          lineGap: 2,
        });
      notesY +=
        doc.heightOfString(quotation.conditions, {
          width: leftWidth,
          lineGap: 2,
        }) + 10;
    }

    // Signature Area
    const sigY = Math.max(cursorY + boxHeight + 24, notesY + 14);
    if (sigY + 80 > pageHeight - 55) {
      doc.addPage();
      cursorY = 48;
    } else {
      cursorY = sigY;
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
      .text(`Pour ${settings.cabinetName}`, margin + 12, cursorY + 10);
    doc
      .font(FONT_REGULAR)
      .fontSize(7.5)
      .fillColor(COLORS.slate500)
      .text('Cachet et signature du cabinet', margin + 12, cursorY + 24);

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
      .text('Bon pour accord — Le Client', rightSigX + 12, cursorY + 10);
    doc
      .font(FONT_REGULAR)
      .fontSize(7.5)
      .fillColor(COLORS.slate500)
      .text(
        'Date, mention « Lu et approuvé », signature et cachet',
        rightSigX + 12,
        cursorY + 24
      );

    // Page footers across all buffered pages
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(i);
      doc
        .moveTo(margin, pageHeight - 44)
        .lineTo(margin + contentWidth, pageHeight - 44)
        .lineWidth(0.5)
        .strokeColor(COLORS.slate200)
        .stroke();

      const footerLeft =
        settings.legalNotice ||
        `${settings.cabinetName} · ${settings.city || 'Casablanca'} · Devis ${quotation.reference}`;
      doc
        .font(FONT_REGULAR)
        .fontSize(7.5)
        .fillColor(COLORS.slate500)
        .text(footerLeft, margin, pageHeight - 36, {
          width: contentWidth - 80,
          ellipsis: true,
        });

      doc
        .font(FONT_MONO)
        .fontSize(7.5)
        .fillColor(COLORS.slate500)
        .text(`Page ${i + 1} / ${range.count}`, margin + contentWidth - 75, pageHeight - 36, {
          width: 75,
          align: 'right',
        });
    }

    doc.end();
  });
}
