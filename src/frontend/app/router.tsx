import { Route, Routes } from 'react-router-dom';
import { AppLayout } from '../layouts/AppLayout';
import { HomePage } from '../pages/HomePage';
import { PlaceholderPage } from '../pages/PlaceholderPage';

export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppLayout />}>
        <Route path="/" element={<HomePage />} />
        <Route path="/students" element={<PlaceholderPage title="Студенты" />} />
        <Route path="/rooms" element={<PlaceholderPage title="Корпуса и комнаты" />} />
        <Route path="/accommodations" element={<PlaceholderPage title="Заселение" />} />
        <Route path="/finance" element={<PlaceholderPage title="Финансы" />} />
        <Route path="/reports" element={<PlaceholderPage title="Отчёты" />} />
        <Route path="/users" element={<PlaceholderPage title="Пользователи" />} />
        <Route path="/audit" element={<PlaceholderPage title="Журнал действий" />} />
        <Route path="/settings" element={<PlaceholderPage title="Настройки" />} />
        <Route path="*" element={<PlaceholderPage title="Раздел не найден" />} />
      </Route>
    </Routes>
  );
}
