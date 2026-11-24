import { AlertCircle } from 'lucide-react';
import { AuthDivider } from './AuthDivider';
import { GoogleLoginButton } from './GoogleLoginButton';
import { LoginForm } from './LoginForm';
import type { AuthError, AuthMethod, EmailLoginCredentials } from '@/types/auth';

export interface LoginCardProps {
  activeMethod: AuthMethod | null;
  isSubmitting: boolean;
  error: AuthError | null;
  onGoogleLogin: () => Promise<void>;
  onEmailLogin: (credentials: EmailLoginCredentials) => Promise<void>;
  onClearError: () => void;
}

export function LoginCard({
  activeMethod,
  isSubmitting,
  error,
  onGoogleLogin,
  onEmailLogin,
  onClearError,
}: LoginCardProps) {
  return (
    <section
      aria-labelledby="login-heading"
      className="w-full max-w-[var(--zm-auth-card-width)] rounded-[var(--zm-radius-lg)] border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-page)] px-6 py-8 sm:px-8 sm:py-9"
    >
      <h1
        id="login-heading"
        className="mb-6 text-center text-[28px] font-bold leading-[1.2] tracking-[-0.02em] text-[var(--zm-text-primary)] sm:text-[30px]"
      >
        Login
      </h1>

      <GoogleLoginButton
        onClick={() => {
          void onGoogleLogin();
        }}
        isLoading={activeMethod === 'google'}
        disabled={isSubmitting}
      />

      <AuthDivider />

      {error ? (
        <div
          role="alert"
          aria-live="assertive"
          className="mb-4 flex items-start gap-2 rounded-[var(--zm-radius-md)] border border-red-200 bg-red-50 px-3 py-2.5 text-[12px] leading-[1.45] text-[var(--zm-color-danger)]"
        >
          <AlertCircle
            size={15}
            strokeWidth={1.75}
            className="mt-0.5 shrink-0"
            aria-hidden="true"
          />
          <span>{error.message}</span>
        </div>
      ) : null}

      <LoginForm
        onSubmit={onEmailLogin}
        onInputChange={error ? onClearError : undefined}
        isLoading={activeMethod === 'email'}
        disabled={isSubmitting}
      />
    </section>
  );
}
