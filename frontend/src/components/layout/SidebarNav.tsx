import { memo } from 'react';
import { NavLink } from 'react-router-dom';
import { Archive, Clock, Send, Settings } from 'lucide-react';
import { cn } from '@/utils/cn';
import type { DashboardCounts, DashboardTabKey } from '@/types/dashboard';

export interface SidebarNavProps {
  basePath: string;
  counts: DashboardCounts;
  onNavigate?: () => void;
}

interface NavDefinition {
  key: DashboardTabKey;
  label: string;
  segment: string;
}

const NAV_ITEMS: readonly NavDefinition[] = [
  { key: 'scheduled', label: 'Scheduled', segment: 'scheduled' },
  { key: 'sent', label: 'Sent', segment: 'sent' },
  { key: 'archive', label: 'Archive', segment: 'archive' },
  { key: 'settings', label: 'Integrations', segment: 'settings/integrations' },
] as const;

function renderNavIcon(key: DashboardTabKey, isActive: boolean) {
  const iconProps = {
    size: 16,
    strokeWidth: isActive ? 1.9 : 1.65,
    'aria-hidden': true as const,
    className: cn(
      isActive
        ? 'text-[var(--zm-text-primary)]'
        : 'text-[var(--zm-text-secondary)]'
    ),
  };

  if (key === 'scheduled') {
    return <Clock {...iconProps} />;
  }
  if (key === 'sent') {
    return <Send {...iconProps} />;
  }
  if (key === 'archive') {
    return <Archive {...iconProps} />;
  }
  return <Settings {...iconProps} />;
}

export const SidebarNav = memo(function SidebarNav({
  basePath,
  counts,
  onNavigate,
}: SidebarNavProps) {
  return (
    <nav aria-label="Mailboxes" className="mt-6">
      <p className="mb-2 px-3 text-[11px] font-medium uppercase tracking-[0.06em] text-[var(--zm-text-muted)]">
        CORE
      </p>

      <ul className="space-y-1">
        {NAV_ITEMS.map((item) => {
          const count = counts[item.key];

          return (
            <li key={item.key}>
              <NavLink
                to={`${basePath}/${item.segment}`}
                onClick={onNavigate}
                className={({ isActive }) =>
                  cn(
                    'flex h-10 items-center justify-between rounded-[var(--zm-radius-md)] px-3 text-[14px] transition-colors',
                    isActive
                      ? 'bg-[var(--zm-bg-brand-soft)] font-semibold text-[var(--zm-text-primary)]'
                      : 'font-normal text-[var(--zm-text-secondary)] hover:bg-[var(--zm-bg-surface-hover)] hover:text-[var(--zm-text-primary)]'
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span className="flex items-center gap-2.5">
                      {renderNavIcon(item.key, isActive)}
                      <span>{item.label}</span>
                    </span>

                    {typeof count === 'number' ? (
                      <span className="text-[12px] font-normal tabular-nums text-[var(--zm-text-secondary)]">
                        {count}
                      </span>
                    ) : null}
                  </>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
});
