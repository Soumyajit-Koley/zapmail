import { memo, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import { Button, Modal } from '@/components/ui';
import { formatFileSize } from '@/utils/formatFileSize';
import { EmailAttachmentCard } from './EmailAttachmentCard';
import type { EmailDetailAttachment } from '@/types/emailDetail';

export interface EmailAttachmentListProps {
  attachments: readonly EmailDetailAttachment[];
}

export const EmailAttachmentList = memo(function EmailAttachmentList({
  attachments,
}: EmailAttachmentListProps) {
  const [previewAttachment, setPreviewAttachment] =
    useState<EmailDetailAttachment | null>(null);

  // Do not display attachment placeholders when no attachments exist
  if (attachments.length === 0) {
    return null;
  }

  const previewUrl =
    previewAttachment?.url ?? previewAttachment?.thumbnailUrl ?? null;
  const isPreviewImage = Boolean(
    previewAttachment &&
      (previewAttachment.type.toLowerCase().startsWith('image/') ||
        /\.(png|jpe?g|gif|webp|svg)$/i.test(previewAttachment.name))
  );

  return (
    <>
      <div
        aria-label="Email attachments"
        className="mt-6 flex flex-wrap items-start gap-3.5 sm:pl-[54px]"
      >
        {attachments.map((attachment) => (
          <EmailAttachmentCard
            key={attachment.id}
            attachment={attachment}
            onPreview={setPreviewAttachment}
          />
        ))}
      </div>

      <Modal
        isOpen={previewAttachment !== null}
        onClose={() => setPreviewAttachment(null)}
        title={previewAttachment?.name}
        size="lg"
        showCloseButton
        footer={
          previewAttachment ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPreviewAttachment(null)}
              >
                Close
              </Button>
              {previewAttachment.url && !previewAttachment.isMissing ? (
                <a
                  href={previewAttachment.url}
                  download={previewAttachment.name}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="zm-btn zm-btn-outline-pill zm-btn-sm"
                >
                  <Download size={14} strokeWidth={1.75} aria-hidden="true" />
                  <span>Download</span>
                </a>
              ) : null}
            </>
          ) : null
        }
      >
        {previewAttachment ? (
          <div className="space-y-3">
            <p className="text-[12.5px] text-[var(--zm-text-muted)]">
              {previewAttachment.type || 'Attachment'} ·{' '}
              {formatFileSize(previewAttachment.size)}
            </p>

            {previewAttachment.isMissing || !previewUrl ? (
              <div className="flex flex-col items-center justify-center rounded-[var(--zm-radius-md)] border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-editor)] px-4 py-12 text-center">
                <FileText
                  size={24}
                  strokeWidth={1.6}
                  aria-hidden="true"
                  className="mb-2 text-[var(--zm-text-muted)]"
                />
                <p className="text-[13.5px] font-medium text-[var(--zm-text-primary)]">
                  Attachment file unavailable
                </p>
                <p className="mt-1 text-[12.5px] text-[var(--zm-text-muted)]">
                  The file preview or download URL is not available for this
                  message.
                </p>
              </div>
            ) : isPreviewImage ? (
              <div className="flex max-h-[60vh] items-center justify-center overflow-hidden rounded-[var(--zm-radius-md)] bg-[var(--zm-bg-editor)] p-2">
                <img
                  src={previewUrl}
                  alt={previewAttachment.name}
                  className="max-h-[56vh] w-auto rounded object-contain"
                />
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-[var(--zm-radius-md)] border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-editor)] px-4 py-10 text-center">
                <FileText
                  size={26}
                  strokeWidth={1.6}
                  aria-hidden="true"
                  className="mb-2 text-[var(--zm-text-secondary)]"
                />
                <p className="text-[13.5px] font-medium text-[var(--zm-text-primary)]">
                  {previewAttachment.name}
                </p>
                <p className="mt-1 text-[12.5px] text-[var(--zm-text-muted)]">
                  Inline preview is not supported for this file type. Use
                  Download to open it locally.
                </p>
              </div>
            )}
          </div>
        ) : null}
      </Modal>
    </>
  );
});
