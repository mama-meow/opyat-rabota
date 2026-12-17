import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import {
  ArgumentsHost,
  HttpException,
  ValidationPipe,
} from '@nestjs/common';
import { AllExceptionsFilter } from '../../src/backend/common/filters/all-exceptions.filter';
import { CreateDormitoryDto } from '../../src/backend/modules/dormitories/dto/create-dormitory.dto';
import { CreateBuildingDto } from '../../src/backend/modules/buildings/dto/create-building.dto';
import { CreateFloorDto } from '../../src/backend/modules/floors/dto/create-floor.dto';
import { CreateRoomDto } from '../../src/backend/modules/rooms/dto/create-room.dto';
import { UpdateRoomDto } from '../../src/backend/modules/rooms/dto/update-room.dto';
import {
  ALLOWED_ROOM_PHOTO_MIME_TYPES,
  MAX_ROOM_PHOTO_BYTES,
  UploadRoomPhotoDto,
} from '../../src/backend/modules/rooms/dto/upload-room-photo.dto';
import { SetRoomPhotoMainDto } from '../../src/backend/modules/rooms/dto/set-room-photo-main.dto';

/**
 * Валидация DTO этапа Э5 (API §16.4–16.7): те же опции ValidationPipe,
 * что регистрируются в main.ts (whitelist + forbidNonWhitelisted).
 * Ключевое правило §7.4 ТЗ: `occupancy` не входит ни в один DTO —
 * занятость вычисляется Backend'ом.
 */

const FLOOR_ID = '3f1d2a5c-9b7e-4c21-8a34-1f2e3d4c5b6a';
const DORMITORY_ID = '7c9e6d5a-1b2f-4a80-9d3e-5b6c7d8e9f00';

const PIPE_OPTIONS = { whitelist: true, forbidNonWhitelisted: true, transform: true } as const;

async function validateDto<T extends object>(
  metatype: new () => T,
  payload: Record<string, unknown>,
): Promise<ValidationError[]> {
  const instance = plainToInstance(metatype, payload);
  return validate(instance, { whitelist: true, forbidNonWhitelisted: true });
}

function constraintKeys(errors: ValidationError[], property: string): string[] {
  return errors
    .filter((e) => e.property === property)
    .flatMap((e) => Object.keys(e.constraints ?? {}));
}

describe('structures (Э5): DTO общежитий и корпусов (API §16.4–16.5)', () => {
  it('CreateDormitoryDto: валидный объект проходит', async () => {
    const errors = await validateDto(CreateDormitoryDto, {
      name: '  Общежитие №1  ',
      address: 'ул. Университетская, 1',
    });
    expect(errors).toEqual([]);
  });

  it('CreateDormitoryDto: пустое имя и превышение длины → ошибки', async () => {
    const empty = await validateDto(CreateDormitoryDto, { name: '   ' });
    expect(constraintKeys(empty, 'name')).toContain('isNotEmpty');

    const tooLong = await validateDto(CreateDormitoryDto, { name: 'а'.repeat(201) });
    expect(constraintKeys(tooLong, 'name')).toContain('maxLength');
  });

  it('CreateBuildingDto: ссылка на общежитие обязательна и должна быть UUID', async () => {
    const missing = await validateDto(CreateBuildingDto, { name: 'Корпус А' });
    expect(constraintKeys(missing, 'dormitoryId')).toContain('isUuid');

    const bad = await validateDto(CreateBuildingDto, { dormitoryId: 'не-uuid', name: 'Корпус А' });
    expect(constraintKeys(bad, 'dormitoryId')).toContain('isUuid');
  });

  it('CreateBuildingDto: статус только ACTIVE|INACTIVE (Q-ROOM-03)', async () => {
    const ok = await validateDto(CreateBuildingDto, {
      dormitoryId: DORMITORY_ID,
      name: 'Корпус А',
      status: 'INACTIVE',
    });
    expect(ok).toEqual([]);

    const bad = await validateDto(CreateBuildingDto, {
      dormitoryId: DORMITORY_ID,
      name: 'Корпус А',
      status: 'DEMOLISHED',
    });
    expect(constraintKeys(bad, 'status')).toContain('isIn');
  });

  it('CreateBuildingDto: floorCount — вычисляемое поле, в DTO не принимается (R-D-32)', async () => {
    const errors = await validateDto(CreateBuildingDto, {
      dormitoryId: DORMITORY_ID,
      name: 'Корпус Б',
      floorCount: 5,
    });
    expect(constraintKeys(errors, 'floorCount')).toContain('whitelistValidation');
    expect(errors.find((e) => e.property === 'floorCount')?.constraints?.whitelistValidation).toBe(
      'property floorCount should not exist',
    );
  });

  it('CreateFloorDto: номер этажа ≥ 1, строка-число приводится к числу', async () => {
    const zero = await validateDto(CreateFloorDto, {
      buildingId: DORMITORY_ID,
      floorNumber: 0,
    });
    expect(constraintKeys(zero, 'floorNumber')).toContain('min');

    const ok = await validateDto(CreateFloorDto, {
      buildingId: DORMITORY_ID,
      floorNumber: '3',
    });
    expect(ok).toEqual([]);
  });
});

describe('structures (Э5): DTO комнат (API §16.7)', () => {
  const validRoom = { floorId: FLOOR_ID, number: '101', capacity: 4 };

  it('CreateRoomDto: валидный объект проходит', async () => {
    expect(await validateDto(CreateRoomDto, validRoom)).toEqual([]);
  });

  it('CreateRoomDto: capacity ≥ 1 и целое число (CHECK БД дублируется в DTO)', async () => {
    const zero = await validateDto(CreateRoomDto, { ...validRoom, capacity: 0 });
    expect(constraintKeys(zero, 'capacity')).toContain('min');

    const fraction = await validateDto(CreateRoomDto, { ...validRoom, capacity: 1.5 });
    expect(constraintKeys(fraction, 'capacity')).toContain('isInt');

    const negative = await validateDto(CreateRoomDto, { ...validRoom, capacity: -3 });
    expect(constraintKeys(negative, 'capacity')).toContain('min');
  });

  it('CreateRoomDto: condition только AVAILABLE|MAINTENANCE|CLOSED [D1]', async () => {
    const ok = await validateDto(CreateRoomDto, { ...validRoom, condition: 'MAINTENANCE' });
    expect(ok).toEqual([]);

    const bad = await validateDto(CreateRoomDto, { ...validRoom, condition: 'RENOVATION' });
    expect(constraintKeys(bad, 'condition')).toContain('isIn');
  });

  it('CreateRoomDto: номер комнаты обязателен и не длиннее 20 символов', async () => {
    const blank = await validateDto(CreateRoomDto, { ...validRoom, number: '  ' });
    expect(constraintKeys(blank, 'number')).toContain('isNotEmpty');

    const long = await validateDto(CreateRoomDto, { ...validRoom, number: 'x'.repeat(21) });
    expect(constraintKeys(long, 'number')).toContain('maxLength');
  });

  it('CreateRoomDto: ручное occupancy отклоняется (whitelist, §7.4 ТЗ)', async () => {
    const errors = await validateDto(CreateRoomDto, { ...validRoom, occupancy: 'FULL' });
    expect(constraintKeys(errors, 'occupancy')).toContain('whitelistValidation');
    expect(errors.find((e) => e.property === 'occupancy')?.constraints?.whitelistValidation).toBe(
      'property occupancy should not exist',
    );
  });

  it('UpdateRoomDto: ручное occupancy тоже отклоняется', async () => {
    const errors = await validateDto(UpdateRoomDto, { capacity: 2, occupancy: 'AVAILABLE' });
    expect(constraintKeys(errors, 'occupancy')).toContain('whitelistValidation');
    expect(constraintKeys(errors, 'capacity')).toEqual([]);
  });

  it('UpdateRoomDto: condition и capacity валидируются как в Create', async () => {
    expect(constraintKeys(await validateDto(UpdateRoomDto, { condition: 'BROKEN' }), 'condition'))
      .toContain('isIn');
    expect(constraintKeys(await validateDto(UpdateRoomDto, { capacity: 0 }), 'capacity'))
      .toContain('min');
  });
});

describe('structures (Э5): DTO фотографий (R-D-36/47/50)', () => {
  const validPhoto = {
    originalFileName: 'фото.png',
    mimeType: 'image/png',
    data: 'iVBORw0KGgo=',
  };

  it('лимиты: только png/jpeg/webp и ≤ 10 МБ', () => {
    expect([...ALLOWED_ROOM_PHOTO_MIME_TYPES]).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(MAX_ROOM_PHOTO_BYTES).toBe(10 * 1024 * 1024);
  });

  it('UploadRoomPhotoDto: валидный объект проходит', async () => {
    expect(await validateDto(UploadRoomPhotoDto, validPhoto)).toEqual([]);
  });

  it('UploadRoomPhotoDto: недопустимый MIME → ошибка (pdf — только для документов)', async () => {
    const errors = await validateDto(UploadRoomPhotoDto, {
      ...validPhoto,
      mimeType: 'application/pdf',
    });
    expect(constraintKeys(errors, 'mimeType')).toContain('isIn');
  });

  it('UploadRoomPhotoDto: непустой корректный base64 обязателен', async () => {
    const empty = await validateDto(UploadRoomPhotoDto, { ...validPhoto, data: '' });
    expect(constraintKeys(empty, 'data')).toContain('isNotEmpty');

    const broken = await validateDto(UploadRoomPhotoDto, { ...validPhoto, data: '***не-base64***' });
    expect(constraintKeys(broken, 'data')).toContain('isBase64');
  });

  it('UploadRoomPhotoDto: имя файла обязательно и ≤ 200 символов (R-D-36)', async () => {
    const blank = await validateDto(UploadRoomPhotoDto, { ...validPhoto, originalFileName: '' });
    expect(constraintKeys(blank, 'originalFileName')).toContain('isNotEmpty');

    const long = await validateDto(UploadRoomPhotoDto, {
      ...validPhoto,
      originalFileName: 'а'.repeat(201),
    });
    expect(constraintKeys(long, 'originalFileName')).toContain('maxLength');
  });

  it('UploadRoomPhotoDto: isMain — строго булево', async () => {
    const ok = await validateDto(UploadRoomPhotoDto, { ...validPhoto, isMain: true });
    expect(ok).toEqual([]);

    const bad = await validateDto(UploadRoomPhotoDto, { ...validPhoto, isMain: 'true' });
    expect(constraintKeys(bad, 'isMain')).toContain('isBoolean');
  });

  it('SetRoomPhotoMainDto: поддерживается только { isMain: true }', async () => {
    expect(await validateDto(SetRoomPhotoMainDto, { isMain: true })).toEqual([]);

    const bad = await validateDto(SetRoomPhotoMainDto, { isMain: 'true' });
    expect(constraintKeys(bad, 'isMain')).toContain('isBoolean');
  });
});

interface MockResponse {
  headersSent: boolean;
  status: (code: number) => MockResponse;
  json: (body: Record<string, unknown>) => void;
}

describe('structures (Э5): occupancy в DTO → 422 (API §16.7, ТЗ §7.4)', () => {
  const pipe = new ValidationPipe(PIPE_OPTIONS);
  const filter = new AllExceptionsFilter();

  async function runPipe(payload: Record<string, unknown>): Promise<unknown> {
    try {
      await pipe.transform(payload, { type: 'body', metatype: CreateRoomDto, data: undefined });
      return undefined;
    } catch (e) {
      return e;
    }
  }

  function catchThroughFilter(exception: unknown): { status: number; body: Record<string, unknown> } {
    let capturedStatus = 0;
    let capturedBody: Record<string, unknown> = {};
    const res: MockResponse = {
      headersSent: false,
      status: (code: number) => {
        capturedStatus = code;
        return res;
      },
      json: (body: Record<string, unknown>) => {
        capturedBody = body;
      },
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ method: 'POST', url: '/api/v1/rooms' }),
      }),
    } as unknown as ArgumentsHost;

    filter.catch(exception, host);

    return { status: capturedStatus, body: capturedBody };
  }

  it('ручное поле occupancy → 422 BUSINESS_RULE_VIOLATION, а не 400', async () => {
    const exception = await runPipe({
      floorId: FLOOR_ID,
      number: '101',
      capacity: 4,
      occupancy: 'FULL',
    });
    expect(exception).toBeInstanceOf(HttpException);

    const { status, body } = catchThroughFilter(exception);
    expect(status).toBe(422);
    const error = body.error as { code: string; message: string; details?: unknown };
    expect(error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(error.message).toContain('Занятость');
    expect(error.details).toEqual(['property occupancy should not exist']);
  });

  it('прочие неизвестные поля остаются 400 VALIDATION_ERROR', async () => {
    const exception = await runPipe({
      floorId: FLOOR_ID,
      number: '101',
      capacity: 4,
      floorCount: 5,
    });
    expect(exception).toBeInstanceOf(HttpException);

    const { status, body } = catchThroughFilter(exception);
    expect(status).toBe(400);
    expect((body.error as { code: string }).code).toBe('VALIDATION_ERROR');
  });

  it('валидная комната проходит пайплайн без исключений', async () => {
    await expect(runPipe({ floorId: FLOOR_ID, number: '101', capacity: 4 })).resolves.toBeUndefined();
  });
});
