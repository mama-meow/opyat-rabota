/**
 * Оркестратор первичной инициализации (Э10, R-D-14/R-D-75): выполняется
 * перед spawn Backend в локальном режиме. Последовательность: TCP-проверка
 * PostgreSQL → `prisma migrate deploy` → сид; при проблемах — диалог с
 * инструкцией либо окно-мастер (автонастройка / «я настрою сам»).
 * В dev-режиме и режиме LAN не используется (инициализация — npm-скриптами).
 */
import { dialog, shell } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  classifyToolError,
  parseDatabaseUrl,
  probeTcp,
  readDatabaseUrl,
  runMigrateDeploy,
  runSeed,
} from './core';
import { askWizard } from './wizard';

export type ReadyOutcome = 'ready' | 'quit';

const MAX_ATTEMPTS = 50;

/**
 * Гарантирует готовность БД к запуску Backend. Возвращает 'ready' —
 * миграции и сид применены; 'quit' — пользователь прервал настройку
 * (или включён headless-режим проверки DORMITORY_NO_WINDOW).
 */
export async function ensureDatabaseReady(opts: {
  appPath: string;
  dataDir: string;
  secretsFile: string;
}): Promise<ReadyOutcome> {
  const headless = !!process.env.DORMITORY_NO_WINDOW;
  const instructionPath = join(opts.appPath, 'resources', 'INSTALLATION.txt');

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const url = readDatabaseUrl(opts.secretsFile);
    const target = parseDatabaseUrl(url ?? undefined);
    if (!url || !target) {
      const message =
        'В файле секретов (secrets.env) отсутствует корректный DATABASE_URL. ' +
        'Удалите файл и запустите приложение заново для его пересоздания.';
      if (headless) {
        console.error(`[first-run] ${message}`);
        return 'quit';
      }
      const choice = await dialog.showMessageBox({
        type: 'error',
        buttons: ['Открыть инструкцию', 'Выход'],
        defaultId: 1,
        title: 'Ошибка конфигурации',
        message,
      });
      if (choice.response === 0 && existsSync(instructionPath)) void shell.openPath(instructionPath);
      return 'quit';
    }

    // 1. СУБД установлена и служба запущена?
    if (!await probeTcp(target.host, target.port)) {
      if (headless) {
        console.error('[first-run] PostgreSQL недоступен на %s:%s.', target.host, target.port);
        return 'quit';
      }
      const message =
        `PostgreSQL не отвечает на ${target.host}:${target.port}. ` +
        'Убедитесь, что PostgreSQL установлен и служба запущена (см. инструкцию).';
      const choice = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['Открыть инструкцию', 'Повторить', 'Выход'],
        defaultId: 1,
        cancelId: 2,
        title: 'PostgreSQL не найден',
        message,
      });
      if (choice.response === 0 && existsSync(instructionPath)) void shell.openPath(instructionPath);
      if (choice.response === 2) return 'quit';
      continue; // «Повторить»
    }

    // 2. Миграции (идемпотентны — выполняются при каждом запуске, в т.ч. при обновлении)
    let result = runMigrateDeploy(opts.appPath, url);
    if (result.step === 'ready') result = runSeed(opts.appPath, url);
    if (result.step === 'ready') return 'ready';

    const kind = result.step === 'unknown' ? classifyToolError(result.detail ?? '') : result.step;
    const detail = result.detail ?? '';

    if (headless) {
      console.error('[first-run] инициализация не пройдена: %s %s', kind, detail);
      return 'quit';
    }

    if (kind === 'pg_unreachable') {
      const choice = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['Открыть инструкцию', 'Повторить', 'Выход'],
        defaultId: 1,
        cancelId: 2,
        title: 'PostgreSQL недоступен',
        message: detail || 'Не удалось подключиться к PostgreSQL.',
      });
      if (choice.response === 0 && existsSync(instructionPath)) void shell.openPath(instructionPath);
      if (choice.response === 2) return 'quit';
      continue;
    }

    if (kind === 'auth' || kind === 'db_missing') {
      // 3. Гибрид R-D-75: автонастройка либо ручная инициализация
      const choice = await askWizard({
        appPath: opts.appPath,
        dataDir: opts.dataDir,
        secretsFile: opts.secretsFile,
        message:
          kind === 'auth'
            ? 'Не удалось войти в PostgreSQL: роль или пароль из secrets.env не подходят. ' +
              'База данных может ещё не быть создана.'
            : `База данных из secrets.env не найдена (${target.database}). Её нужно создать.`,
        roleName: target.user,
        databaseName: target.database,
      });
      if (choice === 'quit') return 'quit';
      continue; // 'retry' — повторная проверка (миграции + сид)
    }

    // Неизвестная ошибка — показываем безопасную деталь
    const choice = await dialog.showMessageBox({
      type: 'error',
      buttons: ['Повторить', 'Выход'],
      defaultId: 0,
      cancelId: 1,
      title: 'Ошибка инициализации базы данных',
      message: detail || 'Не удалось подготовить базу данных. Подробности — в журнале приложения.',
    });
    if (choice.response === 1) return 'quit';
  }

  return 'quit';
}
