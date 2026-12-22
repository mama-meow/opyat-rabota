import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Archive,
  ArchiveRestore,
  ArrowLeft,
  Download,
  Eye,
  FileText,
  Pencil,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/services/auth';
import { fetchTariffs } from '@/services/finance';
import {
  DOCUMENT_ACCEPT,
  archiveStudent,
  deleteStudentDocument,
  fetchFinancialHistory,
  fetchStudentAccommodations,
  fetchStudentCard,
  fetchStudentDocuments,
  readDocumentFile,
  restoreStudent,
  uploadStudentDocument,
} from '@/services/students';
import type { StudentDocumentItem } from '@shared/types/students';
import { ConfirmDialog } from './ConfirmDialog';
import { StudentFormDialog } from './StudentFormDialog';
import { formatBytes, formatDate, formatDateTime, fullName } from './format';

type TabKey = 'data' | 'accommodations' | 'finance' | 'documents';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'data', label: 'Данные' },
  { key: 'accommodations', label: 'Проживание' },
  { key: 'finance', label: 'Финансы' },
  { key: 'documents', label: 'Документы' },
];

function EmptyState({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
      <p className="text-sm font-medium text-slate-600">{title}</p>
      {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
    </div>
  );
}

function SummaryCard({ title, value, accent }: { title: string; value: string; accent?: boolean }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</div>
      <div
        className={`mt-2 text-2xl font-semibold ${accent ? 'text-red-700' : 'text-slate-900'}`}
      >
        {value}
      </div>
    </div>
  );
}

/** Карточка студента (ТЗ §6.1): данные, проживание, финансы, документы. */
export function StudentCardPage() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'ADMIN';

  const [tab, setTab] = useState<TabKey>('data');
  const [editOpen, setEditOpen] = useState(false);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [deleteDoc, setDeleteDoc] = useState<StudentDocumentItem | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ dataUrl: string; name: string } | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);

  const cardQuery = useQuery({
    queryKey: ['student', id],
    queryFn: () => fetchStudentCard(id),
    enabled: Boolean(id),
  });

  const accommodationsQuery = useQuery({
    queryKey: ['student', id, 'accommodations'],
    queryFn: () => fetchStudentAccommodations(id),
    enabled: Boolean(id) && tab === 'accommodations',
  });

  const historyQuery = useQuery({
    queryKey: ['student', id, 'financial-history'],
    queryFn: () => fetchFinancialHistory(id),
    enabled: Boolean(id) && tab === 'finance',
  });

  /** Индивидуальный тариф студента (ТЗ §9.2): Tariff.studentId. */
  const tariffQuery = useQuery({
    queryKey: ['tariffs', 'student', id],
    queryFn: () => fetchTariffs({ studentId: id, status: 'ACTIVE', limit: 10 }),
    enabled: Boolean(id) && tab === 'finance',
  });

  const documentsQuery = useQuery({
    queryKey: ['student', id, 'documents'],
    queryFn: () => fetchStudentDocuments(id),
    enabled: Boolean(id) && tab === 'documents',
  });

  const invalidate = async () => {
    await queryClient.invalidateQueries({ queryKey: ['student', id] });
    await queryClient.invalidateQueries({ queryKey: ['students'] });
  };

  const handleActionError = (e: unknown) => {
    setActionError(
      e instanceof ApiError ? e.message : 'Не удалось выполнить операцию. Повторите попытку.',
    );
  };

  const archiveMutation = useMutation({
    mutationFn: () => archiveStudent(id),
    onSuccess: async () => {
      setArchiveOpen(false);
      setActionError(null);
      await invalidate();
    },
    onError: (e) => {
      setArchiveOpen(false);
      handleActionError(e);
    },
  });

  const restoreMutation = useMutation({
    mutationFn: () => restoreStudent(id),
    onSuccess: async () => {
      setRestoreOpen(false);
      setActionError(null);
      await invalidate();
    },
    onError: (e) => {
      setRestoreOpen(false);
      handleActionError(e);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (doc: StudentDocumentItem) => deleteStudentDocument(id, doc.id),
    onSuccess: async () => {
      setDeleteDoc(null);
      setActionError(null);
      await queryClient.invalidateQueries({ queryKey: ['student', id, 'documents'] });
      await queryClient.invalidateQueries({ queryKey: ['student', id] });
    },
    onError: (e) => {
      setDeleteDoc(null);
      handleActionError(e);
    },
  });

  const card = cardQuery.data;

  const onUpload = async (file: File | undefined) => {
    if (!file) return;
    setUploadBusy(true);
    setActionError(null);
    try {
      await uploadStudentDocument(id, file);
      await queryClient.invalidateQueries({ queryKey: ['student', id, 'documents'] });
      await queryClient.invalidateQueries({ queryKey: ['student', id] });
    } catch (e) {
      handleActionError(e);
    } finally {
      setUploadBusy(false);
    }
  };

  const onPreview = async (doc: StudentDocumentItem) => {
    setActionError(null);
    const result = await readDocumentFile(doc.filePath);
    if (!result) {
      setActionError('Не удалось прочитать файл.');
      return;
    }
    setPreview({ dataUrl: result.dataUrl, name: doc.originalFileName });
  };

  const onDownload = async (doc: StudentDocumentItem) => {
    setActionError(null);
    const result = await readDocumentFile(doc.filePath);
    if (!result || !window.dormitoryApi) {
      setActionError('Не удалось прочитать файл.');
      return;
    }
    const base64 = result.dataUrl.slice(result.dataUrl.indexOf(',') + 1);
    const saved = await window.dormitoryApi.files.saveFile({
      defaultName: doc.originalFileName,
      data: base64,
      encoding: 'base64',
    });
    if (saved === null) {
      setActionError('Сохранение отменено или не удалось записать файл.');
    }
  };

  const dataRows = useMemo(() => {
    if (!card) return [];
    return [
      ['ФИО', fullName(card.lastName, card.firstName, card.middleName)],
      ['Дата рождения', formatDate(card.birthDate)],
      ['Пол', card.gender === 'MALE' ? 'Мужской' : card.gender === 'FEMALE' ? 'Женский' : '—'],
      ['Телефон', card.phone ?? '—'],
      ['Адрес регистрации', card.registrationAddress ?? '—'],
      ['Учебное заведение', card.educationalInstitution ?? '—'],
      ['Факультет', card.faculty ?? '—'],
      ['Специальность', card.specialty ?? '—'],
      ['Группа', card.studentGroup ?? '—'],
      ['Тип документа', card.documentType ?? '—'],
      ['Номер документа', card.documentNumber ?? '—'],
      ['Текущая комната',
        card.currentRoom
          ? `${card.currentRoom.buildingName}, этаж ${card.currentRoom.floorNumber}, комната ${card.currentRoom.roomNumber}`
          : 'Не проживает'],
      ['Примечание', card.note ?? '—'],
      ['Создан', formatDateTime(card.createdAt)],
      ['Изменён', formatDateTime(card.updatedAt)],
    ];
  }, [card]);

  if (cardQuery.isLoading) {
    return <div className="px-4 py-10 text-center text-sm text-slate-500">Загрузка…</div>;
  }

  if (cardQuery.isError || !card) {
    return (
      <div className="space-y-4">
        <p className="text-sm text-red-600">
          {cardQuery.error instanceof ApiError
            ? cardQuery.error.message
            : 'Студент не найден или сервер недоступен.'}
        </p>
        <Button
          className="bg-slate-100 text-slate-700 hover:bg-slate-200"
          onClick={() => navigate('/students')}
        >
          <ArrowLeft className="h-4 w-4" />
          К списку
        </Button>
      </div>
    );
  }

  const isArchived = card.status === 'ARCHIVED';

  return (
    <div className="space-y-4">
      <button
        type="button"
        onClick={() => navigate('/students')}
        className="inline-flex items-center gap-1 text-sm text-slate-600 hover:text-slate-900"
      >
        <ArrowLeft className="h-4 w-4" />
        К списку студентов
      </button>

      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-semibold text-slate-900">
              {fullName(card.lastName, card.firstName, card.middleName)}
            </h1>
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                isArchived ? 'bg-slate-100 text-slate-600' : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {isArchived ? 'В архиве' : 'Активен'}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500">
            {[card.studentGroup, card.phone].filter(Boolean).join(' · ') || 'Без контактных данных'}
            {' · '}
            {card.currentRoom
              ? `комната ${card.currentRoom.roomNumber} (${card.currentRoom.buildingName})`
              : 'не проживает'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            className="bg-slate-100 px-3 py-2 text-slate-700 hover:bg-slate-200"
            onClick={() => setEditOpen(true)}
          >
            <Pencil className="h-4 w-4" />
            Редактировать
          </Button>
          {isAdmin &&
            (isArchived ? (
              <Button
                className="bg-slate-100 px-3 py-2 text-slate-700 hover:bg-slate-200"
                onClick={() => setRestoreOpen(true)}
              >
                <ArchiveRestore className="h-4 w-4" />
                Восстановить
              </Button>
            ) : (
              <Button
                className="bg-slate-100 px-3 py-2 text-slate-700 hover:bg-slate-200"
                onClick={() => setArchiveOpen(true)}
              >
                <Archive className="h-4 w-4" />
                Архивировать
              </Button>
            ))}
        </div>
      </div>

      {actionError && (
        <div className="flex items-start justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          <span>{actionError}</span>
          <button
            type="button"
            className="font-medium underline"
            onClick={() => setActionError(null)}
          >
            Закрыть
          </button>
        </div>
      )}

      <div className="flex gap-1 border-b border-slate-200">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
              tab === t.key
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'data' && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-2">
            {dataRows.map(([label, value]) => (
              <div key={label} className="grid grid-cols-[160px_1fr] gap-2 border-b border-slate-100 pb-2 last:border-b-0">
                <dt className="text-sm text-slate-500">{label}</dt>
                <dd className="text-sm text-slate-800">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}

      {tab === 'accommodations' && (
        <div className="space-y-3">
          {accommodationsQuery.isLoading ? (
            <div className="px-4 py-8 text-center text-sm text-slate-500">Загрузка…</div>
          ) : accommodationsQuery.isError ? (
            <p className="text-sm text-red-600">Не удалось загрузить историю проживания.</p>
          ) : (accommodationsQuery.data ?? []).length === 0 ? (
            <EmptyState
              title="Записей о проживании нет"
              hint="Заселение оформляется в разделе «Заселение»."
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-2.5">Корпус / комната</th>
                    <th className="px-4 py-2.5">Дата заселения</th>
                    <th className="px-4 py-2.5">Дата выселения</th>
                    <th className="px-4 py-2.5">Статус</th>
                  </tr>
                </thead>
                <tbody>
                  {(accommodationsQuery.data ?? []).map((acc) => (
                    <tr key={acc.id} className="border-b border-slate-100 last:border-b-0">
                      <td className="px-4 py-2.5 text-slate-700">
                        {acc.buildingName}, комн. {acc.roomNumber} (этаж {acc.floorNumber})
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">{formatDate(acc.checkInDate)}</td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {formatDate(acc.checkOutDate)}
                      </td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {acc.status === 'ACTIVE'
                          ? 'Проживает'
                          : acc.status === 'COMPLETED'
                            ? 'Завершено'
                            : 'Отменено'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'finance' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <SummaryCard
              title="Начислено"
              value={`${card.financialSummary.totalCharged} ₽`}
            />
            <SummaryCard
              title="Оплачено"
              value={`${card.financialSummary.totalPaid} ₽`}
            />
            <SummaryCard
              title="Корректировки"
              value={`${card.financialSummary.totalAdjustments} ₽`}
            />
            <SummaryCard
              title="Задолженность"
              value={`${card.financialSummary.debt} ₽`}
              accent={card.financialSummary.debt !== '0.00'}
            />
          </div>

          <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
              Индивидуальный тариф
            </div>
            {tariffQuery.isLoading ? (
              <p className="mt-2 text-sm text-slate-500">Загрузка…</p>
            ) : (tariffQuery.data?.data ?? []).length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">
                Не назначен — применяется общий тариф общежития.
              </p>
            ) : (
              <ul className="mt-2 space-y-1">
                {(tariffQuery.data?.data ?? []).map((tariff) => (
                  <li key={tariff.id} className="text-sm text-slate-700">
                    <span className="font-medium">{tariff.name}</span> — {tariff.amount} ₽/мес, с{' '}
                    {formatDate(tariff.validFrom)}
                    {tariff.validTo ? ` по ${formatDate(tariff.validTo)}` : ' (бессрочно)'}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {historyQuery.isLoading ? (
            <div className="px-4 py-8 text-center text-sm text-slate-500">Загрузка…</div>
          ) : historyQuery.isError ? (
            <p className="text-sm text-red-600">Не удалось загрузить финансовую историю.</p>
          ) : (historyQuery.data?.items ?? []).length === 0 ? (
            <EmptyState
              title="Финансовых записей нет"
              hint="Начисления и платежи появятся после проведения начислений и регистрации оплат."
            />
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              <table className="w-full border-collapse text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold uppercase tracking-wide text-slate-500">
                    <th className="px-4 py-2.5">Дата</th>
                    <th className="px-4 py-2.5">Операция</th>
                    <th className="px-4 py-2.5">Сумма</th>
                    <th className="px-4 py-2.5">Влияние на долг</th>
                  </tr>
                </thead>
                <tbody>
                  {(historyQuery.data?.items ?? []).map((item) => (
                    <tr
                      key={`${item.kind}-${item.id}`}
                      className="border-b border-slate-100 last:border-b-0"
                    >
                      <td className="px-4 py-2.5 text-slate-700">{formatDate(item.date)}</td>
                      <td className="px-4 py-2.5 text-slate-700">{item.label}</td>
                      <td className="px-4 py-2.5 text-slate-700">{item.amount} ₽</td>
                      <td className="px-4 py-2.5 text-slate-700">
                        {item.debtEffect === '+' ? '↑ увеличивает' : item.debtEffect === '-' ? '↓ уменьшает' : 'не меняет'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'documents' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-slate-500">
              Документы: {card.counts.documents}. Просмотр и скачивание — через защищённый IPC-канал.
            </p>
            {isAdmin && (
              <label className={`inline-flex ${uploadBusy ? 'pointer-events-none opacity-60' : ''}`}>
                <input
                  type="file"
                  accept={DOCUMENT_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    void onUpload(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <span className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700">
                  <Upload className="h-4 w-4" />
                  {uploadBusy ? 'Загрузка…' : 'Загрузить'}
                </span>
              </label>
            )}
          </div>

          {documentsQuery.isLoading ? (
            <div className="px-4 py-8 text-center text-sm text-slate-500">Загрузка…</div>
          ) : documentsQuery.isError ? (
            <p className="text-sm text-red-600">Не удалось загрузить документы.</p>
          ) : (documentsQuery.data ?? []).length === 0 ? (
            <EmptyState
              title="Документов нет"
              hint={isAdmin ? 'Загрузите скан или фото документа (png, jpeg, webp, pdf до 10 МБ).' : 'Документы пока не добавлены.'}
            />
          ) : (
            <ul className="divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm">
              {(documentsQuery.data ?? []).map((doc) => (
                <li key={doc.id} className="flex items-center gap-3 px-4 py-3">
                  <FileText className="h-5 w-5 shrink-0 text-slate-400" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-slate-800">
                      {doc.originalFileName}
                    </p>
                    <p className="text-xs text-slate-500">
                      {formatBytes(doc.sizeBytes)} · {formatDateTime(doc.createdAt)}
                      {doc.description ? ` · ${doc.description}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1">
                    <button
                      type="button"
                      title="Просмотреть"
                      onClick={() => void onPreview(doc)}
                      className="rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      title="Скачать"
                      onClick={() => void onDownload(doc)}
                      className="rounded-md p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        title="Удалить"
                        onClick={() => setDeleteDoc(doc)}
                        className="rounded-md p-2 text-slate-500 hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <StudentFormDialog
        open={editOpen}
        mode="edit"
        student={card}
        onClose={() => setEditOpen(false)}
        onSaved={() => {
          setEditOpen(false);
          void invalidate();
        }}
      />

      <ConfirmDialog
        open={archiveOpen}
        title="Архивировать студента?"
        message={`Студент ${fullName(card.lastName, card.firstName, card.middleName)} будет переведён в архив. Данные о проживании и платежах сохранятся. Если есть активное заселение — операция будет отклонена, сначала выполните выселение.`}
        confirmLabel="Архивировать"
        busy={archiveMutation.isPending}
        onConfirm={() => archiveMutation.mutate()}
        onCancel={() => setArchiveOpen(false)}
      />

      <ConfirmDialog
        open={restoreOpen}
        title="Восстановить студента?"
        message="Студент будет возвращён из архива в активный статус."
        confirmLabel="Восстановить"
        busy={restoreMutation.isPending}
        onConfirm={() => restoreMutation.mutate()}
        onCancel={() => setRestoreOpen(false)}
      />

      <ConfirmDialog
        open={deleteDoc !== null}
        title="Удалить документ?"
        message={`Документ «${deleteDoc?.originalFileName ?? ''}» будет удалён без возможности восстановления.`}
        confirmLabel="Удалить"
        danger
        busy={deleteMutation.isPending}
        onConfirm={() => deleteDoc && deleteMutation.mutate(deleteDoc)}
        onCancel={() => setDeleteDoc(null)}
      />

      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPreview(null)}
        >
          <div
            className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <span className="truncate text-sm font-medium text-slate-800">{preview.name}</span>
              <button
                type="button"
                className="rounded-md px-2 py-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                onClick={() => setPreview(null)}
                aria-label="Закрыть"
              >
                ✕
              </button>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 p-4 text-center">
              {preview.dataUrl.startsWith('data:image/') ? (
                <img src={preview.dataUrl} alt={preview.name} className="mx-auto max-h-[75vh]" />
              ) : (
                <iframe
                  title={preview.name}
                  src={preview.dataUrl}
                  className="mx-auto h-[75vh] w-full border-0 bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
