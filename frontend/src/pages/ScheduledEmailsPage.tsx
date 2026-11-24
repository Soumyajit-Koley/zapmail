import { useCallback, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Clock } from 'lucide-react';
import { EmailTableSkeleton } from '@/components/common/EmailTableSkeleton';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import {
  isValidFixtureScenario,
  ScheduledEmailTable,
  useScheduledEmails,
} from '@/features/scheduled-emails';
import { useAuth } from '@/hooks/useAuth';
import { useDashboardOutlet } from '@/hooks/useDashboardOutlet';
import type { ScheduledEmail } from '@/types/email';
import { mapScheduledEmailToDetail } from '@/types/emailDetail';

export function ScheduledEmailsPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { searchQuery, filters, refreshTrigger, isPreviewMode, setCounts } =
    useDashboardOutlet();
  const [searchParams] = useSearchParams();

  const rawFixtureParam = searchParams.get('fixture');
  const fixtureScenario = isValidFixtureScenario(rawFixtureParam)
    ? rawFixtureParam
    : 'multiple';

  const { emails, totalCount, isLoading, error, retry, toggleStar } =
    useScheduledEmails({
      searchQuery,
      starredOnly: filters.starredOnly,
      refreshTrigger,
      isPreviewMode,
      fixtureScenario,
    });

  useEffect(() => {
    if (isLoading || error) {
      setCounts({ scheduled: undefined });
      return;
    }
    setCounts({ scheduled: totalCount });
  }, [isLoading, error, totalCount, setCounts]);

  const basePath = isPreviewMode ? '/dev/dashboard-preview' : '/dashboard';

  const handleSelectEmail = useCallback(
    (selected: ScheduledEmail) => {
      const detail = mapScheduledEmailToDetail(
        selected,
        isPreviewMode ? null : user
      );
      navigate(`${basePath}/email/${encodeURIComponent(selected.id)}`, {
        state: {
          email: detail,
          returnTo: `${basePath}/scheduled`,
          sourceMailbox: 'scheduled',
          isArchived: false,
        },
      });
    },
    [basePath, isPreviewMode, navigate, user]
  );

  const hasActiveFilter =
    searchQuery.trim().length > 0 || filters.starredOnly;

  return (
    <section aria-label="Scheduled emails" className="w-full">
      {isLoading ? (
        <EmailTableSkeleton rows={6} />
      ) : error ? (
        <ErrorState
          title="Unable to load scheduled emails"
          message={error.message}
          onRetry={retry}
        />
      ) : emails.length === 0 ? (
        <EmptyState
          icon={<Clock size={22} strokeWidth={1.6} />}
          title={
            hasActiveFilter
              ? 'No matching scheduled emails'
              : 'No scheduled emails'
          }
          description={
            hasActiveFilter
              ? 'Try adjusting your search query or active filter.'
              : 'Emails you schedule will appear here until they are sent.'
          }
        />
      ) : (
        <ScheduledEmailTable
          emails={emails}
          onSelectEmail={handleSelectEmail}
          onToggleStar={toggleStar}
        />
      )}
    </section>
  );
}
