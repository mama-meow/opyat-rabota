import Store from 'electron-store';
import { app as electronApp } from 'electron';
import { join } from 'node:path';

export interface Settings {
  /** Адрес Backend, например `http://127.0.0.1:3200` (Q-OPS-03/R-D-15) */
  backendUrl: string;
  /** Порт Backend, 3200 — решение Q-TECH-04/R-D-13 */
  backendPort: number;
  backendMode: 'local' | 'lan';
}

/**
 * Стабильное имя проекта для `conf` (R-D-16). Раньше имя выводилось автоматически
 * поиском `package.json` вверх от `module.parent` — в production-сборке этот поиск
 * не находил `package.json` и запуск падал с ошибкой
 * «Project name could not be inferred». Имя задаётся явно.
 */
const PROJECT_NAME = 'DormitoryManagement';

/**
 * Каталог для `settings.json`: `%APPDATA%\dormitory-management` — тот же, что
 * `app.getPath('userData')` в главном процессе Electron. Каталог резолвится явно,
 * чтобы расположение настроек не зависело от того, удаётся ли electron-store
 * получить `userData` сам; при недоступности Electron берётся `%APPDATA%`
 * с тем же именем каталога, что и у приложения (`name` в package.json).
 */
function resolveStoreCwd(): string | undefined {
  try {
    const dir = (electronApp as unknown as { getPath?: (name: string) => string } | undefined)?.getPath?.(
      'userData',
    );
    if (dir) return dir;
  } catch {
    /* не главный процесс Electron (запуск вне Electron) — fallback ниже */
  }
  const appData = process.env.APPDATA;
  return appData ? join(appData, 'dormitory-management') : undefined;
}

const StoreCtor = ((Store as unknown as { default?: typeof Store }).default ??
  Store) as typeof Store;

const defaults: Settings = {
  backendUrl: 'http://127.0.0.1:3200',
  backendPort: 3200,
  backendMode: 'local',
};

/**
 * Опции хранилища. `projectName` рантайм `electron-store` пробрасывает в `conf`
 * (в типах electron-store он исключён, поэтому объявлен здесь явно).
 * Объект описан отдельной константой, а не литералом в вызове: так он не
 * попадает под проверку «лишних свойств» и при этом остаётся типизированным.
 */
const storeOptions = {
  name: 'settings',
  projectName: PROJECT_NAME,
  cwd: resolveStoreCwd(),
  defaults,
  clearInvalidConfig: true,
};

export const store = new StoreCtor<Settings>(storeOptions);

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
