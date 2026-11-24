import type {
  ScheduledEmail,
  ScheduledEmailErrorCode,
  ScheduledEmailQueryParams,
  ScheduledEmailService,
} from '@/types/email';

export class ScheduledEmailServiceError extends Error {
  public readonly code: ScheduledEmailErrorCode;

  constructor(code: ScheduledEmailErrorCode, message: string) {
    super(message);
    this.name = 'ScheduledEmailServiceError';
    this.code = code;
  }
}

/**
 * Backend Integration Boundary
 * ----------------------------
 * No backend endpoint is invented here. Once the Express scheduled-emails
 * endpoint specification is finalized, replace this implementation with the
 * real fetch call (using `credentials: 'include'`) and schema validation.
 */
export function createScheduledEmailService(): ScheduledEmailService {
  return {
    async listScheduledEmails(
      _params?: ScheduledEmailQueryParams,
      _signal?: AbortSignal
    ): Promise<ScheduledEmail[]> {
      throw new ScheduledEmailServiceError(
        'BACKEND_NOT_CONFIGURED',
        'Scheduled emails backend endpoint is not connected yet. Connect the backend service to load real scheduled jobs.'
      );
    },
  };
}

export const scheduledEmailService: ScheduledEmailService =
  createScheduledEmailService();
