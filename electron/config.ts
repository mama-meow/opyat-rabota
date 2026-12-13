import Store from 'electron-store';

export interface Settings {
  /** Адрес Backend, например `http://127.0.0.1:3200` (Q-OPS-03/R-D-15) */
  backendUrl: string;
  /** Порт Backend, 3200 — решение Q-TECH-04/R-D-13 */
  backendPort: number;
  backendMode: 'local' | 'lan';
}

const StoreCtor = ((Store as unknown as { default?: typeof Store }).default ??
  Store) as typeof Store;

export const store = new StoreCtor<Settings>({
  name: 'settings',
  defaults: {
    backendUrl: 'http://127.0.0.1:3200',
    backendPort: 3200,
    backendMode: 'local',
  },
  clearInvalidConfig: true,
});

/**
 * Адрес Backend (Q-OPS-03/R-D-15). Канонический источник — `backendUrl`;
 * если в URL нет порта, он берётся из `backendPort`, чтобы настройки не расходились.
 */
export function getBackendUrl(): string {
  const raw = store.get('backendUrl');
  try {
    const url = new URL(raw);
    if (!url.port) {
      const port = store.get('backendPort');
      if (Number.isInteger(port) && port > 0 && port < 65536) url.port = String(port);
    }
    return url.toString().replace(/\/$/, '');
  } catch {
    return 'http://127.0.0.1:3200';
  }
}

/** Порт Backend (Q-TECH-04/R-D-13: 3200 по умолчанию) — вычисляется из `getBackendUrl()`. */
export function getBackendPort(): number {
  try {
    const port = new URL(getBackendUrl()).port;
    if (port) return Number(port);
  } catch {
    /* fallback ниже */
  }
  return store.get('backendPort');
}
