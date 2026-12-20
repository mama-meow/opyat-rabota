import { IsOptional, IsString, Length } from 'class-validator';
import { IsStrongPassword } from '../../../common/validators/strong-password';

/** POST /setup/first-admin — поля как у создания пользователя (API §16.1), R-D-72. */
export class CreateFirstAdminDto {
  @Length(3, 64)
  username!: string;

  @IsStrongPassword()
  password!: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  fullName?: string;
}
