import { useEffect, useId, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { cn } from '@/utils/cn';

export type ModalSize = 'sm' | 'md' | 'lg';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: ModalSize;
  showCloseButton?: boolean;
  closeOnBackdropClick?: boolean;
  className?: string;
}

const MODAL_SIZE_CLASS: Record<ModalSize, string> = {
  sm: 'max-w-[320px]',
  md: 'max-w-[460px]',
  lg: 'max-w-[640px]',
};

export function Modal({
  isOpen,
  onClose,
  title,
  children,
  footer,
  size = 'md',
  showCloseButton = false,
  closeOnBackdropClick = true,
  className,
}: ModalProps) {
  const titleId = useId();

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleBackdropClick = (event: MouseEvent<HTMLDivElement>) => {
    if (closeOnBackdropClick && event.target === event.currentTarget) {
      onClose();
    }
  };

  return createPortal(
    <div
      className="zm-modal-backdrop"
      onClick={handleBackdropClick}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        className={cn('zm-modal-panel', MODAL_SIZE_CLASS[size], className)}
      >
        {title || showCloseButton ? (
          <div className="zm-modal-header">
            {title ? (
              <h2 id={titleId} className="zm-modal-title">
                {title}
              </h2>
            ) : (
              <span />
            )}
            {showCloseButton ? (
              <button
                type="button"
                onClick={onClose}
                aria-label="Close dialog"
                className="flex h-7 w-7 items-center justify-center rounded-md text-[var(--zm-text-muted)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)]"
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            ) : null}
          </div>
        ) : null}

        <div>{children}</div>

        {footer ? <div className="zm-modal-footer">{footer}</div> : null}
      </div>
    </div>,
    document.body
  );
}
