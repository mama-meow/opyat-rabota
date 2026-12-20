import { Length } from 'class-validator';
import { IsStrongPassword } from '../../../common/validators/strong-password';

/** Правила сложности: R-D-72 (≥8, буква + цифра), API §16.1. */
export class ChangePasswordDto {
  @Length(1, 128)
  currentPassword!: string;

  @IsStrongPassword()
  newPassword!: string;
}
