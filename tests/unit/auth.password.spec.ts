import { compare, hash } from 'bcryptjs';

/**
 * Хеширование паролей — bcryptjs (Q-TECH-01/R-D-11), КП-3.
 */
describe('bcryptjs: hash/verify', () => {
  const password = 'AdminPass123';

  it('hash возвращает bcrypt-хеш с солью', async () => {
    const h = await hash(password, 10);
    expect(h).toMatch(/^\$2[aby]\$\d{2}\$/);
    expect(h).not.toContain(password);
  });

  it('один и тот же пароль даёт разные хеши (уникальная соль)', async () => {
    const [a, b] = await Promise.all([hash(password, 10), hash(password, 10)]);
    expect(a).not.toBe(b);
  });

  it('compare подтверждает верный пароль', async () => {
    const h = await hash(password, 10);
    await expect(compare(password, h)).resolves.toBe(true);
  });

  it('compare отклоняет неверный пароль', async () => {
    const h = await hash(password, 10);
    await expect(compare('WrongPass1', h)).resolves.toBe(false);
  });

  it('compare отклоняет пустой пароль и чужой хеш', async () => {
    const h = await hash(password, 10);
    await expect(compare('', h)).resolves.toBe(false);
    await expect(compare(password, 'not-a-bcrypt-hash')).resolves.toBe(false);
  });
});
