import { useId, type ChangeEvent } from 'react';
import { cn } from '@/utils/cn';

export interface RateLimitControlsProps {
  delayBetweenEmails: string;
  hourlyLimit: string;
  delayError?: string;
  hourlyLimitError?: string;
  disabled?: boolean;
  onDelayChange: (value: string) => void;
  onHourlyLimitChange: (value: string) => void;
}

export function RateLimitControls({
  delayBetweenEmails,
  hourlyLimit,
  delayError,
  hourlyLimitError,
  disabled = false,
  onDelayChange,
  onHourlyLimitChange,
}: RateLimitControlsProps) {
  const delayId = useId();
  const hourlyId = useId();

  const handleDelayInput = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    if (raw === '' || /^[0-9]*\.?[0-9]*$/.test(raw)) {
      onDelayChange(raw);
    }
  };

  const handleHourlyInput = (event: ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    if (raw === '' || /^[0-9]*$/.test(raw)) {
      onHourlyLimitChange(raw);
    }
  };

  const hasError = Boolean(delayError || hourlyLimitError);

  return (
    <div className="pt-3.5 pb-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {/* Delay between 2 emails (in seconds) */}
        <div className="flex items-center gap-2.5">
          <label
            htmlFor={delayId}
            className="text-[13px] font-normal text-[var(--zm-text-primary)]"
          >
            Delay between 2 emails
          </label>
          <input
            id={delayId}
            type="text"
            inputMode="decimal"
            value={delayBetweenEmails}
            disabled={disabled}
            onChange={handleDelayInput}
            placeholder="00"
            title="Delay between emails in seconds"
            aria-label="Delay between 2 emails in seconds"
            aria-invalid={Boolean(delayError)}
            className={cn(
              'zm-input-compact text-[13.5px] text-[var(--zm-text-primary)] placeholder:text-[var(--zm-text-muted)] focus:outline-none disabled:opacity-60',
              Boolean(delayError) && 'zm-input-error'
            )}
          />
        </div>

        {/* Hourly Limit */}
        <div className="flex items-center gap-2.5">
          <label
            htmlFor={hourlyId}
            className="text-[13px] font-normal text-[var(--zm-text-primary)]"
          >
            Hourly Limit
          </label>
          <input
            id={hourlyId}
            type="text"
            inputMode="numeric"
            value={hourlyLimit}
            disabled={disabled}
            onChange={handleHourlyInput}
            placeholder="00"
            title="Maximum emails sent per hour"
            aria-label="Hourly Limit"
            aria-invalid={Boolean(hourlyLimitError)}
            className={cn(
              'zm-input-compact text-[13.5px] text-[var(--zm-text-primary)] placeholder:text-[var(--zm-text-muted)] focus:outline-none disabled:opacity-60',
              Boolean(hourlyLimitError) && 'zm-input-error'
            )}
          />
        </div>
      </div>

      {hasError ? (
        <div
          role="alert"
          className="mt-1.5 space-y-0.5 text-[12px] text-[var(--zm-color-danger)]"
        >
          {delayError ? <p>{delayError}</p> : null}
          {hourlyLimitError ? <p>{hourlyLimitError}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
