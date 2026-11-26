import type {
  ComposeEmailService,
  ComposeServiceErrorCode,
  ComposeSubmissionResponse,
  CreateDemoSenderInput,
  CreateEmailSenderInput,
  EmailSender,
  ScheduleEmailPayload,
  SendEmailPayload,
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
 * 4. POST /api/v1/attachments/upload -> { success: true, data: { attachments } }
 * 5. POST /api/v1/campaigns/schedule -> persistent, idempotent BullMQ scheduling
 */
export const COMPOSE_ENDPOINTS = {
  senders: '/api/v1/senders',
  createSender: '/api/v1/senders',
  createDemoSender: '/api/v1/senders/demo',
  scheduleCampaign: '/api/v1/campaigns/schedule',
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

async function parseErrorMessage(
  response: Response,
  fallback: string
): Promise<string> {
  try {
    const data = (await response.json()) as {
      message?: unknown;
      error?: { message?: unknown };
    };
    if (typeof data.message === 'string' && data.message.trim().length > 0) {
      return data.message;
    }
    if (
      typeof data.error?.message === 'string' &&
      data.error.message.trim().length > 0
    ) {
      return data.error.message;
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
  let pendingSubmission: {
    fingerprint: string;
    idempotencyKey: string;
    startAt: string;
  } | null = null;

  const submitCampaign = async (
    payload: SendEmailPayload,
    scheduledAt?: string,
    signal?: AbortSignal
  ): Promise<ComposeSubmissionResponse> => {
    const csrfToken = authService.getCsrfToken();
    if (!csrfToken) {
      throw new ComposeServiceError(
        'REQUEST_FAILED',
        'Your session needs to be verified before sending or scheduling email. Please sign in again.'
      );
    }

    const fingerprint = JSON.stringify({
      senderId: payload.senderId,
      recipients: payload.recipients,
      subject: payload.subject,
      bodyHtml: payload.bodyHtml,
      bodyText: payload.bodyText,
      delayBetweenEmails: payload.delayBetweenEmails,
      hourlyLimit: payload.hourlyLimit,
      scheduledAt: scheduledAt ?? null,
      attachments: payload.attachments.map((file) => ({
        name: file.name,
        size: file.size,
        type: file.type,
        lastModified: file.lastModified,
      })),
    });

    if (pendingSubmission?.fingerprint !== fingerprint) {
      pendingSubmission = {
        fingerprint,
        idempotencyKey: crypto.randomUUID(),
        startAt: scheduledAt ?? new Date().toISOString(),
      };
    }

    const submission = pendingSubmission;
    const startAt = scheduledAt ?? submission.startAt;
    const formData = new FormData();
    formData.set('senderId', payload.senderId);
    formData.set('recipients', JSON.stringify(payload.recipients));
    formData.set('subject', payload.subject);
    formData.set('bodyHtml', payload.bodyHtml);
    formData.set('bodyText', payload.bodyText);
    formData.set(
      'delayBetweenEmailsMs',
      String(Math.max(0, Math.round(payload.delayBetweenEmails * 1000)))
    );
    formData.set('startAt', startAt);
    if (payload.hourlyLimit > 0) {
      formData.set('hourlyLimit', String(payload.hourlyLimit));
    }
    for (const file of payload.attachments) {
      formData.append('attachments', file, file.name);
    }

    const baseUrl = requireBaseUrl();
    let response: Response;
    try {
      response = await fetch(`${baseUrl}${COMPOSE_ENDPOINTS.scheduleCampaign}`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'Idempotency-Key': submission.idempotencyKey,
          'X-CSRF-Token': csrfToken,
        },
        body: formData,
        signal,
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      throw new ComposeServiceError(
        'NETWORK_ERROR',
        'Unable to reach the email scheduler. Please try again.'
      );
    }

    if (!response.ok) {
      const message = await parseErrorMessage(
        response,
        'Failed to queue email for delivery.'
      );
      throw new ComposeServiceError('REQUEST_FAILED', message);
    }

    const result = (await response.json()) as {
      success?: unknown;
      data?: { campaignId?: unknown; scheduledCount?: unknown };
    };
    if (
      result.success !== true ||
      typeof result.data?.campaignId !== 'string' ||
      typeof result.data.scheduledCount !== 'number'
    ) {
      throw new ComposeServiceError(
        'INVALID_RESPONSE',
        'Server returned an invalid campaign scheduling response.'
      );
    }

    if (pendingSubmission?.idempotencyKey === submission.idempotencyKey) {
      pendingSubmission = null;
    }

    return {
      id: result.data.campaignId,
      status: scheduledAt ? 'scheduled' : 'queued',
      scheduledAt: startAt,
      recipientCount: result.data.scheduledCount,
    };
  };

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

    async sendImmediateEmail(
      payload: SendEmailPayload,
      signal?: AbortSignal
    ): Promise<ComposeSubmissionResponse> {
      return submitCampaign(payload, undefined, signal);
    },

    async scheduleEmail(
      payload: ScheduleEmailPayload,
      signal?: AbortSignal
    ): Promise<ComposeSubmissionResponse> {
      return submitCampaign(payload, payload.scheduledAt, signal);
    },
  };
}

export const composeEmailService: ComposeEmailService =
  createComposeEmailService();
