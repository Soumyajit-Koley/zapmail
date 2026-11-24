import { memo } from 'react';
import { X } from 'lucide-react';

export interface RecipientCountProps {
  validCount: number;
  uploadNotice: string | null;
  onDismissNotice: () => void;
}

export const RecipientCount = memo(function RecipientCount({
  validCount,
  uploadNotice,
  onDismissNotice,
}: RecipientCountProps) {
  if (validCount === 0 && !uploadNotice) {
    return null;
  }

  return (
    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 pl-[84px] text-[12px]">
      {validCount > 0 ? (
        <span className="text-[var(--zm-text-muted)]">
          {validCount} valid unique{' '}
          {validCount === 1 ? 'recipient' : 'recipients'}
        </span>
      ) : (
        <span />
      )}

      {uploadNotice ? (
        <span className="inline-flex items-center gap-1.5 rounded bg-[var(--zm-bg-surface-subtle)] px-2 py-0.5 text-[var(--zm-text-secondary)]">
          <span>{uploadNotice}</span>
          <button
            type="button"
            onClick={onDismissNotice}
            aria-label="Dismiss upload message"
            className="text-[var(--zm-text-muted)] hover:text-[var(--zm-text-primary)]"
          >
            <X size={12} strokeWidth={2} />
          </button>
        </span>
      ) : null}
    </div>
  );
});
