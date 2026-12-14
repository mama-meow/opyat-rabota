import { useQuery } from '@tanstack/react-query';
import { API_PREFIX } from '@shared/constants/api';
import type { HealthData } from '@shared/types/health';
import { useAuth } from '@/auth/AuthContext';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { apiRequest, unwrapData } from '@/services/api';

const ROLE_LABELS: Record<string, string> = {
  ADMIN: 'Администратор',
  COMMANDANT: 'Комендант',
};

async function fetchHealth(): Promise<HealthData> {
  const result = await apiRequest({ method: 'GET', path: `${API_PREFIX}/health` });
  const data = unwrapData<HealthData>(result);
  if (!data) throw new Error('Health недоступен');
  return data;
}

function Card({ title, value, hint }: { title: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</div>
      <div className="mt-2 text-2xl font-semibold text-slate-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function HomePage() {
  const status = useBackendStatus();
  const { user } = useAuth();
  const { data, isLoading, error } = useQuery({
    queryKey: ['health'],
    queryFn: fetchHealth,
    refetchInterval: 30_000,
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">Главная</h1>
        <p className="mt-1 text-sm text-slate-500">
          Этапы 1–3 готовы (каркас, схема БД, авторизация). Бизнес-разделы — на Этапах 4–9.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card
          title="Backend"
          value={
            status.state === 'up'
              ? 'Запущен'
              : status.state === 'starting'
                ? 'Запуск…'
                : 'Недоступен'
          }
          hint={status.message}
        />
        <Card
          title="PostgreSQL"
          value={isLoading ? 'Проверка…' : data?.db === 'up' ? 'Подключена' : 'Недоступна'}
          hint={
            error instanceof Error
              ? 'Health недоступен'
              : data?.db === 'down'
                ? 'Запустите службу PostgreSQL и нажмите «Повторить»'
                : undefined
          }
        />
        <Card title="Версия API" value={data?.version ?? '—'} hint={`Порт 3200 · ${API_PREFIX}`} />
      </div>

      {user && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600 shadow-sm">
          <div className="font-medium text-slate-900">Текущий пользователь</div>
          <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <span className="text-slate-500">Имя пользователя:</span>
            <span>{user.username}</span>
            <span className="text-slate-500">ФИО:</span>
            <span>{user.fullName || '—'}</span>
            <span className="text-slate-500">Роль:</span>
            <span>{ROLE_LABELS[user.role] ?? user.role}</span>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600 shadow-sm">
        <div className="font-medium text-slate-900">Статус подключения (IPC)</div>
        <div className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
          <span className="text-slate-500">Состояние:</span>
          <span>{status.state}</span>
          <span className="text-slate-500">Сообщение:</span>
          <span>{status.message ?? '—'}</span>
          <span className="text-slate-500">Версия Backend:</span>
          <span>{status.version ?? '—'}</span>
        </div>
      </div>
    </div>
  );
}
