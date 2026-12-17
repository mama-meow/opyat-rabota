import { jest } from '@jest/globals';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BadRequestException,
  NotFoundException,
  PayloadTooLargeException,
} from '@nestjs/common';
import type { PrismaService } from '../../src/backend/database/prisma.service';
import type { AuditService } from '../../src/backend/modules/audit/audit.service';
import {
  resolveRoomPhotoPath,
  RoomPhotosService,
  ROOM_PHOTOS_SUBDIR,
} from '../../src/backend/modules/rooms/room-photos.service';
import { MAX_ROOM_PHOTO_BYTES } from '../../src/backend/modules/rooms/dto/upload-room-photo.dto';
import type { AuthUser } from '../../src/shared/types/auth';

/**
 * Фотографии комнат (Э5, R-D-36/47/50): JSON+base64, png/jpeg/webp ≤ 10 МБ,
 * проверка сигнатуры, хранение в `<dataDir>/storage/room-photos/<roomId>/`,
 * один main на комнату, удаление фото — запись + файл.
 */

type Mock = ReturnType<typeof jest.fn>;

const ROOM_ID = '9a8b7c6d-5e4f-4321-8fed-000000000001';
const PHOTO_ID = '22222222-2222-4222-8222-222222222222';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PNG_BASE64 = PNG_BYTES.toString('base64');
const TEXT_BYTES = Buffer.from('это не изображение', 'utf8');

const actor: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  username: 'kp5_admin',
  fullName: 'KP5 Admin',
  role: 'ADMIN',
};

const DATA_DIR = join(tmpdir(), 'opencode', 'dormitory_stage5_photos');
let previousDataDir: string | undefined;

interface PhotosPrismaStub {
  room: { findUnique: Mock };
  roomPhoto: { findFirst: Mock; findMany: Mock };
  $transaction: Mock;
}

function setup(): {
  prisma: PhotosPrismaStub;
  tx: { roomPhoto: Record<string, Mock> };
  log: Mock;
  logInTx: Mock;
  service: RoomPhotosService;
} {
  const tx = {
    roomPhoto: {
      updateMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  };
  const prisma: PhotosPrismaStub = {
    room: { findUnique: jest.fn().mockResolvedValue({ id: ROOM_ID }) },
    roomPhoto: {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
    },
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) => {
    if (typeof arg === 'function') return (arg as (t: typeof tx) => unknown)(tx);
    return Promise.all(arg as Promise<unknown>[]);
  });

  const log = jest.fn();
  const logInTx = jest.fn();
  const audit = { log, logInTx } as unknown as AuditService;
  const service = new RoomPhotosService(prisma as unknown as PrismaService, audit);

  return { prisma, tx, log, logInTx, service };
}

function photoRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: PHOTO_ID,
    roomId: ROOM_ID,
    filePath: `${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}/photo.png`,
    originalFileName: 'фото.png',
    mimeType: 'image/png',
    sizeBytes: BigInt(PNG_BYTES.length),
    isMain: false,
    createdAt: new Date('2026-12-15T10:00:00.000Z'),
    ...overrides,
  };
}

beforeAll(() => {
  previousDataDir = process.env.DORMITORY_DATA_DIR;
  process.env.DORMITORY_DATA_DIR = DATA_DIR;
});

afterAll(() => {
  if (previousDataDir === undefined) delete process.env.DORMITORY_DATA_DIR;
  else process.env.DORMITORY_DATA_DIR = previousDataDir;
  rmSync(DATA_DIR, { recursive: true, force: true });
});

describe('room-photos (Э5): разрешение пути хранения (R-D-36)', () => {
  it('корректный путь собирается под <dataDir>/storage/room-photos/<roomId>/', () => {
    const abs = resolveRoomPhotoPath(`${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}/a.png`);
    expect(abs.startsWith(join(DATA_DIR, 'storage', ROOM_PHOTOS_SUBDIR, ROOM_ID))).toBe(true);
    expect(abs.endsWith('a.png')).toBe(true);
  });

  it('чужой префикс, «..», лишние/недостающие сегменты → 400', () => {
    for (const bad of [
      `documents/${ROOM_ID}/a.png`,
      `${ROOM_PHOTOS_SUBDIR}/../escape.png`,
      `${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}/../../a.png`,
      `${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}`,
      `${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}/sub/a.png`,
      'a/b.png',
    ]) {
      expect(() => resolveRoomPhotoPath(bad)).toThrow(BadRequestException);
    }
  });
});

describe('room-photos (Э5): загрузка (JSON + base64, R-D-42/47)', () => {
  it('неизвестная комната → 404, файл не создаётся', async () => {
    const { prisma, log, service } = setup();
    prisma.room.findUnique.mockResolvedValue(null);

    await expect(
      service.upload(ROOM_ID, { originalFileName: 'x.png', mimeType: 'image/png', data: PNG_BASE64 }, actor),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('небезопасное имя файла → 400 (нет записи и файла)', async () => {
    const { prisma, service } = setup();

    for (const originalFileName of ['../evil.png', 'a/b.png', 'con:png']) {
      await expect(
        service.upload(ROOM_ID, { originalFileName, mimeType: 'image/png', data: PNG_BASE64 }, actor),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(existsSync(join(DATA_DIR, 'storage', ROOM_PHOTOS_SUBDIR, ROOM_ID))).toBe(false);
  });

  it('пустые данные → 400', async () => {
    const { prisma, service } = setup();

    await expect(
      service.upload(ROOM_ID, { originalFileName: 'x.png', mimeType: 'image/png', data: '' }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('файл больше 10 МБ → 413 (R-D-36)', async () => {
    const { prisma, service } = setup();
    const tooBig = Buffer.alloc(MAX_ROOM_PHOTO_BYTES + 1, 0x41).toString('base64');

    await expect(
      service.upload(
        ROOM_ID,
        { originalFileName: 'big.png', mimeType: 'image/png', data: tooBig },
        actor,
      ),
    ).rejects.toBeInstanceOf(PayloadTooLargeException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(existsSync(join(DATA_DIR, 'storage', ROOM_PHOTOS_SUBDIR, ROOM_ID))).toBe(false);
  });

  it('содержимое не совпадает с заявленным типом → 400, файла нет', async () => {
    const { prisma, service } = setup();

    await expect(
      service.upload(
        ROOM_ID,
        { originalFileName: 'fake.png', mimeType: 'image/png', data: TEXT_BYTES.toString('base64') },
        actor,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(existsSync(join(DATA_DIR, 'storage', ROOM_PHOTOS_SUBDIR, ROOM_ID))).toBe(false);
  });

  it('успешная загрузка: файл на диске, метаданные в БД, аудит ROOM_PHOTO_UPLOAD', async () => {
    const { prisma, tx, log, service } = setup();
    // Строка в БД возвращает тот filePath, который реально сгенерировал сервис.
    tx.roomPhoto.create.mockImplementation(async (args: { data: Record<string, unknown> }) =>
      photoRow({ ...args.data }),
    );

    const out = await service.upload(
      ROOM_ID,
      { originalFileName: 'фото.png', mimeType: 'image/png', data: PNG_BASE64, description: 'Холл' },
      actor,
    );

    expect(out.data.filePath.startsWith(`${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}/`)).toBe(true);
    expect(out.data.filePath.endsWith('.png')).toBe(true);
    expect(out.data.sizeBytes).toBe(String(PNG_BYTES.length));
    expect(out.data.mimeType).toBe('image/png');
    expect(out.data.isMain).toBe(false);

    const abs = join(DATA_DIR, 'storage', ...out.data.filePath.split('/'));
    expect(existsSync(abs)).toBe(true);

    expect(tx.roomPhoto.create).toHaveBeenCalledWith({
      data: {
        roomId: ROOM_ID,
        filePath: out.data.filePath,
        originalFileName: 'фото.png',
        mimeType: 'image/png',
        sizeBytes: BigInt(PNG_BYTES.length),
        isMain: false,
      },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ROOM_PHOTO_UPLOAD', entityType: 'RoomPhoto' }),
    );
  });

  it('isMain=true снимает предыдущий main в той же транзакции', async () => {
    const { tx, service } = setup();
    tx.roomPhoto.create.mockResolvedValue(photoRow({ isMain: true }));

    const out = await service.upload(
      ROOM_ID,
      { originalFileName: 'главное.png', mimeType: 'image/png', data: PNG_BASE64, isMain: true },
      actor,
    );

    expect(out.data.isMain).toBe(true);
    expect(tx.roomPhoto.updateMany).toHaveBeenCalledWith({
      where: { roomId: ROOM_ID, isMain: true },
      data: { isMain: false },
    });
    expect(tx.roomPhoto.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ isMain: true }) }),
    );
  });
});

describe('room-photos (Э5): назначение главного и удаление', () => {
  it('setMain: { isMain: false } → 400 (снятие main не поддерживается)', async () => {
    const { tx, service } = setup();

    await expect(service.setMain(ROOM_ID, PHOTO_ID, { isMain: false }, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(tx.roomPhoto.update).not.toHaveBeenCalled();
  });

  it('setMain: фото не принадлежит комнате → 404', async () => {
    const { prisma, tx, service } = setup();
    prisma.roomPhoto.findFirst.mockResolvedValue(null);

    await expect(service.setMain(ROOM_ID, PHOTO_ID, { isMain: true }, actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.roomPhoto.update).not.toHaveBeenCalled();
  });

  it('setMain: предыдущий main снимается, новый устанавливается, пишется аудит', async () => {
    const { prisma, tx, log, service } = setup();
    prisma.roomPhoto.findFirst.mockResolvedValue(photoRow());
    tx.roomPhoto.update.mockResolvedValue(photoRow({ isMain: true }));

    const out = await service.setMain(ROOM_ID, PHOTO_ID, { isMain: true }, actor);

    expect(out.data.isMain).toBe(true);
    expect(tx.roomPhoto.updateMany).toHaveBeenCalledWith({
      where: { roomId: ROOM_ID, isMain: true, NOT: { id: PHOTO_ID } },
      data: { isMain: false },
    });
    expect(tx.roomPhoto.update).toHaveBeenCalledWith({
      where: { id: PHOTO_ID },
      data: { isMain: true },
    });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ROOM_PHOTO_SET_MAIN', entityType: 'RoomPhoto' }),
    );
  });

  it('remove: неизвестное фото → 404', async () => {
    const { prisma, tx, service } = setup();
    prisma.roomPhoto.findFirst.mockResolvedValue(null);

    await expect(service.remove(ROOM_ID, PHOTO_ID, actor)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(tx.roomPhoto.delete).not.toHaveBeenCalled();
  });

  it('remove: запись и файл удаляются, аудит — в той же транзакции', async () => {
    const { prisma, tx, logInTx, service } = setup();
    const filePath = `${ROOM_PHOTOS_SUBDIR}/${ROOM_ID}/to-delete.png`;
    const abs = join(DATA_DIR, 'storage', ...filePath.split('/'));
    mkdirSync(join(DATA_DIR, 'storage', ROOM_PHOTOS_SUBDIR, ROOM_ID), { recursive: true });
    writeFileSync(abs, PNG_BYTES);
    prisma.roomPhoto.findFirst.mockResolvedValue(photoRow({ filePath }));

    const out = await service.remove(ROOM_ID, PHOTO_ID, actor);

    expect(out.data).toEqual({ id: PHOTO_ID });
    expect(tx.roomPhoto.delete).toHaveBeenCalledWith({ where: { id: PHOTO_ID } });
    expect(logInTx).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'ROOM_PHOTO_DELETE', entityType: 'RoomPhoto' }),
    );
    expect(existsSync(abs)).toBe(false);
  });

  it('listForRoom: метаданные возвращаются строками (sizeBytes — string)', async () => {
    const { prisma, service } = setup();
    prisma.roomPhoto.findMany.mockResolvedValue([
      photoRow({ isMain: true }),
      photoRow({ id: '33333333-3333-4333-8333-333333333333', isMain: false }),
    ]);

    const photos = await service.listForRoom(ROOM_ID);

    expect(prisma.roomPhoto.findMany).toHaveBeenCalledWith({
      where: { roomId: ROOM_ID },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'desc' }],
    });
    expect(photos).toHaveLength(2);
    expect(photos[0].sizeBytes).toBe(String(PNG_BYTES.length));
    expect(photos.every((p) => typeof p.sizeBytes === 'string')).toBe(true);
    expect(photos.map((p) => p.isMain)).toEqual([true, false]);
  });
});
