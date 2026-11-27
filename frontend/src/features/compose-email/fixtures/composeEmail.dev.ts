import type {
  ComposeEmailService,
  CreateDemoSenderInput,
  CreateEmailSenderInput,
  EmailSender,
  ScheduleEmailPayload,
  SendEmailPayload,
  UploadedAttachmentRef,
} from '@/types/compose';
import { ComposeServiceError } from '@/services/composeEmailService';

/**
 * Development-only visual fixtures for `/dev/dashboard-preview/compose`.
 * Never used on authenticated production routes, and never fabricates
 * successful SMTP delivery or backend job scheduling.
 */
export const DEV_EMAIL_SENDERS: readonly EmailSender[] = [
  {
    id: 'dev-sender-1',
    name: 'Oliver Brown',
    email: 'oliver.brown@domain.io',
    status: 'active',
  },
  {
    id: 'dev-sender-2',
    name: 'Oliver Outreach',
    email: 'outreach@domain.io',
    status: 'active',
  },
  {
    id: 'dev-sender-3',
    name: 'Support Desk',
    email: 'support@domain.io',
    status: 'pending',
  },
] as const;

export function createDevPreviewComposeService(): ComposeEmailService {
  return {
    async fetchSenders(): Promise<EmailSender[]> {
      return [...DEV_EMAIL_SENDERS];
    },

    async createSender(_input: CreateEmailSenderInput): Promise<EmailSender> {
      throw new ComposeServiceError(
        'BACKEND_NOT_CONFIGURED',
        'Sender accounts cannot be added in development preview mode.'
      );
    },

    async createDemoSender(_input: CreateDemoSenderInput): Promise<EmailSender> {
      throw new ComposeServiceError(
        'BACKEND_NOT_CONFIGURED',
        'Demo sender accounts cannot be added in development preview mode.'
      );
    },

    async uploadAttachments(
      files: readonly File[]
    ): Promise<UploadedAttachmentRef[]> {
      return files.map((file, index) => ({
        id: `dev-attachment-${index}-${file.name}`,
        name: file.name,
        size: file.size,
        type: file.type,
      }));
    },

    async sendImmediateEmail(_payload: SendEmailPayload): Promise<never> {
      throw new ComposeServiceError(
        'BACKEND_NOT_CONFIGURED',
        'Development preview mode: form validation passed, but no Express backend is connected to dispatch real emails.'
      );
    },

    async scheduleEmail(_payload: ScheduleEmailPayload): Promise<never> {
      throw new ComposeServiceError(
        'BACKEND_NOT_CONFIGURED',
        'Development preview mode: schedule validation passed, but no Express backend is connected to queue real jobs.'
      );
    },
  };
}
