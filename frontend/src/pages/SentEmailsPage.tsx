import { Send } from 'lucide-react';
import { EmptyState } from '@/components/common/EmptyState';
import { useDashboardOutlet } from '@/hooks/useDashboardOutlet';

export function SentEmailsPage() {
  const { searchQuery, filters } = useDashboardOutlet();

  const hasQuery = searchQuery.trim().length > 0 || filters.starredOnly;

  return (
    <section aria-label="Sent emails" className="w-full">
      <div className="border-t border-[var(--zm-border-subtle)]">
        <EmptyState
          icon={<Send size={22} strokeWidth={1.6} />}
          title={hasQuery ? 'No matching sent emails' : 'No sent emails'}
          description={
            hasQuery
              ? 'Adjust your search or filter criteria.'
              : 'Delivered emails will appear here once connected to the backend.'
          }
        />
      </div>
    </section>
  );
}
