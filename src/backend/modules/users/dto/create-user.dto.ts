import { IsIn, IsOptional, IsString, Length } from 'class-validator';
import { IsStrongPassword } from '../../../common/validators/strong-password';
import { ROLE_CODES } from '../../../../shared/constants/roles';

export class CreateUserDto {
  @Length(3, 64)
  username!: string;

  /** R-D-72: ≥8, минимум буква и цифра; сообщение по-русски. */
  @IsStrongPassword()
  password!: string;

  @IsOptional()
  @IsString()
  @Length(1, 200)
  fullName?: string;

  @IsIn(ROLE_CODES)
  role!: 'ADMIN' | 'COMMANDANT';
}
