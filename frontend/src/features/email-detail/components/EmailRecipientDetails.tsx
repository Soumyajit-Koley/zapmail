import { memo } from 'react';
import { formatFullDateTime } from '@/utils/formatDate';
import type {
  EmailDetailRecipient,
  EmailDetailSender,
  EmailDetailStatus,
} from '@/types/emailDetail';

export interface EmailRecipientDetailsProps {
  isOpen: boolean;
  sender: EmailDetailSender;
  recipients: readonly EmailDetailRecipient[];
  status: EmailDetailStatus;
  sentAt: string | null;
  scheduledAt: string | null;
}

const STATUS_DISPLAY: Record<EmailDetailStatus, string> = {
  scheduled: 'Scheduled',
  sent: 'Sent',
  failed: 'Failed',
};

export const EmailRecipientDetails = memo(function EmailRecipientDetails({
  isOpen,
  sender,
  recipients,
  status,
  sentAt,
  scheduledAt,
}: EmailRecipientDetailsProps) {
  if (!isOpen) {
    return null;
  }

  const formattedRecipients =
    recipients.length > 0
      ? recipients
          .map((r) => (r.name ? `${r.name} <${r.email}>` : r.email))
          .join(', ')
      : 'No recipients listed';

  // Never show a sent timestamp for scheduled emails
  const timestampRow =
    status === 'scheduled'
      ? scheduledAt
        ? { label: 'Scheduled:', value: formatFullDateTime(scheduledAt) }
        : null
      : status === 'sent'
        ? sentAt
          ? { label: 'Sent:', value: formatFullDateTime(sentAt) }
          : null
        : sentAt
          ? { label: 'Attempted:', value: formatFullDateTime(sentAt) }
          : scheduledAt
            ? { label: 'Scheduled:', value: formatFullDateTime(scheduledAt) }
            : null;

  return (
    <div
      role="region"
      aria-label="Message header details"
      className="mt-2.5 max-w-[460px] rounded-[var(--zm-radius-md)] border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-page)] px-3.5 py-3 text-[12.5px] leading-[1.55] shadow-[var(--zm-shadow-popover)]"
    >
      <dl className="grid grid-cols-[76px_1fr] gap-x-2 gap-y-1">
        <dt className="text-right text-[var(--zm-text-muted)]">From:</dt>
        <dd className="min-w-0 break-all text-[var(--zm-text-primary)]">
          <span className="font-medium">{sender.name}</span>
          {sender.email ? (
            <span className="text-[var(--zm-text-secondary)]">
              {' '}
              &lt;{sender.email}&gt;
            </span>
          ) : null}
        </dd>

        <dt className="text-right text-[var(--zm-text-muted)]">To:</dt>
        <dd className="min-w-0 break-all text-[var(--zm-text-primary)]">
          {formattedRecipients}
        </dd>

        {timestampRow ? (
          <>
            <dt className="text-right text-[var(--zm-text-muted)]">
              {timestampRow.label}
            </dt>
            <dd className="text-[var(--zm-text-primary)]">
              {timestampRow.value}
            </dd>
          </>
        ) : null}

        <dt className="text-right text-[var(--zm-text-muted)]">Status:</dt>
        <dd className="text-[var(--zm-text-primary)]">
          {STATUS_DISPLAY[status]}
        </dd>
      </dl>
    </div>
  );
});
