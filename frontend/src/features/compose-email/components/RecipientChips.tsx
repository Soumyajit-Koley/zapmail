import { memo } from 'react';
import { X } from 'lucide-react';
import type { Recipient } from '@/types/compose';

export interface RecipientChipsProps {
  recipients: readonly Recipient[];
  isExpanded: boolean;
  maxCollapsedCount?: number;
  disabled?: boolean;
  onRemove: (recipientId: string) => void;
  onToggleExpand: () => void;
}

export const RecipientChips = memo(function RecipientChips({
  recipients,
  isExpanded,
  maxCollapsedCount = 3,
  disabled = false,
  onRemove,
  onToggleExpand,
}: RecipientChipsProps) {
  if (recipients.length === 0) {
    return null;
  }

  const hasOverflow = recipients.length > maxCollapsedCount;
  const visibleRecipients =
    isExpanded || !hasOverflow
      ? recipients
      : recipients.slice(0, maxCollapsedCount);
  const hiddenCount = recipients.length - maxCollapsedCount;

  return (
    <>
      {visibleRecipients.map((recipient) => (
        <span
          key={recipient.id}
          className="inline-flex h-[26px] max-w-[240px] items-center gap-1 rounded-full border border-[var(--zm-color-primary)] bg-[var(--zm-bg-brand-soft)] pl-2.5 pr-1.5 text-[12.5px] font-normal text-[var(--zm-text-primary)]"
        >
          <span title={recipient.email} className="truncate">
            {recipient.email}
          </span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onRemove(recipient.id)}
            aria-label={`Remove ${recipient.email}`}
            title={`Remove ${recipient.email}`}
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--zm-text-secondary)] transition-colors hover:bg-[var(--zm-color-primary)]/15 hover:text-[var(--zm-text-primary)] disabled:opacity-50"
          >
            <X size={11} strokeWidth={2} aria-hidden="true" />
          </button>
        </span>
      ))}

      {hasOverflow && !isExpanded ? (
        <button
          type="button"
          onClick={onToggleExpand}
          aria-label={`Show ${hiddenCount} more recipients`}
          title={`Show ${hiddenCount} more recipients`}
          className="inline-flex h-[26px] items-center rounded-full border border-[var(--zm-color-primary)] bg-[var(--zm-bg-brand-soft)] px-2.5 text-[12.5px] font-medium text-[var(--zm-text-primary)] transition-colors hover:bg-[var(--zm-bg-brand-soft-hover)]"
        >
          +{hiddenCount}
        </button>
      ) : null}

      {hasOverflow && isExpanded ? (
        <button
          type="button"
          onClick={onToggleExpand}
          aria-label="Collapse recipient chips"
          className="inline-flex h-[26px] items-center rounded-full border border-[var(--zm-border-input)] bg-[var(--zm-bg-surface-subtle)] px-2.5 text-[12px] font-medium text-[var(--zm-text-secondary)] transition-colors hover:text-[var(--zm-text-primary)]"
        >
          Show less
        </button>
      ) : null}
    </>
  );
});
