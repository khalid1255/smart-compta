import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { ApiError, apiRequest } from '../services/api';

export interface AdminUser {
  id: number | null;
  email: string;
  fullName: string;
  role: 'ADMIN';
}

export interface ClientUser {
  id: number;
  companyName: string;
  legalForm: string;
  ifNumber: string;
  iceNumber: string | null;
  rcNumber: string | null;
  cnssNumber: string | null;
  address: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  mainActivity: string | null;
  taxRegime: string | null;
  status: 'ACTIVE' | 'SUSPENDED';
  createdAt: string;
  lastLoginAt: string | null;
  role: 'CLIENT';
}

export type SessionState =
  | { role: 'ADMIN'; user: AdminUser; expiresAt: string }
  | { role: 'CLIENT'; user: ClientUser; expiresAt: string }
  | null;

export interface AuthStatus {
  adminConfigured: boolean;
  envControlled: boolean;
  requiresBootstrap: boolean;
}

interface AuthContextValue {
  session: SessionState;
  authStatus: AuthStatus | null;
  loading: boolean;
  refreshAuth: () => Promise<void>;
  bootstrapAdmin: (payload: {
    email: string;
    fullName: string;
    password: string;
  }) => Promise<void>;
  loginAdmin: (payload: { email: string; password: string }) => Promise<void>;
  loginClient: (payload: {
    ifNumber: string;
    accessCode: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<SessionState>(null);
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshAuth = useCallback(async () => {
    setLoading(true);
    try {
      const status = await apiRequest<AuthStatus>('/api/auth/status');
      setAuthStatus(status);

      try {
        const me = await apiRequest<Exclude<SessionState, null>>('/api/auth/me');
        setSession(me);
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
          setSession(null);
        } else {
          setSession(null);
        }
      }
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAuth();
  }, [refreshAuth]);

  const bootstrapAdmin = useCallback(
    async (payload: { email: string; fullName: string; password: string }) => {
      const res = await apiRequest<Exclude<SessionState, null>>(
        '/api/auth/bootstrap',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      setSession(res);
      setAuthStatus({
        adminConfigured: true,
        envControlled: false,
        requiresBootstrap: false,
      });
    },
    []
  );

  const loginAdmin = useCallback(
    async (payload: { email: string; password: string }) => {
      const res = await apiRequest<Exclude<SessionState, null>>(
        '/api/auth/admin/login',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      setSession(res);
    },
    []
  );

  const loginClient = useCallback(
    async (payload: { ifNumber: string; accessCode: string }) => {
      const res = await apiRequest<Exclude<SessionState, null>>(
        '/api/auth/client/login',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      setSession(res);
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      setSession(null);
    }
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        authStatus,
        loading,
        refreshAuth,
        bootstrapAdmin,
        loginAdmin,
        loginClient,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
