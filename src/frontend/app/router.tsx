import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { AppLayout } from '../layouts/AppLayout';
import { DashboardPage } from '../pages/Dashboard/DashboardPage';
import { LoginPage } from '../pages/LoginPage';
import { PlaceholderPage } from '../pages/PlaceholderPage';
import { SetupPage } from '../pages/SetupPage';
import { StudentsPage } from '../pages/Students/StudentsPage';
import { StudentCardPage } from '../pages/Students/StudentCardPage';
import { StructuresPage } from '../pages/Buildings/StructuresPage';
import { DormitoryCardPage } from '../pages/Buildings/DormitoryCardPage';
import { BuildingPage } from '../pages/Buildings/BuildingPage';
import { RoomCardPage } from '../pages/Buildings/RoomCardPage';
import { AccommodationsPage } from '../pages/Accommodation/AccommodationsPage';
import { FinancePage } from '../pages/Finance/FinancePage';
import { ReportsPage } from '../pages/Reports/ReportsPage';
import { AuditPage } from '../pages/Audit/AuditPage';
import { SettingsPage } from '../pages/Settings/SettingsPage';
import { UsersPage } from '../pages/Users/UsersPage';

function LoadingScreen() {
  return (
    <div className="flex h-full items-center justify-center bg-slate-50 text-sm text-slate-500">
      Загрузка…
    </div>
  );
}

/**
 * Маршрутизация Э3: setup (нет пользователей) → login (нет сессии) →
 * приложение. Скрытые кнопки не защита — права проверяет Backend (§5 ТЗ).
 */
export function AppRoutes() {
  const { user, loading, setupNeeded } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  if (setupNeeded) {
    return (
      <Routes>
        <Route path="/setup" element={<SetupPage />} />
        <Route path="*" element={<Navigate to="/setup" replace />} />
      </Routes>
    );
  }

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/students" element={<StudentsPage />} />
        <Route path="/students/:id" element={<StudentCardPage />} />
        <Route path="/rooms" element={<StructuresPage />} />
        <Route path="/rooms/dormitories/:id" element={<DormitoryCardPage />} />
        <Route path="/rooms/buildings/:id" element={<BuildingPage />} />
        <Route path="/rooms/rooms/:id" element={<RoomCardPage />} />
        <Route path="/accommodations" element={<AccommodationsPage />} />
        <Route path="/finance" element={<FinancePage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="/users" element={<UsersPage />} />
        <Route path="/audit" element={<AuditPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/login" element={<Navigate to="/" replace />} />
        <Route path="/setup" element={<Navigate to="/" replace />} />
        <Route path="*" element={<PlaceholderPage title="Раздел не найден" />} />
      </Route>
    </Routes>
  );
}
