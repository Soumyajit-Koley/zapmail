import type {
  ScheduledEmail,
  ScheduledEmailErrorCode,
  ScheduledEmailQueryParams,
  ScheduledEmailService,
  ScheduledEmailStatus,
} from '@/types/email';

const SCHEDULED_EMAILS_ENDPOINT = '/api/v1/emails/scheduled';
const SENT_EMAILS_ENDPOINT = '/api/v1/emails/sent';
const PAGE_SIZE = 100;

function isEmailStatus(status: string): status is ScheduledEmailStatus {
  return (
    status === 'scheduled' ||
    status === 'queued' ||
    status === 'sending' ||
    status === 'sent' ||
    status === 'failed' ||
    status === 'delivery_unknown' ||
    status === 'cancelled'
  );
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
  total: number;
  totalPages: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseScheduledEmail(value: unknown): ScheduledEmail | null {
  if (!isRecord(value)) return null;

  const { id, recipientEmail, subject, bodyPreview, scheduledAt, sentAt, status } =
    value;
  const senderValue = value.sender;
  if (!isRecord(senderValue)) return null;
  const senderName = senderValue.name ?? senderValue.displayName;
  if (
    typeof senderValue.id !== 'string' ||
    typeof senderValue.email !== 'string' ||
    typeof senderName !== 'string'
  ) {
    return null;
  }

  if (
    typeof id !== 'string' ||
    typeof recipientEmail !== 'string' ||
    typeof subject !== 'string' ||
    (bodyPreview !== undefined && typeof bodyPreview !== 'string') ||
    typeof scheduledAt !== 'string' ||
    !Number.isFinite(Date.parse(scheduledAt)) ||
    (sentAt !== undefined &&
      sentAt !== null &&
      (typeof sentAt !== 'string' || !Number.isFinite(Date.parse(sentAt)))) ||
    typeof status !== 'string' ||
    !isEmailStatus(status)
  ) {
    return null;
  }

  return {
    id,
    sender: {
      id: senderValue.id,
      name: senderName,
      email: senderValue.email,
    },
    recipientEmail,
    subject,
    ...(typeof bodyPreview === 'string' ? { bodyPreview } : {}),
    scheduledAt,
    sentAt: typeof sentAt === 'string' ? sentAt : null,
    status,
    isStarred: false,
  };
}

function parseScheduledEmailPage(
  value: unknown,
  expectedPage: number,
  mailbox: 'scheduled' | 'sent'
): ScheduledEmailPage {
  if (!isRecord(value) || value.success !== true || !isRecord(value.data)) {
    throw new ScheduledEmailServiceError(
      'INVALID_RESPONSE',
      `Server returned an invalid ${mailbox} email response.`
    );
  }

  const { items, pagination } = value.data;
  if (
    !Array.isArray(items) ||
    !isRecord(pagination) ||
    pagination.page !== expectedPage ||
    typeof pagination.total !== 'number' ||
    !Number.isInteger(pagination.total) ||
    pagination.total < 0 ||
    typeof pagination.totalPages !== 'number' ||
    !Number.isInteger(pagination.totalPages) ||
    pagination.totalPages < 0
  ) {
    throw new ScheduledEmailServiceError(
      'INVALID_RESPONSE',
      `Server returned invalid ${mailbox} email pagination.`
    );
  }

  const parsedItems: ScheduledEmail[] = [];
  for (const item of items) {
    const parsedItem = parseScheduledEmail(item);
    if (!parsedItem) {
      throw new ScheduledEmailServiceError(
        'INVALID_RESPONSE',
        `Server returned an invalid ${mailbox} email record.`
      );
    }
    parsedItems.push(parsedItem);
  }

  return {
    items: parsedItems,
    total: pagination.total,
    totalPages: pagination.totalPages,
  };
}

async function getErrorMessage(
  response: Response,
  mailbox: 'scheduled' | 'sent'
): Promise<string> {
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
    return `Your session has expired. Sign in again to view ${mailbox} emails.`;
  }
  if (response.status === 403) {
    return `You do not have permission to view these ${mailbox} emails.`;
  }
  return `Failed to load ${mailbox} emails. Please try again.`;
}

function getApiBaseUrl(): string {
  if (import.meta.env.DEV) return '';
  return import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '') ?? '';
}

function createPageUrl(
  baseUrl: string,
  page: number,
  params: ScheduledEmailQueryParams | undefined,
  endpoint: string,
  limit = PAGE_SIZE
): string {
  const query = new URLSearchParams({
    page: String(page),
    limit: String(limit),
  });
  const search = params?.search?.trim();
  if (search) query.set('q', search);
  return `${baseUrl}${endpoint}?${query.toString()}`;
}

async function fetchEmailPage(
  baseUrl: string,
  endpoint: string,
  mailbox: 'scheduled' | 'sent',
  page: number,
  params: ScheduledEmailQueryParams | undefined,
  signal: AbortSignal | undefined,
  limit = PAGE_SIZE
): Promise<ScheduledEmailPage> {
  let response: Response;
  try {
    response = await fetch(createPageUrl(baseUrl, page, params, endpoint, limit), {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ScheduledEmailServiceError(
      'NETWORK_ERROR',
      `Unable to reach the backend while loading ${mailbox} emails.`
    );
  }

  if (!response.ok) {
    throw new ScheduledEmailServiceError(
      'REQUEST_FAILED',
      await getErrorMessage(response, mailbox)
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ScheduledEmailServiceError(
      'INVALID_RESPONSE',
      `Server returned an unreadable ${mailbox} email response.`
    );
  }

  return parseScheduledEmailPage(payload, page, mailbox);
}

export function createScheduledEmailService(
  endpoint = SCHEDULED_EMAILS_ENDPOINT,
  mailbox: 'scheduled' | 'sent' = 'scheduled'
): ScheduledEmailService {
  return {
    async listScheduledEmails(
      params?: ScheduledEmailQueryParams,
      signal?: AbortSignal
    ): Promise<ScheduledEmail[]> {
      const baseUrl = getApiBaseUrl();
      if (!baseUrl && !import.meta.env.DEV) {
        throw new ScheduledEmailServiceError(
          'BACKEND_NOT_CONFIGURED',
          `${mailbox} emails backend service is not configured. Set VITE_API_BASE_URL.`
        );
      }

      const allItems: ScheduledEmail[] = [];
      let totalPages = 1;

      for (let page = 1; page <= totalPages; page += 1) {
        const result = await fetchEmailPage(
          baseUrl,
          endpoint,
          mailbox,
          page,
          params,
          signal
        );
        allItems.push(...result.items);
        totalPages = result.totalPages;
      }

      return allItems;
    },

    async getEmailCount(signal?: AbortSignal): Promise<number> {
      const baseUrl = getApiBaseUrl();
      if (!baseUrl && !import.meta.env.DEV) {
        throw new ScheduledEmailServiceError(
          'BACKEND_NOT_CONFIGURED',
          `${mailbox} emails backend service is not configured. Set VITE_API_BASE_URL.`
        );
      }

      const result = await fetchEmailPage(
        baseUrl,
        endpoint,
        mailbox,
        1,
        undefined,
        signal,
        1
      );
      return result.total;
    },
  };
}

export const scheduledEmailService: ScheduledEmailService =
  createScheduledEmailService();

export const sentEmailService: ScheduledEmailService =
  createScheduledEmailService(SENT_EMAILS_ENDPOINT, 'sent');
