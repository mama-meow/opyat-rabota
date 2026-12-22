import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useAuth } from '@/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { ApiError, createFirstAdmin } from '@/services/auth';

/**
 * Setup первого администратора (API §16.1): показывается, пока в БД
 * нет пользователей; после создания — автоматический вход.
 * Обвязка окном setup-wizard Electron — Э10 (R-D-37).
 */
export function SetupPage() {
  const { login, completeSetup } = useAuth();
  const navigate = useNavigate();

  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setError(null);

    const uname = username.trim();
    if (uname.length < 3 || uname.length > 64) {
      setError('Имя пользователя — от 3 до 64 символов.');
      return;
    }
    if (password.length < 8) {
      setError('Пароль — не менее 8 символов.');
      return;
    }
    if (password !== confirm) {
      setError('Пароли не совпадают.');
      return;
    }

    setPending(true);
    try {
      await createFirstAdmin({
        username: uname,
        password,
        fullName: fullName.trim() || undefined,
      });
      // Режим setup снимаем до входа: роутер иначе вернул бы обратно на /setup
      completeSetup();
      await login(uname, password);
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Сервер недоступен. Повторите попытку позже.');
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center bg-slate-50 p-6">
      <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="mb-6 flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-slate-900" />
          <div>
            <div className="text-sm font-semibold leading-tight">Первый запуск</div>
            <div className="text-xs text-slate-500">Создание администратора системы</div>
          </div>
        </div>

        <p className="mb-4 text-sm text-slate-600">
          В базе данных ещё нет учётных записей. Создайте первого администратора — им вы войдёте в
          систему.
        </p>

        <form onSubmit={(e) => void onSubmit(e)} className="space-y-4">
          <div>
            <label htmlFor="su-username" className="mb-1 block text-sm font-medium text-slate-700">
              Имя пользователя
            </label>
            <input
              id="su-username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
            />
          </div>

          <div>
            <label htmlFor="su-fullname" className="mb-1 block text-sm font-medium text-slate-700">
              ФИО <span className="text-slate-400">(необязательно)</span>
            </label>
            <input
              id="su-fullname"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
            />
          </div>

          <div>
            <label htmlFor="su-password" className="mb-1 block text-sm font-medium text-slate-700">
              Пароль
            </label>
            <input
              id="su-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
            />
          </div>

          <div>
            <label htmlFor="su-confirm" className="mb-1 block text-sm font-medium text-slate-700">
              Повторите пароль
            </label>
            <input
              id="su-confirm"
              type="password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              autoComplete="new-password"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:border-slate-900 focus:ring-1 focus:ring-slate-900"
            />
          </div>

          {error && (
            <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}

          <Button type="submit" className="w-full" disabled={pending}>
            {pending ? 'Создание…' : 'Создать администратора'}
          </Button>
        </form>
      </div>
    </div>
  );
}
