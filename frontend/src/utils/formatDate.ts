const SHORT_SCHEDULE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

const DETAIL_TIMESTAMP_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

const FULL_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
  second: '2-digit',
  hour12: true,
});

function parseValidDate(isoTimestamp: string): Date | null {
  const parsed = new Date(isoTimestamp);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function formatScheduledTimestamp(isoTimestamp: string): string {
  const date = parseValidDate(isoTimestamp);
  if (!date) return 'Invalid time';

  const parts = SHORT_SCHEDULE_FORMATTER.formatToParts(date);
  const weekday = parts.find((p) => p.type === 'weekday')?.value ?? '';
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '';
  const second = parts.find((p) => p.type === 'second')?.value ?? '';
  const dayPeriod = parts.find((p) => p.type === 'dayPeriod')?.value ?? '';

  return `${weekday} ${hour}:${minute}:${second} ${dayPeriod}`.trim();
}

export function formatEmailDetailTimestamp(isoTimestamp: string): string {
  const date = parseValidDate(isoTimestamp);
  if (!date) return 'Invalid date';

  const parts = DETAIL_TIMESTAMP_FORMATTER.formatToParts(date);
  const month = parts.find((p) => p.type === 'month')?.value ?? '';
  const day = parts.find((p) => p.type === 'day')?.value ?? '';
  const hour = parts.find((p) => p.type === 'hour')?.value ?? '';
  const minute = parts.find((p) => p.type === 'minute')?.value ?? '';
  const dayPeriod = parts.find((p) => p.type === 'dayPeriod')?.value ?? '';

  return `${month} ${day}, ${hour}:${minute} ${dayPeriod}`.trim();
}

export function formatFullDateTime(isoTimestamp: string): string {
  const date = parseValidDate(isoTimestamp);
  if (!date) return 'Invalid date and time';
  return FULL_DATE_TIME_FORMATTER.format(date);
}
