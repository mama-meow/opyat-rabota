import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { ROLE_CODES } from '../../../../shared/constants/roles';

export class CreateUserDto {
  @Length(3, 64)
  username!: string;

  /** min 8 — предположение Q-SEC-02 (API §16.1/§16.2). */
  @Length(8, 128)
  password!: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  fullName?: string;

  @IsIn(ROLE_CODES)
  role!: 'ADMIN' | 'COMMANDANT';
}
