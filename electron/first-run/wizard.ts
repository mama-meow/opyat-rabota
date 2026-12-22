/**
 * Окно-мастер первого запуска (Э10, R-D-75, гибрид): выбор между
 * автонастройкой PostgreSQL (однократный ввод пароля суперпользователя)
 * и ручной инициализацией по инструкции. Окно показывается до главного
 * окна приложения; Renderer мастера не получает секретов — только
 * white-list IPC `first-run:action`.
 */
import { BrowserWindow, ipcMain, shell } from 'electron';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { configureDatabase, type InitResult } from './core';

export type WizardChoice = 'retry' | 'quit';

export interface WizardRequest {
  appPath: string;
  dataDir: string;
  secretsFile: string;
  /** Повреждённое сообщение об ошибке (уже безопасное). */
  message: string;
  /** Имена роли и БД из DATABASE_URL — для шаблона SQL в режиме «сам». */
  roleName: string;
  databaseName: string;
}

type ActionPayload =
  | { type: 'auto'; superuser: string; password: string }
  | { type: 'check' }
  | { type: 'open-instruction' }
  | { type: 'quit' };

const CHANNEL = 'first-run:action';

function html(req: WizardRequest, instructionExists: boolean): string {
  const escape = (value: string): string =>
    value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const sqlTemplate =
    `CREATE ROLE ${req.roleName} WITH LOGIN PASSWORD '<пароль из secrets.env: DATABASE_URL>' CREATEDB;\n` +
    `CREATE DATABASE ${req.databaseName} OWNER ${req.roleName};`;
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<title>Первичная настройка</title>
<style>
  body { font-family: 'Segoe UI', sans-serif; margin: 0; padding: 24px; background: #f5f6f8; color: #1f2430; }
  h1 { font-size: 18px; margin: 0 0 12px; }
  p { line-height: 1.45; font-size: 13px; }
  .err { color: #b3261e; background: #fdecea; border: 1px solid #f2b8b5; padding: 8px 10px; border-radius: 6px; font-size: 12px; white-space: pre-wrap; }
  button { font-size: 13px; padding: 8px 14px; margin: 6px 6px 0 0; border-radius: 6px; border: 1px solid #c4c9d4; background: #fff; cursor: pointer; }
  button.primary { background: #2f6fed; border-color: #2f6fed; color: #fff; }
  input { font-size: 13px; padding: 7px 9px; border: 1px solid #c4c9d4; border-radius: 6px; width: 260px; margin: 4px 0; }
  pre { background: #fff; border: 1px solid #dfe3ea; border-radius: 6px; padding: 10px; font-size: 12px; overflow-x: auto; }
  section { background: #fff; border: 1px solid #e3e7ee; border-radius: 8px; padding: 16px; margin-top: 14px; }
  label { font-size: 12px; color: #4a5163; display: block; margin-top: 8px; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
  <h1>Первичная настройка PostgreSQL</h1>
  <p id="message">${escape(req.message)}</p>

  <section id="choice">
    <p>Выберите способ настройки базы данных:</p>
    <button class="primary" id="btnAuto">Настроить автоматически</button>
    <button id="btnManual">Я настрою сам</button>
    <button id="btnQuit">Выход</button>
  </section>

  <section id="auto" hidden>
    <p>Введите пароль суперпользователя PostgreSQL (обычно <b>postgres</b>).
       Приложение создаст роль <b>${escape(req.roleName)}</b> со случайным паролем
       и базу <b>${escape(req.databaseName)}</b>, затем применит миграции.
       Пароль суперпользователя никуда не сохраняется.</p>
    <label>Суперпользователь</label>
    <input id="superUser" value="postgres" autocomplete="off">
    <label>Пароль суперпользователя</label>
    <input id="superPass" type="password" autocomplete="off">
    <div class="err" id="autoError" hidden></div>
    <div>
      <button class="primary" id="btnCreate">Создать и настроить</button>
      <button id="btnBack1">Назад</button>
    </div>
  </section>

  <section id="manual" hidden>
    <p>Инструкция (кратко):</p>
    <ol>
      <li>Установите PostgreSQL 18, если ещё не установлен, и убедитесь, что служба запущена.</li>
      <li>В pgAdmin или psql от имени суперпользователя выполните SQL ниже
          (пароль роли — из файла <code>secrets.env</code>, переменная <code>DATABASE_URL</code>).</li>
      <li>Нажмите «Повторить проверку».</li>
    </ol>
    <pre>${escape(sqlTemplate)}</pre>
    <div class="err" id="manualError" hidden></div>
    <div>
      <button class="primary" id="btnCheck">Повторить проверку</button>
      ${instructionExists ? '<button id="btnInstr">Открыть инструкцию</button>' : ''}
      <button id="btnQuit2">Выход</button>
    </div>
  </section>

<script>
  const action = (payload) => window.firstRun.action(payload);
  const $ = (id) => document.getElementById(id);
  const show = (id) => { for (const s of ['choice','auto','manual']) $(s).hidden = s !== id; };

  $('btnAuto').onclick = () => show('auto');
  $('btnManual').onclick = () => show('manual');
  $('btnBack1').onclick = () => show('choice');
  $('btnQuit').onclick = () => action({ type: 'quit' });
  $('btnQuit2').onclick = () => action({ type: 'quit' });
  $('btnCheck').onclick = () => action({ type: 'check' }).then((r) => {
    if (r && r.ok === false) { $('manualError').hidden = false; $('manualError').textContent = r.message || ''; }
  });
  const instr = $('btnInstr');
  if (instr) instr.onclick = () => action({ type: 'open-instruction' });

  $('btnCreate').onclick = () => {
    const password = $('superPass').value;
    if (!password) { $('autoError').hidden = false; $('autoError').textContent = 'Введите пароль суперпользователя.'; return; }
    $('btnCreate').disabled = true;
    action({ type: 'auto', superuser: $('superUser').value || 'postgres', password })
      .then((r) => {
        $('btnCreate').disabled = false;
        if (r && r.ok === false) { $('autoError').hidden = false; $('autoError').textContent = r.message || 'Не удалось настроить PostgreSQL.'; }
      })
      .catch(() => { $('btnCreate').disabled = false; });
  };
</script>
</body>
</html>`;
}

/**
 * Показывает мастер и ждёт выбора пользователя. 'retry' — повторить
 * проверку (настройка выполнена или пользователь готов проверить сам),
 * 'quit' — выход из приложения.
 */
export function askWizard(req: WizardRequest): Promise<WizardChoice> {
  const instructionPath = join(req.appPath, 'resources', 'INSTALLATION.txt');
  const instructionExists = existsSync(instructionPath);
  const htmlFile = join(req.dataDir, 'first-run.html');
  writeFileSync(htmlFile, html(req, instructionExists), 'utf8');

  return new Promise<WizardChoice>((resolve) => {
    let settled = false;
    const win = new BrowserWindow({
      width: 640,
      height: 560,
      resizable: false,
      autoHideMenuBar: true,
      title: 'Первичная настройка',
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        preload: join(__dirname, 'first-run-preload.js'),
        spellcheck: false,
      },
    });

    const finish = (choice: WizardChoice): void => {
      if (settled) return;
      settled = true;
      ipcMain.removeHandler(CHANNEL);
      try {
        win.close();
      } catch {
        /* окно уже закрыто */
      }
      try {
        rmSync(htmlFile, { force: true });
      } catch {
        /* best effort */
      }
      resolve(choice);
    };

    ipcMain.handle(CHANNEL, (_event, payload: ActionPayload) => {
      if (payload.type === 'auto') {
        const result: InitResult = configureDatabase({
          appPath: req.appPath,
          secretsFile: req.secretsFile,
          superuser: payload.superuser,
          superPassword: payload.password,
        });
        if (result.step === 'ready') {
          finish('retry');
          return { ok: true };
        }
        return { ok: false, message: result.detail ?? 'Не удалось настроить PostgreSQL.' };
      }
      if (payload.type === 'check') {
        finish('retry');
        return { ok: true };
      }
      if (payload.type === 'open-instruction') {
        if (instructionExists) void shell.openPath(instructionPath);
        return { ok: true };
      }
      finish('quit');
      return { ok: true };
    });

    win.once('ready-to-show', () => {
      if (!process.env.DORMITORY_NO_WINDOW) win.show();
    });
    win.on('closed', () => {
      // закрытие крестиком — выход (иначе запуск продолжится без базы)
      finish('quit');
    });
    void win.loadFile(htmlFile);
  });
}
