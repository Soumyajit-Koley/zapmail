import type {
  ComposeEmailService,
  ComposeServiceErrorCode,
  ComposeSubmissionResponse,
  CreateDemoSenderInput,
  CreateEmailSenderInput,
  EmailSender,
  ScheduleEmailPayload,
  SendEmailPayload,
  UploadedAttachmentRef,
} from '@/types/compose';
import { authService } from '@/services/authService';

export type { ComposeEmailService };

/**
 * Express Backend Integration Contract for Compose Email
 * ------------------------------------------------------
 * In development the Vite server proxies `/api` to Express. Set
 * VITE_API_BASE_URL for a different backend or a production deployment.
 *
 * Expected Express routes:
 * 1. GET  /api/v1/senders        -> { success: true, data: Sender[] }
 * 2. POST /api/v1/senders        -> { success: true, data: Sender }
 * 3. POST /api/v1/senders/demo   -> { success: true, data: DemoSender } (development only)
 * 4. POST /api/v1/attachments/upload       -> uploaded attachment records
 * 5. POST /api/v1/campaigns/schedule       -> campaign submission response
 */
export const COMPOSE_ENDPOINTS = {
  senders: '/api/v1/senders',
  createSender: '/api/v1/senders',
  createDemoSender: '/api/v1/senders/demo',
  uploadAttachments: '/api/v1/attachments/upload',
  sendImmediate: '/api/v1/campaigns/schedule',
  scheduleEmail: '/api/v1/campaigns/schedule',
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
  if (import.meta.env.DEV) {
    return '';
  }

  const raw = import.meta.env.VITE_API_BASE_URL?.trim() ?? '';
  return raw.replace(/\/+$/, '');
}

function requireBaseUrl(): string {
  const baseUrl = getNormalizedBaseUrl();
  if (!baseUrl && !import.meta.env.DEV) {
    throw new ComposeServiceError(
      'BACKEND_NOT_CONFIGURED',
      'Email backend service is not connected yet. Configure VITE_API_BASE_URL to send or schedule emails.'
    );
  }
  return baseUrl;
}

async function submitCampaign(
  payload: SendEmailPayload,
  scheduledAt: string,
  isScheduled: boolean,
  signal: AbortSignal | undefined,
  fallbackMessage: string
): Promise<ComposeSubmissionResponse> {
  const baseUrl = requireBaseUrl();
  const csrfToken = authService.getCsrfToken();
  if (!csrfToken) {
    throw new ComposeServiceError(
      'REQUEST_FAILED',
      'Your session needs to be verified before sending email. Please sign in again.'
    );
  }

  const bodyText =
    new DOMParser()
      .parseFromString(payload.bodyHtml, 'text/html')
      .body.textContent?.trim() ?? '';

  let response: Response;
  try {
    response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.sendImmediate}`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-CSRF-Token': csrfToken,
        'Idempotency-Key': crypto.randomUUID(),
      },
      body: JSON.stringify({
        senderId: payload.senderId,
        recipients: payload.recipients,
        subject: payload.subject,
        bodyHtml: payload.bodyHtml,
        bodyText,
        startAt: scheduledAt,
        ...(payload.delayBetweenEmails > 0
          ? { delayBetweenEmailsMs: Math.round(payload.delayBetweenEmails * 1_000) }
          : {}),
        ...(payload.hourlyLimit > 0 ? { hourlyLimit: payload.hourlyLimit } : {}),
        attachments: payload.attachments.map((attachment) => attachment.id),
      }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new ComposeServiceError('NETWORK_ERROR', fallbackMessage);
  }

  if (!response.ok) {
    const message = await parseErrorMessage(response, fallbackMessage);
    throw new ComposeServiceError('REQUEST_FAILED', message);
  }

  const payloadResponse = (await response.json()) as {
    success?: unknown;
    data?: {
      campaignId?: unknown;
      scheduledCount?: unknown;
      totalRecipients?: unknown;
    };
  };
  const data = payloadResponse.data;
  const recipientCount = data?.scheduledCount ?? data?.totalRecipients;
  if (
    payloadResponse.success !== true ||
    typeof data?.campaignId !== 'string' ||
    typeof recipientCount !== 'number'
  ) {
    throw new ComposeServiceError(
      'INVALID_RESPONSE',
      'Server returned an invalid email submission response.'
    );
  }

  return {
    id: data.campaignId,
    status: isScheduled ? 'scheduled' : 'sent',
    ...(isScheduled ? { scheduledAt } : {}),
    recipientCount,
  };
}

async function parseErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await response.json()) as {
      message?: unknown;
      error?: { message?: unknown; details?: unknown };
    };
    const message =
      typeof data.message === 'string' && data.message.trim().length > 0
        ? data.message
        : typeof data.error?.message === 'string' &&
            data.error.message.trim().length > 0
          ? data.error.message
          : null;
    if (message) {
      if (Array.isArray(data.error?.details)) {
        const issues = data.error.details.flatMap((detail) => {
          if (typeof detail !== 'object' || detail === null) return [];
          if (!('message' in detail) || typeof detail.message !== 'string') return [];
          return [
            'path' in detail &&
            typeof detail.path === 'string' &&
            detail.path.length > 0
              ? `${detail.path}: ${detail.message}`
              : detail.message,
          ];
        });
        if (issues.length > 0) return `${message}: ${issues.join('; ')}`;
      }
      return message;
    }
  } catch {
    // Non-JSON response body
  }
  return fallback;
}

function mapSender(value: unknown): EmailSender | null {
  if (typeof value !== 'object' || value === null) return null;

  const sender = value as Record<string, unknown>;
  const name = sender.displayName ?? sender.name;
  if (
    typeof sender.id !== 'string' ||
    typeof sender.email !== 'string' ||
    typeof name !== 'string' ||
    typeof sender.status !== 'string'
  ) {
    return null;
  }

  const normalizedStatus = sender.status.toLowerCase();
  let status: EmailSender['status'] | null = null;
  if (normalizedStatus === 'active') {
    status = 'active';
  } else if (
    normalizedStatus === 'disabled' ||
    normalizedStatus === 'inactive' ||
    normalizedStatus === 'error'
  ) {
    status = 'inactive';
  } else if (normalizedStatus === 'pending') {
    status = 'pending';
  }

  if (sender.isDemo !== undefined && typeof sender.isDemo !== 'boolean') {
    return null;
  }

  return status
    ? {
        id: sender.id,
        name,
        email: sender.email,
        status,
        isDemo: sender.isDemo === true,
      }
    : null;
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

      const payload = (await response.json()) as { success?: unknown; data?: unknown };
      if (payload.success !== true || !Array.isArray(payload.data)) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid sender list.'
        );
      }

      const senders: EmailSender[] = [];
      for (const item of payload.data) {
        const sender = mapSender(item);
        if (!sender) {
          throw new ComposeServiceError(
            'INVALID_RESPONSE',
            'Server returned an invalid sender account.'
          );
        }
        senders.push(sender);
      }

      return senders;
    },

    async createSender(input: CreateEmailSenderInput): Promise<EmailSender> {
      const baseUrl = requireBaseUrl();
      const csrfToken = authService.getCsrfToken();
      if (!csrfToken) {
        throw new ComposeServiceError(
          'REQUEST_FAILED',
          'Your session needs to be verified before adding a sender. Please sign in again.'
        );
      }

      let response: Response;
      try {
        response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.createSender}`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify(input),
        });
      } catch {
        throw new ComposeServiceError(
          'NETWORK_ERROR',
          'Unable to reach the backend to add this sender.'
        );
      }

      if (!response.ok) {
        const message = await parseErrorMessage(
          response,
          'Could not verify this SMTP sender.'
        );
        throw new ComposeServiceError('REQUEST_FAILED', message);
      }

      const payload = (await response.json()) as {
        success?: unknown;
        data?: unknown;
      };
      if (payload.success !== true) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid sender account response.'
        );
      }

      const sender = mapSender(payload.data);
      if (!sender) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid sender account.'
        );
      }
      return sender;
    },

    async createDemoSender(input: CreateDemoSenderInput): Promise<EmailSender> {
      if (!import.meta.env.DEV) {
        throw new ComposeServiceError(
          'REQUEST_FAILED',
          'Demo sender accounts are available only in development.'
        );
      }

      const baseUrl = requireBaseUrl();
      const csrfToken = authService.getCsrfToken();
      if (!csrfToken) {
        throw new ComposeServiceError(
          'REQUEST_FAILED',
          'Your session needs to be verified before adding a demo sender. Please sign in again.'
        );
      }

      let response: Response;
      try {
        response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.createDemoSender}`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': csrfToken,
          },
          body: JSON.stringify(input),
        });
      } catch {
        throw new ComposeServiceError(
          'NETWORK_ERROR',
          'Unable to reach the backend to add a demo sender.'
        );
      }

      if (!response.ok) {
        const message = await parseErrorMessage(
          response,
          'Could not add a demo sender.'
        );
        throw new ComposeServiceError('REQUEST_FAILED', message);
      }

      const payload = (await response.json()) as {
        success?: unknown;
        data?: unknown;
      };
      const sender = payload.success === true ? mapSender(payload.data) : null;
      if (!sender?.isDemo) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid demo sender response.'
        );
      }
      return sender;
    },

    async uploadAttachments(
      files: readonly File[],
      signal?: AbortSignal
    ): Promise<UploadedAttachmentRef[]> {
      if (files.length === 0) return [];
      const baseUrl = requireBaseUrl();
      const csrfToken = authService.getCsrfToken();
      if (!csrfToken) {
        throw new ComposeServiceError(
          'REQUEST_FAILED',
          'Your session needs to be verified before uploading attachments. Please sign in again.'
        );
      }

      const formData = new FormData();
      for (const file of files) {
        formData.append('attachments', file, file.name);
      }

      let response: Response;
      try {
        response = await fetch(
          `${baseUrl}${COMPOSE_ENDPOINTS.uploadAttachments}`,
          {
            method: 'POST',
            credentials: 'include',
            headers: { 'X-CSRF-Token': csrfToken },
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
        success?: unknown;
        data?: {
          attachments?: Array<{
            id?: unknown;
            originalFilename?: unknown;
            mimeType?: unknown;
            sizeBytes?: unknown;
          }>;
        };
      };
      if (payload.success !== true || !Array.isArray(payload.data?.attachments)) {
        throw new ComposeServiceError(
          'INVALID_RESPONSE',
          'Server returned an invalid attachment upload response.'
        );
      }

      return payload.data.attachments.map((attachment) => {
        if (
          typeof attachment.id !== 'string' ||
          typeof attachment.originalFilename !== 'string' ||
          typeof attachment.mimeType !== 'string' ||
          typeof attachment.sizeBytes !== 'number'
        ) {
          throw new ComposeServiceError(
            'INVALID_RESPONSE',
            'Server returned an invalid uploaded attachment.'
          );
        }

        return {
          id: attachment.id,
          name: attachment.originalFilename,
          size: attachment.sizeBytes,
          type: attachment.mimeType,
        };
      });
    },

    async sendImmediateEmail(
      payload: SendEmailPayload,
      signal?: AbortSignal
    ): Promise<ComposeSubmissionResponse> {
      return submitCampaign(
        payload,
        new Date().toISOString(),
        false,
        signal,
        'Unable to reach the email server. Please try again.'
      );
    },

    async scheduleEmail(
      payload: ScheduleEmailPayload,
      signal?: AbortSignal
    ): Promise<ComposeSubmissionResponse> {
      return submitCampaign(
        payload,
        payload.scheduledAt,
        true,
        signal,
        'Unable to reach the scheduling server. Please try again.'
      );
    },
  };
}

export const composeEmailService: ComposeEmailService =
  createComposeEmailService();
