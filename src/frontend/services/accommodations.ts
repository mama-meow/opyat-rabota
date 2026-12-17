import { API_PREFIX } from '@shared/constants/api';
import type {
  AccommodationCard,
  AccommodationListParams,
  AccommodationView,
  CheckInPayload,
  CheckOutPayload,
  RelocatePayload,
} from '@shared/types/accommodations';
import type { PageMeta } from '@shared/types/students';
import { request, requestList } from './auth';

const BASE = `${API_PREFIX}/accommodations`;

/** GET /accommodations — история проживаний с фильтрами (API §16.8). */
export function fetchAccommodations(
  params: AccommodationListParams = {},
): Promise<{ data: AccommodationView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.status) query['filter[status]'] = params.status;
  if (params.studentId) query['filter[studentId]'] = params.studentId;
  if (params.roomId) query['filter[roomId]'] = params.roomId;
  if (params.buildingId) query['filter[buildingId]'] = params.buildingId;
  if (params.dateFrom) query.dateFrom = params.dateFrom;
  if (params.dateTo) query.dateTo = params.dateTo;
  if (params.sort) query.sort = params.sort;
  return requestList<AccommodationView>({ method: 'GET', path: BASE, query });
}

/** GET /accommodations/:id — карточка записи. */
export function fetchAccommodation(id: string): Promise<AccommodationCard> {
  return request<AccommodationCard>({ method: 'GET', path: `${BASE}/${id}` });
}

/** POST /accommodations — заселение (ТЗ §8.1). */
export function checkInAccommodation(payload: CheckInPayload): Promise<AccommodationView> {
  return request<AccommodationView>({ method: 'POST', path: BASE, body: payload });
}

/** POST /accommodations/:id/checkout — выселение, только дата (R-D-53). */
export function checkOutAccommodation(
  id: string,
  payload: CheckOutPayload,
): Promise<AccommodationView> {
  return request<AccommodationView>({ method: 'POST', path: `${BASE}/${id}/checkout`, body: payload });
}

/** POST /accommodations/relocate — переселение (R-D-55). */
export function relocateAccommodation(payload: RelocatePayload): Promise<AccommodationView> {
  return request<AccommodationView>({ method: 'POST', path: `${BASE}/relocate`, body: payload });
}

/** POST /accommodations/:id/cancel — отмена заселения, только ADMIN (R-D-54). */
export function cancelAccommodation(id: string): Promise<AccommodationView> {
  return request<AccommodationView>({ method: 'POST', path: `${BASE}/${id}/cancel` });
}
