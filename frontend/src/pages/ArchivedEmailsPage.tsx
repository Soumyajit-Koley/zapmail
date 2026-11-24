import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Archive } from 'lucide-react';
import { EmptyState } from '@/components/common/EmptyState';
import { ArchivedEmailTable } from '@/features/archive-emails/components/ArchivedEmailTable';
import { useDashboardOutlet } from '@/hooks/useDashboardOutlet';
import { useEmailMailbox } from '@/hooks/useEmailMailbox';
import type { ArchivedEmailItem } from '@/types/emailDetail';

export function ArchivedEmailsPage() {
  const navigate = useNavigate();
  const { searchQuery, filters, isPreviewMode } = useDashboardOutlet();
  const { archivedEmails, deletedIds, getStarredState, toggleStar } =
    useEmailMailbox();

  const visibleArchived = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();

    return archivedEmails
      .filter((item) => !deletedIds.has(item.id))
      .map((item) => ({
        ...item,
        isStarred: getStarredState(item.id, item.isStarred),
      }))
      .filter((item) => {
        if (filters.starredOnly && !item.isStarred) {
          return false;
        }
        if (!normalizedQuery) {
          return true;
        }
        const recipientMatch = item.recipients.some((r) =>
          r.email.toLowerCase().includes(normalizedQuery)
        );
        return (
          recipientMatch ||
          item.subject.toLowerCase().includes(normalizedQuery) ||
          item.bodyHtml.toLowerCase().includes(normalizedQuery)
        );
      });
  }, [
    archivedEmails,
    deletedIds,
    getStarredState,
    searchQuery,
    filters.starredOnly,
  ]);

  const basePath = isPreviewMode ? '/dev/dashboard-preview' : '/dashboard';

  const handleSelectEmail = useCallback(
    (selected: ArchivedEmailItem) => {
      navigate(`${basePath}/email/${encodeURIComponent(selected.id)}`, {
        state: {
          email: selected,
          returnTo: `${basePath}/archive`,
          sourceMailbox: selected.sourceMailbox,
          isArchived: true,
        },
      });
    },
    [basePath, navigate]
  );

  const handleToggleStar = useCallback(
    (emailId: string) => {
      const target = archivedEmails.find((item) => item.id === emailId);
      const current = getStarredState(emailId, Boolean(target?.isStarred));
      void toggleStar(emailId, current);
    },
    [archivedEmails, getStarredState, toggleStar]
  );

  const hasActiveFilter =
    searchQuery.trim().length > 0 || filters.starredOnly;

  return (
    <section aria-label="Archived emails" className="w-full">
      {visibleArchived.length === 0 ? (
        <div className="border-t border-[var(--zm-border-subtle)]">
          <EmptyState
            icon={<Archive size={22} strokeWidth={1.6} />}
            title={
              hasActiveFilter
                ? 'No matching archived emails'
                : 'No archived emails'
            }
            description={
              hasActiveFilter
                ? 'Try adjusting your search query or active filter.'
                : 'Emails you archive from the email view will appear here.'
            }
          />
        </div>
      ) : (
        <ArchivedEmailTable
          emails={visibleArchived}
          onSelectEmail={handleSelectEmail}
          onToggleStar={handleToggleStar}
        />
      )}
    </section>
  );
}
