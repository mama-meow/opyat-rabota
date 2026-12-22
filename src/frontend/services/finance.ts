import { API_PREFIX } from '@shared/constants/api';
import type {
  AdjustmentListParams,
  AdjustmentView,
  ChargeListParams,
  ChargeView,
  CreateAdjustmentPayload,
  CreateChargePayload,
  CreatePaymentPayload,
  CreateTariffPayload,
  FinanceAnalytics,
  FinancePeriodView,
  GenerateChargesPayload,
  GenerateChargesResult,
  PaymentListParams,
  PaymentView,
  TariffListParams,
  TariffView,
  UpdateTariffPayload,
} from '@shared/types/finance';
import type { PageMeta } from '@shared/types/students';
import { request, requestList } from './auth';

const BASE = `${API_PREFIX}`;

/**
 * Идемпотентный POST: `Idempotency-Key` — UUID v4 (API §19, R-D-56).
 * Повтор с тем же ключом и телом возвращает сохранённый ответ;
 * с другим телом — 409 IDEMPOTENCY_CONFLICT.
 */
function newIdempotencyKey(): string {
  const webCrypto: Crypto | undefined =
    typeof crypto !== 'undefined' ? (crypto as Crypto) : undefined;
  if (webCrypto && 'randomUUID' in webCrypto && webCrypto.randomUUID) {
    return webCrypto.randomUUID();
  }
  // Fallback: UUID v4 из getRandomValues
  const bytes = new Uint8Array(16);
  webCrypto!.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10, 16).join('')}`;
}

/** POST с обязательным заголовком Idempotency-Key (§16.10–16.12, §19). */
function postIdempotent<T>(path: string, body: unknown): Promise<T> {
  return request<T>({
    method: 'POST',
    path: `${BASE}${path}`,
    body,
    headers: { 'Idempotency-Key': newIdempotencyKey() },
  });
}

// ---------- Тарифы (§16.9) ----------

export function fetchTariffs(
  params: TariffListParams = {},
): Promise<{ data: TariffView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.status) query['filter[status]'] = params.status;
  if (params.activeOn) query['filter[activeOn]'] = params.activeOn;
  if (params.studentId) query['filter[studentId]'] = params.studentId;
  if (params.sort) query.sort = params.sort;
  return requestList<TariffView>({ method: 'GET', path: `${BASE}/tariffs`, query });
}

export function createTariff(payload: CreateTariffPayload): Promise<TariffView> {
  return request<TariffView>({ method: 'POST', path: `${BASE}/tariffs`, body: payload });
}
/** PATCH /tariffs/:id — новая версия тарифа (R-D-26). */
export function updateTariff(id: string, payload: UpdateTariffPayload): Promise<TariffView> {
  return request<TariffView>({ method: 'PATCH', path: `${BASE}/tariffs/${id}`, body: payload });
}

// ---------- Начисления (§16.10) ----------

export function fetchCharges(
  params: ChargeListParams = {},
): Promise<{ data: ChargeView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.studentId) query['filter[studentId]'] = params.studentId;
  if (params.type) query['filter[type]'] = params.type;
  if (params.paymentStatus) query['filter[paymentStatus]'] = params.paymentStatus;
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.sort) query.sort = params.sort;
  return requestList<ChargeView>({ method: 'GET', path: `${BASE}/charges`, query });
}

export function fetchCharge(id: string): Promise<ChargeView> {
  return request<ChargeView>({ method: 'GET', path: `${BASE}/charges/${id}` });
}

/** POST /charges — ручное начисление, только A; Idempotency-Key обязателен. */
export function createCharge(payload: CreateChargePayload): Promise<ChargeView> {
  return postIdempotent<ChargeView>('/charges', payload);
}

/** POST /charges/generate — только завершённые месяцы (R-D-60), только A. */
export function generateCharges(payload: GenerateChargesPayload): Promise<GenerateChargesResult> {
  return request<GenerateChargesResult>({
    method: 'POST',
    path: `${BASE}/charges/generate`,
    body: payload,
  });
}

// ---------- Платежи (§16.11) ----------

export function fetchPayments(
  params: PaymentListParams = {},
): Promise<{ data: PaymentView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.studentId) query['filter[studentId]'] = params.studentId;
  if (params.method) query['filter[method]'] = params.method;
  if (params.status) query['filter[status]'] = params.status;
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.sort) query.sort = params.sort;
  return requestList<PaymentView>({ method: 'GET', path: `${BASE}/payments`, query });
}

export function fetchPayment(id: string): Promise<PaymentView> {
  return request<PaymentView>({ method: 'GET', path: `${BASE}/payments/${id}` });
}

/**
 * POST /payments — регистрация (A/C). Ручные `allocations` — только A
 * (R-D-63); без них сервер применяет авто-FIFO. Idempotency-Key обязателен.
 */
export function createPayment(payload: CreatePaymentPayload): Promise<PaymentView> {
  return postIdempotent<PaymentView>('/payments', payload);
}

/** POST /payments/:id/cancel — компенсация без удаления (только A, №7). */
export function cancelPayment(id: string, reason: string): Promise<PaymentView> {
  return request<PaymentView>({
    method: 'POST',
    path: `${BASE}/payments/${id}/cancel`,
    body: { reason },
  });
}

// ---------- Корректировки (§16.12, только A) ----------

export function fetchAdjustments(
  params: AdjustmentListParams = {},
): Promise<{ data: AdjustmentView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.studentId) query['filter[studentId]'] = params.studentId;
  if (params.type) query['filter[type]'] = params.type;
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.sort) query.sort = params.sort;
  return requestList<AdjustmentView>({ method: 'GET', path: `${BASE}/financial-adjustments`, query });
}

export function createAdjustment(payload: CreateAdjustmentPayload): Promise<AdjustmentView> {
  return postIdempotent<AdjustmentView>('/financial-adjustments', payload);
}

// ---------- Периоды (§16.13) ----------

export function fetchFinancePeriods(): Promise<FinancePeriodView[]> {
  return request<FinancePeriodView[]>({ method: 'GET', path: `${BASE}/finance-periods` });
}

/** POST /finance-periods/:year/:month/close — только A, уже закрыт → 422. */
export function closeFinancePeriod(year: number, month: number): Promise<FinancePeriodView> {
  return request<FinancePeriodView>({
    method: 'POST',
    path: `${BASE}/finance-periods/${year}/${month}/close`,
  });
}

/** POST /finance-periods/:year/:month/reopen — только A, уже открыт → 422. */
export function reopenFinancePeriod(year: number, month: number): Promise<FinancePeriodView> {
  return request<FinancePeriodView>({
    method: 'POST',
    path: `${BASE}/finance-periods/${year}/${month}/reopen`,
  });
}

// ---------- Аналитика (§16.14, только A) ----------

/** GET /finance/analytics — показатели страницы (R-D-61). */
export function fetchFinanceAnalytics(dateFrom?: string, dateTo?: string): Promise<FinanceAnalytics> {
  const query: Record<string, string> = {};
  if (dateFrom) query.dateFrom = dateFrom;
  if (dateTo) query.dateTo = dateTo;
  return request<FinanceAnalytics>({ method: 'GET', path: `${BASE}/finance/analytics`, query });
}
