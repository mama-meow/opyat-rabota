import { Construction } from 'lucide-react';

export function PlaceholderPage({ title }: { title: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center text-center">
      <Construction className="h-10 w-10 text-slate-400" />
      <h1 className="mt-4 text-xl font-semibold text-slate-900">{title}</h1>
      <p className="mt-2 max-w-md text-sm text-slate-500">
        Раздел будет реализован на следующих этапах разработки. Сейчас доступен каркас приложения
        (Этап 1): окно, Backend, health-check и связь через IPC.
      </p>
    </div>
  );
}
