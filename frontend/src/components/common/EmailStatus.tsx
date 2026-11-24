import { memo } from 'react';
import { AlertCircle, Ban, Clock, Loader2 } from 'lucide-react';
import { cn } from '@/utils/cn';
import { formatFullDateTime, formatScheduledTimestamp } from '@/utils/formatDate';
import type { ScheduledEmailStatus } from '@/types/email';

export interface EmailStatusProps {
  status: ScheduledEmailStatus;
  scheduledAt?: string;
  className?: string;
}

const STATUS_LABELS: Record<ScheduledEmailStatus, string> = {
  scheduled: 'Scheduled',
  queued: 'Queued',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const STATUS_STYLES: Record<ScheduledEmailStatus, string> = {
  scheduled:
    'border-[var(--zm-color-scheduled-border)] bg-[var(--zm-bg-status-scheduled)] text-[var(--zm-color-scheduled-text)]',
  queued:
    'border-[var(--zm-color-scheduled-border)] bg-[var(--zm-bg-status-scheduled)] text-[var(--zm-color-scheduled-text)]',
  sending:
    'border-[var(--zm-color-primary)]/30 bg-[var(--zm-bg-brand-soft)] text-[var(--zm-color-primary)]',
  sent:
    'border-transparent bg-[var(--zm-bg-status-sent)] text-[var(--zm-text-secondary)]',
  failed:
    'border-red-200 bg-red-50 text-[var(--zm-color-danger)]',
  cancelled:
    'border-[var(--zm-border-input)] bg-[var(--zm-bg-surface-subtle)] text-[var(--zm-text-muted)]',
};

export const EmailStatus = memo(function EmailStatus({
  status,
  scheduledAt,
  className,
}: EmailStatusProps) {
  const showScheduledTime =
    (status === 'scheduled' || status === 'queued') && Boolean(scheduledAt);

  const visibleLabel =
    showScheduledTime && scheduledAt
      ? formatScheduledTimestamp(scheduledAt)
      : STATUS_LABELS[status];

  const accessibleTitle = scheduledAt
    ? `${STATUS_LABELS[status]} — ${formatFullDateTime(scheduledAt)}`
    : STATUS_LABELS[status];

  return (
    <span
      title={accessibleTitle}
      aria-label={accessibleTitle}
      className={cn(
        'inline-flex h-[24px] max-w-full items-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium leading-none whitespace-nowrap',
        STATUS_STYLES[status],
        className
      )}
    >
      {status === 'scheduled' || status === 'queued' ? (
        <Clock size={12} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
      ) : status === 'sending' ? (
        <Loader2
          size={12}
          strokeWidth={1.8}
          aria-hidden="true"
          className="shrink-0 animate-spin"
        />
      ) : status === 'failed' ? (
        <AlertCircle
          size={12}
          strokeWidth={1.8}
          aria-hidden="true"
          className="shrink-0"
        />
      ) : status === 'cancelled' ? (
        <Ban size={12} strokeWidth={1.8} aria-hidden="true" className="shrink-0" />
      ) : null}

      <span className="truncate">{visibleLabel}</span>
    </span>
  );
});
