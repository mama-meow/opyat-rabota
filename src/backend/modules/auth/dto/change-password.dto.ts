import { Length } from 'class-validator';

/** Правила сложности: min 8 — предположение Q-SEC-02 (API §16.1). */
export class ChangePasswordDto {
  @Length(1, 128)
  currentPassword!: string;

  @Length(8, 128)
  newPassword!: string;
}
