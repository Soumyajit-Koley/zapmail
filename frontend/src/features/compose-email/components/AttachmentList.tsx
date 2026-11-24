import { memo } from 'react';
import { AttachmentPreview } from './AttachmentPreview';
import type { EmailAttachment } from '@/types/compose';

export interface AttachmentListProps {
  attachments: readonly EmailAttachment[];
  onRemove: (attachmentId: string) => void;
  disabled?: boolean;
}

export const AttachmentList = memo(function AttachmentList({
  attachments,
  onRemove,
  disabled = false,
}: AttachmentListProps) {
  if (attachments.length === 0) {
    return null;
  }

  return (
    <div
      aria-label="Attached files"
      className="mt-4 flex flex-wrap items-start gap-3.5"
    >
      {attachments.map((attachment) => (
        <AttachmentPreview
          key={attachment.id}
          attachment={attachment}
          onRemove={onRemove}
          disabled={disabled}
        />
      ))}
    </div>
  );
});
