import { useRef, type ChangeEvent } from 'react';
import { Calendar } from 'lucide-react';
import {
  formatDateTimeInputValue,
  formatScheduleDisplayLabel,
  parseDateTimeInputValue,
} from '@/utils/scheduleDates';

export interface DateTimePickerProps {
  value: Date | null;
  onChange: (nextDate: Date | null) => void;
}

export function DateTimePicker({ value, onChange }: DateTimePickerProps) {
  const nativeInputRef = useRef<HTMLInputElement>(null);

  const handleOpenPicker = () => {
    const input = nativeInputRef.current;
    if (!input) return;
    input.focus();
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
      } catch {
        // Browser falls back to native click on the overlaid datetime-local input
      }
    }
  };

  const handleNativeChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange(parseDateTimeInputValue(event.target.value));
  };

  const minDateTime = formatDateTimeInputValue(new Date());
  const displayLabel = formatScheduleDisplayLabel(value);

  return (
    <div className="relative flex items-center justify-between gap-2 border-b border-[var(--zm-border-subtle)] pb-2.5 transition-colors duration-150 focus-within:border-[var(--zm-border-focus)] hover:border-[var(--zm-border-input)]">
      <span className="pointer-events-none flex-1 truncate text-[13px] leading-[1.4]">
        {displayLabel ? (
          <span className="font-medium text-[var(--zm-text-primary)]">
            {displayLabel}
          </span>
        ) : (
          <span className="text-[var(--zm-text-muted)]">
            Pick date &amp; time
          </span>
        )}
      </span>

      <span
        aria-hidden="true"
        className="pointer-events-none flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--zm-text-muted)]"
      >
        <Calendar size={15} strokeWidth={1.65} />
      </span>

      <input
        ref={nativeInputRef}
        type="datetime-local"
        aria-label="Pick date and time"
        min={minDateTime}
        value={formatDateTimeInputValue(value)}
        onClick={handleOpenPicker}
        onChange={handleNativeChange}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </div>
  );
}
