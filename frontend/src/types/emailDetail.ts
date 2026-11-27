import type { ScheduledEmail } from './email';

export type EmailDetailStatus = 'scheduled' | 'sent' | 'failed';

export type EmailMailboxSource = 'scheduled' | 'sent';

export interface EmailDetailSender {
  id?: string;
  name: string;
  email: string;
  avatar?: string | null;
}

export interface EmailDetailRecipient {
  id?: string;
  name?: string;
  email: string;
  type?: 'to' | 'cc' | 'bcc';
}

export interface EmailDetailAttachment {
  id: string;
  name: string;
  size: number;
  type: string;
  url?: string | null;
  thumbnailUrl?: string | null;
  isMissing?: boolean;
}

export interface EmailDetail {
  id: string;
  sender: EmailDetailSender;
  recipients: EmailDetailRecipient[];
  subject: string;
  bodyHtml: string;
  status: EmailDetailStatus;
  sentAt: string | null;
  scheduledAt: string | null;
  attachments: EmailDetailAttachment[];
  isStarred: boolean;
}

export interface ArchivedEmailItem extends EmailDetail {
  archivedAt: string;
  sourceMailbox: EmailMailboxSource;
}

export interface EmailDetailLocationState {
  email?: EmailDetail;
  returnTo?: string;
  sourceMailbox?: EmailMailboxSource;
  isArchived?: boolean;
  isLoading?: boolean;
  error?: string | null;
}

export interface EmailDetailService {
  getEmailById(id: string, signal?: AbortSignal): Promise<EmailDetail | null>;
  toggleStar(id: string, isStarred: boolean): Promise<void>;
  archiveEmail(id: string): Promise<void>;
  deleteEmail(id: string): Promise<void>;
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeDetailStatus(
  status: ScheduledEmail['status']
): EmailDetailStatus {
  if (status === 'sent') return 'sent';
  if (
    status === 'failed' ||
    status === 'delivery_unknown' ||
    status === 'cancelled'
  ) {
    return 'failed';
  }
  return 'scheduled';
}

/**
 * Maps a selected ScheduledEmail list item into an EmailDetail payload
 * using actual mailbox fields when available; current-user details are only
 * used as a fallback for development fixtures that have no sender record.
 */
export function mapScheduledEmailToDetail(
  item: ScheduledEmail,
  currentUser?: {
    id?: string;
    name?: string;
    email?: string;
    avatar?: string | null;
  } | null
): EmailDetail {
  const normalizedStatus = normalizeDetailStatus(item.status);
  const previewText = item.bodyPreview?.trim() ?? '';

  return {
    id: item.id,
    sender: {
      id: item.sender?.id ?? currentUser?.id,
      name:
        item.sender?.name.trim() ||
        item.sender?.email ||
        currentUser?.name?.trim() ||
        currentUser?.email ||
        'Sender',
      email: item.sender?.email || currentUser?.email || '',
      avatar: item.sender ? null : currentUser?.avatar ?? null,
    },
    recipients: [
      {
        email: item.recipientEmail,
        type: 'to',
      },
    ],
    subject: item.subject,
    bodyHtml: previewText ? `<p>${escapeHtmlText(previewText)}</p>` : '',
    status: normalizedStatus,
    sentAt: item.sentAt ?? null,
    scheduledAt: item.scheduledAt || null,
    attachments: [],
    isStarred: Boolean(item.isStarred),
  };
}
