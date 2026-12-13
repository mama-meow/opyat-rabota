import { jest } from '@jest/globals';
import { HealthController } from '../../src/backend/modules/health/health.controller';
import { HealthService } from '../../src/backend/modules/health/health.service';

describe('HealthController (КП-1)', () => {
  let controller: HealthController;
  const prisma = { $queryRaw: jest.fn() };
  const res = { status: jest.fn().mockReturnThis() };

  beforeEach(() => {
    jest.clearAllMocks();
    controller = new HealthController(new HealthService(prisma as never));
    process.env.APP_VERSION = '1.2.3';
  });

  it('БД доступна → 200, db=up, формат { data }', async () => {
    prisma.$queryRaw.mockResolvedValue([{ '?column?': 1 }]);

    const out = await controller.check(res as never);

    expect(out.data.status).toBe('ok');
    expect(out.data.db).toBe('up');
    expect(out.data.version).toBe('1.2.3');
    expect(res.status).toHaveBeenCalledWith(200);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings] = prisma.$queryRaw.mock.calls[0] as unknown as [TemplateStringsArray];
    expect(strings.join('')).toContain('SELECT 1');
  });

  it('БД недоступна → 503, db=down, без падения', async () => {
    prisma.$queryRaw.mockRejectedValue(new Error('ECONNREFUSED'));

    const out = await controller.check(res as never);

    expect(out.data.status).toBe('ok');
    expect(out.data.db).toBe('down');
    expect(res.status).toHaveBeenCalledWith(503);
  });

  it('ошибка Prisma не приводит к исключению наружу', async () => {
    prisma.$queryRaw.mockImplementation(() => {
      throw new Error('driver error');
    });

    await expect(controller.check(res as never)).resolves.toMatchObject({
      data: { db: 'down' },
    });
    expect(res.status).toHaveBeenCalledWith(503);
  });
});
