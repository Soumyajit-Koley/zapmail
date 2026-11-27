import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { DashboardSidePanel, DashboardTopBar } from '@/components/layout';
import { useAuth } from '@/hooks/useAuth';
import { useEmailMailbox } from '@/hooks/useEmailMailbox';
import {
  scheduledEmailService,
  sentEmailService,
} from '@/services/scheduledEmailService';
import type {
  DashboardCounts,
  DashboardFilterState,
  DashboardOutletContext,
} from '@/types/dashboard';

export interface DashboardLayoutProps {
  basePath: string;
  isPreviewMode?: boolean;
}

export function DashboardLayout({
  basePath,
  isPreviewMode = false,
}: DashboardLayoutProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, logout, isSubmitting } = useAuth();
  const { archivedEmails } = useEmailMailbox();

  const [searchQuery, setSearchQuery] = useState('');
  const [filters, setFilters] = useState<DashboardFilterState>({
    starredOnly: false,
  });
  const [counts, setCountsState] = useState<DashboardCounts>({});
  const [refreshTrigger, setRefreshTrigger] = useState(0);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
      }
    };
  }, []);

  const setCounts = useCallback((nextCounts: DashboardCounts) => {
    setCountsState((prev) => {
      if (
        prev.scheduled === nextCounts.scheduled &&
        prev.sent === nextCounts.sent &&
        prev.archive === nextCounts.archive
      ) {
        return prev;
      }
      return { ...prev, ...nextCounts };
    });
  }, []);

  useEffect(() => {
    if (isPreviewMode) return;

    const controller = new AbortController();
    void Promise.all([
      scheduledEmailService.getEmailCount(controller.signal),
      sentEmailService.getEmailCount(controller.signal),
    ])
      .then(([scheduled, sent]) => {
        if (controller.signal.aborted) return;
        setCounts({ scheduled, sent });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCounts({ scheduled: undefined, sent: undefined });
      });

    return () => controller.abort();
  }, [isPreviewMode, location.pathname, refreshTrigger, setCounts]);

  useEffect(() => {
    if (
      isPreviewMode ||
      (location.pathname !== `${basePath}/scheduled` &&
        location.pathname !== `${basePath}/sent`)
    ) {
      return;
    }

    const refreshVisibleMailbox = () => {
      if (document.visibilityState === 'visible') {
        setRefreshTrigger((prev) => prev + 1);
      }
    };
    const intervalId = window.setInterval(refreshVisibleMailbox, 15_000);
    document.addEventListener('visibilitychange', refreshVisibleMailbox);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', refreshVisibleMailbox);
    };
  }, [basePath, isPreviewMode, location.pathname]);

  const mergedCounts = useMemo<DashboardCounts>(
    () => ({
      ...counts,
      archive: archivedEmails.length,
    }),
    [counts, archivedEmails.length]
  );

  const handleComposeClick = useCallback(() => {
    setMobileMenuOpen(false);
    navigate(`${basePath}/compose`);
  }, [basePath, navigate]);

  const handleLogout = useCallback(() => {
    setMobileMenuOpen(false);
    if (isPreviewMode) {
      navigate('/login');
      return;
    }
    void logout().then(() => {
      navigate('/login', { replace: true });
    });
  }, [isPreviewMode, logout, navigate]);

  const handleRefresh = useCallback(() => {
    setRefreshTrigger((prev) => prev + 1);
    setIsRefreshing(true);
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      setIsRefreshing(false);
    }, 350);
  }, []);

  const handleOpenMobileMenu = useCallback(() => {
    setMobileMenuOpen(true);
  }, []);

  const handleCloseMobileMenu = useCallback(() => {
    setMobileMenuOpen(false);
  }, []);

  const outletContext = useMemo<DashboardOutletContext>(
    () => ({
      searchQuery,
      filters,
      refreshTrigger,
      isPreviewMode,
      setCounts,
    }),
    [searchQuery, filters, refreshTrigger, isPreviewMode, setCounts]
  );

  return (
    <div className="flex min-h-screen w-full bg-[var(--zm-bg-page)]">
      {/* Desktop left side panel */}
      <div className="hidden md:sticky md:top-0 md:flex md:h-screen">
        <DashboardSidePanel
          basePath={basePath}
          user={isPreviewMode ? null : user}
          counts={mergedCounts}
          isPreviewMode={isPreviewMode}
          isLoggingOut={isSubmitting}
          onComposeClick={handleComposeClick}
          onLogout={handleLogout}
        />
      </div>

      {/* Mobile slide-over navigation drawer */}
      {mobileMenuOpen ? (
        <div
          className="fixed inset-0 z-[var(--zm-z-modal-backdrop)] flex md:hidden"
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div
            className="fixed inset-0 bg-[var(--zm-bg-overlay)]"
            onClick={handleCloseMobileMenu}
          />
          <div className="relative z-[var(--zm-z-modal)] h-full shadow-[var(--zm-shadow-modal)]">
            <DashboardSidePanel
              basePath={basePath}
              user={isPreviewMode ? null : user}
              counts={mergedCounts}
              isPreviewMode={isPreviewMode}
              isLoggingOut={isSubmitting}
              onComposeClick={handleComposeClick}
              onLogout={handleLogout}
              onCloseMobile={handleCloseMobileMenu}
            />
          </div>
        </div>
      ) : null}

      {/* Main content area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <DashboardTopBar
          searchQuery={searchQuery}
          filters={filters}
          isRefreshing={isRefreshing}
          showMailboxControls={
            location.pathname !== `${basePath}/settings/integrations`
          }
          onSearchChange={setSearchQuery}
          onFiltersChange={setFilters}
          onRefresh={handleRefresh}
          onOpenMobileMenu={handleOpenMobileMenu}
        />

        <main className="flex-1 px-4 pb-8 pt-3 sm:px-7">
          <Outlet context={outletContext} />
        </main>
      </div>
    </div>
  );
}
