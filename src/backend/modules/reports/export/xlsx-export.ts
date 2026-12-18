import ExcelJS from 'exceljs';
import type {
  ReportColumn,
  ReportPreview,
  ReportRow,
} from '../../../../shared/types/reports';

/**
 * Экспорт отчёта в XLSX (API §16.16, ТЗ §10.1): заголовки столбцов,
 * корректные типы данных, автофильтры, форматирование дат и денежных
 * значений (Decimal из Backend, R-D-57), итоговые строки.
 */

const MONEY_FMT = '#,##0.00';
const DATE_FMT = 'dd.mm.yyyy';
const PERCENT_FMT = '0.00"%"';
const NUMBER_FMT = '0';

/** `YYYY-MM-DD` → локальная Date (для ячейки даты Excel). */
function toDate(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function widthFor(column: ReportColumn): number {
  switch (column.type) {
    case 'money':
      return 14;
    case 'number':
    case 'percent':
      return 12;
    case 'date':
      return 13;
    default:
      return Math.min(40, Math.max(14, column.label.length + 6));
  }
}

function excelValue(
  column: ReportColumn,
  value: ReportRow[string],
): string | number | Date | null {
  if (value === null || value === undefined || value === '') return null;
  switch (column.type) {
    case 'money':
    case 'number':
    case 'percent': {
      const num = Number(String(value).replace(/\s/g, ''));
      return Number.isFinite(num) ? num : String(value);
    }
    case 'date':
      return typeof value === 'string' ? toDate(value) ?? String(value) : String(value);
    default:
      return String(value);
  }
}

export async function renderXlsx(preview: ReportPreview): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  // Название листа — без запрещённых символов Excel, ≤ 31 символа
  const sheetName = preview.meta.title
    .replace(/[\\/?*[\]:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 31);
  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = preview.columns.map((column) => ({
    key: column.key,
    header: column.label,
    width: widthFor(column),
  }));

  // Стиль заголовков
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFE2E8F0' },
  };
  headerRow.alignment = { vertical: 'middle', wrapText: true };

  for (const row of preview.rows) {
    const excelRow = sheet.addRow({});
    for (const column of preview.columns) {
      const cell = excelRow.getCell(column.key);
      cell.value = excelValue(column, row[column.key]);
      if (column.type === 'money') cell.numFmt = MONEY_FMT;
      else if (column.type === 'date') cell.numFmt = DATE_FMT;
      else if (column.type === 'percent') cell.numFmt = PERCENT_FMT;
      else if (column.type === 'number') cell.numFmt = NUMBER_FMT;
    }
  }

  // Автофильтр по заголовкам (ТЗ §10.1)
  if (preview.columns.length > 0) {
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: preview.columns.length },
    };
  }

  // Итоговая строка: суммы считает Backend (Decimal), здесь — только вывод
  const totals = preview.meta.totals;
  if (totals && Object.keys(totals).length > 0) {
    const totalRow = sheet.addRow({});
    totalRow.getCell(1).value = 'Итого';
    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE2E8F0' },
    };
    for (const column of preview.columns) {
      const raw = totals[column.key];
      if (raw === undefined) continue;
      const cell = totalRow.getCell(column.key);
      const num = Number(raw);
      cell.value = Number.isFinite(num) ? num : raw;
      if (column.type === 'money') cell.numFmt = MONEY_FMT;
      else if (column.type === 'number' || column.type === 'percent')
        cell.numFmt = column.type === 'percent' ? PERCENT_FMT : NUMBER_FMT;
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer as ArrayBuffer);
}
