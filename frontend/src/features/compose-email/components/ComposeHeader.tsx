import { memo } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui';
import { formatScheduleDisplayLabel } from '@/utils/scheduleDates';
import { AttachmentButton } from './AttachmentButton';
import { SchedulingButton } from './SchedulingButton';

export interface ComposeHeaderProps {
  attachmentCount: number;
  scheduledAt: Date | null;
  isSchedulePopoverOpen: boolean;
  isSubmitting: boolean;
  onBack: () => void;
  onAttachClick: () => void;
  onToggleSchedulePopover: () => void;
  onSubmitClick: () => void;
}

export const ComposeHeader = memo(function ComposeHeader({
  attachmentCount,
  scheduledAt,
  isSchedulePopoverOpen,
  isSubmitting,
  onBack,
  onAttachClick,
  onToggleSchedulePopover,
  onSubmitClick,
}: ComposeHeaderProps) {
  const isScheduled = scheduledAt !== null;
  const scheduleDisplay = formatScheduleDisplayLabel(scheduledAt);

  const submitLabel = isSubmitting
    ? isScheduled
      ? 'Scheduling...'
      : 'Sending...'
    : isScheduled
      ? 'Send Later'
      : 'Send';

  return (
    <header className="flex h-[var(--zm-header-height)] shrink-0 items-center justify-between px-4 sm:px-6">
      {/* Left: Back arrow + heading */}
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onBack}
          disabled={isSubmitting}
          aria-label="Back to emails"
          title="Back"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[var(--zm-text-primary)] transition-colors duration-150 hover:bg-[var(--zm-bg-surface-subtle)] disabled:opacity-50"
        >
          <ArrowLeft size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>

        <h1 className="truncate text-[18px] font-medium tracking-[-0.01em] text-[var(--zm-text-primary)] sm:text-[19px]">
          Compose New Email
        </h1>
      </div>

      {/* Right: Attachment icon, Clock (Send Later) icon, Send / Send Later button */}
      <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
        <AttachmentButton
          count={attachmentCount}
          disabled={isSubmitting}
          onClick={onAttachClick}
        />

        <div data-schedule-trigger="true">
          <SchedulingButton
            hasSchedule={isScheduled}
            isOpen={isSchedulePopoverOpen}
            scheduleLabel={scheduleDisplay}
            disabled={isSubmitting}
            onClick={onToggleSchedulePopover}
          />
        </div>

        <Button
          type="button"
          variant="outline-pill"
          size="sm"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          onClick={onSubmitClick}
          leftIcon={
            isSubmitting ? (
              <Loader2
                size={14}
                strokeWidth={2}
                className="animate-spin"
                aria-hidden="true"
              />
            ) : undefined
          }
          className="ml-0.5 min-w-[78px] px-5 text-[13px] font-medium"
        >
          {submitLabel}
        </Button>
      </div>
    </header>
  );
});
