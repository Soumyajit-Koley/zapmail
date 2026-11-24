import { memo } from 'react';
import { Archive, ArchiveRestore, ArrowLeft, Star, Trash2 } from 'lucide-react';
import { Avatar } from '@/components/common/Avatar';
import { cn } from '@/utils/cn';
import type { User } from '@/types/auth';

export interface EmailDetailHeaderProps {
  subject: string;
  isStarred: boolean;
  isArchived?: boolean;
  currentUser: User | null;
  isActionPending?: boolean;
  onBack: () => void;
  onToggleStar: () => void;
  onArchive: () => void;
  onDelete: () => void;
}

export const EmailDetailHeader = memo(function EmailDetailHeader({
  subject,
  isStarred,
  isArchived = false,
  currentUser,
  isActionPending = false,
  onBack,
  onToggleStar,
  onArchive,
  onDelete,
}: EmailDetailHeaderProps) {
  return (
    <header className="flex h-[var(--zm-header-height)] shrink-0 items-center justify-between gap-4 px-4 sm:px-6">
      {/* Left: Back arrow + Email subject */}
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          title="Back to inbox"
          aria-label="Back to inbox"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--zm-text-primary)] transition-colors duration-150 hover:bg-[var(--zm-bg-surface-subtle)]"
        >
          <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <h1
          title={subject}
          className="truncate text-[18px] font-normal tracking-[-0.01em] text-[var(--zm-text-primary)] sm:text-[20px]"
        >
          {subject || '(No subject)'}
        </h1>
      </div>

      {/* Right: Star, Archive / Unarchive, Delete, Vertical Separator, User Avatar */}
      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        <button
          type="button"
          disabled={isActionPending}
          onClick={onToggleStar}
          title={isStarred ? 'Unstar email' : 'Star email'}
          aria-label={isStarred ? 'Unstar email' : 'Star email'}
          aria-pressed={isStarred}
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 hover:bg-[var(--zm-bg-surface-subtle)] disabled:opacity-50',
            isStarred
              ? 'text-amber-500'
              : 'text-[var(--zm-text-muted)] hover:text-[var(--zm-text-secondary)]'
          )}
        >
          <Star
            size={17}
            strokeWidth={1.65}
            aria-hidden="true"
            className={cn(isStarred && 'fill-amber-400')}
          />
        </button>

        <button
          type="button"
          disabled={isActionPending}
          onClick={onArchive}
          title={isArchived ? 'Unarchive email' : 'Archive email'}
          aria-label={isArchived ? 'Unarchive email' : 'Archive email'}
          aria-pressed={isArchived}
          className={cn(
            'flex h-8 w-8 items-center justify-center rounded-full transition-colors duration-150 hover:bg-[var(--zm-bg-surface-subtle)] disabled:opacity-50',
            isArchived
              ? 'text-[var(--zm-color-primary)]'
              : 'text-[var(--zm-text-muted)] hover:text-[var(--zm-text-secondary)]'
          )}
        >
          {isArchived ? (
            <ArchiveRestore size={17} strokeWidth={1.65} aria-hidden="true" />
          ) : (
            <Archive size={17} strokeWidth={1.65} aria-hidden="true" />
          )}
        </button>

        <button
          type="button"
          disabled={isActionPending}
          onClick={onDelete}
          title="Delete email"
          aria-label="Delete email"
          className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--zm-text-muted)] transition-colors duration-150 hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-color-danger)] disabled:opacity-50"
        >
          <Trash2 size={17} strokeWidth={1.65} aria-hidden="true" />
        </button>

        <span
          aria-hidden="true"
          className="mx-1.5 h-5 w-px bg-[var(--zm-border-subtle)] sm:mx-2"
        />

        <Avatar
          src={currentUser?.avatar}
          name={currentUser?.name ?? currentUser?.email ?? 'User'}
          size="sm"
        />
      </div>
    </header>
  );
});
