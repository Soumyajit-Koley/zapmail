import { useState, type ChangeEvent, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { Button, Input } from '@/components/ui';
import type { EmailLoginCredentials } from '@/types/auth';

export interface LoginFormProps {
  onSubmit: (credentials: EmailLoginCredentials) => Promise<void>;
  onInputChange?: () => void;
  isLoading: boolean;
  disabled: boolean;
}

interface FormFieldErrors {
  email?: string;
  password?: string;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateCredentials(
  credentials: EmailLoginCredentials
): FormFieldErrors {
  const errors: FormFieldErrors = {};
  const trimmedEmail = credentials.email.trim();

  if (!trimmedEmail) {
    errors.email = 'Please enter your email address.';
  } else if (!EMAIL_PATTERN.test(trimmedEmail)) {
    errors.email = 'Please enter a valid email address.';
  }

  if (!credentials.password) {
    errors.password = 'Please enter your password.';
  }

  return errors;
}

export function LoginForm({
  onSubmit,
  onInputChange,
  isLoading,
  disabled,
}: LoginFormProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FormFieldErrors>({});

  const handleEmailChange = (event: ChangeEvent<HTMLInputElement>) => {
    setEmail(event.target.value);
    if (fieldErrors.email) {
      setFieldErrors((prev) => ({ ...prev, email: undefined }));
    }
    onInputChange?.();
  };

  const handlePasswordChange = (event: ChangeEvent<HTMLInputElement>) => {
    setPassword(event.target.value);
    if (fieldErrors.password) {
      setFieldErrors((prev) => ({ ...prev, password: undefined }));
    }
    onInputChange?.();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || isLoading) return;

    const nextCredentials: EmailLoginCredentials = {
      email: email.trim(),
      password,
    };

    const validationErrors = validateCredentials(nextCredentials);
    if (validationErrors.email || validationErrors.password) {
      setFieldErrors(validationErrors);
      return;
    }

    setFieldErrors({});
    await onSubmit(nextCredentials);
  };

  const isLocked = disabled || isLoading;

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="space-y-3.5">
        <Input
          variant="filled"
          type="email"
          name="email"
          value={email}
          onChange={handleEmailChange}
          placeholder="Email ID"
          aria-label="Email ID"
          autoComplete="email"
          disabled={isLocked}
          error={fieldErrors.email}
          className="text-[13px]"
        />

        <Input
          variant="filled"
          type="password"
          name="password"
          value={password}
          onChange={handlePasswordChange}
          placeholder="Password"
          aria-label="Password"
          autoComplete="current-password"
          disabled={isLocked}
          error={fieldErrors.password}
          className="text-[13px]"
        />
      </div>

      <Button
        type="submit"
        variant="primary"
        size="lg"
        fullWidth
        disabled={isLocked}
        aria-busy={isLoading}
        leftIcon={
          isLoading ? (
            <Loader2
              size={16}
              strokeWidth={2}
              className="animate-spin"
              aria-hidden="true"
            />
          ) : undefined
        }
        className="mt-5 text-[14px] font-medium"
      >
        {isLoading ? 'Signing in...' : 'Login'}
      </Button>
    </form>
  );
}
