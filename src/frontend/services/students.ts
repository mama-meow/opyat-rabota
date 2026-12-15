import { API_PREFIX } from '@shared/constants/api';
import type {
  FinancialHistory,
  PageMeta,
  StudentAccommodationItem,
  StudentCard,
  StudentChargeItem,
  StudentDocumentItem,
  StudentListItem,
  StudentPaymentItem,
  StudentView,
} from '@shared/types/students';
import { request, requestList } from './auth';

const BASE = `${API_PREFIX}/students`;

/** Допустимые типы файлов документов (R-D-36). */
export const DOCUMENT_ACCEPT = 'image/png,image/jpeg,image/webp,application/pdf';

/** Поля студента в форме (без status — меняется только archive/restore). */
export interface StudentFormValues {
  lastName: string;
  firstName: string;
  middleName: string;
  birthDate: string;
  gender: '' | 'MALE' | 'FEMALE';
  phone: string;
  registrationAddress: string;
  educationalInstitution: string;
  faculty: string;
  specialty: string;
  studentGroup: string;
  documentType: string;
  documentNumber: string;
  note: string;
}

export type StudentPayload = Partial<Record<keyof StudentFormValues, string | null>> & {
  gender?: 'MALE' | 'FEMALE' | null;
};

/** Пустая форма. */
export function emptyStudentForm(): StudentFormValues {
  return {
    lastName: '',
    firstName: '',
    middleName: '',
    birthDate: '',
    gender: '',
    phone: '',
    registrationAddress: '',
    educationalInstitution: '',
    faculty: '',
    specialty: '',
    studentGroup: '',
    documentType: '',
    documentNumber: '',
    note: '',
  };
}

/** Значения формы → payload: пустые строки не отправляем (изменение = непредоставленное поле). */
export function formToPayload(values: StudentFormValues): StudentPayload {
  const payload: StudentPayload = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === '' || value === undefined) continue;
    payload[key as keyof StudentFormValues] = value;
  }
  if (values.gender) payload.gender = values.gender;
  else delete payload.gender;
  return payload;
}

/** Значения формы из карточки/строки списка. */
export function formFromStudent(student: StudentView): StudentFormValues {
  return {
    lastName: student.lastName,
    firstName: student.firstName,
    middleName: student.middleName ?? '',
    birthDate: student.birthDate ?? '',
    gender: student.gender ?? '',
    phone: student.phone ?? '',
    registrationAddress: student.registrationAddress ?? '',
    educationalInstitution: student.educationalInstitution ?? '',
    faculty: student.faculty ?? '',
    specialty: student.specialty ?? '',
    studentGroup: student.studentGroup ?? '',
    documentType: student.documentType ?? '',
    documentNumber: student.documentNumber ?? '',
    note: student.note ?? '',
  };
}

export interface StudentListParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  living?: string;
  sort?: string;
}

/** GET /students — список с пагинацией (meta). */
export function fetchStudents(
  params: StudentListParams = {},
): Promise<{ data: StudentListItem[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.search) query.search = params.search;
  if (params.status) query['filter[status]'] = params.status;
  if (params.living) query['filter[living]'] = params.living;
  if (params.sort) query.sort = params.sort;
  return requestList<StudentListItem>({ method: 'GET', path: BASE, query });
}

/** POST /students. */
export function createStudent(payload: StudentPayload): Promise<StudentListItem> {
  return request<StudentListItem>({ method: 'POST', path: BASE, body: payload });
}

/** GET /students/:id — карточка. */
export function fetchStudentCard(id: string): Promise<StudentCard> {
  return request<StudentCard>({ method: 'GET', path: `${BASE}/${id}` });
}

/** PATCH /students/:id (белый список для COMMANDANT проверяет Backend — R-D-39). */
export function updateStudent(id: string, payload: StudentPayload): Promise<StudentListItem> {
  return request<StudentListItem>({ method: 'PATCH', path: `${BASE}/${id}`, body: payload });
}

/** POST /students/:id/archive (только ADMIN; 409 при активном заселении — R-D-40). */
export function archiveStudent(id: string): Promise<StudentView> {
  return request<StudentView>({ method: 'POST', path: `${BASE}/${id}/archive` });
}

/** POST /students/:id/restore (только ADMIN). */
export function restoreStudent(id: string): Promise<StudentView> {
  return request<StudentView>({ method: 'POST', path: `${BASE}/${id}/restore` });
}

/** GET /students/:id/accommodations — история проживания. */
export function fetchStudentAccommodations(id: string): Promise<StudentAccommodationItem[]> {
  return request<StudentAccommodationItem[]>({
    method: 'GET',
    path: `${BASE}/${id}/accommodations`,
  });
}

/** GET /students/:id/charges — реальные данные (пусто до Э7). */
export function fetchStudentCharges(id: string): Promise<StudentChargeItem[]> {
  return request<StudentChargeItem[]>({ method: 'GET', path: `${BASE}/${id}/charges` });
}

/** GET /students/:id/payments — реальные данные (пусто до Э7). */
export function fetchStudentPayments(id: string): Promise<StudentPaymentItem[]> {
  return request<StudentPaymentItem[]>({ method: 'GET', path: `${BASE}/${id}/payments` });
}

/** GET /students/:id/financial-history — формула DATABASE_DESIGN §11.4. */
export function fetchFinancialHistory(id: string): Promise<FinancialHistory> {
  return request<FinancialHistory>({ method: 'GET', path: `${BASE}/${id}/financial-history` });
}

/** GET /students/:id/documents — метаданные. */
export function fetchStudentDocuments(id: string): Promise<StudentDocumentItem[]> {
  return request<StudentDocumentItem[]>({ method: 'GET', path: `${BASE}/${id}/documents` });
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Не удалось прочитать файл.'));
        return;
      }
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error('Не удалось прочитать файл.'));
    reader.readAsDataURL(file);
  });
}

/** POST /students/:id/documents — только ADMIN (R-D-43); JSON + base64 (R-D-42). */
export async function uploadStudentDocument(
  studentId: string,
  file: File,
  description?: string,
): Promise<StudentDocumentItem> {
  const data = await fileToBase64(file);
  return request<StudentDocumentItem>({
    method: 'POST',
    path: `${BASE}/${studentId}/documents`,
    body: {
      originalFileName: file.name,
      mimeType: file.type || 'application/octet-stream',
      data,
      ...(description ? { description } : {}),
    },
  });
}

/** DELETE /students/:id/documents/:docId — только ADMIN (R-D-43). */
export function deleteStudentDocument(studentId: string, docId: string): Promise<{ id: string }> {
  return request<{ id: string }>({
    method: 'DELETE',
    path: `${BASE}/${studentId}/documents/${docId}`,
  });
}

/** Просмотр/скачивание файла: IPC files.read → data URL (R-D-42). */
export async function readDocumentFile(
  filePath: string,
): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number } | null> {
  if (!window.dormitoryApi) return null;
  return window.dormitoryApi.files.read(filePath);
}
