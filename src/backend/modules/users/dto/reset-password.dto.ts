import { Length } from 'class-validator';
import { IsStrongPassword } from '../../../common/validators/strong-password';

/** POST /users/:id/reset-password — админ-сброс (API §16.2), R-D-72. */
export class ResetPasswordDto {
  @IsStrongPassword()
  newPassword!: string;
}
