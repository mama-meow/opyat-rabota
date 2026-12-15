/** Типы модуля «Студенты» (API §16.3, этап Э4). */

export type StudentStatusValue = 'ACTIVE' | 'ARCHIVED';
export type GenderValue = 'MALE' | 'FEMALE';

/** Белый список полей PATCH для COMMANDANT (R-D-39 / Q-USER-01). */
export const COMMANDANT_STUDENT_EDITABLE_FIELDS = [
  'phone',
  'registrationAddress',
  'faculty',
  'specialty',
  'studentGroup',
  'note',
] as const;

export type CommandantStudentEditableField = (typeof COMMANDANT_STUDENT_EDITABLE_FIELDS)[number];

/** Текущая комната студента (из активного проживания). */
export interface StudentRoomRef {
  accommodationId: string;
  roomId: string;
  roomNumber: string;
  floorNumber: number;
  buildingId: string;
  buildingName: string;
}

/** Студент в ответах API (без служебных полей). */
export interface StudentView {
  id: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
  birthDate: string | null;
  gender: GenderValue | null;
  phone: string | null;
  registrationAddress: string | null;
  educationalInstitution: string | null;
  faculty: string | null;
  specialty: string | null;
  studentGroup: string | null;
  documentType: string | null;
  documentNumber: string | null;
  status: StudentStatusValue;
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Строка списка студентов: + текущая комната. */
export interface StudentListItem extends StudentView {
  currentRoom: StudentRoomRef | null;
}

/** Сводка финансов по формуле DATABASE_DESIGN §11.4 (строки — 2 знака после запятой). */
export interface StudentFinancialSummary {
  totalCharged: string;
  totalPaid: string;
  totalAdjustments: string;
  debt: string;
}

/** Карточка студента (GET /students/:id). */
export interface StudentCard extends StudentListItem {
  financialSummary: StudentFinancialSummary;
  counts: {
    accommodations: number;
    documents: number;
    charges: number;
    payments: number;
  };
}

export interface PageMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

/** История проживания (GET /students/:id/accommodations). */
export interface StudentAccommodationItem {
  id: string;
  roomId: string;
  roomNumber: string;
  floorNumber: number;
  buildingId: string;
  buildingName: string;
  checkInDate: string;
  checkOutDate: string | null;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
}

/** Начисление в списке студента (GET /students/:id/charges). */
export interface StudentChargeItem {
  id: string;
  type: string;
  status: string;
  amount: string;
  periodStart: string;
  periodEnd: string;
  tariffNameSnapshot: string;
  reason: string | null;
  createdAt: string;
}

/** Платёж в списке студента (GET /students/:id/payments). */
export interface StudentPaymentItem {
  id: string;
  amount: string;
  paymentDate: string;
  method: string;
  status: string;
  description: string | null;
  createdAt: string;
}

/** Строка сводной финансовой истории (kind: CHARGE | PAYMENT | ADJUSTMENT). */
export interface FinancialHistoryItem {
  kind: 'CHARGE' | 'PAYMENT' | 'ADJUSTMENT';
  id: string;
  date: string;
  amount: string;
  /** Направление влияния на долг: + увеличивает, − уменьшает, 0 — не меняет. */
  debtEffect: '+' | '-' | '0';
  label: string;
}

export interface FinancialHistory {
  studentId: string;
  totalCharged: string;
  totalPaid: string;
  totalAdjustments: string;
  debt: string;
  items: FinancialHistoryItem[];
}

/** Метаданные документа студента. */
export interface StudentDocumentItem {
  id: string;
  studentId: string;
  /** Путь относительно `storage/` — для IPC files.read (R-D-42). */
  filePath: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: string;
  description: string | null;
  createdAt: string;
}
