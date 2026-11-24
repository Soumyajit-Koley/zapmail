import { memo, useState } from 'react';
import {
  AlertCircle,
  Download,
  File,
  FileImage,
  FileSpreadsheet,
  FileText,
} from 'lucide-react';
import { formatFileSize } from '@/utils/formatFileSize';
import type { EmailDetailAttachment } from '@/types/emailDetail';

export interface EmailAttachmentCardProps {
  attachment: EmailDetailAttachment;
  onPreview: (attachment: EmailDetailAttachment) => void;
}

function isImageAttachment(attachment: EmailDetailAttachment): boolean {
  if (attachment.type.toLowerCase().startsWith('image/')) return true;
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(attachment.name);
}

function getFileExtension(filename: string): string {
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx === -1 || dotIdx === filename.length - 1) return 'FILE';
  return filename.slice(dotIdx + 1, dotIdx + 6).toUpperCase();
}

function renderFileTypeIcon(attachment: EmailDetailAttachment) {
  const mime = attachment.type.toLowerCase();
  const lowerName = attachment.name.toLowerCase();

  if (isImageAttachment(attachment)) {
    return <FileImage size={24} strokeWidth={1.6} aria-hidden="true" />;
  }
  if (
    mime.includes('spreadsheet') ||
    mime.includes('csv') ||
    lowerName.endsWith('.csv') ||
    lowerName.endsWith('.xlsx') ||
    lowerName.endsWith('.xls')
  ) {
    return <FileSpreadsheet size={24} strokeWidth={1.6} aria-hidden="true" />;
  }
  if (
    mime.includes('pdf') ||
    mime.includes('text') ||
    mime.includes('word') ||
    lowerName.endsWith('.pdf') ||
    lowerName.endsWith('.doc') ||
    lowerName.endsWith('.docx') ||
    lowerName.endsWith('.txt')
  ) {
    return <FileText size={24} strokeWidth={1.6} aria-hidden="true" />;
  }
  return <File size={24} strokeWidth={1.6} aria-hidden="true" />;
}

export const EmailAttachmentCard = memo(function EmailAttachmentCard({
  attachment,
  onPreview,
}: EmailAttachmentCardProps) {
  const [imageError, setImageError] = useState(false);

  const previewSrc = attachment.thumbnailUrl ?? attachment.url ?? null;
  const isImage = isImageAttachment(attachment);
  const isUnavailable =
    Boolean(attachment.isMissing) || (!previewSrc && !attachment.url);

  const showThumbnailImage =
    isImage && Boolean(previewSrc) && !imageError && !attachment.isMissing;

  return (
    <div className="group relative w-[188px] overflow-hidden rounded-[10px] bg-[var(--zm-bg-editor)] transition-colors duration-150 hover:bg-[#f1f3f5]">
      {/* Clickable Thumbnail / Preview Trigger */}
      <button
        type="button"
        onClick={() => onPreview(attachment)}
        title={
          isUnavailable
            ? `${attachment.name} (attachment unavailable)`
            : `Preview ${attachment.name}`
        }
        aria-label={`Preview attachment ${attachment.name}`}
        className="block w-full text-left focus:outline-none"
      >
        <div className="relative h-[112px] w-full overflow-hidden bg-[var(--zm-bg-status-sent)]">
          {showThumbnailImage && previewSrc ? (
            <img
              src={previewSrc}
              alt={attachment.name}
              onError={() => setImageError(true)}
              className="h-full w-full object-cover"
            />
          ) : isUnavailable ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1 px-2 text-center text-[var(--zm-text-muted)]">
              <AlertCircle size={20} strokeWidth={1.65} aria-hidden="true" />
              <span className="text-[11px] font-medium">
                Attachment unavailable
              </span>
            </div>
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 text-[var(--zm-text-secondary)]">
              {renderFileTypeIcon(attachment)}
              <span className="rounded bg-[var(--zm-bg-page)] px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-[var(--zm-text-secondary)]">
                {getFileExtension(attachment.name)}
              </span>
            </div>
          )}
        </div>
      </button>

      {/* Metadata & Download Footer */}
      <div className="flex items-center justify-between gap-2 px-3 py-2.5">
        <div className="min-w-0 flex-1">
          <p
            title={attachment.name}
            className="truncate text-[12.5px] font-medium leading-[1.35] text-[var(--zm-text-primary)]"
          >
            {attachment.name}
          </p>
          <p className="mt-0.5 text-[11.5px] leading-[1.3] text-[var(--zm-text-muted)]">
            {formatFileSize(attachment.size)}
          </p>
        </div>

        {attachment.url && !attachment.isMissing ? (
          <a
            href={attachment.url}
            download={attachment.name}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(event) => event.stopPropagation()}
            title={`Download ${attachment.name}`}
            aria-label={`Download ${attachment.name}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--zm-text-muted)] transition-colors duration-150 hover:bg-[var(--zm-bg-page)] hover:text-[var(--zm-text-primary)]"
          >
            <Download size={14} strokeWidth={1.75} aria-hidden="true" />
          </a>
        ) : null}
      </div>
    </div>
  );
});
