import { memo, type ReactNode } from 'react';
import { cn } from '@/utils/cn';

export interface EditorButtonProps {
  label: string;
  isActive?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}

export const EditorButton = memo(function EditorButton({
  label,
  isActive = false,
  disabled = false,
  onClick,
  children,
}: EditorButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={isActive}
      disabled={disabled}
      // Prevent toolbar clicks from stealing focus/selection from TipTap ProseMirror
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 min-w-[28px] items-center justify-center rounded-[var(--zm-radius-sm)] px-1.5 text-[var(--zm-text-secondary)] transition-colors duration-150',
        isActive
          ? 'bg-[var(--zm-bg-brand-soft)] text-[var(--zm-color-primary)]'
          : 'hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)]',
        'disabled:cursor-not-allowed disabled:opacity-40'
      )}
    >
      {children}
    </button>
  );
});
