import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/utils/cn';
import type { EmailSender } from '@/types/compose';

export interface SenderSelectorProps {
  senders: readonly EmailSender[];
  signedInEmail?: string;
  onAddSender?: () => void;
  selectedSenderId: string;
  isLoading: boolean;
  error?: string;
  disabled?: boolean;
  onSelect: (senderId: string) => void;
}

export function SenderSelector({
  senders,
  signedInEmail,
  onAddSender,
  selectedSenderId,
  isLoading,
  error,
  disabled = false,
  onSelect,
}: SenderSelectorProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const labelId = useId();

  const selectedSender =
    senders.find((sender) => sender.id === selectedSenderId) ??
    senders[0] ??
    null;
  const signedInSender = signedInEmail
    ? senders.find(
        (sender) => sender.email.toLowerCase() === signedInEmail.toLowerCase()
      )
    : undefined;

  useEffect(() => {
    if (!isOpen) return;

    const selectedIdx = senders.findIndex((s) => s.id === selectedSenderId);
    setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : 0);

    const handlePointerDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [isOpen, senders, selectedSenderId]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || isLoading || senders.length === 0) return;

    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        return;
      }
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setHighlightedIndex(
        (prev) => (prev + delta + senders.length) % senders.length
      );
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (isOpen) {
        event.preventDefault();
        const chosen = senders[highlightedIndex];
        if (chosen && chosen.status === 'active') {
          onSelect(chosen.id);
          setIsOpen(false);
        }
      }
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      setIsOpen(false);
    }
  };

  const buttonText = isLoading
    ? 'Loading senders...'
    : selectedSender
      ? selectedSender.email
      : 'No sender account available';

  return (
    <div className="py-1.5">
      <div className="flex items-center gap-3">
        <span
          id={labelId}
          className="w-[72px] shrink-0 text-[13px] font-normal text-[var(--zm-text-primary)]"
        >
          From
        </span>

        <div ref={containerRef} className="relative">
          <button
            type="button"
            disabled={disabled || isLoading || senders.length === 0}
            aria-labelledby={labelId}
            aria-haspopup="listbox"
            aria-expanded={isOpen}
            aria-controls={listboxId}
            onClick={() => setIsOpen((prev) => !prev)}
            onKeyDown={handleTriggerKeyDown}
            className={cn(
              'inline-flex h-[36px] items-center gap-2.5 rounded-[var(--zm-radius-md)] bg-[var(--zm-bg-surface-subtle)] px-3.5 text-[13.5px] text-[var(--zm-text-primary)] transition-colors duration-150',
              'hover:bg-[#eceff1] disabled:cursor-not-allowed disabled:opacity-60'
            )}
          >
            <span
              className={cn(
                'truncate',
                !selectedSender && 'text-[var(--zm-text-muted)]'
              )}
            >
              {buttonText}
            </span>
            <ChevronDown
              size={15}
              strokeWidth={1.75}
              aria-hidden="true"
              className={cn(
                'shrink-0 text-[var(--zm-text-muted)] transition-transform duration-150',
                isOpen && 'rotate-180'
              )}
            />
          </button>

          {isOpen && senders.length > 0 ? (
            <ul
              id={listboxId}
              role="listbox"
              aria-labelledby={labelId}
              className="absolute left-0 top-[calc(100%+6px)] z-[var(--zm-z-popover)] min-w-[268px] rounded-[var(--zm-radius-md)] border border-[var(--zm-border-input)] bg-[var(--zm-bg-page)] p-1.5 shadow-[var(--zm-shadow-popover)]"
            >
              {senders.map((sender, index) => {
                const isSelected = sender.id === selectedSender?.id;
                const isInactive = sender.status !== 'active';

                return (
                  <li
                    key={sender.id}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={isInactive}
                  >
                    <button
                      type="button"
                      disabled={isInactive}
                      onMouseEnter={() => setHighlightedIndex(index)}
                      onClick={() => {
                        onSelect(sender.id);
                        setIsOpen(false);
                      }}
                      className={cn(
                        'flex w-full items-center justify-between gap-3 rounded-[var(--zm-radius-sm)] px-2.5 py-2 text-left transition-colors',
                        highlightedIndex === index && !isInactive
                          ? 'bg-[var(--zm-bg-surface-subtle)]'
                          : '',
                        isInactive
                          ? 'cursor-not-allowed opacity-55'
                          : 'hover:bg-[var(--zm-bg-surface-subtle)]'
                      )}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-[var(--zm-text-primary)]">
                          {sender.email}
                        </p>
                        <p className="truncate text-[11.5px] text-[var(--zm-text-muted)]">
                          {sender.isDemo
                            ? `${sender.name} (Demo only - cannot send)`
                            : sender.name}
                          {!sender.isDemo && sender.status !== 'active'
                            ? ` (${sender.status})`
                            : ''}
                        </p>
                      </div>

                      {isSelected ? (
                        <Check
                          size={15}
                          strokeWidth={2}
                          aria-hidden="true"
                          className="shrink-0 text-[var(--zm-color-primary)]"
                        />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </div>

      {signedInEmail ? (
        <p className="mt-1 pl-[84px] text-[11.5px] text-[var(--zm-text-muted)]">
          {signedInSender
            ? signedInSender.isDemo
              ? `Signed in with Google: ${signedInEmail}. The demo sender cannot send mail.`
              : `Signed in with Google: ${signedInEmail}. Outgoing mail uses the selected sender account.`
            : `Signed in with Google: ${signedInEmail}. Add it as an SMTP sender to use it here.`}
        </p>
      ) : null}

      {onAddSender ? (
        <button
          type="button"
          onClick={onAddSender}
          className="mt-1 pl-[84px] text-[12px] font-medium text-[var(--zm-color-primary)] hover:underline"
        >
          {senders.length > 0 ? 'Add another sender' : 'Add sender account'}
        </button>
      ) : null}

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
