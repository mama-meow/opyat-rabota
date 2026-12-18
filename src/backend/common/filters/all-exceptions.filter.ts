import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

function codeForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'VALIDATION_ERROR';
    case 401:
      return 'UNAUTHORIZED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 422:
      return 'BUSINESS_RULE_VIOLATION';
    default:
      return 'INTERNAL_ERROR';
  }
}

/**
 * Содержат ли ошибки валидации поле `occupancy` (комнаты, API §16.7):
 * запрет ручного указания занятости — бизнес-правило §7.4 ТЗ → 422,
 * а не стандартный 400 за неизвестное поле (см. специальный случай ниже).
 * ValidationPipe отдаёт details плоским списком строк («property occupancy
 * should not exist»), поэтому проверяются и строки, и вложенные ValidationError.
 */
function mentionsOccupancy(details: unknown): boolean {
  if (!Array.isArray(details)) return false;
  return details.some((item) => {
    if (typeof item === 'string') {
      return /(^|\s)occupancy(\s|$)/.test(item) && item.includes('should not exist');
    }
    if (!item || typeof item !== 'object') return false;
    const rec = item as Record<string, unknown>;
    if (rec.property === 'occupancy') return true;
    if (Array.isArray(rec.children)) return mentionsOccupancy(rec.children);
    return false;
  });
}

/**
 * Единый формат ошибок: `{ error: { code, message, details? } }` (API §7).
 * Без stack traces и SQL в ответе (ТЗ §13.4).
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    if (res.headersSent) return;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let code = 'INTERNAL_ERROR';
    let message = 'Внутренняя ошибка сервера';
    let details: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      code = codeForStatus(status);
      const response = exception.getResponse();
      if (typeof response === 'string') {
        message = response;
      } else if (typeof response === 'object' && response !== null) {
        const obj = response as Record<string, unknown>;
        message =
          typeof obj.message === 'string'
            ? obj.message
            : status === 400
              ? 'Ошибка валидации данных'
              : exception.message;
        // Явный код бизнес-ошибки из исключения (например IDEMPOTENCY_CONFLICT)
        if (typeof obj.code === 'string' && obj.code) {
          code = obj.code;
        }
        if (Array.isArray(obj.message)) {
          details = obj.message;
          message = 'Ошибка валидации данных';
          code = 'VALIDATION_ERROR';
        }
      }
    } else if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      switch (exception.code) {
        case 'P2002':
          status = HttpStatus.CONFLICT;
          code = 'CONFLICT';
          message = 'Нарушение уникальности записи';
          break;
        case 'P2025':
          status = HttpStatus.NOT_FOUND;
          code = 'NOT_FOUND';
          message = 'Запись не найдена';
          break;
        case 'P2003':
          status = HttpStatus.CONFLICT;
          code = 'CONFLICT';
          message = 'Связанная запись не найдена или используется';
          break;
        default:
          status = HttpStatus.INTERNAL_SERVER_ERROR;
          code = 'INTERNAL_ERROR';
          message = 'Внутренняя ошибка сервера';
      }
    }

    // Занятость комнаты вычисляется Backend'ом (ТЗ §7.4): ручное указание
    // поля `occupancy` в DTO — 422 BUSINESS_RULE_VIOLATION (API §16.7),
    // а не стандартный 400 за неизвестное поле.
    if (status === 400 && details !== undefined && mentionsOccupancy(details)) {
      status = HttpStatus.UNPROCESSABLE_ENTITY;
      code = 'BUSINESS_RULE_VIOLATION';
      message = 'Занятость вычисляется Backend\'ом и не может быть задана вручную.';
    }

    // Детали — только на сервере (лог), клиенту — без SQL и стеков
    if (status >= 500) {
      console.error(`[Backend] ${req.method} ${req.url} →`, exception);
    }

    const body: ErrorBody = {
      error: details !== undefined ? { code, message, details } : { code, message },
    };
    res.status(status).json(body);
  }
}
