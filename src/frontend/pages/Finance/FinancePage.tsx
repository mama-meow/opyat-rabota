import { useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { AnalyticsSection } from './AnalyticsSection';
import { ChargesTab } from './ChargesTab';
import { PaymentsTab } from './PaymentsTab';
import { TariffsTab } from './TariffsTab';
import { AdjustmentsTab } from './AdjustmentsTab';
import { PeriodsTab } from './PeriodsTab';

type TabKey = 'charges' | 'payments' | 'tariffs' | 'adjustments' | 'periods';

/**
 * Страница «Финансы» (ТЗ §9, этап Э7): вкладки начислений/платежей
 * доступны A/C, тарифы/корректировки — только A (R-D-59, скрытие UI не
 * защита — права проверяет Backend); аналитика — только A (R-D-61).
 */
export function FinancePage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';

  const [tab, setTab] = useState<TabKey>('charges');

  const tabs: Array<{ key: TabKey; label: string }> = [
    { key: 'charges', label: 'Начисления' },
    { key: 'payments', label: 'Платежи' },
    ...(isAdmin
      ? [
          { key: 'tariffs' as TabKey, label: 'Тарифы' },
          { key: 'adjustments' as TabKey, label: 'Корректировки' },
        ]
      : []),
    { key: 'periods', label: 'Периоды' },
  ];

  return (
    <div className="mx-auto max-w-7xl px-4 py-6">
      <div className="mb-4 flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">Финансы</h1>
        <p className="text-sm text-slate-500">
          Валюта: рубли (RUB) · суммы с двумя знаками
        </p>
      </div>

      {isAdmin && <AnalyticsSection />}

      <div className="mb-4 flex gap-1 border-b border-slate-200">
        {tabs.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setTab(item.key)}
            className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium ${
              tab === item.key
                ? 'border-slate-900 text-slate-900'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'charges' && <ChargesTab />}
      {tab === 'payments' && <PaymentsTab />}
      {tab === 'tariffs' && isAdmin && <TariffsTab />}
      {tab === 'adjustments' && isAdmin && <AdjustmentsTab />}
      {tab === 'periods' && <PeriodsTab />}
    </div>
  );
}
