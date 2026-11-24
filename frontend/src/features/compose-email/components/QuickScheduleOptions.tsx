import { memo } from 'react';
import {
  QUICK_SCHEDULE_OPTIONS,
  type QuickScheduleOptionItem,
} from '@/utils/scheduleDates';
import { cn } from '@/utils/cn';

export interface QuickScheduleOptionsProps {
  selectedOptionId: QuickScheduleOptionItem['id'] | null;
  onSelect: (option: QuickScheduleOptionItem) => void;
}

export const QuickScheduleOptions = memo(function QuickScheduleOptions({
  selectedOptionId,
  onSelect,
}: QuickScheduleOptionsProps) {
  return (
    <ul className="mt-3 space-y-0.5" aria-label="Quick scheduling presets">
      {QUICK_SCHEDULE_OPTIONS.map((option) => {
        const isSelected = selectedOptionId === option.id;

        return (
          <li key={option.id}>
            <button
              type="button"
              onClick={() => onSelect(option)}
              className={cn(
                '-mx-2 flex w-[calc(100%+1rem)] items-center rounded-[var(--zm-radius-sm)] px-2 py-2 text-left text-[13px] transition-colors duration-150',
                isSelected
                  ? 'bg-[var(--zm-bg-brand-soft)] font-medium text-[var(--zm-text-primary)]'
                  : 'font-normal text-[var(--zm-text-secondary)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)]'
              )}
            >
              {option.label}
            </button>
          </li>
        );
      })}
    </ul>
  );
});
