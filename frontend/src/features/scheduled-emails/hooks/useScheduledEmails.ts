import { useCallback, useEffect, useMemo, useState } from 'react';
import { useEmailMailbox } from '@/hooks/useEmailMailbox';
import {
  ScheduledEmailServiceError,
  scheduledEmailService,
} from '@/services/scheduledEmailService';
import type {
  ScheduledEmail,
  ScheduledEmailError,
  ScheduledEmailService,
} from '@/types/email';
import {
  getDevScheduledEmailsFixture,
  type ScheduledFixtureScenario,
} from '../fixtures/scheduledEmails.dev';

export interface UseScheduledEmailsOptions {
  searchQuery: string;
  starredOnly: boolean;
  refreshTrigger: number;
  isPreviewMode: boolean;
  fixtureScenario?: ScheduledFixtureScenario;
  service?: ScheduledEmailService;
}

export interface UseScheduledEmailsResult {
  emails: ScheduledEmail[];
  totalCount: number;
  isLoading: boolean;
  error: ScheduledEmailError | null;
  retry: () => void;
  toggleStar: (emailId: string) => void;
}

function toScheduledEmailError(err: unknown): ScheduledEmailError {
  if (err instanceof ScheduledEmailServiceError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: 'REQUEST_FAILED',
    message: 'Failed to load scheduled emails. Please try again.',
  };
}

export function useScheduledEmails({
  searchQuery,
  starredOnly,
  refreshTrigger,
  isPreviewMode,
  fixtureScenario = 'multiple',
  service = scheduledEmailService,
}: UseScheduledEmailsOptions): UseScheduledEmailsResult {
  const {
    deletedIds,
    archivedIds,
    starredOverrides,
    toggleStar: toggleMailboxStar,
  } = useEmailMailbox();

  const [rawEmails, setRawEmails] = useState<ScheduledEmail[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<ScheduledEmailError | null>(null);
  const [manualRetryCount, setManualRetryCount] = useState(0);

  const retry = useCallback(() => {
    setManualRetryCount((prev) => prev + 1);
  }, []);

  const toggleStar = useCallback(
    (emailId: string) => {
      const target = rawEmails.find((item) => item.id === emailId);
      const currentStarred =
        typeof starredOverrides[emailId] === 'boolean'
          ? Boolean(starredOverrides[emailId])
          : Boolean(target?.isStarred);
      void toggleMailboxStar(emailId, currentStarred);
    },
    [rawEmails, starredOverrides, toggleMailboxStar]
  );

  useEffect(() => {
    const controller = new AbortController();

    // Isolated development-only fixture source for visual testing on /dev/dashboard-preview.
    if (import.meta.env.DEV && isPreviewMode) {
      if (fixtureScenario === 'loading') {
        setIsLoading(true);
        setError(null);
        setRawEmails([]);
        return () => controller.abort();
      }

      if (fixtureScenario === 'error') {
        setIsLoading(false);
        setRawEmails([]);
        setError({
          code: 'NETWORK_ERROR',
          message:
            'Development preview error state: unable to reach the scheduled emails service.',
        });
        return () => controller.abort();
      }

      setIsLoading(false);
      setError(null);
      setRawEmails(getDevScheduledEmailsFixture(fixtureScenario));
      return () => controller.abort();
    }

    // Standard authenticated data-access path (never loads dev fixtures).
    let isActive = true;
    setIsLoading(true);
    setError(null);

    service
      .listScheduledEmails(undefined, controller.signal)
      .then((records) => {
        if (!isActive) return;
        setRawEmails(records);
        setIsLoading(false);
      })
      .catch((err: unknown) => {
        if (!isActive || controller.signal.aborted) return;
        setRawEmails([]);
        setError(toScheduledEmailError(err));
        setIsLoading(false);
      });

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [isPreviewMode, fixtureScenario, refreshTrigger, manualRetryCount, service]);

  const activeInboxEmails = useMemo(
    () =>
      rawEmails
        .filter(
          (email) => !deletedIds.has(email.id) && !archivedIds.has(email.id)
        )
        .map((email) => {
          const override = starredOverrides[email.id];
          return typeof override === 'boolean'
            ? { ...email, isStarred: override }
            : email;
        }),
    [rawEmails, deletedIds, archivedIds, starredOverrides]
  );

  const filteredEmails = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();

    return activeInboxEmails.filter((email) => {
      if (starredOnly && !email.isStarred) {
        return false;
      }

      if (!normalizedQuery) {
        return true;
      }

      return (
        email.recipientEmail.toLowerCase().includes(normalizedQuery) ||
        email.subject.toLowerCase().includes(normalizedQuery) ||
        (email.bodyPreview?.toLowerCase().includes(normalizedQuery) ?? false) ||
        email.status.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [activeInboxEmails, searchQuery, starredOnly]);

  return {
    emails: filteredEmails,
    totalCount: activeInboxEmails.length,
    isLoading,
    error,
    retry,
    toggleStar,
  };
}
