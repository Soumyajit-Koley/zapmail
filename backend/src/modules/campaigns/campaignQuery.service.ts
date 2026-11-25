import { CampaignStatus, EmailStatus, Prisma } from '@prisma/client';
import { prisma } from '../../database';
import { ApiError } from '../../utils/ApiError';

export interface CampaignStatusBreakdown {
  scheduled: number;
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  delivery_unknown: number;
  cancelled: number;
}

export interface ListCampaignsQuery {
  q?: string;
  senderId?: string;
  statuses?: CampaignStatus[];
  dateFrom?: Date;
  dateTo?: Date;
  page: number;
  limit: number;
  sortBy: 'createdAt' | 'startAt' | 'subject' | 'status';
  sortOrder: 'asc' | 'desc';
}

export interface CampaignDetailEmailsQuery {
  page: number;
  limit: number;
  status?: EmailStatus[];
}

function createEmptyBreakdown(): CampaignStatusBreakdown {
  return {
    scheduled: 0,
    queued: 0,
    sending: 0,
    sent: 0,
    failed: 0,
    delivery_unknown: 0,
    cancelled: 0,
  };
}

async function loadCampaignBreakdowns(
  tenantId: string,
  campaignIds: string[],
): Promise<Map<string, CampaignStatusBreakdown>> {
  const result = new Map<string, CampaignStatusBreakdown>();
  for (const id of campaignIds) {
    result.set(id, createEmptyBreakdown());
  }
  if (campaignIds.length === 0) return result;

  const grouped = await prisma.emailMessage.groupBy({
    by: ['campaignId', 'status'],
    where: {
      tenantId,
      campaignId: { in: campaignIds },
    },
    _count: { _all: true },
  });

  for (const row of grouped) {
    const breakdown = result.get(row.campaignId);
    if (!breakdown) continue;
    const key = row.status.toLowerCase() as keyof CampaignStatusBreakdown;
    if (key in breakdown) {
      breakdown[key] = row._count._all;
    }
  }

  return result;
}

export async function listTenantCampaigns(
  tenantId: string,
  query: ListCampaignsQuery,
) {
  const andConditions: Prisma.EmailCampaignWhereInput[] = [{ tenantId }];

  if (query.senderId) {
    andConditions.push({ senderId: query.senderId });
  }
  if (query.statuses && query.statuses.length > 0) {
    andConditions.push({ status: { in: query.statuses } });
  }
  if (query.q) {
    andConditions.push({
      OR: [
        { subject: { contains: query.q, mode: 'insensitive' } },
        { bodyText: { contains: query.q, mode: 'insensitive' } },
        { sender: { email: { contains: query.q.toLowerCase(), mode: 'insensitive' } } },
      ],
    });
  }
  if (query.dateFrom || query.dateTo) {
    andConditions.push({
      startAt: {
        ...(query.dateFrom ? { gte: query.dateFrom } : {}),
        ...(query.dateTo ? { lte: query.dateTo } : {}),
      },
    });
  }

  const where: Prisma.EmailCampaignWhereInput = { AND: andConditions };
  const orderBy: Prisma.EmailCampaignOrderByWithRelationInput = {
    [query.sortBy]: query.sortOrder,
  };

  const [total, rows] = await Promise.all([
    prisma.emailCampaign.count({ where }),
    prisma.emailCampaign.findMany({
      where,
      select: {
        id: true,
        subject: true,
        bodyText: true,
        startAt: true,
        delayBetweenEmailsMs: true,
        hourlyLimit: true,
        totalRecipients: true,
        status: true,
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
        _count: {
          select: {
            attachments: true,
          },
        },
      },
      orderBy,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);

  const breakdowns = await loadCampaignBreakdowns(
    tenantId,
    rows.map((r) => r.id),
  );

  const items = rows.map((row) => ({
    id: row.id,
    subject: row.subject,
    bodyPreview: row.bodyText.replace(/\s+/g, ' ').trim().slice(0, 160),
    sender: {
      id: row.sender.id,
      name: row.sender.displayName,
      displayName: row.sender.displayName,
      email: row.sender.email,
      status: row.sender.status.toLowerCase(),
    },
    startAt: row.startAt.toISOString(),
    delayBetweenEmailsMs: row.delayBetweenEmailsMs,
    hourlyLimit: row.hourlyLimit,
    totalRecipients: row.totalRecipients,
    status: row.status.toLowerCase(),
    attachmentCount: row._count.attachments,
    counts: breakdowns.get(row.id) ?? createEmptyBreakdown(),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));

  return {
    items,
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function getTenantCampaignDetailById(
  tenantId: string,
  campaignId: string,
  emailsQuery: CampaignDetailEmailsQuery,
) {
  const campaign = await prisma.emailCampaign.findUnique({
    where: {
      tenantId_id: { tenantId, id: campaignId },
    },
    select: {
      id: true,
      subject: true,
      bodyHtml: true,
      bodyText: true,
      startAt: true,
      delayBetweenEmailsMs: true,
      hourlyLimit: true,
      totalRecipients: true,
      status: true,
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
        select: {
          id: true,
          originalFilename: true,
          mimeType: true,
          extension: true,
          sizeBytes: true,
          cloudinarySecureUrl: true,
          cloudinaryResourceType: true,
          thumbnailUrl: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'asc' },
      },
    },
  });

  if (!campaign) {
    throw ApiError.notFound('Campaign not found');
  }

  const emailWhere: Prisma.EmailMessageWhereInput = {
    tenantId,
    campaignId,
    ...(emailsQuery.status && emailsQuery.status.length > 0
      ? { status: { in: emailsQuery.status } }
      : {}),
  };

  const [breakdowns, totalEmails, emailRows] = await Promise.all([
    loadCampaignBreakdowns(tenantId, [campaign.id]),
    prisma.emailMessage.count({ where: emailWhere }),
    prisma.emailMessage.findMany({
      where: emailWhere,
      select: {
        id: true,
        recipientEmail: true,
        status: true,
        scheduledAt: true,
        sentAt: true,
        messageId: true,
        etherealPreviewUrl: true,
        errorMessage: true,
        attemptCount: true,
        createdAt: true,
      },
      orderBy: [{ scheduledAt: 'asc' }, { createdAt: 'asc' }],
      skip: (emailsQuery.page - 1) * emailsQuery.limit,
      take: emailsQuery.limit,
    }),
  ]);

  return {
    id: campaign.id,
    subject: campaign.subject,
    bodyHtml: campaign.bodyHtml,
    bodyText: campaign.bodyText,
    sender: {
      id: campaign.sender.id,
      name: campaign.sender.displayName,
      displayName: campaign.sender.displayName,
      email: campaign.sender.email,
      status: campaign.sender.status.toLowerCase(),
    },
    startAt: campaign.startAt.toISOString(),
    delayBetweenEmailsMs: campaign.delayBetweenEmailsMs,
    hourlyLimit: campaign.hourlyLimit,
    totalRecipients: campaign.totalRecipients,
    status: campaign.status.toLowerCase(),
    counts: breakdowns.get(campaign.id) ?? createEmptyBreakdown(),
    attachments: campaign.attachments.map((att) => ({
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
    })),
    recipients: {
      items: emailRows.map((row) => ({
        id: row.id,
        recipientEmail: row.recipientEmail,
        status: row.status.toLowerCase(),
        scheduledAt: row.scheduledAt.toISOString(),
        sentAt: row.sentAt ? row.sentAt.toISOString() : null,
        messageId: row.messageId,
        etherealPreviewUrl: row.etherealPreviewUrl,
        errorMessage: row.errorMessage,
        attemptCount: row.attemptCount,
        createdAt: row.createdAt.toISOString(),
      })),
      pagination: {
        page: emailsQuery.page,
        limit: emailsQuery.limit,
        total: totalEmails,
        totalPages: Math.ceil(totalEmails / emailsQuery.limit),
      },
    },
    createdAt: campaign.createdAt.toISOString(),
    updatedAt: campaign.updatedAt.toISOString(),
  };
}
