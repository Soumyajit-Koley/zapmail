import {
  forwardRef,
  useId,
  type InputHTMLAttributes,
  type ReactNode,
} from 'react';
import { cn } from '@/utils/cn';

export type InputVariant = 'filled' | 'search' | 'underline' | 'compact';

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  variant?: InputVariant;
  label?: string;
  error?: string;
  leftAdornment?: ReactNode;
  rightAdornment?: ReactNode;
  containerClassName?: string;
}

const VARIANT_CLASS: Record<InputVariant, string> = {
  filled: 'zm-input-filled',
  search: 'zm-input-search',
  underline: 'zm-input-underline',
  compact: 'zm-input-compact',
};

export const Input = forwardRef<HTMLInputElement, InputProps>(
  (
    {
      variant = 'filled',
      label,
      error,
      leftAdornment,
      rightAdornment,
      id,
      className,
      containerClassName,
      ...rest
    },
    ref
  ) => {
    const generatedId = useId();
    const inputId = id ?? generatedId;
    const errorId = `${inputId}-error`;

    return (
      <div className={cn('w-full', containerClassName)}>
        {label ? (
          <label
            htmlFor={inputId}
            className="mb-1.5 block text-[13px] font-medium text-[var(--zm-text-primary)]"
          >
            {label}
          </label>
        ) : null}

        <div className="relative flex items-center">
          {leftAdornment ? (
            <span className="pointer-events-none absolute left-3.5 flex items-center text-[var(--zm-text-muted)]">
              {leftAdornment}
            </span>
          ) : null}

          <input
            ref={ref}
            id={inputId}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            className={cn(
              'zm-input',
              VARIANT_CLASS[variant],
              Boolean(leftAdornment) && 'pl-10',
              Boolean(rightAdornment) && 'pr-10',
              Boolean(error) && 'zm-input-error',
              className
            )}
            {...rest}
          />

          {rightAdornment ? (
            <span className="absolute right-3 flex items-center text-[var(--zm-text-muted)]">
              {rightAdornment}
            </span>
          ) : null}
        </div>

        {error ? (
          <p
            id={errorId}
            role="alert"
            className="mt-1 text-xs text-[var(--zm-color-danger)]"
          >
            {error}
          </p>
        ) : null}
      </div>
    );
  }
);

Input.displayName = 'Input';
