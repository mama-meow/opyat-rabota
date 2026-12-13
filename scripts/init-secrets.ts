/**
 * Создание каталогов данных и secrets.env при первом запуске
 * (Q-SEC-01/R-D-17). Используется: `npm run secrets:init`.
 */
import { ensureDataDirs, ensureSecrets, getDataDir } from '../electron/secrets';

try {
  const dataDir = getDataDir();
  ensureDataDirs(dataDir);
  const result = ensureSecrets(dataDir);
  if (result.created) {
    console.log(`Создан файл секретов: ${result.path}`);
  } else {
    console.log(`Файл секретов уже существует: ${result.path}`);
  }
  console.log(`Каталог данных: ${dataDir}`);
} catch (e) {
  console.error((e as Error).message);
  process.exit(1);
}
