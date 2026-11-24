import { memo } from 'react';
import { Paperclip } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface AttachmentButtonProps {
  count: number;
  disabled?: boolean;
  onClick: () => void;
}

export const AttachmentButton = memo(function AttachmentButton({
  count,
  disabled = false,
  onClick,
}: AttachmentButtonProps) {
  const hasAttachments = count > 0;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={
        hasAttachments
          ? `Attach files (${count} attached)`
          : 'Attach files'
      }
      aria-label={
        hasAttachments
          ? `Attach files, ${count} attached`
          : 'Attach files'
      }
      className={cn(
        'relative inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-150',
        hasAttachments
          ? 'text-[var(--zm-color-primary)] hover:bg-[var(--zm-bg-brand-soft)]'
          : 'text-[var(--zm-text-muted)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-secondary)]',
        'disabled:opacity-50'
      )}
    >
      <Paperclip size={18} strokeWidth={1.7} aria-hidden="true" />
      {hasAttachments ? (
        <span
          aria-hidden="true"
          className="absolute bottom-1 right-1 flex h-3.5 min-w-[14px] items-center justify-center rounded-full bg-[var(--zm-bg-page)] px-0.5 text-[10px] font-semibold leading-none text-[var(--zm-color-primary)]"
        >
          {count}
        </span>
      ) : null}
    </button>
  );
});
