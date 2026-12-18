/**
 * Отчёты (API §16.16, ТЗ §10/§10.1, этап Э8).
 * Предпросмотр — `{ columns, rows }` (JSON); экспорт — те же данные в PDF/XLSX.
 * Доступ по типам: A — все отчёты; C — students{all,residents},
 * rooms{list,occupancy}, accommodations{...} (R-D-66); finance — только A.
 * Суммы — строки с двумя знаками (Decimal, R-D-57).
 */

export type ReportScope = 'students' | 'rooms' | 'accommodations' | 'finance';

export type StudentsReportType = 'all' | 'residents' | 'archived' | 'groups';
export type RoomsReportType = 'list' | 'occupancy' | 'free' | 'buildings';
export type AccommodationsReportType =
  | 'checkins'
  | 'checkouts'
  | 'relocations'
  | 'studentHistory';
export type FinanceReportType =
  | 'charges'
  | 'payments'
  | 'debts'
  | 'studentHistory'
  | 'summary';

export type ReportType =
  | StudentsReportType
  | RoomsReportType
  | AccommodationsReportType
  | FinanceReportType;

/** Тип значения ячейки — влияет на форматирование PDF/XLSX. */
export type ReportColumnType =
  | 'string'
  | 'number'
  | 'money'
  | 'date'
  | 'percent';

export interface ReportColumn {
  key: string;
  label: string;
  type: ReportColumnType;
}

/** Значение ячейки: суммы и даты — строки (Decimal/date, R-D-57). */
export type ReportCellValue = string | number | null;
export type ReportRow = Record<string, ReportCellValue>;

export interface ReportMeta {
  total: number;
  dateFrom: string | null;
  dateTo: string | null;
  /** Момент формирования (ISO). */
  generatedAt: string;
  /** Название отчёта — заголовок PDF/XLSX. */
  title: string;
  /** Итоговые суммы по денежным колонкам (Decimal, без вычислений в JS). */
  totals: Record<string, string> | null;
}

export interface ReportPreview {
  scope: ReportScope;
  type: ReportType;
  columns: ReportColumn[];
  rows: ReportRow[];
  meta: ReportMeta;
}

/** Query общие для предпросмотра и экспорта (ТЗ §10.1 — фильтры идентичны). */
export interface ReportQuery {
  type?: string;
  dateFrom?: string;
  dateTo?: string;
  buildingId?: string;
  status?: string;
  groupId?: string;
  studentId?: string;
  sort?: string;
}

export type ReportExportFormat = 'pdf' | 'xlsx';
