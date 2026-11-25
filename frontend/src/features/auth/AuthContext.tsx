import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { AuthServiceError, authService } from '@/services/authService';
import type {
  AuthError,
  AuthMethod,
  AuthStatus,
  EmailLoginCredentials,
  User,
} from '@/types/auth';

export interface AuthContextValue {
  user: User | null;
  status: AuthStatus;
  error: AuthError | null;
  activeMethod: AuthMethod | null;
  isSubmitting: boolean;
  loginWithGoogle: () => Promise<void>;
  loginWithEmail: (credentials: EmailLoginCredentials) => Promise<boolean>;
  refreshSession: () => Promise<void>;
  logout: () => Promise<void>;
  clearError: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

function toAuthError(err: unknown): AuthError {
  if (err instanceof AuthServiceError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: 'REQUEST_FAILED',
    message: 'An unexpected authentication error occurred.',
  };
}

export interface AuthProviderProps {
  children: ReactNode;
}

export function AuthProvider({ children }: AuthProviderProps) {
  const [user, setUser] = useState<User | null>(null);
  const [status, setStatus] = useState<AuthStatus>(() =>
    authService.isBackendConfigured() ? 'initializing' : 'unauthenticated'
  );
  const [error, setError] = useState<AuthError | null>(null);
  const [activeMethod, setActiveMethod] = useState<AuthMethod | null>(null);

  // Synchronous ref prevents rapid double-clicks or repeated Enter submissions.
  const submissionLockRef = useRef(false);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const refreshSession = useCallback(async () => {
    if (!authService.isBackendConfigured()) {
      setUser(null);
      setStatus('unauthenticated');
      return;
    }

    setStatus('initializing');
    try {
      const currentUser = await authService.getCurrentSession();
      setUser(currentUser);
      setStatus(currentUser ? 'authenticated' : 'unauthenticated');
    } catch {
      setUser(null);
      setStatus('unauthenticated');
    }
  }, []);

  useEffect(() => {
    if (!authService.isBackendConfigured()) {
      return;
    }

    let isMounted = true;

    const loadSession = async () => {
      try {
        const currentUser = await authService.getCurrentSession();
        if (!isMounted) return;
        setUser(currentUser);
        setStatus(currentUser ? 'authenticated' : 'unauthenticated');
      } catch {
        if (!isMounted) return;
        setUser(null);
        setStatus('unauthenticated');
      }
    };

    void loadSession();

    return () => {
      isMounted = false;
    };
  }, []);

  const loginWithGoogle = useCallback(async () => {
    if (submissionLockRef.current) return;

    submissionLockRef.current = true;
    setActiveMethod('google');
    setError(null);

    try {
      const { authorizationUrl } = await authService.initiateGoogleLogin();
      // Redirects strictly to the genuine Google OAuth consent screen provided by Express.
      window.location.assign(authorizationUrl);
    } catch (err) {
      setError(toAuthError(err));
      submissionLockRef.current = false;
      setActiveMethod(null);
    }
  }, []);

  const loginWithEmail = useCallback(
    async (credentials: EmailLoginCredentials): Promise<boolean> => {
      if (submissionLockRef.current) return false;

      submissionLockRef.current = true;
      setActiveMethod('email');
      setError(null);

      try {
        const authenticatedUser = await authService.loginWithEmail(credentials);
        setUser(authenticatedUser);
        setStatus('authenticated');
        return true;
      } catch (err) {
        setError(toAuthError(err));
        return false;
      } finally {
        submissionLockRef.current = false;
        setActiveMethod(null);
      }
    },
    []
  );

  const logout = useCallback(async () => {
    if (submissionLockRef.current) return;

    submissionLockRef.current = true;
    setError(null);

    try {
      await authService.logout();
      setUser(null);
      setStatus('unauthenticated');
    } catch (err) {
      setError(toAuthError(err));
      setUser(null);
      setStatus('unauthenticated');
    } finally {
      submissionLockRef.current = false;
    }
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      status,
      error,
      activeMethod,
      isSubmitting: activeMethod !== null,
      loginWithGoogle,
      loginWithEmail,
      refreshSession,
      logout,
      clearError,
    }),
    [
      user,
      status,
      error,
      activeMethod,
      loginWithGoogle,
      loginWithEmail,
      refreshSession,
      logout,
      clearError,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
