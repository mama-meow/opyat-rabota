import {
  Building2,
  ClipboardList,
  Home,
  LayoutDashboard,
  LogOut,
  Settings,
  Users,
  Wallet,
  FileText,
  ShieldCheck,
} from 'lucide-react';
import { NavLink, Outlet } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useBackendStatus } from '@/hooks/useBackendStatus';
import { cn } from '@/lib/utils';

const NAV_ITEMS = [
  { to: '/', label: 'Главная', icon: LayoutDashboard },
  { to: '/students', label: 'Студенты', icon: Users },
  { to: '/rooms', label: 'Корпуса и комнаты', icon: Building2 },
  { to: '/accommodations', label: 'Заселение', icon: Home },
  { to: '/finance', label: 'Финансы', icon: Wallet },
  { to: '/reports', label: 'Отчёты', icon: FileText },
  { to: '/users', label: 'Пользователи', icon: ShieldCheck },
  { to: '/audit', label: 'Журнал действий', icon: ClipboardList },
  { to: '/settings', label: 'Настройки', icon: Settings },
];

function StatusBadge() {
  const status = useBackendStatus();

  const config: Record<string, { label: string; className: string }> = {
    up:
      status.db === 'up'
        ? { label: 'Система готова', className: 'bg-emerald-100 text-emerald-800' }
        : { label: 'PostgreSQL недоступен', className: 'bg-amber-100 text-amber-800' },
    starting: { label: 'Запуск…', className: 'bg-slate-200 text-slate-700' },
    down: { label: 'Backend недоступен', className: 'bg-amber-100 text-amber-800' },
    error: { label: 'Ошибка запуска', className: 'bg-red-100 text-red-800' },
  };

  const { label, className } = config[status.state] ?? config.starting;

  return (
    <div className="flex items-center gap-2">
      <span
        className={cn('rounded-full px-3 py-1 text-xs font-medium', className)}
        title={status.message}
      >
        {label}
      </span>
      {status.state !== 'up' && window.dormitoryApi && (
        <Button
          className="h-7 px-3 text-xs"
          onClick={() => {
            void window.dormitoryApi.backend.retry();
          }}
        >
          Повторить
        </Button>
      )}
    </div>
  );
}

export function AppLayout() {
  return (
    <div className="flex h-full">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-4">
          <Home className="h-6 w-6 text-slate-900" />
          <div>
            <div className="text-sm font-semibold leading-tight">Общежитие</div>
            <div className="text-xs text-slate-500">Управление</div>
          </div>
        </div>
        <nav className="flex-1 overflow-y-auto px-2 py-3">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              end={to === '/'}
              className={({ isActive }) =>
                cn(
                  'mb-1 flex items-center gap-2 rounded-md px-3 py-2 text-sm transition-colors',
                  isActive
                    ? 'bg-slate-900 font-medium text-white'
                    : 'text-slate-700 hover:bg-slate-100',
                )
              }
            >
              <Icon className="h-4 w-4 shrink-0" />
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-slate-200 p-3">
          <Button className="w-full justify-start text-slate-700" disabled>
            <LogOut className="h-4 w-4" />
            Выйти
          </Button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-6">
          <div className="text-sm font-medium text-slate-600">
            Dormitory Management System — Этап 1 (каркас)
          </div>
          <StatusBadge />
        </header>
        <main className="flex-1 overflow-y-auto p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
