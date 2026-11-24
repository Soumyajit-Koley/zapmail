import { useId, type ChangeEvent } from 'react';

export interface SubjectInputProps {
  value: string;
  error?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

export function SubjectInput({
  value,
  error,
  disabled = false,
  onChange,
}: SubjectInputProps) {
  const inputId = useId();

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    onChange(event.target.value);
  };

  return (
    <div>
      <div className="flex min-h-[42px] items-center gap-3 border-b border-[var(--zm-border-subtle)] py-1.5 transition-colors focus-within:border-[var(--zm-border-focus)]">
        <label
          htmlFor={inputId}
          className="w-[72px] shrink-0 text-[13px] font-normal text-[var(--zm-text-primary)]"
        >
          Subject
        </label>

        <input
          id={inputId}
          type="text"
          value={value}
          disabled={disabled}
          onChange={handleChange}
          placeholder="Subject"
          aria-invalid={Boolean(error)}
          className="min-w-0 flex-1 bg-transparent text-[13.5px] text-[var(--zm-text-primary)] placeholder:text-[var(--zm-text-muted)] focus:outline-none disabled:opacity-60"
        />
      </div>

      {error ? (
        <p
          role="alert"
          className="mt-1 pl-[84px] text-[12px] text-[var(--zm-color-danger)]"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
