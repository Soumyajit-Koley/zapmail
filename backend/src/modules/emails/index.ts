export { emailsRouter } from './email.routes';
export {
  getTenantEmailDetailById,
  listTenantEmails,
} from './email.service';
export {
  SCHEDULED_EMAIL_STATUSES,
  SENT_EMAIL_STATUSES,
  emailIdParamsSchema,
  listScheduledEmailsQuerySchema,
  listSentEmailsQuerySchema,
} from './email.schemas';
export type {
  EmailAttachmentMetadata,
  EmailDetailResponse,
  EmailListItem,
  EmailListSenderSummary,
  ListEmailsFilterInput,
  PaginatedEmailsResult,
} from './email.types';
