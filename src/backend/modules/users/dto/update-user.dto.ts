import { IsBoolean, IsOptional, IsString, IsUUID, Length } from 'class-validator';

/** PATCH /users/:id: fullName, roleId, isActive; password — только отдельно (API §16.2). */
export class UpdateUserDto {
  @IsOptional()
  @IsString()
  @Length(1, 200)
  fullName?: string;

  @IsOptional()
  @IsUUID()
  roleId?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
