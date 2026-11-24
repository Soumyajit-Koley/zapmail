export type ScheduledEmailStatus =
  | 'scheduled'
  | 'queued'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'cancelled';

export interface ScheduledEmail {
  id: string;
  recipientEmail: string;
  subject: string;
  bodyPreview?: string;
  scheduledAt: string; // ISO 8601 timestamp
  status: ScheduledEmailStatus;
  isStarred?: boolean;
}

export interface ScheduledEmailQueryParams {
  search?: string;
  starredOnly?: boolean;
}

export type ScheduledEmailErrorCode =
  | 'BACKEND_NOT_CONFIGURED'
  | 'NETWORK_ERROR'
  | 'REQUEST_FAILED'
  | 'INVALID_RESPONSE';

export interface ScheduledEmailError {
  code: ScheduledEmailErrorCode;
  message: string;
}

export interface ScheduledEmailService {
  listScheduledEmails(
    params?: ScheduledEmailQueryParams,
    signal?: AbortSignal
  ): Promise<ScheduledEmail[]>;
}
