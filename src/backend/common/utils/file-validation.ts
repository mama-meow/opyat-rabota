/**
 * Общие проверки файлов (R-D-36): сигнатуры содержимого и безопасные имена.
 * Используются модулями документов студентов (Э4) и фотографий комнат (Э5).
 */

/** Проверка сигнатуры файла по MIME (безопасность: declared type ≠ content → 400). */
export function matchesMagicBytes(mime: string, bytes: Buffer): boolean {
  switch (mime) {
    case 'image/png':
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      );
    case 'image/jpeg':
      return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    case 'image/webp':
      return (
        bytes.length >= 12 &&
        bytes.toString('ascii', 0, 4) === 'RIFF' &&
        bytes.toString('ascii', 8, 12) === 'WEBP'
      );
    case 'application/pdf':
      return bytes.length >= 5 && bytes.toString('ascii', 0, 5) === '%PDF-';
    default:
      return false;
  }
}

/** Символы, запрещённые в именах файлов Windows (включая управляющие 0–31). */
const FORBIDDEN_NAME_CHARS = ['<', '>', ':', '"', '|', '?', '*'];

/** Имя файла не содержит путевых разделителей и «..» (ARCHITECTURE §6.6). */
export function isSafeOriginalFileName(name: string): boolean {
  if (!name || name.length > 200) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false;
  for (const ch of FORBIDDEN_NAME_CHARS) {
    if (name.includes(ch)) return false;
  }
  for (let i = 0; i < name.length; i += 1) {
    if (name.charCodeAt(i) < 32) return false;
  }
  return true;
}
