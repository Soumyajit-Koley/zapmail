import { Prisma } from '@prisma/client';
import { prisma } from '../../database';
import { ApiError } from '../../utils/ApiError';
import { searchTenantEmails } from '../search';
import type {
  EmailAttachmentMetadata,
  EmailDetailResponse,
  EmailListItem,
  ListEmailsFilterInput,
  PaginatedEmailsResult,
} from './email.types';

function buildBodyPreview(bodyText: string, maxLength = 160): string {
  const collapsed = bodyText.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 3).trimEnd()}...`;
}

function mapAttachment(att: {
  id: string;
  originalFilename: string;
  mimeType: string;
  extension: string;
  sizeBytes: number;
  cloudinarySecureUrl: string;
  cloudinaryResourceType: string;
  thumbnailUrl: string | null;
  createdAt: Date;
}): EmailAttachmentMetadata {
  return {
    id: att.id,
    name: att.originalFilename,
    originalFilename: att.originalFilename,
    size: att.sizeBytes,
    sizeBytes: att.sizeBytes,
    type: att.mimeType,
    mimeType: att.mimeType,
    extension: att.extension,
    resourceType: att.cloudinaryResourceType.toLowerCase(),
    url: att.cloudinarySecureUrl,
    thumbnailUrl: att.thumbnailUrl,
    createdAt: att.createdAt.toISOString(),
  };
}

const ATTACHMENT_PUBLIC_SELECT = {
  id: true,
  originalFilename: true,
  mimeType: true,
  extension: true,
  sizeBytes: true,
  cloudinarySecureUrl: true,
  cloudinaryResourceType: true,
  thumbnailUrl: true,
  createdAt: true,
} satisfies Prisma.EmailAttachmentSelect;

const EMAIL_LIST_SELECT = {
  id: true,
  campaignId: true,
  recipientEmail: true,
  subject: true,
  bodyText: true,
  status: true,
  scheduledAt: true,
  sentAt: true,
  messageId: true,
  etherealPreviewUrl: true,
  errorMessage: true,
  attemptCount: true,
  createdAt: true,
  updatedAt: true,
  sender: {
    select: {
      id: true,
      displayName: true,
      email: true,
      status: true,
    },
  },
  attachments: {
    select: ATTACHMENT_PUBLIC_SELECT,
    orderBy: { createdAt: 'asc' as const },
  },
  campaign: {
    select: {
      attachments: {
        select: ATTACHMENT_PUBLIC_SELECT,
        orderBy: { createdAt: 'asc' as const },
      },
    },
  },
} satisfies Prisma.EmailMessageSelect;

type SelectedEmailListRow = Prisma.EmailMessageGetPayload<{
  select: typeof EMAIL_LIST_SELECT;
}>;

function mapRowToListItem(row: SelectedEmailListRow): EmailListItem {
  const mergedMap = new Map<string, EmailAttachmentMetadata>();
  for (const att of row.campaign.attachments) {
    mergedMap.set(att.id, mapAttachment(att));
  }
  for (const att of row.attachments) {
    mergedMap.set(att.id, mapAttachment(att));
  }
  const attachments = Array.from(mergedMap.values());

  return {
    id: row.id,
    campaignId: row.campaignId,
    sender: {
      id: row.sender.id,
      name: row.sender.displayName,
      displayName: row.sender.displayName,
      email: row.sender.email,
      status: row.sender.status.toLowerCase(),
    },
    recipientEmail: row.recipientEmail,
    subject: row.subject,
    bodyPreview: buildBodyPreview(row.bodyText),
    status: row.status.toLowerCase(),
    scheduledAt: row.scheduledAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    messageId: row.messageId,
    etherealPreviewUrl: row.etherealPreviewUrl,
    errorMessage: row.errorMessage,
    attemptCount: row.attemptCount,
    attachmentCount: attachments.length,
    attachments,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildOrderBy(
  sortBy: ListEmailsFilterInput['sortBy'],
  sortOrder: 'asc' | 'desc',
): Prisma.EmailMessageOrderByWithRelationInput[] {
  switch (sortBy) {
    case 'sentAt':
      return [{ sentAt: { sort: sortOrder, nulls: 'last' } }, { updatedAt: 'desc' }];
    case 'createdAt':
      return [{ createdAt: sortOrder }];
    case 'subject':
      return [{ subject: sortOrder }, { createdAt: 'desc' }];
    case 'recipientEmail':
      return [{ recipientEmailNormalized: sortOrder }, { createdAt: 'desc' }];
    case 'status':
      return [{ status: sortOrder }, { createdAt: 'desc' }];
    default:
      return [{ scheduledAt: sortOrder }, { createdAt: 'asc' }];
  }
}

export async function listTenantEmails(
  tenantId: string,
  filter: ListEmailsFilterInput,
): Promise<PaginatedEmailsResult> {
  if (filter.q && !filter.campaignId) {
    const searchRes = await searchTenantEmails(tenantId, {
      q: filter.q,
      senderId: filter.senderId,
      statuses: filter.statuses,
      dateField: filter.dateField,
      dateFrom: filter.dateFrom,
      dateTo: filter.dateTo,
      page: filter.page,
      limit: filter.limit,
      sortBy: filter.sortBy,
      sortOrder: filter.sortOrder,
    });

    if (searchRes.items.length === 0) {
      return {
        engine: searchRes.engine,
        items: [],
        pagination: searchRes.pagination,
      };
    }

    const orderedIds = searchRes.items.map((doc) => doc.emailId);
    const dbRows = await prisma.emailMessage.findMany({
      where: {
        tenantId,
        id: { in: orderedIds },
      },
      select: EMAIL_LIST_SELECT,
    });

    const rowById = new Map(dbRows.map((row) => [row.id, row]));
    const items = orderedIds
      .map((id) => rowById.get(id))
      .filter((row): row is SelectedEmailListRow => Boolean(row))
      .map(mapRowToListItem);

    return {
      engine: searchRes.engine,
      items,
      pagination: searchRes.pagination,
    };
  }

  const andConditions: Prisma.EmailMessageWhereInput[] = [
    { tenantId },
    { status: { in: filter.statuses } },
  ];

  if (filter.senderId) {
    andConditions.push({ senderId: filter.senderId });
  }
  if (filter.campaignId) {
    andConditions.push({ campaignId: filter.campaignId });
  }
  if (filter.q) {
    andConditions.push({
      OR: [
        { recipientEmailNormalized: { contains: filter.q.toLowerCase(), mode: 'insensitive' } },
        { subject: { contains: filter.q, mode: 'insensitive' } },
        { bodyText: { contains: filter.q, mode: 'insensitive' } },
      ],
    });
  }
  if (filter.dateFrom || filter.dateTo) {
    const dateRange: Prisma.DateTimeFilter = {
      ...(filter.dateFrom ? { gte: filter.dateFrom } : {}),
      ...(filter.dateTo ? { lte: filter.dateTo } : {}),
    };
    if (filter.dateField === 'sentAt') {
      andConditions.push({ sentAt: dateRange });
    } else if (filter.dateField === 'createdAt') {
      andConditions.push({ createdAt: dateRange });
    } else {
      andConditions.push({ scheduledAt: dateRange });
    }
  }

  const where: Prisma.EmailMessageWhereInput = { AND: andConditions };

  const [total, rows] = await Promise.all([
    prisma.emailMessage.count({ where }),
    prisma.emailMessage.findMany({
      where,
      select: EMAIL_LIST_SELECT,
      orderBy: buildOrderBy(filter.sortBy, filter.sortOrder),
      skip: (filter.page - 1) * filter.limit,
      take: filter.limit,
    }),
  ]);

  return {
    engine: 'postgres',
    items: rows.map(mapRowToListItem),
    pagination: {
      page: filter.page,
      limit: filter.limit,
      total,
      totalPages: Math.ceil(total / filter.limit),
    },
  };
}

export async function getTenantEmailDetailById(
  tenantId: string,
  emailId: string,
): Promise<EmailDetailResponse> {
  const row = await prisma.emailMessage.findUnique({
    where: {
      tenantId_id: { tenantId, id: emailId },
    },
    select: {
      id: true,
      campaignId: true,
      recipientEmail: true,
      subject: true,
      bodyHtml: true,
      bodyText: true,
      status: true,
      scheduledAt: true,
      sentAt: true,
      bullJobId: true,
      messageId: true,
      etherealPreviewUrl: true,
      errorMessage: true,
      attemptCount: true,
      maxAttempts: true,
      createdAt: true,
      updatedAt: true,
      sender: {
        select: {
          id: true,
          displayName: true,
          email: true,
          status: true,
        },
      },
      campaign: {
        select: {
          id: true,
          subject: true,
          startAt: true,
          delayBetweenEmailsMs: true,
          hourlyLimit: true,
          totalRecipients: true,
          status: true,
          attachments: {
            select: ATTACHMENT_PUBLIC_SELECT,
            orderBy: { createdAt: 'asc' },
          },
        },
      },
      attachments: {
        select: ATTACHMENT_PUBLIC_SELECT,
        orderBy: { createdAt: 'asc' },
      },
      attempts: {
        select: {
          id: true,
          attemptNumber: true,
          status: true,
          attemptedAt: true,
          completedAt: true,
          errorMessage: true,
          smtpMessageId: true,
          smtpResponseCode: true,
        },
        orderBy: { attemptNumber: 'asc' },
      },
    },
  });

  if (!row) {
    throw ApiError.notFound('Email not found');
  }

  const mergedAttachments = new Map<string, EmailAttachmentMetadata>();
  for (const att of row.campaign.attachments) {
    mergedAttachments.set(att.id, mapAttachment(att));
  }
  for (const att of row.attachments) {
    mergedAttachments.set(att.id, mapAttachment(att));
  }

  return {
    id: row.id,
    campaignId: row.campaignId,
    sender: {
      id: row.sender.id,
      name: row.sender.displayName,
      displayName: row.sender.displayName,
      email: row.sender.email,
      status: row.sender.status.toLowerCase(),
    },
    recipientEmail: row.recipientEmail,
    recipients: [
      {
        email: row.recipientEmail,
        type: 'to',
      },
    ],
    subject: row.subject,
    bodyHtml: row.bodyHtml,
    bodyText: row.bodyText,
    bodyPreview: buildBodyPreview(row.bodyText),
    status: row.status.toLowerCase(),
    scheduledAt: row.scheduledAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    bullJobId: row.bullJobId,
    messageId: row.messageId,
    etherealPreviewUrl: row.etherealPreviewUrl,
    errorMessage: row.errorMessage,
    attemptCount: row.attemptCount,
    maxAttempts: row.maxAttempts,
    attachments: Array.from(mergedAttachments.values()),
    attempts: row.attempts.map((a) => ({
      id: a.id,
      attemptNumber: a.attemptNumber,
      status: a.status.toLowerCase(),
      attemptedAt: a.attemptedAt.toISOString(),
      completedAt: a.completedAt ? a.completedAt.toISOString() : null,
      errorMessage: a.errorMessage,
      smtpMessageId: a.smtpMessageId,
      smtpResponseCode: a.smtpResponseCode,
    })),
    campaign: {
      id: row.campaign.id,
      subject: row.campaign.subject,
      startAt: row.campaign.startAt.toISOString(),
      delayBetweenEmailsMs: row.campaign.delayBetweenEmailsMs,
      hourlyLimit: row.campaign.hourlyLimit,
      totalRecipients: row.campaign.totalRecipients,
      status: row.campaign.status.toLowerCase(),
    },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
