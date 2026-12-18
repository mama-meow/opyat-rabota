import { existsSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Разрешение пути к TTF-шрифту PDFKit (R-D-67, риск R4):
 * Roboto Regular (кириллица, Apache-2.0) лежит в `resources/fonts/`
 * репозитория; в рантайме — рядом с приложением (DORMITORY_RESOURCES_DIR
 * задаётся при упаковке — Э10).
 */
const FONT_FILE = 'Roboto-Regular.ttf';
const FONT_SUBPATH = join('resources', 'fonts', FONT_FILE);

export function resolveFontPath(): string {
  // `typeof` безопасен в ESM (Jest), где __dirname не объявлен
  const here = typeof __dirname === 'string' ? __dirname : null;
  const candidates: (string | null)[] = [
    process.env.DORMITORY_RESOURCES_DIR
      ? join(process.env.DORMITORY_RESOURCES_DIR, 'fonts', FONT_FILE)
      : null,
    process.env.DORMITORY_APP_PATH
      ? join(process.env.DORMITORY_APP_PATH, FONT_SUBPATH)
      : null,
    join(process.cwd(), FONT_SUBPATH),
    // dist/backend/modules/reports/export → корень репозитория
    here ? join(here, '..', '..', '..', '..', '..', FONT_SUBPATH) : null,
  ];

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  throw new Error(
    `Не найден шрифт для PDF (${FONT_FILE}). Ожидался файл: ${FONT_SUBPATH} ` +
      'в каталоге приложения. Переустановите приложение или восстановите каталог resources/fonts.',
  );
}
