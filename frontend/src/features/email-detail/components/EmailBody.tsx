import { memo, useMemo } from 'react';
import { sanitizeHtml } from '@/utils/sanitizeHtml';

export interface EmailBodyProps {
  bodyHtml: string;
}

export const EmailBody = memo(function EmailBody({ bodyHtml }: EmailBodyProps) {
  const cleanHtml = useMemo(() => sanitizeHtml(bodyHtml), [bodyHtml]);

  if (!cleanHtml.trim()) {
    return (
      <div className="mt-5 sm:pl-[54px]">
        <p className="text-[13.5px] text-[var(--zm-text-muted)]">
          No message content available.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-5 sm:pl-[54px]">
      <div
        className="zm-email-body"
        dangerouslySetInnerHTML={{ __html: cleanHtml }}
      />
    </div>
  );
});
