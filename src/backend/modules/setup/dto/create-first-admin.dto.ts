import { IsOptional, IsString, Length } from 'class-validator';

/** POST /setup/first-admin — поля как у создания пользователя (API §16.1). */
export class CreateFirstAdminDto {
  @Length(3, 64)
  username!: string;

  @Length(8, 128)
  password!: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  fullName?: string;
}
