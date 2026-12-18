import { IsString, Length } from 'class-validator';

/** POST /payments/:id/cancel (API §16.11): причина отмены. */
export class CancelPaymentDto {
  @IsString({ message: 'Причина должна быть строкой.' })
  @Length(1, 500, { message: 'Причина: от 1 до 500 символов.' })
  reason!: string;
}
