import { memo, type ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export const EmptyState = memo(function EmptyState({
  icon,
  title,
  description,
  action,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center px-4 py-16 text-center',
        className
      )}
    >
      {icon ? (
        <div className="mb-3 text-[var(--zm-text-muted)]" aria-hidden="true">
          {icon}
        </div>
      ) : null}

      <p className="text-[14px] font-medium text-[var(--zm-text-primary)]">
        {title}
      </p>

      {description ? (
        <p className="mt-1 max-w-md text-[13px] text-[var(--zm-text-muted)]">
          {description}
        </p>
      ) : null}

      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
});
