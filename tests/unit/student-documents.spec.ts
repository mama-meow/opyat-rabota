import {
  isSafeOriginalFileName,
  matchesMagicBytes,
} from '../../src/backend/modules/students/documents.service';
import { ALLOWED_DOCUMENT_MIME_TYPES } from '../../src/backend/modules/students/dto/upload-document.dto';

/** Контентные сигнатуры (R-D-36: png/jpeg/webp/pdf). */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x24, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from([0x00, 0x00, 0x00, 0x00]),
]);
const PDF = Buffer.from('%PDF-1.7\n%', 'ascii');
const TEXT = Buffer.from('просто текст', 'utf8');

describe('students/documents (Э4): сигнатуры файлов (R-D-36)', () => {
  it('допустимые MIME перечислены в whitelist', () => {
    expect([...ALLOWED_DOCUMENT_MIME_TYPES]).toEqual([
      'image/png',
      'image/jpeg',
      'image/webp',
      'application/pdf',
    ]);
  });

  it('корректное содержимое распознаётся', () => {
    expect(matchesMagicBytes('image/png', PNG)).toBe(true);
    expect(matchesMagicBytes('image/jpeg', JPEG)).toBe(true);
    expect(matchesMagicBytes('image/webp', WEBP)).toBe(true);
    expect(matchesMagicBytes('application/pdf', PDF)).toBe(true);
  });

  it('объявление типа, не соответствующее содержимому → отказ', () => {
    expect(matchesMagicBytes('image/png', TEXT)).toBe(false);
    expect(matchesMagicBytes('image/jpeg', PNG)).toBe(false);
    expect(matchesMagicBytes('application/pdf', JPEG)).toBe(false);
    expect(matchesMagicBytes('image/webp', PDF)).toBe(false);
    expect(matchesMagicBytes('image/png', Buffer.alloc(4))).toBe(false);
  });

  it('неизвестный MIME → отказ', () => {
    expect(matchesMagicBytes('text/plain', TEXT)).toBe(false);
    expect(matchesMagicBytes('application/octet-stream', PDF)).toBe(false);
  });
});

describe('students/documents (Э4): безопасные имена файлов', () => {
  it('обычные имена проходят', () => {
    expect(isSafeOriginalFileName('паспорт.jpg')).toBe(true);
    expect(isSafeOriginalFileName('doc-scan-01.pdf')).toBe(true);
  });

  it('путь и спецсимволы отклоняются', () => {
    expect(isSafeOriginalFileName('../evil.pdf')).toBe(false);
    expect(isSafeOriginalFileName('a/b.pdf')).toBe(false);
    expect(isSafeOriginalFileName('a\\b.pdf')).toBe(false);
    expect(isSafeOriginalFileName('')).toBe(false);
    expect(isSafeOriginalFileName('con:txt')).toBe(false);
    expect(isSafeOriginalFileName('a<b>.pdf')).toBe(false);
    expect(isSafeOriginalFileName('x'.repeat(201))).toBe(false);
  });
});
