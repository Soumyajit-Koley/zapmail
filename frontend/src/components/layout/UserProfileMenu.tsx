import { memo, useEffect, useId, useRef, useState } from 'react';
import { ChevronDown, LogOut } from 'lucide-react';
import { Avatar } from '@/components/common/Avatar';
import { cn } from '@/utils/cn';
import type { User } from '@/types/auth';

export interface UserProfileMenuProps {
  user: User | null;
  isPreviewMode: boolean;
  isLoggingOut: boolean;
  onLogout: () => void;
}

export const UserProfileMenu = memo(function UserProfileMenu({
  user,
  isPreviewMode,
  isLoggingOut,
  onLogout,
}: UserProfileMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const displayName =
    user?.name ?? (isPreviewMode ? 'Preview Session' : 'Account');
  const displayEmail =
    user?.email ??
    (isPreviewMode ? 'Not signed in (DEV preview)' : 'Session unavailable');

  const handleActionClick = () => {
    setIsOpen(false);
    onLogout();
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        aria-controls={menuId}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-[var(--zm-radius-lg)] bg-[var(--zm-bg-surface-subtle)] px-3 py-2.5 text-left transition-colors',
          'hover:bg-[#eceff1]'
        )}
      >
        <Avatar src={user?.avatar} name={user?.name ?? displayName} size="md" />

        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium leading-[1.3] text-[var(--zm-text-primary)]">
            {displayName}
          </p>
          <p className="truncate text-[11.5px] leading-[1.35] text-[var(--zm-text-muted)]">
            {displayEmail}
          </p>
        </div>

        <ChevronDown
          size={15}
          strokeWidth={1.75}
          aria-hidden="true"
          className={cn(
            'shrink-0 text-[var(--zm-text-muted)] transition-transform duration-150',
            isOpen && 'rotate-180'
          )}
        />
      </button>

      {isOpen ? (
        <div
          id={menuId}
          role="menu"
          className="absolute left-0 right-0 top-[calc(100%+6px)] z-[var(--zm-z-popover)] rounded-[var(--zm-radius-md)] border border-[var(--zm-border-input)] bg-[var(--zm-bg-page)] p-1.5 shadow-[var(--zm-shadow-popover)]"
        >
          <div className="border-b border-[var(--zm-border-subtle)] px-2.5 py-2">
            <p className="truncate text-[12px] font-medium text-[var(--zm-text-primary)]">
              {displayName}
            </p>
            <p className="truncate text-[11px] text-[var(--zm-text-muted)]">
              {displayEmail}
            </p>
          </div>

          <button
            type="button"
            role="menuitem"
            disabled={isLoggingOut}
            onClick={handleActionClick}
            className="mt-1 flex w-full items-center gap-2 rounded-[var(--zm-radius-sm)] px-2.5 py-2 text-[13px] font-medium text-[var(--zm-text-secondary)] transition-colors hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)] disabled:opacity-55"
          >
            <LogOut size={15} strokeWidth={1.75} aria-hidden="true" />
            <span>
              {isPreviewMode
                ? 'Exit preview'
                : isLoggingOut
                  ? 'Logging out...'
                  : 'Log out'}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
});
