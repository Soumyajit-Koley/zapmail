import type {
  ComposeEmailService,
  ComposeServiceErrorCode,
  ComposeSubmissionResponse,
  EmailSender,
  ScheduleEmailPayload,
  SendEmailPayload,
  UploadedAttachmentRef,
} from '@/types/compose';

export type { ComposeEmailService };

/**
 * Express Backend Integration Contract for Compose Email
 * ------------------------------------------------------
 * Configure VITE_API_BASE_URL in `.env` (e.g. http://localhost:4000).
 *
 * Expected Express routes:
 * 1. GET  /api/senders           -> { senders: EmailSender[] }
 * 2. POST /api/attachments       -> { attachments: UploadedAttachmentRef[] } (multipart/form-data)
 * 3. POST /api/emails/send       -> ComposeSubmissionResponse
 * 4. POST /api/emails/schedule   -> ComposeSubmissionResponse
 */
export const COMPOSE_ENDPOINTS = {
  senders: '/api/senders',
  uploadAttachments: '/api/attachments',
  sendImmediate: '/api/emails/send',
  scheduleEmail: '/api/emails/schedule',
} as const;

export class ComposeServiceError extends Error {
  public readonly code: ComposeServiceErrorCode;

  constructor(code: ComposeServiceErrorCode, message: string) {
    super(message);
    this.name = 'ComposeServiceError';
    this.code = code;
  }
}



function getNormalizedBaseUrl(): string {
  const raw = import.meta.env.VITE_API_BASE_URL?.trim() ?? '';
  return raw.replace(/\/+$/, '');
}

function requireBaseUrl(): string {
  const baseUrl = getNormalizedBaseUrl();
  if (!baseUrl) {
    throw new ComposeServiceError(
      'BACKEND_NOT_CONFIGURED',
      'Email backend service is not connected yet. Configure VITE_API_BASE_URL to send or schedule emails.'
    );
  }
  return baseUrl;
}

async function parseErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await response.json()) as { message?: unknown };
    if (typeof data.message === 'string' && data.message.trim().length > 0) {
      return data.message;
    }
  } catch {
    // Non-JSON response body
  }
  return fallback;
}

export function createComposeEmailService(): ComposeEmailService {
  return {
    async fetchSenders(signal?: AbortSignal): Promise<EmailSender[]> {
      const baseUrl = requireBaseUrl();

      let response: Response;
      try {
        response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.senders}`, {
          method: 'GET',
          credentials: 'include',
          headers: { Accept: 'application/json' },
          signal,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new ComposeServiceError(
          'NETWORK_ERROR',
          'Unable to load sender accounts from the backend.'
        );
      }

      if (!response.ok) {
        const message = await parseErrorMessage(
          response,
          'Failed to fetch sender accounts.'
        );
        throw new ComposeServiceError('REQUEST_FAILED', message);
      }

      const payload = (await response.json()) as { senders?: unknown };
      if (!Array.isArray(payload.senders)) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid sender list.'
        );
      }

      return payload.senders as EmailSender[];
    },

    async uploadAttachments(
      files: readonly File[],
      signal?: AbortSignal
    ): Promise<UploadedAttachmentRef[]> {
      if (files.length === 0) return [];
      const baseUrl = requireBaseUrl();

      const formData = new FormData();
      for (const file of files) {
        formData.append('files', file, file.name);
      }

      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}${COMPOSE_ENDPOINTS.uploadAttachments}`,
          {
            method: 'POST',
            credentials: 'include',
            body: formData,
            signal,
          }
        );
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new ComposeServiceError(
          'NETWORK_ERROR',
          'Unable to upload attachments to the server.'
        );
      }

      if (!response.ok) {
        const message = await parseErrorMessage(
          response,
          'Attachment upload failed.'
        );
        throw new ComposeServiceError('UPLOAD_FAILED', message);
      }

      const payload = (await response.json()) as {
        attachments?: UploadedAttachmentRef[];
      };
      if (!Array.isArray(payload.attachments)) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid attachment upload response.'
        );
      }

      return payload.attachments;
    },

    async sendImmediateEmail(
      payload: SendEmailPayload,
      signal?: AbortSignal
    ): Promise<ComposeSubmissionResponse> {
      const baseUrl = requireBaseUrl();

      let response: Response;
      try {
        response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.sendImmediate}`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          signal,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new ComposeServiceError(
          'NETWORK_ERROR',
          'Unable to reach the email server. Please try again.'
        );
      }

      if (!response.ok) {
        const message = await parseErrorMessage(
          response,
          'Failed to send email.'
        );
        throw new ComposeServiceError('REQUEST_FAILED', message);
      }

      return (await response.json()) as ComposeSubmissionResponse;
    },

    async scheduleEmail(
      payload: ScheduleEmailPayload,
      signal?: AbortSignal
    ): Promise<ComposeSubmissionResponse> {
      const baseUrl = requireBaseUrl();

      let response: Response;
      try {
        response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.scheduleEmail}`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify(payload),
          signal,
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        throw new ComposeServiceError(
          'NETWORK_ERROR',
          'Unable to reach the scheduling server. Please try again.'
        );
      }

      if (!response.ok) {
        const message = await parseErrorMessage(
          response,
          'Failed to schedule email.'
        );
        throw new ComposeServiceError('REQUEST_FAILED', message);
      }

      return (await response.json()) as ComposeSubmissionResponse;
    },
  };
}

export const composeEmailService: ComposeEmailService =
  createComposeEmailService();
