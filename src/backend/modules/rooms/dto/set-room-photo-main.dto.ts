import { IsBoolean } from 'class-validator';

/**
 * PATCH /rooms/:id/photos/:photoId (API §16.7): `{ isMain: true }` —
 * назначить фото главным (одно main на комнату — частичный UNIQUE).
 * `isMain: false` не поддерживается → 400 (снятие main — назначением другого).
 */
export class SetRoomPhotoMainDto {
  @IsBoolean({ message: 'isMain должен быть булевым значением.' })
  isMain!: boolean;
}
