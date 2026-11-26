import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ComposeServiceError,
  composeEmailService,
} from '@/services/composeEmailService';
import type {
  ComposeEmail,
  ComposeEmailService,
  ComposeFormErrors,
  ComposeServiceErrorState,
  ComposeSubmissionResponse,
  CreateDemoSenderInput,
  CreateEmailSenderInput,
  EmailAttachment,
  EmailSender,
  Recipient,
} from '@/types/compose';
import { formatFileSize } from '@/utils/formatFileSize';
import { isFutureDate } from '@/utils/scheduleDates';
import { createDevPreviewComposeService } from '../fixtures/composeEmail.dev';

const MAX_ATTACHMENT_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB per file

const ALLOWED_ATTACHMENT_MIME_PREFIXES = ['image/'] as const;
const ALLOWED_ATTACHMENT_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
  'application/x-zip-compressed',
]);
const ALLOWED_ATTACHMENT_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'pdf',
  'txt',
  'csv',
  'doc',
  'docx',
  'xls',
  'xlsx',
  'zip',
]);

const BLOCK_TAGS = new Set([
  'ADDRESS',
  'BLOCKQUOTE',
  'DIV',
  'H1',
  'H2',
  'H3',
  'LI',
  'OL',
  'P',
  'PRE',
  'UL',
]);

function htmlToPlainText(html: string): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');

  const readNode = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';

    const element = node as HTMLElement;
    if (element.tagName === 'BR') return '\n';

    const contents = Array.from(element.childNodes, readNode).join('');
    return BLOCK_TAGS.has(element.tagName) ? `${contents}\n` : contents;
  };

  return Array.from(parsed.body.childNodes, readNode)
    .join('')
    .replace(/[\t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isSupportedAttachment(file: File): boolean {
  const mime = file.type.toLowerCase();
  if (ALLOWED_ATTACHMENT_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) {
    return true;
  }
  if (ALLOWED_ATTACHMENT_MIME_TYPES.has(mime)) {
    return true;
  }
  const dotIdx = file.name.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = file.name.slice(dotIdx + 1).toLowerCase();
    return ALLOWED_ATTACHMENT_EXTENSIONS.has(ext);
  }
  return false;
}

function toComposeError(err: unknown): ComposeServiceErrorState {
  if (err instanceof ComposeServiceError) {
    return { code: err.code, message: err.message };
  }
  return {
    code: 'REQUEST_FAILED',
    message: 'An unexpected error occurred while processing the email.',
  };
}

export interface UseComposeEmailOptions {
  isPreviewMode?: boolean;
  service?: ComposeEmailService;
  preferredSenderEmail?: string;
}

export function useComposeEmail({
  isPreviewMode = false,
  service,
  preferredSenderEmail,
}: UseComposeEmailOptions = {}) {
  const resolvedService = useMemo<ComposeEmailService>(() => {
    if (service) return service;
    if (import.meta.env.DEV && isPreviewMode) {
      return createDevPreviewComposeService();
    }
    return composeEmailService;
  }, [isPreviewMode, service]);

  // Sender state
  const [senders, setSenders] = useState<EmailSender[]>([]);
  const [selectedSenderId, setSelectedSenderId] = useState('');
  const [isLoadingSenders, setIsLoadingSenders] = useState(true);

  // Form fields
  const [recipients, setRecipients] = useState<Recipient[]>([]);
  const [subject, setSubject] = useState('');
  const [delayBetweenEmails, setDelayBetweenEmails] = useState('');
  const [hourlyLimit, setHourlyLimit] = useState('');
  const [bodyHtml, setBodyHtml] = useState('');
  const [bodyJson, setBodyJson] = useState<Record<string, unknown>>({});
  const [isBodyEmpty, setIsBodyEmpty] = useState(true);
  const [attachments, setAttachments] = useState<EmailAttachment[]>([]);
  const [scheduledAt, setScheduledAt] = useState<Date | null>(null);

  // Errors & submission state
  const [formErrors, setFormErrors] = useState<ComposeFormErrors>({});
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null);
  const [submissionError, setSubmissionError] =
    useState<ComposeServiceErrorState | null>(null);
  const [submissionResult, setSubmissionResult] =
    useState<ComposeSubmissionResponse | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const addSender = useCallback(
    async (input: CreateEmailSenderInput) => {
      const sender = await resolvedService.createSender(input);
      setSenders((currentSenders) =>
        currentSenders.some((current) => current.id === sender.id)
          ? currentSenders
          : [...currentSenders, sender]
      );
      setSelectedSenderId(sender.id);
      setFormErrors((currentErrors) =>
        currentErrors.senderId
          ? { ...currentErrors, senderId: undefined }
          : currentErrors
      );
      return sender;
    },
    [resolvedService]
  );

  const addDemoSender = useCallback(
    async (input: CreateDemoSenderInput) => {
      const sender = await resolvedService.createDemoSender(input);
      setSenders((currentSenders) =>
        currentSenders.some((current) => current.id === sender.id)
          ? currentSenders
          : [...currentSenders, sender]
      );
      setSelectedSenderId(sender.id);
      setFormErrors((currentErrors) =>
        currentErrors.senderId
          ? { ...currentErrors, senderId: undefined }
          : currentErrors
      );
      return sender;
    },
    [resolvedService]
  );

  const submitLockRef = useRef(false);
  const attachmentsRef = useRef<EmailAttachment[]>([]);
  attachmentsRef.current = attachments;

  // Revoke any remaining ObjectURLs on unmount
  useEffect(() => {
    return () => {
      for (const item of attachmentsRef.current) {
        if (item.previewUrl) {
          URL.revokeObjectURL(item.previewUrl);
        }
      }
    };
  }, []);

  // Load sender accounts through service boundary
  useEffect(() => {
    const controller = new AbortController();
    let isActive = true;

    setIsLoadingSenders(true);

    resolvedService
      .fetchSenders(controller.signal)
      .then((loadedSenders: EmailSender[]) => {
        if (!isActive) return;
        setSenders(loadedSenders);
        const preferredEmail = preferredSenderEmail?.trim().toLowerCase();
        const firstActive =
          loadedSenders.find(
            (sender: EmailSender) =>
              sender.status === 'active' &&
              sender.email.trim().toLowerCase() === preferredEmail
          ) ??
          loadedSenders.find((sender: EmailSender) => sender.status === 'active') ??
          loadedSenders[0];
        if (firstActive) {
          setSelectedSenderId(firstActive.id);
        }
        setIsLoadingSenders(false);
      })
      .catch((err: unknown) => {
        if (!isActive || controller.signal.aborted) return;
        setSenders([]);
        setSubmissionError(toComposeError(err));
        setIsLoadingSenders(false);
      });

    return () => {
      isActive = false;
      controller.abort();
    };
  }, [preferredSenderEmail, resolvedService]);

  const addRecipients = useCallback((added: Recipient[]) => {
    setRecipients((prev) => {
      const existing = new Set(prev.map((r) => r.email.toLowerCase()));
      const uniqueNew = added.filter((item) => {
        const email = item.email.toLowerCase();
        if (existing.has(email)) return false;
        existing.add(email);
        return true;
      });
      return uniqueNew.length > 0 ? [...prev, ...uniqueNew] : prev;
    });
  }, []);

  const removeRecipient = useCallback((recipientId: string) => {
    setRecipients((prev) => prev.filter((item) => item.id !== recipientId));
  }, []);

  const handleFilesSelected = useCallback((files: File[]) => {
    const issues: string[] = [];

    setAttachments((prev) => {
      const existingKeys = new Set(
        prev.map((a) => `${a.name}:${a.size}:${a.file.lastModified}`)
      );
      const next = [...prev];

      for (const file of files) {
        const key = `${file.name}:${file.size}:${file.lastModified}`;
        if (existingKeys.has(key)) {
          issues.push(`"${file.name}" is already attached.`);
          continue;
        }

        if (!isSupportedAttachment(file)) {
          issues.push(`"${file.name}" is not a supported file format.`);
          continue;
        }

        if (file.size > MAX_ATTACHMENT_SIZE_BYTES) {
          issues.push(
            `"${file.name}" exceeds the ${formatFileSize(MAX_ATTACHMENT_SIZE_BYTES)} limit.`
          );
          continue;
        }

        existingKeys.add(key);
        const isImage = file.type.toLowerCase().startsWith('image/');
        next.push({
          id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          file,
          name: file.name,
          size: file.size,
          type: file.type || 'application/octet-stream',
          previewUrl: isImage ? URL.createObjectURL(file) : null,
        });
      }

      return next;
    });

    setAttachmentNotice(issues.length > 0 ? issues.join(' ') : null);
  }, []);

  const removeAttachment = useCallback((attachmentId: string) => {
    setAttachments((prev) => {
      const target = prev.find((item) => item.id === attachmentId);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((item) => item.id !== attachmentId);
    });
  }, []);

  const handleEditorChange = useCallback(
    (payload: {
      html: string;
      json: Record<string, unknown>;
      isEmpty: boolean;
    }) => {
      setBodyHtml(payload.html);
      setBodyJson(payload.json);
      setIsBodyEmpty(payload.isEmpty);
      if (!payload.isEmpty) {
        setFormErrors((prev) =>
          prev.body ? { ...prev, body: undefined } : prev
        );
      }
    },
    []
  );

  const validateForm = useCallback((): {
    valid: boolean;
    parsedDelay: number;
    parsedHourlyLimit: number;
  } => {
    const errors: ComposeFormErrors = {};

    const selectedSender = senders.find(
      (sender) => sender.id === selectedSenderId
    );
    if (!selectedSender) {
      errors.senderId = 'Please select a sender account.';
    } else if (selectedSender.isDemo) {
      errors.senderId =
        'This demo sender cannot send email. Add a real SMTP sender to continue.';
    }

    if (recipients.length === 0) {
      errors.recipients = 'Please enter at least one valid recipient email.';
    }

    if (!subject.trim()) {
      errors.subject = 'Subject is required.';
    }

    if (isBodyEmpty) {
      errors.body = 'Please enter your email message.';
    }

    let parsedDelay = 0;
    if (delayBetweenEmails.trim() !== '') {
      const num = Number(delayBetweenEmails);
      if (!Number.isFinite(num) || num <= 0) {
        errors.delayBetweenEmails =
          'Delay between 2 emails must be a positive number (in seconds).';
      } else {
        parsedDelay = num;
      }
    }

    let parsedHourlyLimit = 0;
    if (hourlyLimit.trim() !== '') {
      const num = Number(hourlyLimit);
      if (!Number.isInteger(num) || num <= 0) {
        errors.hourlyLimit = 'Hourly limit must be a positive whole number.';
      } else {
        parsedHourlyLimit = num;
      }
    }

    if (scheduledAt && !isFutureDate(scheduledAt)) {
      errors.schedule = 'Scheduled date and time must be in the future.';
    }

    setFormErrors(errors);
    return {
      valid: Object.keys(errors).length === 0,
      parsedDelay,
      parsedHourlyLimit,
    };
  }, [
    selectedSenderId,
    senders,
    recipients.length,
    subject,
    isBodyEmpty,
    delayBetweenEmails,
    hourlyLimit,
    scheduledAt,
  ]);

  const submitEmail = useCallback(async (): Promise<boolean> => {
    if (submitLockRef.current) return false;

    setSubmissionError(null);
    setSubmissionResult(null);

    const { valid, parsedDelay, parsedHourlyLimit } = validateForm();
    if (!valid) {
      return false;
    }

    submitLockRef.current = true;
    setIsSubmitting(true);

    try {
      const basePayload = {
        senderId: selectedSenderId,
        recipients: recipients.map((r) => r.email),
        subject: subject.trim(),
        bodyHtml,
        bodyText: htmlToPlainText(bodyHtml),
        delayBetweenEmails: parsedDelay,
        hourlyLimit: parsedHourlyLimit,
        attachments: attachments.map((item) => item.file),
      };

      const result = scheduledAt
        ? await resolvedService.scheduleEmail({
            ...basePayload,
            scheduledAt: scheduledAt.toISOString(),
          })
        : await resolvedService.sendImmediateEmail(basePayload);

      setSubmissionResult(result);
      return true;
    } catch (err) {
      setSubmissionError(toComposeError(err));
      return false;
    } finally {
      submitLockRef.current = false;
      setIsSubmitting(false);
    }
  }, [
    validateForm,
    attachments,
    resolvedService,
    selectedSenderId,
    recipients,
    subject,
    bodyHtml,
    bodyJson,
    scheduledAt,
  ]);

  const composeSnapshot: ComposeEmail = useMemo(
    () => ({
      senderId: selectedSenderId,
      recipients,
      subject,
      bodyHtml,
      bodyJson,
      attachments,
      schedule: scheduledAt
        ? {
            scheduledAt: scheduledAt.toISOString(),
            delayBetweenEmails: Number(delayBetweenEmails) || 0,
            hourlyLimit: Number(hourlyLimit) || 0,
          }
        : null,
    }),
    [
      selectedSenderId,
      recipients,
      subject,
      bodyHtml,
      bodyJson,
      attachments,
      scheduledAt,
      delayBetweenEmails,
      hourlyLimit,
    ]
  );

  return {
    composeSnapshot,
    senders,
    selectedSenderId,
    isLoadingSenders,
    addSender,
    addDemoSender,
    recipients,
    subject,
    delayBetweenEmails,
    hourlyLimit,
    attachments,
    scheduledAt,
    formErrors,
    attachmentNotice,
    submissionError,
    submissionResult,
    isSubmitting,
    setSelectedSenderId: (id: string) => {
      setSelectedSenderId(id);
      setFormErrors((prev) =>
        prev.senderId ? { ...prev, senderId: undefined } : prev
      );
    },
    addRecipients,
    removeRecipient,
    clearRecipientError: () =>
      setFormErrors((prev) =>
        prev.recipients ? { ...prev, recipients: undefined } : prev
      ),
    setSubject: (next: string) => {
      setSubject(next);
      if (next.trim()) {
        setFormErrors((prev) =>
          prev.subject ? { ...prev, subject: undefined } : prev
        );
      }
    },
    setDelayBetweenEmails: (next: string) => {
      setDelayBetweenEmails(next);
      setFormErrors((prev) =>
        prev.delayBetweenEmails
          ? { ...prev, delayBetweenEmails: undefined }
          : prev
      );
    },
    setHourlyLimit: (next: string) => {
      setHourlyLimit(next);
      setFormErrors((prev) =>
        prev.hourlyLimit ? { ...prev, hourlyLimit: undefined } : prev
      );
    },
    handleEditorChange,
    handleFilesSelected,
    removeAttachment,
    dismissAttachmentNotice: () => setAttachmentNotice(null),
    setScheduledAt: (nextDate: Date | null) => {
      setScheduledAt(nextDate);
      setFormErrors((prev) =>
        prev.schedule ? { ...prev, schedule: undefined } : prev
      );
    },
    dismissSubmissionError: () => setSubmissionError(null),
    submitEmail,
  };
}
