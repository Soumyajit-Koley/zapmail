import { memo } from 'react';
import { AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui';
import { cn } from '@/utils/cn';

export interface ErrorStateProps {
  title?: string;
  message: string;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}

export const ErrorState = memo(function ErrorState({
  title = 'Unable to load emails',
  message,
  onRetry,
  retryLabel = 'Try again',
  className,
}: ErrorStateProps) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-col items-center justify-center px-4 py-16 text-center',
        className
      )}
    >
      <AlertCircle
        size={22}
        strokeWidth={1.65}
        aria-hidden="true"
        className="mb-3 text-[var(--zm-color-danger)]"
      />

      <p className="text-[14px] font-medium text-[var(--zm-text-primary)]">
        {title}
      </p>

      <p className="mt-1 max-w-md text-[13px] text-[var(--zm-text-secondary)]">
        {message}
      </p>

      {onRetry ? (
        <div className="mt-4">
          <Button variant="outline-pill" size="sm" onClick={onRetry}>
            {retryLabel}
          </Button>
        </div>
      ) : null}
    </div>
  );
});
