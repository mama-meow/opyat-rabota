import { z } from 'zod';
import type { FormFieldSpec, FormValues } from './EntityFormDialog';

/** Zod-схемы структуры — зеркало DTO Backend (§16.4–16.7); сервер решающий. */

function nameField(label: string, max: number) {
  return z
    .string()
    .trim()
    .min(1, `${label} обязательно.`)
    .max(max, `Не более ${max} символов.`);
}

function optionalText(max: number) {
  return z.string().trim().max(max, `Не более ${max} символов.`);
}

function intField(label: string, min: number, max: number) {
  return z
    .string()
    .trim()
    .min(1, `${label} обязательно.`)
    .regex(/^\d+$/, `${label} — целое число.`)
    .refine((v) => Number(v) >= min, `${label} не может быть меньше ${min}.`)
    .refine((v) => Number(v) <= max, `${label}: не более ${max}.`);
}

/** POST/PATCH /dormitories (§16.4). */
export const dormitorySchema = z.object({
  name: nameField('Название', 200),
  address: optionalText(500),
  description: optionalText(2000),
});

/** POST/PATCH /buildings (§16.5). */
export const buildingSchema = z.object({
  name: nameField('Название', 200),
  address: optionalText(500),
  status: z.enum(['ACTIVE', 'INACTIVE']),
  description: optionalText(2000),
});

/** POST/PATCH /floors (§16.6). */
export const floorSchema = z.object({
  floorNumber: intField('Номер этажа', 1, 500),
  name: optionalText(100),
  description: optionalText(2000),
});

/** POST/PATCH /rooms (§16.7); `occupancy` в форму не входит — 422. */
export const roomSchema = z.object({
  number: nameField('Номер комнаты', 20),
  capacity: intField('Вместимость', 1, 500),
  roomType: optionalText(50),
  condition: z.enum(['AVAILABLE', 'MAINTENANCE', 'CLOSED']),
  description: optionalText(2000),
});

/* ---------- Конфигурации полей ---------- */

export const dormitoryFields: FormFieldSpec[] = [
  { name: 'name', label: 'Название *', hint: 'уникально' },
  { name: 'address', label: 'Адрес', span2: true },
  { name: 'description', label: 'Описание', type: 'textarea', span2: true },
];

export const buildingFields: FormFieldSpec[] = [
  { name: 'name', label: 'Название/номер *', hint: 'уникально в общежитии' },
  {
    name: 'status',
    label: 'Статус',
    type: 'select',
    options: [
      { value: 'ACTIVE', label: 'Активный' },
      { value: 'INACTIVE', label: 'Неактивный' },
    ],
  },
  { name: 'address', label: 'Адрес', span2: true },
  { name: 'description', label: 'Описание', type: 'textarea', span2: true },
];

export const floorFields: FormFieldSpec[] = [
  { name: 'floorNumber', label: 'Номер этажа *', type: 'number', hint: 'уникален в корпусе' },
  { name: 'name', label: 'Название', hint: 'например, «2-й этаж»' },
  { name: 'description', label: 'Описание', type: 'textarea', span2: true },
];

export const roomFields: FormFieldSpec[] = [
  { name: 'number', label: 'Номер *', hint: 'уникален на этаже' },
  { name: 'capacity', label: 'Вместимость *', type: 'number' },
  { name: 'roomType', label: 'Тип комнаты', hint: 'например, 3-местная' },
  {
    name: 'condition',
    label: 'Состояние',
    type: 'select',
    options: [
      { value: 'AVAILABLE', label: 'Доступна' },
      { value: 'MAINTENANCE', label: 'На ремонте' },
      { value: 'CLOSED', label: 'Закрыта' },
    ],
  },
  { name: 'description', label: 'Описание', type: 'textarea', span2: true },
];

/* ---------- Начальные значения ---------- */

export function emptyDormitoryForm(): FormValues {
  return { name: '', address: '', description: '' };
}

export function emptyBuildingForm(): FormValues {
  return { name: '', address: '', status: 'ACTIVE', description: '' };
}

export function emptyFloorForm(): FormValues {
  return { floorNumber: '', name: '', description: '' };
}

export function emptyRoomForm(): FormValues {
  return { number: '', capacity: '', roomType: '', condition: 'AVAILABLE', description: '' };
}
