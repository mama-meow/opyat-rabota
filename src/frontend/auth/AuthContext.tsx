import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { AuthUser } from '@shared/types/auth';
import {
  clearToken,
  fetchMe,
  fetchSetupStatus,
  getToken,
  login as loginRequest,
  logout as logoutRequest,
} from '@/services/auth';

interface AuthContextValue {
  user: AuthUser | null;
  /** Идёт первичная проверка токена/настройки. */
  loading: boolean;
  /** В БД ещё нет пользователей — нужен setup первого администратора. */
  setupNeeded: boolean;
  login(username: string, password: string): Promise<void>;
  logout(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Состояние авторизации Renderer: bootstrap (setup-статус + /auth/me
 * по сохранённому токену), вход/выход. Токен — sessionStorage (§6.8).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [setupNeeded, setSetupNeeded] = useState(false);

  useEffect(() => {
    let alive = true;

    void (async () => {
      try {
        const status = await fetchSetupStatus();
        if (!alive) return;
        setSetupNeeded(status.needsSetup);

        if (!status.needsSetup && getToken()) {
          try {
            const me = await fetchMe();
            if (alive) setUser(me);
          } catch {
            clearToken();
          }
        }
      } catch {
        /* Backend недоступен — страница покажет статус подключения */
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const result = await loginRequest(username, password);
    setUser(result.user);
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo(
    () => ({ user, loading, setupNeeded, login, logout }),
    [user, loading, setupNeeded, login, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth должен вызываться внутри AuthProvider');
  }
  return ctx;
}
