import { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Avatar } from '@/components/common/Avatar';
import { EmailStatus } from '@/components/common/EmailStatus';
import { cn } from '@/utils/cn';
import { formatEmailDetailTimestamp } from '@/utils/formatDate';
import { EmailRecipientDetails } from './EmailRecipientDetails';
import type {
  EmailDetailRecipient,
  EmailDetailSender,
  EmailDetailStatus,
} from '@/types/emailDetail';

export interface EmailSenderInfoProps {
  sender: EmailDetailSender;
  recipients: readonly EmailDetailRecipient[];
  status: EmailDetailStatus;
  sentAt: string | null;
  scheduledAt: string | null;
  currentUserEmail?: string | null;
}

function buildRecipientSummary(
  recipients: readonly EmailDetailRecipient[],
  currentUserEmail?: string | null
): string {
  if (recipients.length === 0) {
    return 'to';
  }

  const first = recipients[0];
  if (!first) return 'to';

  const isToCurrentUser =
    recipients.length === 1 &&
    Boolean(currentUserEmail) &&
    first.email.toLowerCase() === currentUserEmail?.toLowerCase();

  if (isToCurrentUser) {
    return 'to me';
  }

  const primaryLabel = first.name?.trim() || first.email;
  if (recipients.length === 1) {
    return `to ${primaryLabel}`;
  }

  return `to ${primaryLabel} +${recipients.length - 1}`;
}

export function EmailSenderInfo({
  sender,
  recipients,
  status,
  sentAt,
  scheduledAt,
  currentUserEmail,
}: EmailSenderInfoProps) {
  const [detailsExpanded, setDetailsExpanded] = useState(false);

  const recipientSummary = buildRecipientSummary(recipients, currentUserEmail);

  // Do not display a sent timestamp for scheduled emails
  const formattedSentTimestamp =
    status === 'sent' && sentAt ? formatEmailDetailTimestamp(sentAt) : null;

  const formattedFailedTimestamp =
    status === 'failed'
      ? sentAt
        ? formatEmailDetailTimestamp(sentAt)
        : scheduledAt
          ? formatEmailDetailTimestamp(scheduledAt)
          : null
      : null;

  return (
    <div className="flex items-start justify-between gap-4">
      {/* Left: Sender avatar + sender name/email + expandable recipient line */}
      <div className="flex min-w-0 flex-1 items-start gap-3.5">
        <Avatar
          src={sender.avatar}
          name={sender.name || sender.email}
          size="lg"
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="text-[14px] font-semibold leading-[1.35] text-[var(--zm-text-primary)]">
              {sender.name}
            </span>

            {sender.email ? (
              <span className="truncate text-[13px] font-normal leading-[1.35] text-[var(--zm-text-muted)]">
                &lt;{sender.email}&gt;
              </span>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => setDetailsExpanded((prev) => !prev)}
            aria-expanded={detailsExpanded}
            title={
              detailsExpanded
                ? 'Hide recipient details'
                : 'Show recipient details'
            }
            className="mt-0.5 inline-flex items-center gap-1 rounded text-[12.5px] leading-[1.35] text-[var(--zm-text-muted)] transition-colors duration-150 hover:text-[var(--zm-text-secondary)]"
          >
            <span className="truncate">{recipientSummary}</span>
            <ChevronDown
              size={13}
              strokeWidth={1.75}
              aria-hidden="true"
              className={cn(
                'shrink-0 transition-transform duration-150',
                detailsExpanded && 'rotate-180'
              )}
            />
          </button>

          <EmailRecipientDetails
            isOpen={detailsExpanded}
            sender={sender}
            recipients={recipients}
            status={status}
            sentAt={sentAt}
            scheduledAt={scheduledAt}
          />
        </div>
      </div>

      {/* Right: Appropriate status indicator and timestamp */}
      <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
        {status === 'scheduled' ? (
          <EmailStatus
            status="scheduled"
            scheduledAt={scheduledAt ?? undefined}
          />
        ) : null}

        {status === 'failed' ? (
          <>
            <EmailStatus
              status="failed"
              scheduledAt={scheduledAt ?? undefined}
            />
            {formattedFailedTimestamp ? (
              <span className="text-[12.5px] leading-[1.35] text-[var(--zm-text-muted)]">
                {formattedFailedTimestamp}
              </span>
            ) : null}
          </>
        ) : null}

        {status === 'sent' && formattedSentTimestamp ? (
          <time
            dateTime={sentAt ?? undefined}
            className="text-[12.5px] leading-[1.35] text-[var(--zm-text-muted)]"
          >
            {formattedSentTimestamp}
          </time>
        ) : null}
      </div>
    </div>
  );
}
