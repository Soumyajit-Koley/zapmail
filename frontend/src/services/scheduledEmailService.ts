import type {
  ScheduledEmail,
  ScheduledEmailErrorCode,
  ScheduledEmailQueryParams,
  ScheduledEmailService,
  ScheduledEmailStatus,
} from '@/types/email';

const SCHEDULED_EMAILS_ENDPOINT = '/api/v1/emails/scheduled';
const PAGE_SIZE = 100;

function isScheduledEmailStatus(status: string): status is ScheduledEmailStatus {
  return status === 'scheduled' || status === 'queued' || status === 'sending';
}

export class ScheduledEmailServiceError extends Error {
  public readonly code: ScheduledEmailErrorCode;

  constructor(code: ScheduledEmailErrorCode, message: string) {
    super(message);
    this.name = 'ScheduledEmailServiceError';
    this.code = code;
  }
}

interface ApiErrorResponse {
  error?: {
    message?: unknown;
  };
}

interface ScheduledEmailPage {
  items: ScheduledEmail[];
  totalPages: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseScheduledEmail(value: unknown): ScheduledEmail | null {
  if (!isRecord(value)) return null;

  const { id, recipientEmail, subject, bodyPreview, scheduledAt, status } = value;
  if (
    typeof id !== 'string' ||
    typeof recipientEmail !== 'string' ||
    typeof subject !== 'string' ||
    (bodyPreview !== undefined && typeof bodyPreview !== 'string') ||
    typeof scheduledAt !== 'string' ||
    !Number.isFinite(Date.parse(scheduledAt)) ||
    typeof status !== 'string' ||
    !isScheduledEmailStatus(status)
  ) {
    return null;
  }

  return {
    id,
    recipientEmail,
    subject,
    ...(typeof bodyPreview === 'string' ? { bodyPreview } : {}),
    scheduledAt,
    status,
    isStarred: false,
  };
}

function parseScheduledEmailPage(value: unknown, expectedPage: number): ScheduledEmailPage {
  if (!isRecord(value) || value.success !== true || !isRecord(value.data)) {
    throw new ScheduledEmailServiceError(
      'INVALID_RESPONSE',
      'Server returned an invalid scheduled email response.'
    );
  }

  const { items, pagination } = value.data;
  if (
    !Array.isArray(items) ||
    !isRecord(pagination) ||
    pagination.page !== expectedPage ||
    typeof pagination.totalPages !== 'number' ||
    !Number.isInteger(pagination.totalPages) ||
    pagination.totalPages < 0
  ) {
    throw new ScheduledEmailServiceError(
      'INVALID_RESPONSE',
      'Server returned invalid scheduled email pagination.'
    );
  }

  const parsedItems: ScheduledEmail[] = [];
  for (const item of items) {
    const parsedItem = parseScheduledEmail(item);
    if (!parsedItem) {
      throw new ScheduledEmailServiceError(
        'INVALID_RESPONSE',
        'Server returned an invalid scheduled email record.'
      );
    }
    parsedItems.push(parsedItem);
  }

  return {
    items: parsedItems,
    totalPages: pagination.totalPages,
  };
}

async function getErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as ApiErrorResponse;
    if (
      typeof body.error?.message === 'string' &&
      body.error.message.trim().length > 0
    ) {
      return body.error.message;
    }
  } catch {
    // Use the status-based message if the server response is not JSON.
  }

  if (response.status === 401) {
    return 'Your session has expired. Sign in again to view scheduled emails.';
  }
  if (response.status === 403) {
    return 'You do not have permission to view these scheduled emails.';
  }
  return 'Failed to load scheduled emails. Please try again.';
}

function getApiBaseUrl(): string {
  if (import.meta.env.DEV) return '';
  return import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '') ?? '';
}

function createPageUrl(
  baseUrl: string,
  page: number,
  params?: ScheduledEmailQueryParams
): string {
  const query = new URLSearchParams({
    page: String(page),
    limit: String(PAGE_SIZE),
  });
  const search = params?.search?.trim();
  if (search) query.set('q', search);
  return `${baseUrl}${SCHEDULED_EMAILS_ENDPOINT}?${query.toString()}`;
}

export function createScheduledEmailService(): ScheduledEmailService {
  return {
    async listScheduledEmails(
      params?: ScheduledEmailQueryParams,
      signal?: AbortSignal
    ): Promise<ScheduledEmail[]> {
      const baseUrl = getApiBaseUrl();
      if (!baseUrl && !import.meta.env.DEV) {
        throw new ScheduledEmailServiceError(
          'BACKEND_NOT_CONFIGURED',
          'Scheduled emails backend service is not configured. Set VITE_API_BASE_URL.'
        );
      }

      const allItems: ScheduledEmail[] = [];
      let totalPages = 1;

      for (let page = 1; page <= totalPages; page += 1) {
        let response: Response;
        try {
          response = await fetch(createPageUrl(baseUrl, page, params), {
            method: 'GET',
            credentials: 'include',
            headers: { Accept: 'application/json' },
            signal,
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          throw new ScheduledEmailServiceError(
            'NETWORK_ERROR',
            'Unable to reach the backend while loading scheduled emails.'
          );
        }

        if (!response.ok) {
          throw new ScheduledEmailServiceError(
            'REQUEST_FAILED',
            await getErrorMessage(response)
          );
        }

        let payload: unknown;
        try {
          payload = await response.json();
        } catch {
          throw new ScheduledEmailServiceError(
            'INVALID_RESPONSE',
            'Server returned an unreadable scheduled email response.'
          );
        }

        const result = parseScheduledEmailPage(payload, page);
        allItems.push(...result.items);
        totalPages = result.totalPages;
      }

      return allItems;
    },
  };
}

export const scheduledEmailService: ScheduledEmailService =
  createScheduledEmailService();
