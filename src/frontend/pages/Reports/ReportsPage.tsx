import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { BuildingView } from '@shared/types/structures';
import type { StudentListItem } from '@shared/types/students';
import type {
  ReportExportFormat,
  ReportPreview,
  ReportQuery,
  ReportScope,
  ReportType,
} from '@shared/types/reports';
import { useAuth } from '@/auth/AuthContext';
import { ApiError } from '@/services/auth';
import { fetchBuildings } from '@/services/structures';
import { fetchStudents } from '@/services/students';
import { exportReport, fetchReportPreview } from '@/services/reports';
import { formatDateRu as formatDateRub, formatRub } from '../Finance/format';
import {
  COMMANDANT_TYPES,
  PERIOD_TYPES,
  SCOPE_OPTIONS,
  TYPE_OPTIONS,
  reportTitle,
  statusOptions,
  usesBuilding,
  usesStudent,
} from './config';

/**
 * Страница отчётов (ТЗ §10, этап Э8): раздел → тип → фильтры →
 * предпросмотр `{ columns, rows }` → экспорт PDF/XLSX (R-D-68).
 * Фильтры предпросмотра и экспорта идентичны (ТЗ §10.1);
 * права на типы проверяет Backend (R-D-66).
 */

const inputClass =
  'rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none';

function cellText(value: string | number | null, type: string): string {
  if (value === null || value === undefined || value === '') return '—';
  switch (type) {
    case 'money':
      return formatRub(String(value));
    case 'date':
      return formatDateRub(String(value));
    case 'percent':
      return `${String(value)} %`;
    default:
      return String(value);
  }
}

export function ReportsPage() {
  const { user } = useAuth();
  const isCommandant = user?.role === 'COMMANDANT';

  const [scope, setScope] = useState<ReportScope>('students');
  const [type, setType] = useState<ReportType>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [buildingId, setBuildingId] = useState('');
  const [status, setStatus] = useState('');
  const [studentId, setStudentId] = useState('');
  const [studentSearch, setStudentSearch] = useState('');
  const [groupId, setGroupId] = useState('');
  const [exporting, setExporting] = useState<ReportExportFormat | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const scopeTypes = TYPE_OPTIONS[scope].filter(
    (option) => !isCommandant || COMMANDANT_TYPES[scope].includes(option.value),
  );

  const query: ReportQuery = useMemo(() => {
    const q: ReportQuery = { type };
    if (dateFrom) q.dateFrom = dateFrom;
    if (dateTo) q.dateTo = dateTo;
    if (buildingId && usesBuilding(scope, type)) q.buildingId = buildingId;
    if (status && statusOptions(scope, type).length > 0) q.status = status;
    if (studentId && usesStudent(scope, type)) q.studentId = studentId;
    if (groupId && scope === 'students') q.groupId = groupId;
    return q;
  }, [scope, type, dateFrom, dateTo, buildingId, status, studentId, groupId]);

  const needsStudent = usesStudent(scope, type);
  const periodAllowed = PERIOD_TYPES.has(`${scope}:${type}`);

  const preview = useQuery({
    queryKey: ['reports', 'preview', scope, query],
    queryFn: () => fetchReportPreview(scope, query),
    enabled: !needsStudent || !!studentId,
  });

  const buildings = useQuery({
    queryKey: ['reports', 'buildings'],
    queryFn: () => fetchBuildings({ limit: 100, sort: 'name:asc' }),
    enabled: usesBuilding(scope, type),
  });

  const students = useQuery({
    queryKey: ['reports', 'students', studentSearch],
    queryFn: () =>
      fetchStudents({ limit: 100, sort: 'lastName:asc', search: studentSearch }),
    enabled: needsStudent,
    placeholderData: keepPreviousData,
  });

  /** Опции фильтра «Группа»: distinct studentGroup (GET /students, отдельного справочника нет). */
  const groupOptions = useQuery({
    queryKey: ['reports', 'group-options'],
    queryFn: () => fetchStudents({ limit: 100, sort: 'studentGroup:asc' }),
    enabled: scope === 'students',
    staleTime: 5 * 60 * 1000,
  });
  const groups = useMemo(() => {
    const distinct = new Set<string>();
    for (const row of groupOptions.data?.data ?? []) {
      if (row.studentGroup) distinct.add(row.studentGroup);
    }
    return [...distinct].sort();
  }, [groupOptions.data]);

  function resetFilters(nextScope: ReportScope, nextType: ReportType): void {
    setScope(nextScope);
    setType(nextType);
    setDateFrom('');
    setDateTo('');
    setBuildingId('');
    setStatus('');
    setStudentId('');
    setStudentSearch('');
    setGroupId('');
    setMessage(null);
  }

  async function handleExport(format: ReportExportFormat): Promise<void> {
    setExporting(format);
    setMessage(null);
    try {
      const filePath = await exportReport(scope, format, query);
      setMessage(filePath ? `Файл сохранён: ${filePath}` : 'Сохранение отменено.');
    } catch (error) {
      setMessage(
        error instanceof ApiError
          ? error.message
          : 'Не удалось экспортировать отчёт.',
      );
    } finally {
      setExporting(null);
    }
  }

  const data: ReportPreview | undefined = preview.data;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Отчёты</h1>
        <p className="mt-1 text-sm text-slate-500">
          Выберите раздел, тип отчёта и фильтры — предпросмотр и экспорт используют
          одинаковые данные (ТЗ §10.1).
        </p>
      </div>

      {/* --- выбор раздела и типа --- */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-4">
          <div>
            <label className="block text-xs font-medium text-slate-600" htmlFor="rep-scope">
              Раздел
            </label>
            <select
              id="rep-scope"
              value={scope}
              onChange={(e) => {
                const nextScope = e.target.value as ReportScope;
                const nextType = TYPE_OPTIONS[nextScope].find(
                  (option) => !isCommandant || COMMANDANT_TYPES[nextScope].includes(option.value),
                )?.value;
                resetFilters(nextScope, nextType ?? TYPE_OPTIONS[nextScope][0].value);
              }}
              className={`${inputClass} mt-1 w-48`}
            >
              {SCOPE_OPTIONS.filter(
                (option) => !isCommandant || COMMANDANT_TYPES[option.value].length > 0,
              ).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600" htmlFor="rep-type">
              Тип отчёта
            </label>
            <select
              id="rep-type"
              value={type}
              onChange={(e) => {
                setType(e.target.value as ReportType);
                setDateFrom('');
                setDateTo('');
                setStatus('');
                setMessage(null);
              }}
              className={`${inputClass} mt-1 w-56`}
            >
              {scopeTypes.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>

          {periodAllowed && (
            <>
              <div>
                <label className="block text-xs font-medium text-slate-600" htmlFor="rep-from">
                  Период с
                </label>
                <input
                  id="rep-from"
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className={`${inputClass} mt-1 w-40`}
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600" htmlFor="rep-to">
                  по
                </label>
                <input
                  id="rep-to"
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className={`${inputClass} mt-1 w-40`}
                />
              </div>
            </>
          )}

          {usesBuilding(scope, type) && (
            <div>
              <label className="block text-xs font-medium text-slate-600" htmlFor="rep-building">
                Корпус
              </label>
              <select
                id="rep-building"
                value={buildingId}
                onChange={(e) => setBuildingId(e.target.value)}
                className={`${inputClass} mt-1 w-52`}
              >
                <option value="">Все корпуса</option>
                {(buildings.data?.data ?? []).map((building: BuildingView) => (
                  <option key={building.id} value={building.id}>
                    {building.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {statusOptions(scope, type).length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-600" htmlFor="rep-status">
                Статус
              </label>
              <select
                id="rep-status"
                value={status}
                onChange={(e) => setStatus(e.target.value)}
                className={`${inputClass} mt-1 w-48`}
              >
                <option value="">Все статусы</option>
                {statusOptions(scope, type).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {scope === 'students' && groups.length > 0 && (
            <div>
              <label className="block text-xs font-medium text-slate-600" htmlFor="rep-group">
                Группа
              </label>
              <select
                id="rep-group"
                value={groupId}
                onChange={(e) => setGroupId(e.target.value)}
                className={`${inputClass} mt-1 w-48`}
              >
                <option value="">Все группы</option>
                {groups.map((group) => (
                  <option key={group} value={group}>
                    {group}
                  </option>
                ))}
              </select>
            </div>
          )}

          {needsStudent && (
            <div>
              <label className="block text-xs font-medium text-slate-600" htmlFor="rep-student-search">
                Поиск студента
              </label>
              <input
                id="rep-student-search"
                value={studentSearch}
                onChange={(e) => setStudentSearch(e.target.value)}
                placeholder="Фамилия…"
                className={`${inputClass} mt-1 w-44`}
              />
            </div>
          )}

          {needsStudent && (
            <div>
              <label className="block text-xs font-medium text-slate-600" htmlFor="rep-student">
                Студент {type === 'studentHistory' ? '(обязателен)' : ''}
              </label>
              <select
                id="rep-student"
                value={studentId}
                onChange={(e) => setStudentId(e.target.value)}
                className={`${inputClass} mt-1 w-64`}
              >
                <option value="">— выберите студента —</option>
                {(students.data?.data ?? []).map((student: StudentListItem) => (
                  <option key={student.id} value={student.id}>
                    {student.lastName} {student.firstName}
                  </option>
                ))}
              </select>
              {(students.data?.data ?? []).length === 0 && studentSearch && (
                <span className="mt-1 block text-xs text-slate-500">
                  По запросу «{studentSearch}» ничего не найдено.
                </span>
              )}
            </div>
          )}
        </div>

        {needsStudent && !studentId && (
          <p className="mt-2 text-xs text-amber-700">
            Для этого отчёта выберите студента — предпросмотр начнётся автоматически.
          </p>
        )}
      </div>

      {/* --- предпросмотр --- */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-sm font-semibold text-slate-900">
              {reportTitle(scope, type)}
            </div>
            {data && (
              <div className="mt-0.5 text-xs text-slate-500">
                Записей: {data.meta.total}
                {data.meta.dateFrom || data.meta.dateTo
                  ? ` · Период: ${data.meta.dateFrom ? formatDateRub(data.meta.dateFrom) : '…'} — ${
                      data.meta.dateTo ? formatDateRub(data.meta.dateTo) : '…'
                    }`
                  : ''}
                {' · '}
                сформировано: {new Date(data.meta.generatedAt).toLocaleString('ru-RU')}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!data || exporting !== null}
              onClick={() => handleExport('pdf')}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {exporting === 'pdf' ? 'Экспорт…' : 'Скачать PDF'}
            </button>
            <button
              type="button"
              disabled={!data || exporting !== null}
              onClick={() => handleExport('xlsx')}
              className="rounded-md border border-slate-300 px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {exporting === 'xlsx' ? 'Экспорт…' : 'Скачать XLSX'}
            </button>
          </div>
        </div>

        {message && <p className="mt-2 text-xs text-slate-600">{message}</p>}

        {preview.isLoading ? (
          <p className="mt-3 text-sm text-slate-500">Загрузка отчёта…</p>
        ) : preview.error ? (
          <p className="mt-3 text-sm text-red-600">
            {preview.error instanceof ApiError
              ? preview.error.message
              : 'Не удалось сформировать отчёт.'}
          </p>
        ) : data ? (
          <div className="mt-3 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-sm">
              <thead>
                <tr className="bg-slate-50">
                  {data.columns.map((column) => (
                    <th
                      key={column.key}
                      className={`px-3 py-2 text-xs font-medium uppercase tracking-wide text-slate-500 ${
                        column.type === 'money' || column.type === 'number' || column.type === 'percent'
                          ? 'text-right'
                          : 'text-left'
                      }`}
                    >
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.rows.map((row, index) => (
                  <tr key={index} className="hover:bg-slate-50">
                    {data.columns.map((column) => (
                      <td
                        key={column.key}
                        className={`px-3 py-1.5 ${
                          column.type === 'money' ||
                          column.type === 'number' ||
                          column.type === 'percent'
                            ? 'text-right tabular-nums'
                            : 'text-left'
                        }`}
                      >
                        {cellText(row[column.key], column.type)}
                      </td>
                    ))}
                  </tr>
                ))}
                {data.rows.length === 0 && (
                  <tr>
                    <td
                      colSpan={data.columns.length}
                      className="px-3 py-4 text-center text-sm text-slate-500"
                    >
                      Нет данных за выбранный период.
                    </td>
                  </tr>
                )}
                {data.meta.totals && (
                  <tr className="bg-slate-100 font-semibold">
                    {data.columns.map((column, index) => (
                      <td
                        key={column.key}
                        className={`px-3 py-1.5 ${
                          column.type === 'money' ||
                          column.type === 'number' ||
                          column.type === 'percent'
                            ? 'text-right tabular-nums'
                            : 'text-left'
                        }`}
                      >
                        {index === 0
                          ? 'Итого'
                          : cellText(data.meta.totals?.[column.key] ?? null, column.type)}
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </div>
  );
}
