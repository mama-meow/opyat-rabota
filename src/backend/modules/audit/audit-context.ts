import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Контекст аудита текущего запроса (Э9, AuditInterceptor).
 * Интерцептор оборачивает обработчик мутации в `runInAuditContext`; сервисы,
 * записывающие событие вручную, вызывают `markAuditWritten` — интерцептор
 * видит, что мутация уже покрыта, и не пишет резервное событие.
 */
export interface AuditStore {
  audited: boolean;
}

const storage = new AsyncLocalStorage<AuditStore>();

/** Выполняет `fn` внутри контекста аудита запроса. */
export function runInAuditContext<T>(fn: () => T): T {
  return storage.run({ audited: false }, fn);
}

/** Текущий стор запроса (undefined вне контекста). */
export function getAuditStore(): AuditStore | undefined {
  return storage.getStore();
}

/** Помечает, что событие аудита для запроса записано (ручной аудит/повтор). */
export function markAuditWritten(): void {
  const store = storage.getStore();
  if (store) store.audited = true;
}
