import { Length } from 'class-validator';

/** POST /users/:id/reset-password — админ-сброс (API §16.2). */
export class ResetPasswordDto {
  @Length(8, 128)
  newPassword!: string;
}
