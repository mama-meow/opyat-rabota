import { IsDateOnly } from './date-only';

/**
 * POST /accommodations/:id/checkout (API §16.8): выселение — только дата,
 * без причины `[ПРИНЯТО: R-D-53]`. Допустимые поля только одно: лишние
 * (например, `reason`) отсекает forbidNonWhitelisted → 400.
 */
export class CheckOutDto {
  @IsDateOnly('Дата выселения должна быть в формате YYYY-MM-DD.')
  checkOutDate!: string;
}
