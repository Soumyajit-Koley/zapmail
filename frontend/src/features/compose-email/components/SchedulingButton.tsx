import { memo } from 'react';
import { Clock } from 'lucide-react';
import { cn } from '@/utils/cn';

export interface SchedulingButtonProps {
  hasSchedule: boolean;
  isOpen: boolean;
  scheduleLabel?: string;
  disabled?: boolean;
  onClick: () => void;
}

export const SchedulingButton = memo(function SchedulingButton({
  hasSchedule,
  isOpen,
  scheduleLabel,
  disabled = false,
  onClick,
}: SchedulingButtonProps) {
  const isActive = hasSchedule || isOpen;

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={isOpen}
      aria-haspopup="dialog"
      title={
        hasSchedule && scheduleLabel
          ? `Scheduled: ${scheduleLabel}`
          : 'Send later'
      }
      aria-label={
        hasSchedule && scheduleLabel
          ? `Scheduled for ${scheduleLabel}`
          : 'Schedule send later'
      }
      className={cn(
        'inline-flex h-9 w-9 items-center justify-center rounded-full transition-colors duration-150',
        isActive
          ? 'text-[var(--zm-color-primary)] hover:bg-[var(--zm-bg-brand-soft)]'
          : 'text-[var(--zm-text-muted)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-secondary)]',
        'disabled:opacity-50'
      )}
    >
      <Clock size={18} strokeWidth={1.7} aria-hidden="true" />
    </button>
  );
});
