import {
  BadRequestException,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PrismaService } from '../../database/prisma.service';
import { withDbErrors } from '../../database/db-errors';
import { withTransaction } from '../../database/transactions';
import { getDataDir } from '../../config/env';
import { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../../../shared/types/auth';
import type { StudentDocumentItem } from '../../../shared/types/students';
import type { UploadStudentDocumentDto } from './dto/upload-document.dto';

/** Лимит файла (R-D-36): png/jpeg/webp/pdf ≤ 10 МБ. */
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** Подкаталог хранения относительно `<dataDir>/storage/` (DATABASE_DESIGN §8.5). */
export const DOCUMENTS_SUBDIR = 'student-documents';

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

/**
 * Проверка сигнатуры файла по MIME (безопасность: declared type ≠ content → 400).
 * Возвращает true, если содержимое соответствует типу.
 */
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

/** Имя файла не содержит путевых разделителей и «..» (ARCHITECTURE §6.6). */
export function isSafeOriginalFileName(name: string): boolean {
  if (!name || name.length > 200) return false;
  if (name.includes('/') || name.includes('\\') || name.includes('..')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[<>:"|?*\u0000-\u001f]/.test(name)) return false;
  return true;
}

/** Абсолютный путь файла документов по относительному пути из БД. */
export function resolveDocumentPath(relativePath: string): string {
  const parts = relativePath.split('/').filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some((p) => p === '.' || p === '..') ||
    parts[0] !== DOCUMENTS_SUBDIR
  ) {
    throw new BadRequestException('Некорректный путь документа.');
  }
  return join(getDataDir(), 'storage', ...parts);
}

function toView(row: {
  id: string;
  studentId: string;
  filePath: string;
  originalFileName: string;
  mimeType: string;
  sizeBytes: bigint;
  description: string | null;
  createdAt: Date;
}): StudentDocumentItem {
  return {
    id: row.id,
    studentId: row.studentId,
    filePath: row.filePath,
    originalFileName: row.originalFileName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes.toString(),
    description: row.description,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Документы студентов (API §16.3, Q-DOC-03/04, R-D-36/42/43):
 * upload — только ADMIN (проверяется RolesGuard на маршруте),
 * хранение — `<dataDir>/storage/student-documents/<studentId>/<uuid>.<ext>`,
 * безопасные имена, лимит 10 МБ, проверка сигнатуры.
 */
@Injectable()
export class StudentDocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(studentId: string): Promise<{ data: StudentDocumentItem[] }> {
    await this.mustStudentExist(studentId);
    const rows = await this.prisma.studentDocument.findMany({
      where: { studentId },
      orderBy: { createdAt: 'desc' },
    });
    return { data: rows.map(toView) };
  }

  async upload(
    studentId: string,
    dto: UploadStudentDocumentDto,
    actor: AuthUser,
  ): Promise<{ data: StudentDocumentItem }> {
    await this.mustStudentExist(studentId);

    if (!isSafeOriginalFileName(dto.originalFileName)) {
      throw new BadRequestException('Недопустимое имя файла.');
    }

    const bytes = Buffer.from(dto.data, 'base64');
    if (bytes.length === 0) {
      throw new BadRequestException('Пустой файл.');
    }
    if (bytes.length > MAX_DOCUMENT_BYTES) {
      throw new PayloadTooLargeException('Файл превышает лимит 10 МБ.');
    }
    if (!matchesMagicBytes(dto.mimeType, bytes)) {
      throw new BadRequestException('Содержимое файла не соответствует заявленному типу.');
    }

    const ext = EXTENSION_BY_MIME[dto.mimeType];
    const fileName = `${randomUUID()}${ext}`;
    const relativePath = `${DOCUMENTS_SUBDIR}/${studentId}/${fileName}`;
    const absolutePath = resolveDocumentPath(relativePath);

    await mkdir(join(getDataDir(), 'storage', DOCUMENTS_SUBDIR, studentId), { recursive: true });
    await writeFile(absolutePath, bytes);

    let row;
    try {
      row = await withDbErrors(() =>
        this.prisma.studentDocument.create({
          data: {
            studentId,
            filePath: relativePath,
            originalFileName: dto.originalFileName,
            mimeType: dto.mimeType,
            sizeBytes: BigInt(bytes.length),
            description: dto.description ?? null,
          },
        }),
      );
    } catch (e) {
      // Сбой записи в БД не должен оставлять файл-сироту
      await unlink(absolutePath).catch(() => undefined);
      throw e;
    }

    await this.audit.log({
      userId: actor.id,
      action: 'STUDENT_DOCUMENT_UPLOAD',
      entityType: 'StudentDocument',
      entityId: row.id,
      newValues: {
        studentId,
        originalFileName: row.originalFileName,
        mimeType: row.mimeType,
        sizeBytes: bytes.length,
      },
      description: 'Загрузка документа студента',
    });

    return { data: toView(row) };
  }

  /** Удаление документа — только ADMIN (R-D-43): запись + файл. */
  async remove(
    studentId: string,
    documentId: string,
    actor: AuthUser,
  ): Promise<{ data: { id: string } }> {
    const row = await this.prisma.studentDocument.findFirst({
      where: { id: documentId, studentId },
    });
    if (!row) throw new NotFoundException('Документ не найден.');

    await withTransaction(this.prisma, async (tx) => {
      await tx.studentDocument.delete({ where: { id: documentId } });
      await this.audit.logInTx(tx, {
        userId: actor.id,
        action: 'STUDENT_DOCUMENT_DELETE',
        entityType: 'StudentDocument',
        entityId: documentId,
        previousValues: {
          studentId,
          originalFileName: row.originalFileName,
          mimeType: row.mimeType,
          sizeBytes: Number(row.sizeBytes),
        },
        description: 'Удаление документа студента',
      });
    });

    try {
      await unlink(resolveDocumentPath(row.filePath));
    } catch {
      /* файла может уже не быть — запись удалена, это главное */
    }

    return { data: { id: documentId } };
  }

  private async mustStudentExist(studentId: string): Promise<void> {
    const student = await this.prisma.student.findUnique({
      where: { id: studentId },
      select: { id: true },
    });
    if (!student) throw new NotFoundException('Студент не найден.');
  }
}
