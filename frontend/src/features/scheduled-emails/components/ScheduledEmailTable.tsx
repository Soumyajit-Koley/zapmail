import { memo } from 'react';
import { Star } from 'lucide-react';
import { EmailStatus } from '@/components/common/EmailStatus';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/components/ui';
import { cn } from '@/utils/cn';
import type { ScheduledEmail } from '@/types/email';

export interface ScheduledEmailTableProps {
  emails: readonly ScheduledEmail[];
  mailbox?: 'scheduled' | 'sent';
  onSelectEmail?: (email: ScheduledEmail) => void;
  onToggleStar?: (emailId: string) => void;
  className?: string;
}

export const ScheduledEmailTable = memo(function ScheduledEmailTable({
  emails,
  mailbox = 'scheduled',
  onSelectEmail,
  onToggleStar,
  className,
}: ScheduledEmailTableProps) {
  return (
    <div
      className={cn(
        'max-h-[calc(100vh-var(--zm-header-height)-2.25rem)] w-full overflow-y-auto',
        className
      )}
    >
      <Table className="min-w-[680px] table-fixed">
        <TableHead className="sr-only">
          <tr>
            <TableHeaderCell scope="col">Recipient Email</TableHeaderCell>
            <TableHeaderCell scope="col">
              {mailbox === 'sent'
                ? 'Sent Date, Time and Status'
                : 'Scheduled Date, Time and Status'}
            </TableHeaderCell>
            <TableHeaderCell scope="col">Subject</TableHeaderCell>
            <TableHeaderCell scope="col">Star</TableHeaderCell>
          </tr>
        </TableHead>

        <TableBody>
          {emails.map((email) => {
            const isStarred = Boolean(email.isStarred);

            return (
              <TableRow
                key={email.id}
                interactive={Boolean(onSelectEmail)}
                onClick={onSelectEmail ? () => onSelectEmail(email) : undefined}
              >
                {/* Column 1: Recipient Email ("To: ...") */}
                <TableCell className="w-[195px] pr-3 sm:w-[220px]">
                  <span
                    title={email.recipientEmail}
                    className="block truncate text-[14px] font-medium text-[var(--zm-text-primary)]"
                  >
                    To: {email.recipientEmail}
                  </span>
                </TableCell>

                {/* Column 2: Mailbox date/time & status badge */}
                <TableCell className="w-[172px] px-2">
                  <EmailStatus
                    status={email.status}
                    scheduledAt={email.scheduledAt}
                    sentAt={email.sentAt}
                  />
                </TableCell>

                {/* Column 3: Subject + optional muted inline body preview */}
                <TableCell className="w-auto min-w-0 px-2">
                  <div
                    title={email.subject}
                    className="truncate text-[14px] leading-[1.45]"
                  >
                    <span className="font-medium text-[var(--zm-text-primary)]">
                      {email.subject}
                    </span>
                    {email.bodyPreview ? (
                      <span className="font-normal text-[var(--zm-text-muted)]">
                        {' - '}
                        {email.bodyPreview}
                      </span>
                    ) : null}
                  </div>
                </TableCell>

                {/* Column 4: Trailing Star toggle */}
                <TableCell className="w-[48px] pl-2 text-right">
                  <button
                    type="button"
                    aria-label={
                      isStarred
                        ? `Unstar email to ${email.recipientEmail}`
                        : `Star email to ${email.recipientEmail}`
                    }
                    aria-pressed={isStarred}
                    onClick={(event) => {
                      event.stopPropagation();
                      onToggleStar?.(email.id);
                    }}
                    className={cn(
                      'inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors hover:bg-[var(--zm-bg-surface-subtle)]',
                      isStarred
                        ? 'text-amber-500'
                        : 'text-[#d1d5db] hover:text-[var(--zm-text-muted)]'
                    )}
                  >
                    <Star
                      size={16}
                      strokeWidth={1.65}
                      aria-hidden="true"
                      className={cn(isStarred && 'fill-amber-400')}
                    />
                  </button>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
});
