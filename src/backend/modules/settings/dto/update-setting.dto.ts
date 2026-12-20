import { IsDefined } from 'class-validator';

/** PATCH /settings/:key (API §16.19): тело строго `{ value }`. */
export class UpdateSettingDto {
  @IsDefined({ message: 'Поле value обязательно.' })
  value!: unknown;
}
