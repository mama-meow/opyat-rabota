import { useEffect, useState } from 'react';
import type { BackendStatus } from '@shared/types/ipc';

const INITIAL: BackendStatus = { state: 'starting', message: 'Подключение…' };

/** Подписка на статус Backend через IPC (ARCHITECTURE §5.3). */
export function useBackendStatus(): BackendStatus {
  const [status, setStatus] = useState<BackendStatus>(INITIAL);

  useEffect(() => {
    let alive = true;
    const api = window.dormitoryApi;
    if (!api) return;

    api.backend
      .getStatus()
      .then((s) => {
        if (alive) setStatus(s);
      })
      .catch(() => undefined);

    const unsubscribe = api.backend.onStatus((s) => {
      if (alive) setStatus(s);
    });

    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return status;
}
