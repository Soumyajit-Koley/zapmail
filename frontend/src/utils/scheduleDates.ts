export interface QuickScheduleOptionItem {
  id: 'tomorrow-default' | 'tomorrow-10am' | 'tomorrow-11am' | 'tomorrow-3pm';
  label: string;
  getDate: (referenceDate?: Date, currentSelectedDate?: Date | null) => Date;
}

function getTomorrowAt(
  hours: number,
  minutes: number,
  referenceDate: Date = new Date()
): Date {
  const target = new Date(referenceDate.getTime());
  target.setDate(target.getDate() + 1);
  target.setHours(hours, minutes, 0, 0);
  return target;
}

export const QUICK_SCHEDULE_OPTIONS: readonly QuickScheduleOptionItem[] = [
  {
    id: 'tomorrow-default',
    label: 'Tomorrow',
    // Uses 9:00 AM local time when no time is otherwise selected
    getDate: (ref, current) => {
      const hours = current ? current.getHours() : 9;
      const minutes = current ? current.getMinutes() : 0;
      return getTomorrowAt(hours, minutes, ref);
    },
  },
  {
    id: 'tomorrow-10am',
    label: 'Tomorrow, 10:00 AM',
    getDate: (ref) => getTomorrowAt(10, 0, ref),
  },
  {
    id: 'tomorrow-11am',
    label: 'Tomorrow, 11:00 AM',
    getDate: (ref) => getTomorrowAt(11, 0, ref),
  },
  {
    id: 'tomorrow-3pm',
    label: 'Tomorrow, 3:00 PM',
    getDate: (ref) => getTomorrowAt(15, 0, ref),
  },
] as const;

export function isFutureDate(date: Date, now: Date = new Date()): boolean {
  return !Number.isNaN(date.getTime()) && date.getTime() > now.getTime();
}

export function formatDateTimeInputValue(date: Date | null): string {
  if (!date || Number.isNaN(date.getTime())) return '';

  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');

  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export function parseDateTimeInputValue(value: string): Date | null {
  if (!value.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const DISPLAY_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

const DISPLAY_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

export function formatScheduleDisplayLabel(
  date: Date | null,
  referenceDate: Date = new Date()
): string {
  if (!date || Number.isNaN(date.getTime())) {
    return '';
  }

  const tomorrow = new Date(referenceDate.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);

  const isTomorrow =
    date.getFullYear() === tomorrow.getFullYear() &&
    date.getMonth() === tomorrow.getMonth() &&
    date.getDate() === tomorrow.getDate();

  if (isTomorrow) {
    return `Tomorrow, ${DISPLAY_TIME_FORMATTER.format(date)}`;
  }

  return DISPLAY_DATE_FORMATTER.format(date);
}
