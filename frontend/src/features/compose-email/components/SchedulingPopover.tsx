import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import {
  isFutureDate,
  type QuickScheduleOptionItem,
} from '@/utils/scheduleDates';
import { DateTimePicker } from './DateTimePicker';
import { QuickScheduleOptions } from './QuickScheduleOptions';

export interface SchedulingPopoverProps {
  isOpen: boolean;
  committedDate: Date | null;
  onClose: () => void;
  onCommit: (nextDate: Date | null) => void;
}

export function SchedulingPopover({
  isOpen,
  committedDate,
  onClose,
  onCommit,
}: SchedulingPopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [draftDate, setDraftDate] = useState<Date | null>(committedDate);
  const [selectedPresetId, setSelectedPresetId] = useState<
    QuickScheduleOptionItem['id'] | null
  >(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  // Sync draft state with last committed selection whenever popover opens
  useEffect(() => {
    if (isOpen) {
      setDraftDate(committedDate);
      setSelectedPresetId(null);
      setValidationError(null);
    }
  }, [isOpen, committedDate]);

  useEffect(() => {
    if (!isOpen) return;

    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        popoverRef.current &&
        target &&
        !popoverRef.current.contains(target) &&
        !target.closest('[data-schedule-trigger="true"]')
      ) {
        onClose();
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) {
    return null;
  }

  const handleQuickSelect = (option: QuickScheduleOptionItem) => {
    const calculatedDate = option.getDate(new Date(), draftDate);
    setDraftDate(calculatedDate);
    setSelectedPresetId(option.id);
    setValidationError(null);
  };

  const handleCustomDateChange = (nextDate: Date | null) => {
    setDraftDate(nextDate);
    setSelectedPresetId(null);
    if (nextDate && !isFutureDate(nextDate)) {
      setValidationError('Please choose a future date and time.');
    } else {
      setValidationError(null);
    }
  };

  const handleDone = () => {
    if (!draftDate) {
      setValidationError('Select a date and time before confirming.');
      return;
    }

    if (!isFutureDate(draftDate)) {
      setValidationError('Scheduled time must be in the future.');
      return;
    }

    setValidationError(null);
    onCommit(draftDate);
    onClose();
  };

  const handleClearSchedule = () => {
    onCommit(null);
    onClose();
  };

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Send Later"
      className="absolute right-4 top-[calc(var(--zm-header-height)-4px)] z-[var(--zm-z-popover)] max-h-[calc(100vh-var(--zm-header-height)-0.75rem)] w-[calc(100vw-2rem)] max-w-[296px] overflow-y-auto rounded-[var(--zm-radius-lg)] border border-[var(--zm-border-input)] bg-[var(--zm-bg-page)] p-5 shadow-[var(--zm-shadow-popover)] sm:right-6"
    >
      <h2 className="mb-4 text-[15px] font-semibold leading-[1.35] text-[var(--zm-text-primary)]">
        Send Later
      </h2>

      <DateTimePicker value={draftDate} onChange={handleCustomDateChange} />

      <QuickScheduleOptions
        selectedOptionId={selectedPresetId}
        onSelect={handleQuickSelect}
      />

      {validationError ? (
        <p
          role="alert"
          className="mt-2.5 text-[12px] leading-[1.4] text-[var(--zm-color-danger)]"
        >
          {validationError}
        </p>
      ) : null}

      <div className="mt-8 flex items-center justify-between gap-2">
        {committedDate ? (
          <button
            type="button"
            onClick={handleClearSchedule}
            className="text-[12px] font-medium text-[var(--zm-text-muted)] transition-colors duration-150 hover:text-[var(--zm-color-danger)]"
          >
            Clear
          </button>
        ) : (
          <span />
        )}

        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClose}
            className="px-3 text-[13px] font-medium text-[var(--zm-text-primary)]"
          >
            Cancel
          </Button>

          <Button
            type="button"
            variant="outline-pill"
            size="sm"
            onClick={handleDone}
            className="px-5 text-[13px] font-medium"
          >
            Select
          </Button>
        </div>
      </div>
    </div>
  );
}
