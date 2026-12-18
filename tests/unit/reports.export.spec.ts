import ExcelJS from 'exceljs';
import { renderPdf } from '../../src/backend/modules/reports/export/pdf-export';
import { renderXlsx } from '../../src/backend/modules/reports/export/xlsx-export';
import type { ReportPreview } from '../../src/shared/types/reports';

/**
 * Экспорт отчётов (Э8, R-D-67/ТЗ §10.1):
 * — PDF начинается с %PDF, шрифт Roboto внедрён (кириллица читается),
 *   страницы нумеруются, таблица переносится на несколько страниц;
 * — XLSX читается обратно: заголовки, типы данных, автофильтр,
 *   форматы дат/денег, итоговая строка.
 */

function makePreview(overrides: Partial<ReportPreview> = {}): ReportPreview {
  return {
    scope: 'students',
    type: 'all',
    columns: [
      { key: 'fullName', label: 'ФИО', type: 'string' },
      { key: 'amount', label: 'Сумма', type: 'money' },
      { key: 'checkInDate', label: 'Дата заселения', type: 'date' },
      { key: 'rate', label: 'Заполнено, %', type: 'percent' },
      { key: 'count', label: 'Количество', type: 'number' },
    ],
    rows: [
      {
        fullName: 'Иванов Иван Иванович',
        amount: '1234.56',
        checkInDate: '2026-09-01',
        rate: '66.67',
        count: 2,
      },
      {
        fullName: 'Петров Пётр (ёж №5, «кавычки»)',
        amount: '0.00',
        checkInDate: '2026-10-15',
        rate: '0',
        count: 0,
      },
      { fullName: null, amount: null, checkInDate: null, rate: null, count: null },
    ],
    meta: {
      total: 3,
      dateFrom: '2026-09-01',
      dateTo: '2026-10-31',
      generatedAt: '2026-12-18T10:00:00.000Z',
      title: 'Студенты: Общий список',
      totals: { amount: '1234.56', count: '2' },
    },
    ...overrides,
  };
}

describe('PDF-экспорт (R-D-67)', () => {
  it('даёт валидный PDF с внедрённым шрифтом Roboto (кириллица)', async () => {
    const buffer = await renderPdf(makePreview());

    expect(buffer.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    expect(buffer.toString('latin1').includes('%%EOF')).toBe(true);
    // Шрифт внедрён в файл (без него кириллица не отобразилась бы)
    expect(buffer.toString('latin1').includes('FontFile2')).toBe(true);
    expect(buffer.toString('latin1').includes('Roboto')).toBe(true);
    expect(buffer.length).toBeGreaterThan(5000);
  });

  it('спецсимволы и числа не ломают генерацию; пустой отчёт — тоже PDF', async () => {
    const withSpecial = await renderPdf(
      makePreview({
        rows: [{ fullName: 'Ёж №5 <тег> & "кавычки" — 100%', amount: '-12.30' }],
        meta: { ...makePreview().meta, total: 1, totals: null },
      }),
    );
    expect(withSpecial.subarray(0, 5).toString('ascii')).toBe('%PDF-');

    const empty = await renderPdf(
      makePreview({
        rows: [],
        meta: { ...makePreview().meta, total: 0, totals: null },
      }),
    );
    expect(empty.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });

  it('много строк → несколько страниц', async () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({
      fullName: `Студент ${i + 1}`,
      amount: `${i + 1}.00`,
      checkInDate: '2026-09-01',
      rate: '50',
      count: i,
    }));
    const buffer = await renderPdf(makePreview({ rows, meta: { ...makePreview().meta, total: rows.length, totals: null } }));
    const pages = (buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
    expect(pages).toBeGreaterThanOrEqual(2);
  });
});

describe('XLSX-экспорт (ТЗ §10.1)', () => {
  it('читается обратно: заголовки, типы, автофильтр, форматы, итог', async () => {
    const preview = makePreview();
    const buffer = await renderXlsx(preview);

    expect(buffer.subarray(0, 2).toString('ascii')).toBe('PK');

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];

    // ':' запрещён в именах листов Excel → пробел
    expect(sheet.name).toBe('Студенты Общий список');
    const header = sheet.getRow(1);
    expect(header.getCell(1).value).toBe('ФИО');
    expect(header.getCell(2).value).toBe('Сумма');
    expect(sheet.autoFilter).toBeDefined();

    // Денежная ячейка — число с форматом, а не строка
    const moneyCell = sheet.getRow(2).getCell(2);
    expect(moneyCell.value).toBe(1234.56);
    expect(moneyCell.numFmt).toBe('#,##0.00');

    // Дата — локальная Date + формат даты
    const dateCell = sheet.getRow(2).getCell(3);
    expect(dateCell.value).toBeInstanceOf(Date);
    expect((dateCell.value as Date).getFullYear()).toBe(2026);
    expect(dateCell.numFmt).toBe('dd.mm.yyyy');

    // Процент и число
    expect(sheet.getRow(2).getCell(4).numFmt).toBe('0.00"%"');
    expect(sheet.getRow(2).getCell(5).numFmt).toBe('0');

    // Пустые значения → пустые ячейки
    expect(sheet.getRow(4).getCell(1).value).toBeNull();

    // Итоговая строка (суммы считает Backend, R-D-57)
    const totalRow = sheet.getRow(preview.rows.length + 2);
    expect(totalRow.getCell(1).value).toBe('Итого');
    expect(totalRow.getCell(2).value).toBe(1234.56);
  });

  it('отчёт без данных и без итогов читается без ошибок', async () => {
    const buffer = await renderXlsx(
      makePreview({ rows: [], meta: { ...makePreview().meta, total: 0, totals: null } }),
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    expect(sheet.getRow(1).getCell(1).value).toBe('ФИО');
    expect(sheet.rowCount).toBe(1);
  });
});
