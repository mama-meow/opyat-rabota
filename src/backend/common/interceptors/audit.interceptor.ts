import {
  CallHandler,
  ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import type { Request } from 'express';
import { Observable } from 'rxjs';
import { AuditService } from '../../modules/audit/audit.service';
import { getAuditStore, runInAuditContext } from '../../modules/audit/audit-context';

/** Мутации (ТЗ §12) — только они попадают под контроль покрытия аудита. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

interface RequestWithUser extends Request {
  user?: { id?: string };
}

/**
 * Страховка полноты журнала (Э9): если обработчик мутации не записал
 * событие аудита вручную, интерцептор добавляет резервное `API_MUTATION`
 * с методом и путём. В норме его количество = 0 — все мутации §12 покрыты
 * ручными событиями (проверяется verify-stage9).
 */
@Injectable()
export class AuditInterceptor implements NestInterceptor {
  constructor(private readonly audit: AuditService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<RequestWithUser>();
    if (!MUTATING_METHODS.has(req.method)) return next.handle();

    return new Observable((subscriber) => {
      runInAuditContext(() => {
        // Стор захватывается в контексте запроса: результат проверки не
        // зависит от того, в каком async-контексте придёт complete.
        const store = getAuditStore();
        const sub = next.handle().subscribe({
          next: (value) => subscriber.next(value),
          error: (err) => subscriber.error(err),
          complete: () => {
            if (store && !store.audited) {
              void this.audit.log({
                userId: req.user?.id ?? null,
                action: 'API_MUTATION',
                entityType: 'Api',
                description: `${req.method} ${req.path} — автоматическая запись: обработчик не создал событие аудита.`,
              });
            }
            subscriber.complete();
          },
        });
        return () => sub.unsubscribe();
      });
    });
  }
}
