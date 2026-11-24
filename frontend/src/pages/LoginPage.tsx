import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { LoginCard } from '@/features/auth';
import { useAuth } from '@/hooks/useAuth';
import type { AuthError, EmailLoginCredentials } from '@/types/auth';

const OAUTH_QUERY_ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: 'Google sign-in was cancelled before completion.',
  oauth_failed: 'Google authentication failed. Please try again.',
  session_expired: 'Your session expired. Please sign in again.',
};

export function LoginPage() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    status,
    user,
    error,
    activeMethod,
    isSubmitting,
    loginWithGoogle,
    loginWithEmail,
    clearError,
  } = useAuth();

  useEffect(() => {
    if (status === 'authenticated' && user) {
      navigate('/dashboard', { replace: true });
    }
  }, [status, user, navigate]);

  const queryErrorCode = searchParams.get('error');
  const queryError: AuthError | null = queryErrorCode
    ? {
        code: 'OAUTH_INIT_FAILED',
        message:
          OAUTH_QUERY_ERROR_MESSAGES[queryErrorCode] ??
          'Authentication could not be completed. Please try again.',
      }
    : null;

  const displayedError = error ?? queryError;

  const handleClearError = () => {
    clearError();
    if (queryErrorCode) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('error');
      setSearchParams(nextParams, { replace: true });
    }
  };

  const handleEmailLogin = async (credentials: EmailLoginCredentials) => {
    const succeeded = await loginWithEmail(credentials);
    if (succeeded) {
      navigate('/dashboard', { replace: true });
    }
  };

  return (
    <main className="flex min-h-screen w-full items-center justify-center bg-[var(--zm-bg-page)] px-4 py-8">
      <LoginCard
        activeMethod={activeMethod}
        isSubmitting={isSubmitting}
        error={displayedError}
        onGoogleLogin={loginWithGoogle}
        onEmailLogin={handleEmailLogin}
        onClearError={handleClearError}
      />
    </main>
  );
}
