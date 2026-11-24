import { memo } from 'react';
import { cn } from '@/utils/cn';

export interface EmailTableSkeletonProps {
  rows?: number;
  className?: string;
}

export const EmailTableSkeleton = memo(function EmailTableSkeleton({
  rows = 6,
  className,
}: EmailTableSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading emails"
      className={cn('w-full', className)}
    >
      {Array.from({ length: rows }).map((_, index) => (
        <div
          key={index}
          className="flex items-center gap-4 border-b border-[var(--zm-border-subtle)] px-4 py-[15px]"
        >
          <div className="w-[170px] shrink-0 sm:w-[210px]">
            <div className="h-3.5 w-32 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
          </div>

          <div className="w-[156px] shrink-0">
            <div className="h-6 w-[132px] animate-pulse rounded-full bg-[var(--zm-bg-surface-subtle)]" />
          </div>

          <div className="min-w-0 flex-1">
            <div className="h-3.5 w-3/4 max-w-[440px] animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
          </div>

          <div className="w-7 shrink-0">
            <div className="ml-auto h-4 w-4 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
          </div>
        </div>
      ))}
    </div>
  );
});
