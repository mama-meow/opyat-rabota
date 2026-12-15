import { Transform } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

/**
 * POST /students (API §16.3, ТЗ §6): ФИО обязательны, остальное опционально.
 * `status` в DTO отсутствует — статус меняется только archive/restore.
 * Форматы ФИО/телефона — предположения (Q-STU-01 открыт, низкий):
 * без строгой алфавитной валидации, только обязательность/длина/очистка.
 */
export class CreateStudentDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Фамилия должна быть строкой.' })
  @IsNotEmpty({ message: 'Фамилия обязательна.' })
  @MinLength(1, { message: 'Фамилия обязательна.' })
  @MaxLength(100, { message: 'Фамилия: не более 100 символов.' })
  lastName!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'Имя должно быть строкой.' })
  @IsNotEmpty({ message: 'Имя обязательно.' })
  @MinLength(1, { message: 'Имя обязательно.' })
  @MaxLength(100, { message: 'Имя: не более 100 символов.' })
  firstName!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Отчество должно быть строкой.' })
  @MaxLength(100, { message: 'Отчество: не более 100 символов.' })
  middleName?: string;

  @IsOptional()
  @IsDateString({}, { message: 'Дата рождения должна быть в формате YYYY-MM-DD.' })
  birthDate?: string;

  @IsOptional()
  @IsIn(['MALE', 'FEMALE'], { message: 'Пол: MALE или FEMALE.' })
  gender?: 'MALE' | 'FEMALE';

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Телефон должен быть строкой.' })
  @MaxLength(32, { message: 'Телефон: не более 32 символов.' })
  phone?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Адрес должен быть строкой.' })
  @MaxLength(500, { message: 'Адрес: не более 500 символов.' })
  registrationAddress?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Учебное заведение должно быть строкой.' })
  @MaxLength(200, { message: 'Учебное заведение: не более 200 символов.' })
  educationalInstitution?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Факультет должен быть строкой.' })
  @MaxLength(200, { message: 'Факультет: не более 200 символов.' })
  faculty?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Специальность должна быть строкой.' })
  @MaxLength(200, { message: 'Специальность: не более 200 символов.' })
  specialty?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Группа должна быть строкой.' })
  @MaxLength(50, { message: 'Группа: не более 50 символов.' })
  studentGroup?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Тип документа должен быть строкой.' })
  @MaxLength(100, { message: 'Тип документа: не более 100 символов.' })
  documentType?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Номер документа должен быть строкой.' })
  @MaxLength(50, { message: 'Номер документа: не более 50 символов.' })
  documentNumber?: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString({ message: 'Примечание должно быть строкой.' })
  @MaxLength(2000, { message: 'Примечание: не более 2000 символов.' })
  note?: string;
}
