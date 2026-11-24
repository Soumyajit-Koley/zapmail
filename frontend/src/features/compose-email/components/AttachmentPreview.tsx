import { memo } from 'react';
import { FileText, X } from 'lucide-react';
import { formatFileSize } from '@/utils/formatFileSize';
import type { EmailAttachment } from '@/types/compose';

export interface AttachmentPreviewProps {
  attachment: EmailAttachment;
  onRemove: (attachmentId: string) => void;
  disabled?: boolean;
}

function getFileExtensionLabel(filename: string): string {
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex === -1 || dotIndex === filename.length - 1) {
    return 'FILE';
  }
  return filename.slice(dotIndex + 1, dotIndex + 6).toUpperCase();
}

export const AttachmentPreview = memo(function AttachmentPreview({
  attachment,
  onRemove,
  disabled = false,
}: AttachmentPreviewProps) {
  const isImage = Boolean(attachment.previewUrl);

  return (
    <div className="group relative w-[184px] overflow-hidden rounded-[10px] border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-editor)]">
      {/* Thumbnail */}
      <div className="relative h-[104px] w-full overflow-hidden bg-[var(--zm-bg-status-sent)]">
        {isImage && attachment.previewUrl ? (
          <img
            src={attachment.previewUrl}
            alt={attachment.name}
            className="h-full w-full object-cover"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--zm-text-secondary)]">
            <FileText size={24} strokeWidth={1.6} aria-hidden="true" />
            <span className="rounded bg-[var(--zm-bg-page)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--zm-text-secondary)]">
              {getFileExtensionLabel(attachment.name)}
            </span>
          </div>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={() => onRemove(attachment.id)}
          title={`Remove ${attachment.name}`}
          aria-label={`Remove attachment ${attachment.name}`}
          className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-page)]/95 text-[var(--zm-text-secondary)] transition-colors duration-150 hover:bg-[var(--zm-bg-page)] hover:text-[var(--zm-color-danger)] disabled:opacity-50"
        >
          <X size={13} strokeWidth={2} aria-hidden="true" />
        </button>
      </div>

      {/* Metadata footer */}
      <div className="px-2.5 py-2">
        <p
          title={attachment.name}
          className="truncate text-[12px] font-medium leading-[1.35] text-[var(--zm-text-primary)]"
        >
          {attachment.name}
        </p>
        <p className="mt-0.5 text-[11px] leading-[1.3] text-[var(--zm-text-muted)]">
          {formatFileSize(attachment.size)}
        </p>
      </div>
    </div>
  );
});
