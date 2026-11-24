import { useEffect, useState } from 'react';
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { ArrowLeft, MailX } from 'lucide-react';
import { Avatar } from '@/components/common/Avatar';
import { EmptyState } from '@/components/common/EmptyState';
import { ErrorState } from '@/components/common/ErrorState';
import { Button } from '@/components/ui';
import {
  EmailAttachmentList,
  EmailBody,
  EmailDetailHeader,
  EmailSenderInfo,
} from '@/features/email-detail';
import { getDevScheduledEmailsFixture } from '@/features/scheduled-emails/fixtures/scheduledEmails.dev';
import { useAuth } from '@/hooks/useAuth';
import { useEmailMailbox } from '@/hooks/useEmailMailbox';
import { emailDetailService } from '@/services/emailDetailService';
import {
  mapScheduledEmailToDetail,
  type EmailDetail,
  type EmailDetailLocationState,
  type EmailDetailService,
} from '@/types/emailDetail';

export interface EmailDetailPageProps {
  fallbackBackPath: string;
  email?: EmailDetail | null;
  isLoading?: boolean;
  error?: string | null;
  isPreviewMode?: boolean;
  service?: EmailDetailService;
  onStarChange?: (emailId: string, isStarred: boolean) => void;
  onArchive?: (emailId: string) => void;
  onDelete?: (emailId: string) => void;
}

function EmailDetailSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading email details"
      className="mx-auto w-full max-w-[var(--zm-content-max-width)] px-4 pt-6 sm:px-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3.5">
          <div className="h-10 w-10 shrink-0 animate-pulse rounded-full bg-[var(--zm-bg-surface-subtle)]" />
          <div className="space-y-2 pt-1">
            <div className="h-3.5 w-48 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
            <div className="h-3 w-24 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
          </div>
        </div>
        <div className="h-3 w-28 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
      </div>

      <div className="mt-6 space-y-3 sm:pl-[54px]">
        <div className="h-3.5 w-32 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
        <div className="h-3.5 w-full max-w-[540px] animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
        <div className="h-3.5 w-4/5 max-w-[460px] animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
        <div className="h-3.5 w-3/5 max-w-[360px] animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
      </div>
    </div>
  );
}

export function EmailDetailPage({
  fallbackBackPath,
  email: emailProp,
  isLoading: isLoadingProp,
  error: errorProp,
  isPreviewMode = false,
  service = emailDetailService,
  onStarChange,
  onArchive,
  onDelete,
}: EmailDetailPageProps) {
  const navigate = useNavigate();
  const location = useLocation();
  const { emailId } = useParams<{ emailId: string }>();
  const [searchParams] = useSearchParams();
  const { user } = useAuth();
  const {
    archivedEmails,
    isArchived: checkIsArchived,
    isDeleted: checkIsDeleted,
    getStarredState,
    toggleStar: toggleMailboxStar,
    archiveEmail: archiveInMailbox,
    unarchiveEmail: unarchiveInMailbox,
    deleteEmail: deleteInMailbox,
  } = useEmailMailbox();

  const routeState = (location.state as EmailDetailLocationState | null) ?? null;
  const resolvedReturnPath = routeState?.returnTo || fallbackBackPath;
  const basePath = isPreviewMode ? '/dev/dashboard-preview' : '/dashboard';

  const devStateOverride =
    import.meta.env.DEV && isPreviewMode ? searchParams.get('state') : null;

  const initialEmail = emailProp ?? routeState?.email ?? null;

  const [emailRecord, setEmailRecord] = useState<EmailDetail | null>(
    initialEmail
  );
  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (devStateOverride === 'loading') return true;
    if (typeof isLoadingProp === 'boolean') return isLoadingProp;
    if (typeof routeState?.isLoading === 'boolean') return routeState.isLoading;
    return !initialEmail && Boolean(emailId);
  });
  const [errorMessage, setErrorMessage] = useState<string | null>(() => {
    if (devStateOverride === 'error') {
      return 'Unable to load this email message. Please try again.';
    }
    return errorProp ?? routeState?.error ?? null;
  });
  const [isActionPending, setIsActionPending] = useState(false);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (devStateOverride === 'loading') {
      setIsLoading(true);
      setErrorMessage(null);
      setEmailRecord(null);
      return;
    }

    if (devStateOverride === 'error') {
      setIsLoading(false);
      setErrorMessage('Unable to load this email message. Please try again.');
      setEmailRecord(null);
      return;
    }

    if (devStateOverride === 'not-found') {
      setIsLoading(false);
      setErrorMessage(null);
      setEmailRecord(null);
      return;
    }

    if (emailId && checkIsDeleted(emailId)) {
      setIsLoading(false);
      setErrorMessage(null);
      setEmailRecord(null);
      return;
    }

    const incomingEmail = emailProp ?? routeState?.email ?? null;
    if (incomingEmail) {
      setEmailRecord({
        ...incomingEmail,
        isStarred: getStarredState(incomingEmail.id, incomingEmail.isStarred),
      });
      setIsLoading(Boolean(isLoadingProp ?? routeState?.isLoading));
      setErrorMessage(errorProp ?? routeState?.error ?? null);
      return;
    }

    if (!emailId) {
      setIsLoading(false);
      setEmailRecord(null);
      return;
    }

    // Check if the message exists in the client archive mailbox
    const archivedMatch = archivedEmails.find((item) => item.id === emailId);
    if (archivedMatch) {
      setEmailRecord({
        ...archivedMatch,
        isStarred: getStarredState(archivedMatch.id, archivedMatch.isStarred),
      });
      setIsLoading(false);
      setErrorMessage(null);
      return;
    }

    // In DEV preview mode, resolve from dev fixture if user reloaded the detail URL directly
    if (import.meta.env.DEV && isPreviewMode) {
      const devMatch = getDevScheduledEmailsFixture('multiple').find(
        (item) => item.id === emailId
      );
      if (devMatch) {
        const mapped = mapScheduledEmailToDetail(devMatch, null);
        setEmailRecord({
          ...mapped,
          isStarred: getStarredState(mapped.id, mapped.isStarred),
        });
        setIsLoading(false);
        setErrorMessage(null);
        return;
      }
    }

    const controller = new AbortController();
    let isActive = true;

    setIsLoading(true);
    setErrorMessage(null);

    service
      .getEmailById(emailId, controller.signal)
      .then((fetched) => {
        if (!isActive) return;
        setEmailRecord(
          fetched
            ? {
                ...fetched,
                isStarred: getStarredState(fetched.id, fetched.isStarred),
              }
            : null
        );
        setIsLoading(false);
      })
      .catch(() => {
        if (!isActive || controller.signal.aborted) return;
        setEmailRecord(null);
        setErrorMessage('Failed to load email details. Please try again.');
        setIsLoading(false);
      });

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [
    devStateOverride,
    emailProp,
    routeState?.email,
    routeState?.isLoading,
    routeState?.error,
    isLoadingProp,
    errorProp,
    emailId,
    archivedEmails,
    checkIsDeleted,
    getStarredState,
    isPreviewMode,
    service,
    reloadTick,
  ]);

  const handleBack = () => {
    navigate(resolvedReturnPath);
  };

  const handleToggleStar = async () => {
    if (!emailRecord || isActionPending) return;
    const currentStarred = emailRecord.isStarred;
    const optimisticStarred = !currentStarred;

    setEmailRecord((prev) =>
      prev ? { ...prev, isStarred: optimisticStarred } : prev
    );
    onStarChange?.(emailRecord.id, optimisticStarred);

    setIsActionPending(true);
    try {
      await toggleMailboxStar(emailRecord.id, currentStarred);
    } catch {
      setEmailRecord((prev) =>
        prev ? { ...prev, isStarred: currentStarred } : prev
      );
      setActionBanner('Unable to update star status.');
    } finally {
      setIsActionPending(false);
    }
  };

  const currentlyArchived = emailRecord
    ? Boolean(routeState?.isArchived) || checkIsArchived(emailRecord.id)
    : false;

  const handleArchive = async () => {
    if (!emailRecord || isActionPending) return;
    setIsActionPending(true);
    setActionBanner(null);

    try {
      if (currentlyArchived) {
        const restoredMailbox = await unarchiveInMailbox(emailRecord.id);
        navigate(`${basePath}/${restoredMailbox}`, { replace: true });
      } else {
        await archiveInMailbox(emailRecord, routeState?.sourceMailbox);
        onArchive?.(emailRecord.id);
        navigate(resolvedReturnPath, { replace: true });
      }
    } catch {
      setActionBanner(
        currentlyArchived
          ? 'Unable to unarchive this email.'
          : 'Unable to archive this email.'
      );
      setIsActionPending(false);
    }
  };

  const handleDelete = async () => {
    if (!emailRecord || isActionPending) return;
    setIsActionPending(true);
    setActionBanner(null);

    try {
      await deleteInMailbox(emailRecord.id);
      onDelete?.(emailRecord.id);
      navigate(resolvedReturnPath, { replace: true });
    } catch {
      setActionBanner('Unable to delete this email.');
      setIsActionPending(false);
    }
  };

  // Loading state
  if (isLoading) {
    return (
      <div className="flex min-h-screen w-full flex-col bg-[var(--zm-bg-page)]">
        <header className="flex h-[var(--zm-header-height)] shrink-0 items-center justify-between px-4 sm:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBack}
              title="Back to inbox"
              aria-label="Back to inbox"
              className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--zm-text-primary)] transition-colors hover:bg-[var(--zm-bg-surface-subtle)]"
            >
              <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <div className="h-5 w-56 animate-pulse rounded bg-[var(--zm-bg-surface-subtle)]" />
          </div>
          <Avatar
            src={user?.avatar}
            name={user?.name ?? user?.email ?? 'User'}
            size="sm"
          />
        </header>

        <EmailDetailSkeleton />
      </div>
    );
  }

  // Error or Not Found state (never populated with fabricated sample content)
  if (errorMessage || !emailRecord) {
    return (
      <div className="flex min-h-screen w-full flex-col bg-[var(--zm-bg-page)]">
        <header className="flex h-[var(--zm-header-height)] shrink-0 items-center justify-between px-4 sm:px-6">
          <button
            type="button"
            onClick={handleBack}
            title="Back to inbox"
            aria-label="Back to inbox"
            className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--zm-text-primary)] transition-colors hover:bg-[var(--zm-bg-surface-subtle)]"
          >
            <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
          </button>

          <Avatar
            src={user?.avatar}
            name={user?.name ?? user?.email ?? 'User'}
            size="sm"
          />
        </header>

        <main className="mx-auto flex w-full max-w-[var(--zm-content-max-width)] flex-1 items-center justify-center px-4 py-12">
          {errorMessage ? (
            <ErrorState
              title="Unable to load email"
              message={errorMessage}
              onRetry={() => setReloadTick((prev) => prev + 1)}
            />
          ) : (
            <EmptyState
              icon={<MailX size={24} strokeWidth={1.6} />}
              title="Email not found"
              description="The selected email details are unavailable or may have been deleted."
              action={
                <Button variant="outline-pill" size="sm" onClick={handleBack}>
                  Back to inbox
                </Button>
              }
            />
          )}
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen w-full flex-col bg-[var(--zm-bg-page)]">
      <EmailDetailHeader
        subject={emailRecord.subject}
        isStarred={emailRecord.isStarred}
        isArchived={currentlyArchived}
        currentUser={isPreviewMode ? null : user}
        isActionPending={isActionPending}
        onBack={handleBack}
        onToggleStar={() => {
          void handleToggleStar();
        }}
        onArchive={() => {
          void handleArchive();
        }}
        onDelete={() => {
          void handleDelete();
        }}
      />

      <main className="mx-auto w-full max-w-[var(--zm-content-max-width)] flex-1 px-4 pb-16 pt-5 sm:px-6">
        {actionBanner ? (
          <div
            role="alert"
            className="mb-4 rounded-[var(--zm-radius-md)] border border-red-200 bg-red-50 px-3.5 py-2 text-[12.5px] text-[var(--zm-color-danger)]"
          >
            {actionBanner}
          </div>
        ) : null}

        <EmailSenderInfo
          sender={emailRecord.sender}
          recipients={emailRecord.recipients}
          status={emailRecord.status}
          sentAt={emailRecord.sentAt}
          scheduledAt={emailRecord.scheduledAt}
          currentUserEmail={isPreviewMode ? null : user?.email}
        />

        <EmailBody bodyHtml={emailRecord.bodyHtml} />

        <EmailAttachmentList attachments={emailRecord.attachments} />
      </main>
    </div>
  );
}
