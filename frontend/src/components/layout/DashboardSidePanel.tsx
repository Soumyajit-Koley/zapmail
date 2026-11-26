import { memo } from 'react';
import { LogOut, X } from 'lucide-react';
import { BrandLogo } from '@/components/common/BrandLogo';
import { Button } from '@/components/ui';
import { SlackConnectionControl } from './SlackConnectionControl';
import { SidebarNav } from './SidebarNav';
import { UserProfileMenu } from './UserProfileMenu';
import type { User } from '@/types/auth';
import type { DashboardCounts } from '@/types/dashboard';

export interface DashboardSidePanelProps {
  basePath: string;
  user: User | null;
  counts: DashboardCounts;
  isPreviewMode: boolean;
  isLoggingOut: boolean;
  onComposeClick: () => void;
  onLogout: () => void;
  onCloseMobile?: () => void;
}

export const DashboardSidePanel = memo(function DashboardSidePanel({
  basePath,
  user,
  counts,
  isPreviewMode,
  isLoggingOut,
  onComposeClick,
  onLogout,
  onCloseMobile,
}: DashboardSidePanelProps) {
  return (
    <aside
      aria-label="Primary navigation"
      className="flex h-full w-[var(--zm-sidebar-width)] shrink-0 flex-col bg-[var(--zm-bg-page)] px-4 py-5"
    >
      {/* Top brand header */}
      <div className="mb-4 flex items-center justify-between px-1">
        <BrandLogo />

        {onCloseMobile ? (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close navigation menu"
            className="flex h-8 w-8 items-center justify-center rounded-md text-[var(--zm-text-muted)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)] md:hidden"
          >
            <X size={18} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>

      {/* User profile section */}
      <UserProfileMenu
        user={user}
        isPreviewMode={isPreviewMode}
        isLoggingOut={isLoggingOut}
        onLogout={onLogout}
      />

      {/* Compose New Email button */}
      <div className="mt-4">
        <Button
          type="button"
          variant="outline-pill"
          size="md"
          fullWidth
          onClick={onComposeClick}
          className="font-medium"
        >
          Compose
        </Button>
      </div>

      {/* Mailbox navigation tabs */}
      <SidebarNav
        basePath={basePath}
        counts={counts}
        onNavigate={onCloseMobile}
      />

      <SlackConnectionControl isPreviewMode={isPreviewMode} />

      {/* Bottom logout section */}
      <div className="mt-auto pt-4">
        <button
          type="button"
          disabled={isLoggingOut}
          onClick={onLogout}
          className="flex h-10 w-full items-center gap-2.5 rounded-[var(--zm-radius-md)] px-3 text-[13.5px] font-medium text-[var(--zm-text-secondary)] transition-colors hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)] disabled:opacity-55"
        >
          <LogOut size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>
            {isPreviewMode
              ? 'Exit preview'
              : isLoggingOut
                ? 'Logging out...'
                : 'Log out'}
          </span>
        </button>
      </div>
    </aside>
  );
});
