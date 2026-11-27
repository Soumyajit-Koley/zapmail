import { useCallback, useEffect, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Send } from 'lucide-react';
import { EmptyState } from '@/components/common/EmptyState';
import { EmailTableSkeleton } from '@/components/common/EmailTableSkeleton';
import { ErrorState } from '@/components/common/ErrorState';
import {
  isValidFixtureScenario,
  ScheduledEmailTable,
  useScheduledEmails,
} from '@/features/scheduled-emails';
import { sentEmailService } from '@/services/scheduledEmailService';
import { useAuth } from '@/hooks/useAuth';
import { useDashboardOutlet } from '@/hooks/useDashboardOutlet';
import type { ScheduledEmail } from '@/types/email';
import { mapScheduledEmailToDetail } from '@/types/emailDetail';

export function SentEmailsPage() {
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
      service: sentEmailService,
    });

  const mailboxEmails = useMemo(
    () =>
      isPreviewMode
        ? emails.map((email) => ({
            ...email,
            status: 'sent' as const,
            sentAt: email.scheduledAt,
          }))
        : emails,
    [emails, isPreviewMode]
  );

  useEffect(() => {
    if (isLoading || error) {
      setCounts({ sent: undefined });
      return;
    }
    setCounts({ sent: totalCount });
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
          returnTo: `${basePath}/sent`,
          sourceMailbox: 'sent',
          isArchived: false,
        },
      });
    },
    [basePath, isPreviewMode, navigate, user]
  );

  const hasActiveFilter = searchQuery.trim().length > 0 || filters.starredOnly;

  return (
    <section aria-label="Sent emails" className="w-full">
      {isLoading ? (
        <EmailTableSkeleton rows={6} />
      ) : error ? (
        <ErrorState
          title="Unable to load sent emails"
          message={error.message}
          onRetry={retry}
        />
      ) : mailboxEmails.length === 0 ? (
        <EmptyState
          icon={<Send size={22} strokeWidth={1.6} />}
          title={hasActiveFilter ? 'No matching sent emails' : 'No sent emails'}
          description={
            hasActiveFilter
              ? 'Adjust your search or filter criteria.'
              : 'Sent emails will appear here once they are accepted by the sender.'
          }
        />
      ) : (
        <ScheduledEmailTable
          emails={mailboxEmails}
          mailbox="sent"
          onSelectEmail={handleSelectEmail}
          onToggleStar={toggleStar}
        />
      )}
    </section>
  );
}
