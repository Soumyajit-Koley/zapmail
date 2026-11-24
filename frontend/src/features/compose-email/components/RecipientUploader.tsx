import { useRef, type ChangeEvent } from 'react';
import { Upload } from 'lucide-react';
import {
  parseRecipientsFromFile,
  type RecipientParseSummary,
} from '@/utils/parseRecipients';
import type { Recipient } from '@/types/compose';

export interface RecipientUploaderProps {
  existingRecipients: readonly Recipient[];
  disabled?: boolean;
  onParsed: (summary: RecipientParseSummary, filename: string) => void;
  onError: (message: string) => void;
}

export function RecipientUploader({
  existingRecipients,
  disabled = false,
  onParsed,
  onError,
}: RecipientUploaderProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleButtonClick = () => {
    if (!disabled) {
      fileInputRef.current?.click();
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    const lowerName = file.name.toLowerCase();
    if (!lowerName.endsWith('.csv') && !lowerName.endsWith('.txt')) {
      onError('Please upload a .csv or .txt file.');
      return;
    }

    try {
      const summary = await parseRecipientsFromFile(file, existingRecipients);
      onParsed(summary, file.name);
    } catch {
      onError(`Unable to parse "${file.name}". Check the file encoding and format.`);
    }
  };

  return (
    <div className="shrink-0">
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv,.txt,text/csv,text/plain"
        onChange={(e) => {
          void handleFileChange(e);
        }}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        className="sr-only"
      />

      <button
        type="button"
        disabled={disabled}
        onClick={handleButtonClick}
        title="Upload recipient list (.csv or .txt)"
        className="inline-flex items-center gap-1.5 rounded-[var(--zm-radius-sm)] px-1.5 py-1 text-[13px] font-medium text-[var(--zm-color-primary)] transition-colors duration-150 hover:bg-[var(--zm-bg-brand-soft)] hover:text-[var(--zm-color-primary-hover)] disabled:opacity-50"
      >
        <Upload size={14} strokeWidth={1.85} aria-hidden="true" />
        <span>Upload List</span>
      </button>
    </div>
  );
}
