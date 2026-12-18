import PDFDocument from 'pdfkit';
import type {
  ReportColumn,
  ReportPreview,
  ReportRow,
} from '../../../../shared/types/reports';
import { resolveFontPath } from './font';

/**
 * Экспорт отчёта в PDF (API §16.16, ТЗ §10.1, R-D-67):
 * кириллица через TTF Roboto, заголовок, дата формирования, период,
 * читаемая таблица с нумерацией страниц.
 */

const PAGE_MARGIN = 40;
const ROW_HEIGHT = 16;
const HEADER_HEIGHT = 20;
const FONT_SIZE = 8.5;

/** Инстанс pdfkit: типы экспортируют значение, не класс (TS2749). */
type PdfDoc = InstanceType<typeof PDFDocument>;

const alignFor = (column: ReportColumn): 'left' | 'right' =>
  column.type === 'money' || column.type === 'number' || column.type === 'percent'
    ? 'right'
    : 'left';

const weightFor = (column: ReportColumn): number => {
  switch (column.type) {
    case 'string':
      return 1.6;
    case 'money':
      return 1;
    case 'date':
      return 0.9;
    default:
      return 0.8;
  }
};

/** `YYYY-MM-DD` → `DD.MM.YYYY` (иначе — как есть). */
function fmtDate(value: string | null | undefined): string {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  return match ? `${match[3]}.${match[2]}.${match[1]}` : value;
}

function fmtGeneratedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)}.${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function cellText(value: ReportRow[string]): string {
  if (value === null || value === undefined || value === '') return '—';
  return String(value);
}

/** Ширины колонок: пропорционально типу, сумма = ширине страницы. */
function columnWidths(columns: ReportColumn[], total: number): number[] {
  const weights = columns.map(weightFor);
  const sum = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((w) => Math.max(44, (w / sum) * total));
  // пересчёт при обрезке min — компенсируем на самую широкую
  const overflow = widths.reduce((a, b) => a + b, 0) - total;
  if (overflow > 0) {
    const widest = weights.indexOf(Math.max(...weights));
    widths[widest] = Math.max(44, widths[widest] - overflow);
  }
  return widths;
}

export function renderPdf(preview: ReportPreview): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    let doc: PdfDoc;
    try {
      doc = new PDFDocument({
        size: 'A4',
        margin: PAGE_MARGIN,
        bufferPages: true,
        info: { Title: preview.meta.title, Producer: 'DormitoryManagement' },
      });
      doc.registerFont('roboto', resolveFontPath());
    } catch (error) {
      reject(error);
      return;
    }

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (error: Error) => reject(error));

    try {
      buildDocument(doc, preview);
    } catch (error) {
      reject(error);
      return;
    }
    doc.end();
  });
}

function buildDocument(doc: PdfDoc, preview: ReportPreview): void {
  const pageWidth = doc.page.width;
  const pageHeight = doc.page.height;
  const contentWidth = pageWidth - PAGE_MARGIN * 2;
  const bottomLimit = pageHeight - PAGE_MARGIN;
  const widths = columnWidths(preview.columns, contentWidth);

  // ----- шапка документа -----
  doc.font('roboto').fontSize(15).fillColor('#0f172a');
  doc.text(preview.meta.title, PAGE_MARGIN, PAGE_MARGIN, { width: contentWidth });

  doc.fontSize(9).fillColor('#475569');
  doc.text(`Дата формирования: ${fmtGeneratedAt(preview.meta.generatedAt)}`, {
    width: contentWidth,
  });
  if (preview.meta.dateFrom || preview.meta.dateTo) {
    const from = preview.meta.dateFrom ? fmtDate(preview.meta.dateFrom) : '…';
    const to = preview.meta.dateTo ? fmtDate(preview.meta.dateTo) : '…';
    doc.text(`Период: ${from} — ${to}`, { width: contentWidth });
  }
  doc.text(`Записей: ${preview.meta.total}`, { width: contentWidth });
  doc.moveDown(0.6);

  // ----- таблица -----
  let y = doc.y + 4;
  const drawHeader = (): void => {
    doc
      .rect(PAGE_MARGIN, y, contentWidth, HEADER_HEIGHT)
      .fillAndStroke('#e2e8f0', '#cbd5e1');
    doc.fillColor('#0f172a').fontSize(FONT_SIZE);
    let x = PAGE_MARGIN;
    preview.columns.forEach((column, index) => {
      doc.text(column.label, x + 3, y + 5, {
        width: widths[index] - 6,
        height: HEADER_HEIGHT - 8,
        ellipsis: true,
        align: alignFor(column),
      });
      x += widths[index];
    });
    y += HEADER_HEIGHT;
  };

  const drawRow = (row: ReportRow, index: number): void => {
    if (y + ROW_HEIGHT > bottomLimit) {
      doc.addPage();
      y = PAGE_MARGIN;
      drawHeader();
    }
    if (index % 2 === 1) {
      doc.rect(PAGE_MARGIN, y, contentWidth, ROW_HEIGHT).fill('#f8fafc');
    }
    doc.rect(PAGE_MARGIN, y, contentWidth, ROW_HEIGHT).stroke('#e2e8f0');
    doc.fillColor('#0f172a').fontSize(FONT_SIZE);
    let x = PAGE_MARGIN;
    preview.columns.forEach((column, colIndex) => {
      doc.text(cellText(row[column.key]), x + 3, y + 4, {
        width: widths[colIndex] - 6,
        height: ROW_HEIGHT - 6,
        ellipsis: true,
        align: alignFor(column),
      });
      x += widths[colIndex];
    });
    y += ROW_HEIGHT;
  };

  doc.font('roboto');
  drawHeader();

  if (preview.rows.length === 0) {
    doc.fillColor('#64748b').fontSize(9);
    doc.text('Нет данных за выбранный период.', PAGE_MARGIN, y + 8, {
      width: contentWidth,
      align: 'center',
    });
    y += 30;
  } else {
    preview.rows.forEach((row, index) => drawRow(row, index));
  }

  // ----- итоговая строка (Decimal из Backend, R-D-57) -----
  const totals = preview.meta.totals;
  if (totals && Object.keys(totals).length > 0) {
    if (y + ROW_HEIGHT > bottomLimit) {
      doc.addPage();
      y = PAGE_MARGIN;
      drawHeader();
    }
    doc.rect(PAGE_MARGIN, y, contentWidth, ROW_HEIGHT).fillAndStroke('#e2e8f0', '#cbd5e1');
    doc.fillColor('#0f172a').fontSize(FONT_SIZE);
    let x = PAGE_MARGIN;
    preview.columns.forEach((column, index) => {
      const value =
        index === 0 && Object.keys(totals).length > 0
          ? 'Итого'
          : (totals[column.key] ?? null);
      if (value !== null) {
        doc.text(String(value), x + 3, y + 4, {
          width: widths[index] - 6,
          height: ROW_HEIGHT - 6,
          ellipsis: true,
          align: alignFor(column),
        });
      }
      x += widths[index];
    });
    y += ROW_HEIGHT;
  }

  // ----- нумерация страниц (при необходимости) -----
  const range = doc.bufferedPageRange();
  if (range.count > 1) {
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      doc
        .font('roboto')
        .fontSize(8)
        .fillColor('#64748b')
        .text(`Стр. ${i + 1} из ${range.count}`, PAGE_MARGIN, pageHeight - PAGE_MARGIN + 6, {
          width: contentWidth,
          align: 'right',
          lineBreak: false,
        });
    }
  }
}
