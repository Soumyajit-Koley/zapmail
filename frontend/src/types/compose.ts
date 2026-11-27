export type EmailSenderStatus = 'active' | 'inactive' | 'pending';

export interface EmailSender {
  id: string;
  name: string;
  email: string;
  status: EmailSenderStatus;
  isDemo?: boolean;
}

export interface CreateEmailSenderInput {
  email: string;
  displayName: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUsername: string;
  smtpPassword: string;
}

export interface CreateDemoSenderInput {
  email: string;
  displayName: string;
}

export interface Recipient {
  id: string;
  email: string;
  valid: boolean;
}

export interface EmailAttachment {
  id: string;
  file: File;
  name: string;
  size: number;
  type: string;
  previewUrl: string | null;
}

export interface EmailSchedule {
  scheduledAt: string; // ISO 8601 timestamp
  delayBetweenEmails: number; // seconds
  hourlyLimit: number; // positive integer
}

export interface ComposeEmail {
  senderId: string;
  recipients: Recipient[];
  subject: string;
  bodyHtml: string;
  bodyJson: Record<string, unknown>;
  attachments: EmailAttachment[];
  schedule: EmailSchedule | null;
}

export interface ComposeFormErrors {
  senderId?: string;
  recipients?: string;
  subject?: string;
  delayBetweenEmails?: string;
  hourlyLimit?: string;
  body?: string;
  schedule?: string;
}

export interface UploadedAttachmentRef {
  id: string;
  name: string;
  size: number;
  type: string;
  url?: string;
}

export interface SendEmailPayload {
  senderId: string;
  recipients: string[];
  subject: string;
  bodyHtml: string;
  bodyJson: Record<string, unknown>;
  delayBetweenEmails: number;
  hourlyLimit: number;
  attachments: UploadedAttachmentRef[];
}

export interface ScheduleEmailPayload extends SendEmailPayload {
  scheduledAt: string;
}

export interface ComposeSubmissionResponse {
  id: string;
  status: 'sent' | 'scheduled';
  scheduledAt?: string;
  recipientCount: number;
}

export type ComposeServiceErrorCode =
  | 'BACKEND_NOT_CONFIGURED'
  | 'NETWORK_ERROR'
  | 'VALIDATION_ERROR'
  | 'UPLOAD_FAILED'
  | 'REQUEST_FAILED'
  | 'INVALID_RESPONSE';

export interface ComposeServiceErrorState {
  code: ComposeServiceErrorCode;
  message: string;
}

export interface ComposeEmailService {
  fetchSenders(signal?: AbortSignal): Promise<EmailSender[]>;
  createSender(input: CreateEmailSenderInput): Promise<EmailSender>;
  createDemoSender(input: CreateDemoSenderInput): Promise<EmailSender>;
  uploadAttachments(
    files: readonly File[],
    signal?: AbortSignal
  ): Promise<UploadedAttachmentRef[]>;
  sendImmediateEmail(
    payload: SendEmailPayload,
    signal?: AbortSignal
  ): Promise<ComposeSubmissionResponse>;
  scheduleEmail(
    payload: ScheduleEmailPayload,
    signal?: AbortSignal
  ): Promise<ComposeSubmissionResponse>;
}
