import {
  useId,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import {
  parseRecipientTokens,
  splitManualRecipientInput,
  type RecipientParseSummary,
} from '@/utils/parseRecipients';
import { RecipientChips } from './RecipientChips';
import { RecipientCount } from './RecipientCount';
import { RecipientUploader } from './RecipientUploader';
import type { Recipient } from '@/types/compose';

export interface RecipientInputProps {
  recipients: readonly Recipient[];
  error?: string;
  disabled?: boolean;
  onAddRecipients: (added: Recipient[]) => void;
  onRemoveRecipient: (recipientId: string) => void;
  onClearError: () => void;
}

export function RecipientInput({
  recipients,
  error,
  disabled = false,
  onAddRecipients,
  onRemoveRecipient,
  onClearError,
}: RecipientInputProps) {
  const inputId = useId();
  const [draftValue, setDraftValue] = useState('');
  const [isChipsExpanded, setIsChipsExpanded] = useState(false);
  const [localFeedback, setLocalFeedback] = useState<string | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const commitTokens = (rawTokens: readonly string[]): boolean => {
    if (rawTokens.length === 0) return true;

    const existingSet = new Set(
      recipients.map((recipient) => recipient.email.toLowerCase())
    );
    const { added, duplicateCount, invalidTokens } = parseRecipientTokens(
      rawTokens,
      existingSet
    );

    if (added.length > 0) {
      onAddRecipients(added);
      onClearError();
    }

    if (invalidTokens.length > 0) {
      const sample = invalidTokens[0] ?? '';
      setLocalFeedback(
        invalidTokens.length === 1
          ? `"${sample}" is not a valid email address.`
          : `${invalidTokens.length} invalid email addresses were skipped.`
      );
      return false;
    }

    if (duplicateCount > 0 && added.length === 0) {
      setLocalFeedback('Duplicate email address ignored.');
      return true;
    }

    setLocalFeedback(null);
    return true;
  };

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextValue = event.target.value;

    // Commit immediately when user types comma or semicolon separator
    if (nextValue.endsWith(',') || nextValue.endsWith(';')) {
      const tokens = splitManualRecipientInput(nextValue.slice(0, -1));
      const clean = commitTokens(tokens);
      setDraftValue(clean ? '' : nextValue.slice(0, -1));
      return;
    }

    setDraftValue(nextValue);
    if (localFeedback) setLocalFeedback(null);
    if (error) onClearError();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === ';') {
      if (draftValue.trim()) {
        event.preventDefault();
        const tokens = splitManualRecipientInput(draftValue);
        const clean = commitTokens(tokens);
        if (clean) {
          setDraftValue('');
        }
      }
    } else if (
      event.key === 'Backspace' &&
      draftValue.length === 0 &&
      recipients.length > 0
    ) {
      const lastRecipient = recipients[recipients.length - 1];
      if (lastRecipient) {
        onRemoveRecipient(lastRecipient.id);
      }
    }
  };

  const handleBlur = () => {
    if (!draftValue.trim()) return;
    const tokens = splitManualRecipientInput(draftValue);
    const clean = commitTokens(tokens);
    if (clean) {
      setDraftValue('');
    }
  };

  const handleAddDraft = () => {
    if (!draftValue.trim()) return;
    const tokens = splitManualRecipientInput(draftValue);
    const clean = commitTokens(tokens);
    if (clean) {
      setDraftValue('');
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData('text');
    if (/[\s,;]+/.test(pasted)) {
      event.preventDefault();
      const tokens = splitManualRecipientInput(pasted);
      commitTokens(tokens);
      setDraftValue('');
    }
  };

  const handleListParsed = (
    summary: RecipientParseSummary,
    filename: string
  ) => {
    if (summary.isEmptyFile) {
      setLocalFeedback(`"${filename}" is empty.`);
      setUploadNotice(null);
      return;
    }

    if (summary.validRecipients.length > 0) {
      onAddRecipients(summary.validRecipients);
      onClearError();
    }

    const parts: string[] = [];
    parts.push(
      `Added ${summary.validRecipients.length} from ${filename}`
    );
    if (summary.duplicateCount > 0) {
      parts.push(`${summary.duplicateCount} duplicate skipped`);
    }
    if (summary.invalidTokens.length > 0) {
      parts.push(`${summary.invalidTokens.length} invalid skipped`);
    }

    setLocalFeedback(null);
    setUploadNotice(parts.join(' · '));
  };

  const activeError = error ?? localFeedback;

  return (
    <div>
      <div className="flex min-h-[42px] items-center gap-3 border-b border-[var(--zm-border-subtle)] py-1.5 transition-colors focus-within:border-[var(--zm-border-focus)]">
        <label
          htmlFor={inputId}
          className="w-[72px] shrink-0 text-[13px] font-normal text-[var(--zm-text-primary)]"
        >
          To
        </label>

        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <RecipientChips
            recipients={recipients}
            isExpanded={isChipsExpanded}
            disabled={disabled}
            onRemove={onRemoveRecipient}
            onToggleExpand={() => setIsChipsExpanded((prev) => !prev)}
          />

          <input
            id={inputId}
            type="text"
            value={draftValue}
            disabled={disabled}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            onPaste={handlePaste}
            placeholder={
              recipients.length === 0 ? 'recipient@example.com' : 'Add more...'
            }
            aria-label="Recipient email address"
            aria-invalid={Boolean(activeError)}
            className="min-w-[165px] flex-1 bg-transparent text-[13.5px] text-[var(--zm-text-primary)] placeholder:text-[var(--zm-text-muted)] focus:outline-none disabled:opacity-60"
          />
        </div>

        {draftValue.trim() ? (
          <button
            type="button"
            disabled={disabled}
            onMouseDown={(event) => event.preventDefault()}
            onClick={handleAddDraft}
            className="shrink-0 rounded-[var(--zm-radius-sm)] px-1.5 py-1 text-[12px] font-medium text-[var(--zm-color-primary)] transition-colors hover:bg-[var(--zm-bg-brand-soft)] disabled:opacity-50"
          >
            Add
          </button>
        ) : null}

        <RecipientUploader
          existingRecipients={recipients}
          disabled={disabled}
          onParsed={handleListParsed}
          onError={(msg) => setLocalFeedback(msg)}
        />
      </div>

      {activeError ? (
        <p
          role="alert"
          className="mt-1 pl-[84px] text-[12px] text-[var(--zm-color-danger)]"
        >
          {activeError}
        </p>
      ) : null}

      <RecipientCount
        validCount={recipients.length}
        uploadNotice={uploadNotice}
        onDismissNotice={() => setUploadNotice(null)}
      />
    </div>
  );
}
