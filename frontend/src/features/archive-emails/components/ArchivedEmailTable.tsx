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
import type { ArchivedEmailItem } from '@/types/emailDetail';

export interface ArchivedEmailTableProps {
  emails: readonly ArchivedEmailItem[];
  onSelectEmail?: (email: ArchivedEmailItem) => void;
  onToggleStar?: (emailId: string) => void;
  className?: string;
}

function getPrimaryRecipientLabel(email: ArchivedEmailItem): string {
  const first = email.recipients[0];
  if (!first) return 'Unknown recipient';
  if (email.recipients.length === 1) return first.email;
  return `${first.email} +${email.recipients.length - 1}`;
}

function stripHtmlTags(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

export const ArchivedEmailTable = memo(function ArchivedEmailTable({
  emails,
  onSelectEmail,
  onToggleStar,
  className,
}: ArchivedEmailTableProps) {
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
            <TableHeaderCell scope="col">Status</TableHeaderCell>
            <TableHeaderCell scope="col">Subject</TableHeaderCell>
            <TableHeaderCell scope="col">Star</TableHeaderCell>
          </tr>
        </TableHead>

        <TableBody>
          {emails.map((email) => {
            const recipientLabel = getPrimaryRecipientLabel(email);
            const snippet = stripHtmlTags(email.bodyHtml);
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
                    title={recipientLabel}
                    className="block truncate text-[14px] font-medium text-[var(--zm-text-primary)]"
                  >
                    To: {recipientLabel}
                  </span>
                </TableCell>

                {/* Column 2: Status Badge */}
                <TableCell className="w-[172px] px-2">
                  <EmailStatus
                    status={email.status}
                    scheduledAt={email.scheduledAt ?? undefined}
                  />
                </TableCell>

                {/* Column 3: Subject + muted body snippet */}
                <TableCell className="w-auto min-w-0 px-2">
                  <div
                    title={email.subject}
                    className="truncate text-[14px] leading-[1.45]"
                  >
                    <span className="font-medium text-[var(--zm-text-primary)]">
                      {email.subject}
                    </span>
                    {snippet ? (
                      <span className="font-normal text-[var(--zm-text-muted)]">
                        {' - '}
                        {snippet}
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
                        ? `Unstar email to ${recipientLabel}`
                        : `Star email to ${recipientLabel}`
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
