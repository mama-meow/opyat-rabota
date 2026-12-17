import { API_PREFIX } from '@shared/constants/api';
import type {
  BuildingOccupancy,
  BuildingView,
  DormitoryCard,
  DormitoryView,
  FloorView,
  PageMeta,
  RoomCard,
  RoomListItem,
  RoomPhotoView,
  RoomView,
} from '@shared/types/structures';
import { request, requestList } from './auth';

/**
 * Сервис структуры «общежития → корпуса → этажи → комнаты → фото»
 * (API §16.4–16.7, этап Э5). Мутации — только ADMIN (проверяет Backend).
 */

const DORMITORIES = `${API_PREFIX}/dormitories`;
const BUILDINGS = `${API_PREFIX}/buildings`;
const FLOORS = `${API_PREFIX}/floors`;
const ROOMS = `${API_PREFIX}/rooms`;

/* ---------- Общежития (§16.4) ---------- */

export interface DormitoryPayload {
  name?: string;
  address?: string | null;
  description?: string | null;
}

export function fetchDormitories(params: {
  page?: number;
  limit?: number;
  search?: string;
  sort?: string;
} = {}): Promise<{ data: DormitoryView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.search) query.search = params.search;
  if (params.sort) query.sort = params.sort;
  return requestList<DormitoryView>({ method: 'GET', path: DORMITORIES, query });
}

export function fetchDormitoryCard(id: string): Promise<DormitoryCard> {
  return request<DormitoryCard>({ method: 'GET', path: `${DORMITORIES}/${id}` });
}

export function createDormitory(payload: DormitoryPayload): Promise<DormitoryView> {
  return request<DormitoryView>({ method: 'POST', path: DORMITORIES, body: payload });
}

export function updateDormitory(id: string, payload: DormitoryPayload): Promise<DormitoryView> {
  return request<DormitoryView>({ method: 'PATCH', path: `${DORMITORIES}/${id}`, body: payload });
}

/* ---------- Корпуса (§16.5) ---------- */

export interface BuildingPayload {
  dormitoryId?: string;
  name?: string;
  address?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
  description?: string | null;
}

export function fetchBuildings(params: {
  page?: number;
  limit?: number;
  search?: string;
  dormitoryId?: string;
  status?: string;
  sort?: string;
} = {}): Promise<{ data: BuildingView[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.search) query.search = params.search;
  if (params.dormitoryId) query['filter[dormitoryId]'] = params.dormitoryId;
  if (params.status) query['filter[status]'] = params.status;
  if (params.sort) query.sort = params.sort;
  return requestList<BuildingView>({ method: 'GET', path: BUILDINGS, query });
}

export function fetchBuilding(id: string): Promise<BuildingView> {
  return request<BuildingView>({ method: 'GET', path: `${BUILDINGS}/${id}` });
}

/** GET /buildings/:id/occupancy — карта занятости (визуализация §7.5 ТЗ). */
export function fetchBuildingOccupancy(id: string): Promise<BuildingOccupancy> {
  return request<BuildingOccupancy>({ method: 'GET', path: `${BUILDINGS}/${id}/occupancy` });
}

export function createBuilding(payload: BuildingPayload): Promise<BuildingView> {
  return request<BuildingView>({ method: 'POST', path: BUILDINGS, body: payload });
}

export function updateBuilding(id: string, payload: BuildingPayload): Promise<BuildingView> {
  return request<BuildingView>({ method: 'PATCH', path: `${BUILDINGS}/${id}`, body: payload });
}

/* ---------- Этажи (§16.6) ---------- */

export interface FloorPayload {
  buildingId?: string;
  floorNumber?: number;
  name?: string | null;
  description?: string | null;
}

/** GET /floors — filter[buildingId] обязателен (§16.6). */
export function fetchFloors(buildingId: string): Promise<{ data: FloorView[]; meta: PageMeta }> {
  return requestList<FloorView>({
    method: 'GET',
    path: FLOORS,
    query: { 'filter[buildingId]': buildingId, limit: 100 },
  });
}

export function createFloor(payload: FloorPayload): Promise<FloorView> {
  return request<FloorView>({ method: 'POST', path: FLOORS, body: payload });
}

export function updateFloor(id: string, payload: FloorPayload): Promise<FloorView> {
  return request<FloorView>({ method: 'PATCH', path: `${FLOORS}/${id}`, body: payload });
}

/* ---------- Комнаты (§16.7) ---------- */

export interface RoomPayload {
  floorId?: string;
  number?: string;
  capacity?: number;
  roomType?: string | null;
  condition?: 'AVAILABLE' | 'MAINTENANCE' | 'CLOSED';
  description?: string | null;
}

export function fetchRooms(params: {
  page?: number;
  limit?: number;
  search?: string;
  floorId?: string;
  buildingId?: string;
  condition?: string;
  occupancy?: string;
  sort?: string;
} = {}): Promise<{ data: RoomListItem[]; meta: PageMeta }> {
  const query: Record<string, string | number> = {};
  if (params.page) query.page = params.page;
  if (params.limit) query.limit = params.limit;
  if (params.search) query.search = params.search;
  if (params.floorId) query['filter[floorId]'] = params.floorId;
  if (params.buildingId) query['filter[buildingId]'] = params.buildingId;
  if (params.condition) query['filter[condition]'] = params.condition;
  if (params.occupancy) query['filter[occupancy]'] = params.occupancy;
  if (params.sort) query.sort = params.sort;
  return requestList<RoomListItem>({ method: 'GET', path: ROOMS, query });
}

/** GET /rooms/:id — карточка (занятость, жильцы, фото, история). */
export function fetchRoomCard(id: string): Promise<RoomCard> {
  return request<RoomCard>({ method: 'GET', path: `${ROOMS}/${id}` });
}

export function createRoom(payload: RoomPayload): Promise<RoomView> {
  return request<RoomView>({ method: 'POST', path: ROOMS, body: payload });
}

/** PATCH /rooms/:id — `occupancy` не передаётся: его нельзя задать вручную (422). */
export function updateRoom(id: string, payload: RoomPayload): Promise<RoomView> {
  return request<RoomView>({ method: 'PATCH', path: `${ROOMS}/${id}`, body: payload });
}

/* ---------- Фотографии (§16.7, R-D-47/50) ---------- */

/** Допустимые типы фото комнат (R-D-36). */
export const ROOM_PHOTO_ACCEPT = 'image/png,image/jpeg,image/webp';

/** Лимит файла (R-D-36): png/jpeg/webp ≤ 10 МБ. */
export const MAX_ROOM_PHOTO_BYTES = 10 * 1024 * 1024;

/** Проверка типа и размера при выборе файла (R-D-50) — до отправки на Backend. */
export function validateRoomPhotoFile(file: File): string | null {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    return 'Допустимые форматы: PNG, JPEG, WebP.';
  }
  if (file.size > MAX_ROOM_PHOTO_BYTES) {
    return 'Файл превышает лимит 10 МБ.';
  }
  if (file.size === 0) {
    return 'Пустой файл.';
  }
  return null;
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

/** POST /rooms/:id/photos — JSON + base64 через IPC-мост (R-D-42/47), только ADMIN. */
export async function uploadRoomPhoto(
  roomId: string,
  file: File,
  isMain = false,
): Promise<RoomPhotoView> {
  const data = await fileToBase64(file);
  return request<RoomPhotoView>({
    method: 'POST',
    path: `${ROOMS}/${roomId}/photos`,
    body: {
      originalFileName: file.name,
      mimeType: file.type,
      data,
      ...(isMain ? { isMain: true } : {}),
    },
  });
}

/** PATCH /rooms/:id/photos/:photoId — назначить главным `{ isMain: true }`. */
export function setMainRoomPhoto(roomId: string, photoId: string): Promise<RoomPhotoView> {
  return request<RoomPhotoView>({
    method: 'PATCH',
    path: `${ROOMS}/${roomId}/photos/${photoId}`,
    body: { isMain: true },
  });
}

/** DELETE /rooms/:id/photos/:photoId — запись + файл (только ADMIN). */
export function deleteRoomPhoto(roomId: string, photoId: string): Promise<{ id: string }> {
  return request<{ id: string }>({
    method: 'DELETE',
    path: `${ROOMS}/${roomId}/photos/${photoId}`,
  });
}

/** Чтение файла фото: IPC files.read → data URL (R-D-42). */
export async function readRoomPhoto(
  filePath: string,
): Promise<{ dataUrl: string; mimeType: string; sizeBytes: number } | null> {
  if (!window.dormitoryApi) return null;
  return window.dormitoryApi.files.read(filePath);
}
