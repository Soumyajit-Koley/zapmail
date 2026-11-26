import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import {
  AttachmentList,
  AttachmentUploader,
  AddSenderDialog,
  ComposeHeader,
  RateLimitControls,
  RecipientInput,
  RichTextEditor,
  SchedulingPopover,
  SenderSelector,
  SubjectInput,
  useComposeEmail,
  type AttachmentUploaderHandle,
} from '@/features/compose-email';

export interface ComposeEmailPageProps {
  fallbackBackPath: string;
  isPreviewMode?: boolean;
}

export function ComposeEmailPage({
  fallbackBackPath,
  isPreviewMode = false,
}: ComposeEmailPageProps) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const attachmentUploaderRef = useRef<AttachmentUploaderHandle>(null);
  const [isSchedulePopoverOpen, setIsSchedulePopoverOpen] = useState(false);
  const [isAddSenderOpen, setIsAddSenderOpen] = useState(false);

  const {
    senders,
    selectedSenderId,
    isLoadingSenders,
    addSender,
    addDemoSender,
    recipients,
    subject,
    delayBetweenEmails,
    hourlyLimit,
    attachments,
    scheduledAt,
    formErrors,
    attachmentNotice,
    submissionError,
    submissionResult,
    isSubmitting,
    setSelectedSenderId,
    addRecipients,
    removeRecipient,
    clearRecipientError,
    setSubject,
    setDelayBetweenEmails,
    setHourlyLimit,
    handleEditorChange,
    handleFilesSelected,
    removeAttachment,
    dismissAttachmentNotice,
    setScheduledAt,
    dismissSubmissionError,
    submitEmail,
  } = useComposeEmail({
    isPreviewMode,
    preferredSenderEmail: isPreviewMode ? undefined : user?.email,
  });

  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate(fallbackBackPath, { replace: true });
    }
  };

  const handleSubmit = async () => {
    const ok = await submitEmail();
    if (ok) {
      navigate(fallbackBackPath, { replace: true });
    }
  };

  const handleAddSender = async (
    input: Parameters<typeof addSender>[0]
  ): Promise<void> => {
    await addSender(input);
    setIsAddSenderOpen(false);
  };

  const handleCreateDemoSender = async (
    input: Parameters<typeof addDemoSender>[0]
  ): Promise<void> => {
    await addDemoSender(input);
    setIsAddSenderOpen(false);
  };

  return (
    <div className="relative flex min-h-screen w-full flex-col bg-[var(--zm-bg-page)]">
      {/* Hidden native attachment file input */}
      <AttachmentUploader
        ref={attachmentUploaderRef}
        disabled={isSubmitting}
        onFilesSelected={handleFilesSelected}
      />

      {/* Full-width Top Header */}
      <ComposeHeader
        attachmentCount={attachments.length}
        scheduledAt={scheduledAt}
        isSchedulePopoverOpen={isSchedulePopoverOpen}
        isSubmitting={isSubmitting}
        onBack={handleBack}
        onAttachClick={() => attachmentUploaderRef.current?.openPicker()}
        onToggleSchedulePopover={() =>
          setIsSchedulePopoverOpen((prev) => !prev)
        }
        onSubmitClick={() => {
          void handleSubmit();
        }}
      />

      {/* Floating Send Later Popover anchored below top-right header */}
      <SchedulingPopover
        isOpen={isSchedulePopoverOpen}
        committedDate={scheduledAt}
        onClose={() => setIsSchedulePopoverOpen(false)}
        onCommit={(nextDate) => setScheduledAt(nextDate)}
      />

      {/* Centered Compose Form Column */}
      <main className="mx-auto w-full max-w-[var(--zm-content-max-width)] flex-1 px-4 pb-12 pt-3 sm:px-6">
        {submissionError ? (
          <div
            role="alert"
            className="mb-4 flex items-start justify-between gap-3 rounded-[var(--zm-radius-md)] border border-red-200 bg-red-50 px-3.5 py-2.5 text-[12.5px] text-[var(--zm-color-danger)]"
          >
            <div className="flex items-start gap-2">
              <AlertCircle
                size={15}
                strokeWidth={1.75}
                aria-hidden="true"
                className="mt-0.5 shrink-0"
              />
              <span>{submissionError.message}</span>
            </div>
            <button
              type="button"
              onClick={dismissSubmissionError}
              aria-label="Dismiss error"
              className="text-[var(--zm-color-danger)]/80 hover:text-[var(--zm-color-danger)]"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </div>
        ) : null}

        {submissionResult ? (
          <div
            role="status"
            className="mb-4 flex items-center gap-2 rounded-[var(--zm-radius-md)] border border-[var(--zm-color-primary)]/30 bg-[var(--zm-bg-brand-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--zm-text-primary)]"
          >
            <CheckCircle2
              size={15}
              strokeWidth={1.8}
              aria-hidden="true"
              className="shrink-0 text-[var(--zm-color-primary)]"
            />
            <span>
              {submissionResult.status === 'scheduled'
                ? 'Email job scheduled successfully.'
                : 'Email queued for delivery.'}
            </span>
          </div>
        ) : null}

        {formErrors.schedule ? (
          <p
            role="alert"
            className="mb-3 text-[12px] text-[var(--zm-color-danger)]"
          >
            {formErrors.schedule}
          </p>
        ) : null}

        {/* From Sender Row */}
        <SenderSelector
          senders={senders}
          signedInEmail={isPreviewMode ? undefined : user?.email}
          selectedSenderId={selectedSenderId}
          isLoading={isLoadingSenders}
          error={formErrors.senderId}
          disabled={isSubmitting}
          onSelect={setSelectedSenderId}
          onAddSender={
            isPreviewMode ? undefined : () => setIsAddSenderOpen(true)
          }
        />

        {/* To Recipients Row + Upload List */}
        <RecipientInput
          recipients={recipients}
          error={formErrors.recipients}
          disabled={isSubmitting}
          onAddRecipients={addRecipients}
          onRemoveRecipient={removeRecipient}
          onClearError={clearRecipientError}
        />

        {/* Subject Row */}
        <SubjectInput
          value={subject}
          error={formErrors.subject}
          disabled={isSubmitting}
          onChange={setSubject}
        />

        {/* Delay between 2 emails & Hourly Limit */}
        <RateLimitControls
          delayBetweenEmails={delayBetweenEmails}
          hourlyLimit={hourlyLimit}
          delayError={formErrors.delayBetweenEmails}
          hourlyLimitError={formErrors.hourlyLimit}
          disabled={isSubmitting}
          onDelayChange={setDelayBetweenEmails}
          onHourlyLimitChange={setHourlyLimit}
        />

        {/* TipTap Rich-Text Editor */}
        <RichTextEditor
          error={formErrors.body}
          disabled={isSubmitting}
          onChange={handleEditorChange}
        />

        {/* Attachment validation notice & preview cards */}
        {attachmentNotice ? (
          <div
            role="alert"
            className="mt-3 flex items-center justify-between gap-2 rounded-[var(--zm-radius-md)] border border-red-200 bg-red-50 px-3 py-2 text-[12px] text-[var(--zm-color-danger)]"
          >
            <span>{attachmentNotice}</span>
            <button
              type="button"
              onClick={dismissAttachmentNotice}
              aria-label="Dismiss attachment notice"
            >
              <X size={14} strokeWidth={2} />
            </button>
          </div>
        ) : null}

        <AttachmentList
          attachments={attachments}
          onRemove={removeAttachment}
          disabled={isSubmitting}
        />
      </main>

      <AddSenderDialog
        isOpen={isAddSenderOpen}
        email={isPreviewMode ? undefined : user?.email}
        displayName={isPreviewMode ? undefined : user?.name}
        onClose={() => setIsAddSenderOpen(false)}
        onSubmit={handleAddSender}
        onCreateDemo={
          import.meta.env.DEV && !isPreviewMode
            ? handleCreateDemoSender
            : undefined
        }
      />
    </div>
  );
}
