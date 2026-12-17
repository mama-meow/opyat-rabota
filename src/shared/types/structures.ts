/** Типы модулей «Общежития/корпуса/этажи/комнаты/фото» (API §16.4–16.7, этап Э5). */

import type { PageMeta } from './students';

export type { PageMeta };

export type BuildingStatusValue = 'ACTIVE' | 'INACTIVE';
export type RoomConditionValue = 'AVAILABLE' | 'MAINTENANCE' | 'CLOSED';
/** Вычисляемая занятость (ТЗ §7.4) — не хранится в БД, считает Backend. */
export type RoomOccupancyValue = 'AVAILABLE' | 'PARTIALLY_OCCUPIED' | 'FULL';

/** Общежитие (API §16.4). */
export interface DormitoryView {
  id: string;
  name: string;
  address: string | null;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Ссылка на корпус в карточке общежития. */
export interface DormitoryBuildingRef {
  id: string;
  name: string;
  status: BuildingStatusValue;
  /** Количество этажей — выводится из Floor (R-D-32), не хранится. */
  floorCount: number;
}

/** Карточка общежития: представление + корпуса. */
export interface DormitoryCard extends DormitoryView {
  buildings: DormitoryBuildingRef[];
}

/** Корпус (API §16.5). */
export interface BuildingView {
  id: string;
  dormitoryId: string;
  name: string;
  address: string | null;
  status: BuildingStatusValue;
  description: string | null;
  /** Количество этажей — выводится из Floor (R-D-32). */
  floorCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Этаж (API §16.6). */
export interface FloorView {
  id: string;
  buildingId: string;
  floorNumber: number;
  name: string | null;
  description: string | null;
}

/** Комната — базовое представление (без вычисленной занятости). */
export interface RoomView {
  id: string;
  floorId: string;
  number: string;
  capacity: number;
  roomType: string | null;
  condition: RoomConditionValue;
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Строка списка комнат: + вычисленная занятость (API §16.7). */
export interface RoomListItem extends RoomView {
  occupancy: RoomOccupancyValue;
  occupiedCount: number;
}

/** Метаданные фотографии комнаты (относительный путь — R-D-42). */
export interface RoomPhotoView {
  id: string;
  roomId: string;
  filePath: string;
  originalFileName: string | null;
  mimeType: string;
  sizeBytes: string;
  isMain: boolean;
  createdAt: string;
}

/** Проживающий студент в карточке комнаты. */
export interface RoomResident {
  studentId: string;
  fullName: string;
  checkInDate: string;
}

/** Запись истории заселений комнаты (пусто до Э6 — реальное состояние). */
export interface RoomAccommodationItem {
  id: string;
  studentId: string;
  fullName: string;
  checkInDate: string;
  checkOutDate: string | null;
  status: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
}

/** Карточка комнаты (GET /rooms/:id, API §16.7). */
export interface RoomCard extends RoomView {
  floorNumber: number;
  buildingId: string;
  buildingName: string;
  occupancy: RoomOccupancyValue;
  occupiedCount: number;
  residents: RoomResident[];
  photos: RoomPhotoView[];
  recentAccommodations: RoomAccommodationItem[];
}

/** Комната на карте занятости (GET /buildings/:id/occupancy). */
export interface OccupancyRoom {
  id: string;
  number: string;
  capacity: number;
  occupied: number;
  occupancy: RoomOccupancyValue;
  condition: RoomConditionValue;
}

/** Этаж на карте занятости. */
export interface OccupancyFloor {
  id: string;
  floorNumber: number;
  name: string | null;
  rooms: OccupancyRoom[];
}

/** Карта занятости корпуса (визуализация §7.5 ТЗ). */
export interface BuildingOccupancy {
  building: { id: string; name: string };
  floors: OccupancyFloor[];
}
