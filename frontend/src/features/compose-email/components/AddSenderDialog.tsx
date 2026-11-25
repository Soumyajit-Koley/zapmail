import { useEffect, useState, type FormEvent } from 'react';
import { Button, Input, Modal } from '@/components/ui';
import type {
  CreateDemoSenderInput,
  CreateEmailSenderInput,
} from '@/types/compose';

export interface AddSenderDialogProps {
  isOpen: boolean;
  email?: string;
  displayName?: string;
  onClose: () => void;
  onSubmit: (input: CreateEmailSenderInput) => Promise<void>;
  onCreateDemo?: (input: CreateDemoSenderInput) => Promise<void>;
}

export function AddSenderDialog({
  isOpen,
  email,
  displayName,
  onClose,
  onSubmit,
  onCreateDemo,
}: AddSenderDialogProps) {
  const [senderEmail, setSenderEmail] = useState(email ?? '');
  const [senderName, setSenderName] = useState(displayName ?? '');
  const [smtpUsername, setSmtpUsername] = useState(email ?? '');
  const [smtpPassword, setSmtpPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setSmtpPassword('');
      return;
    }
    setSenderEmail(email ?? '');
    setSenderName(displayName ?? '');
    setSmtpUsername(email ?? '');
    setSmtpPassword('');
    setError(null);
  }, [displayName, email, isOpen]);

  const handleClose = () => {
    if (!isSubmitting) onClose();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setIsSubmitting(true);

    try {
      await onSubmit({
        email: senderEmail.trim(),
        displayName: senderName.trim(),
        smtpHost: 'smtp.gmail.com',
        smtpPort: 465,
        smtpSecure: true,
        smtpUsername: smtpUsername.trim(),
        smtpPassword: smtpPassword.replace(/\s/g, ''),
      });
      setSmtpPassword('');
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : 'Unable to add this sender account.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCreateDemo = async () => {
    if (!onCreateDemo) return;
    setError(null);
    setIsSubmitting(true);

    try {
      await onCreateDemo({
        email: senderEmail.trim(),
        displayName: senderName.trim(),
      });
      setSmtpPassword('');
    } catch (submitError) {
      setError(
        submitError instanceof Error
          ? submitError.message
          : 'Unable to add a demo sender account.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Add SMTP sender"
      showCloseButton
      closeOnBackdropClick={!isSubmitting}
      className="max-h-[90vh] overflow-y-auto"
      footer={
        <>
          <Button
            type="button"
            variant="ghost"
            onClick={handleClose}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="add-smtp-sender-form"
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Verifying...' : 'Verify and add'}
          </Button>
        </>
      }
    >
      <form
        id="add-smtp-sender-form"
        onSubmit={(event) => void handleSubmit(event)}
        className="space-y-3 px-5 pb-2"
      >
        <p className="text-[12px] leading-5 text-[var(--zm-text-muted)]">
          Add the Google address as an SMTP sender. Gmail usually requires an
          app password with 2-Step Verification enabled; do not use your normal
          Google password. Gmail SMTP uses smtp.gmail.com on port 465 with TLS.
        </p>

        {onCreateDemo ? (
          <div className="rounded-[var(--zm-radius-md)] bg-[var(--zm-bg-surface-subtle)] p-3">
            <p className="mb-2 text-[12px] text-[var(--zm-text-secondary)]">
              For UI testing only. This creates a clearly marked, non-sendable
              backend demo and does not store the password above.
            </p>
            <Button
              type="button"
              variant="soft"
              size="sm"
              onClick={() => void handleCreateDemo()}
              disabled={isSubmitting || !senderEmail.trim() || !senderName.trim()}
            >
              {isSubmitting ? 'Adding demo...' : 'Add demo sender'}
            </Button>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Input
            label="Sender email"
            type="email"
            autoComplete="email"
            required
            value={senderEmail}
            onChange={(event) => setSenderEmail(event.target.value)}
          />
          <Input
            label="Display name"
            autoComplete="name"
            required
            value={senderName}
            onChange={(event) => setSenderName(event.target.value)}
          />
        </div>

        <Input
          label="SMTP username"
          autoComplete="username"
          required
          value={smtpUsername}
          onChange={(event) => setSmtpUsername(event.target.value)}
        />
        <Input
          label="Gmail app password"
          type="password"
          autoComplete="new-password"
          required
          value={smtpPassword}
          onChange={(event) => setSmtpPassword(event.target.value)}
        />

        <p className="text-[11.5px] leading-5 text-[var(--zm-text-muted)]">
          The backend verifies the connection and stores SMTP credentials
          encrypted. They are not saved in this browser.
        </p>

        {error ? (
          <p role="alert" className="text-[12px] text-[var(--zm-color-danger)]">
            {error}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
