export interface AuthDividerProps {
  label?: string;
}

export function AuthDivider({
  label = 'or sign up through email',
}: AuthDividerProps) {
  return (
    <div
      className="my-5 flex items-center gap-3"
      role="separator"
      aria-label={label}
    >
      <span
        aria-hidden="true"
        className="h-px flex-1 bg-[var(--zm-border-subtle)]"
      />
      <span className="whitespace-nowrap text-[12px] text-[var(--zm-text-muted)]">
        {label}
      </span>
      <span
        aria-hidden="true"
        className="h-px flex-1 bg-[var(--zm-border-subtle)]"
      />
    </div>
  );
}
