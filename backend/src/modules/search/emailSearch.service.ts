import type { Client } from '@elastic/elasticsearch';
import type {
  QueryDslQueryContainer,
  SortCombinations,
} from '@elastic/elasticsearch/lib/api/types';
import { Prisma } from '@prisma/client';
import { env } from '../../config/env';
import { getElasticsearchClient } from '../../config/elasticsearch';
import { logger } from '../../config/logger';
import { prisma } from '../../database';
import {
  ensureEmailIndexExists,
  mapDbEmailToSearchDocument,
  resetIndexVerificationCache,
} from './emailIndex.service';
import type {
  IndexedEmailDocument,
  SearchEmailsQuery,
  SearchEmailsResult,
} from './search.types';

export function buildElasticsearchEmailQuery(
  tenantId: string,
  query: SearchEmailsQuery,
): {
  query: QueryDslQueryContainer;
  sort: SortCombinations[];
  from: number;
  size: number;
} {
  const filter: QueryDslQueryContainer[] = [{ term: { tenantId } }];
  const must: QueryDslQueryContainer[] = [];

  if (query.q) {
    must.push({
      bool: {
        should: [
          {
            multi_match: {
              query: query.q,
              fields: [
                'subject^4',
                'recipientEmail^3',
                'recipientEmail.parts^2',
                'senderEmail^2',
                'senderEmail.parts',
                'bodyText',
              ],
              type: 'best_fields',
              fuzziness: 'AUTO',
              prefix_length: 1,
            },
          },
          {
            prefix: {
              'recipientEmail.keyword': {
                value: query.q.toLowerCase(),
                boost: 3,
              },
            },
          },
          {
            prefix: {
              'senderEmail.keyword': {
                value: query.q.toLowerCase(),
                boost: 2,
              },
            },
          },
        ],
        minimum_should_match: 1,
      },
    });
  }

  if (query.recipient) {
    must.push({
      bool: {
        should: [
          { term: { 'recipientEmail.keyword': query.recipient.toLowerCase() } },
          {
            match: {
              recipientEmail: {
                query: query.recipient,
                operator: 'and',
              },
            },
          },
          {
            match: {
              'recipientEmail.parts': {
                query: query.recipient,
                operator: 'and',
              },
            },
          },
        ],
        minimum_should_match: 1,
      },
    });
  }

  if (query.subject) {
    must.push({
      match: {
        subject: {
          query: query.subject,
          operator: 'and',
        },
      },
    });
  }

  if (query.body) {
    must.push({
      match: {
        bodyText: {
          query: query.body,
          operator: 'and',
        },
      },
    });
  }

  if (query.senderId) {
    filter.push({ term: { senderId: query.senderId } });
  }

  if (query.senderEmail) {
    filter.push({ term: { 'senderEmail.keyword': query.senderEmail.toLowerCase() } });
  }

  if (query.statuses && query.statuses.length > 0) {
    filter.push({
      terms: {
        status: query.statuses.map((s) => s.toLowerCase()),
      },
    });
  }

  if (query.dateFrom || query.dateTo) {
    const range: { gte?: string; lte?: string } = {};
    if (query.dateFrom) range.gte = query.dateFrom.toISOString();
    if (query.dateTo) range.lte = query.dateTo.toISOString();
    filter.push({ range: { [query.dateField]: range } });
  }

  const independentDateRanges: Array<{
    field: 'scheduledAt' | 'sentAt' | 'createdAt';
    from?: Date;
    to?: Date;
  }> = [
    { field: 'scheduledAt', from: query.scheduledFrom, to: query.scheduledTo },
    { field: 'sentAt', from: query.sentFrom, to: query.sentTo },
    { field: 'createdAt', from: query.createdFrom, to: query.createdTo },
  ];
  for (const dateRange of independentDateRanges) {
    if (!dateRange.from && !dateRange.to) continue;
    filter.push({
      range: {
        [dateRange.field]: {
          ...(dateRange.from ? { gte: dateRange.from.toISOString() } : {}),
          ...(dateRange.to ? { lte: dateRange.to.toISOString() } : {}),
        },
      },
    });
  }

  const sort: SortCombinations[] = [];
  if (query.sortBy === 'relevance' && (query.q || query.subject || query.body || query.recipient)) {
    sort.push({ _score: { order: 'desc' } });
    sort.push({ scheduledAt: { order: 'desc' } });
  } else {
    const sortFieldMap: Record<Exclude<SearchEmailsQuery['sortBy'], 'relevance'>, string> = {
      scheduledAt: 'scheduledAt',
      sentAt: 'sentAt',
      createdAt: 'createdAt',
      subject: 'subject.keyword',
      recipientEmail: 'recipientEmail.keyword',
      status: 'status',
    };
    const field =
      query.sortBy === 'relevance' ? 'scheduledAt' : sortFieldMap[query.sortBy];

    sort.push({
      [field]: {
        order: query.sortOrder,
        ...(field === 'sentAt' ? { missing: '_last' } : {}),
      },
    } as SortCombinations);
    sort.push({ createdAt: { order: 'desc' } });
  }

  const from = (query.page - 1) * query.limit;

  return {
    query: {
      bool: {
        filter,
        ...(must.length > 0 ? { must } : {}),
      },
    },
    sort,
    from,
    size: query.limit,
  };
}

async function searchTenantEmailsInPostgresFallback(
  tenantId: string,
  query: SearchEmailsQuery,
): Promise<SearchEmailsResult> {
  const andConditions: Prisma.EmailMessageWhereInput[] = [{ tenantId }];

  if (query.q) {
    andConditions.push({
      OR: [
        { recipientEmailNormalized: { contains: query.q.toLowerCase(), mode: 'insensitive' } },
        { subject: { contains: query.q, mode: 'insensitive' } },
        { bodyText: { contains: query.q, mode: 'insensitive' } },
        { sender: { email: { contains: query.q.toLowerCase(), mode: 'insensitive' } } },
      ],
    });
  }

  if (query.recipient) {
    andConditions.push({
      recipientEmailNormalized: { contains: query.recipient.toLowerCase(), mode: 'insensitive' },
    });
  }

  if (query.subject) {
    andConditions.push({ subject: { contains: query.subject, mode: 'insensitive' } });
  }

  if (query.body) {
    andConditions.push({ bodyText: { contains: query.body, mode: 'insensitive' } });
  }

  if (query.senderId) {
    andConditions.push({ senderId: query.senderId });
  }

  if (query.senderEmail) {
    andConditions.push({ sender: { email: query.senderEmail.toLowerCase() } });
  }

  if (query.statuses && query.statuses.length > 0) {
    andConditions.push({ status: { in: query.statuses } });
  }

  if (query.dateFrom || query.dateTo) {
    const dateFilter: Prisma.DateTimeFilter = {
      ...(query.dateFrom ? { gte: query.dateFrom } : {}),
      ...(query.dateTo ? { lte: query.dateTo } : {}),
    };
    if (query.dateField === 'sentAt') {
      andConditions.push({ sentAt: dateFilter });
    } else if (query.dateField === 'createdAt') {
      andConditions.push({ createdAt: dateFilter });
    } else {
      andConditions.push({ scheduledAt: dateFilter });
    }
  }

  if (query.scheduledFrom || query.scheduledTo) {
    andConditions.push({
      scheduledAt: {
        ...(query.scheduledFrom ? { gte: query.scheduledFrom } : {}),
        ...(query.scheduledTo ? { lte: query.scheduledTo } : {}),
      },
    });
  }
  if (query.sentFrom || query.sentTo) {
    andConditions.push({
      sentAt: {
        ...(query.sentFrom ? { gte: query.sentFrom } : {}),
        ...(query.sentTo ? { lte: query.sentTo } : {}),
      },
    });
  }
  if (query.createdFrom || query.createdTo) {
    andConditions.push({
      createdAt: {
        ...(query.createdFrom ? { gte: query.createdFrom } : {}),
        ...(query.createdTo ? { lte: query.createdTo } : {}),
      },
    });
  }

  const where: Prisma.EmailMessageWhereInput = { AND: andConditions };
  const orderDirection = query.sortOrder;

  let orderBy: Prisma.EmailMessageOrderByWithRelationInput[];
  switch (query.sortBy) {
    case 'sentAt':
      orderBy = [{ sentAt: { sort: orderDirection, nulls: 'last' } }, { createdAt: 'desc' }];
      break;
    case 'createdAt':
      orderBy = [{ createdAt: orderDirection }];
      break;
    case 'subject':
      orderBy = [{ subject: orderDirection }, { createdAt: 'desc' }];
      break;
    case 'recipientEmail':
      orderBy = [{ recipientEmailNormalized: orderDirection }, { createdAt: 'desc' }];
      break;
    case 'status':
      orderBy = [{ status: orderDirection }, { createdAt: 'desc' }];
      break;
    default:
      orderBy = [{ scheduledAt: orderDirection }, { createdAt: 'desc' }];
      break;
  }

  const [total, rows] = await Promise.all([
    prisma.emailMessage.count({ where }),
    prisma.emailMessage.findMany({
      where,
      select: {
        id: true,
        tenantId: true,
        campaignId: true,
        senderId: true,
        recipientEmail: true,
        subject: true,
        bodyText: true,
        status: true,
        scheduledAt: true,
        sentAt: true,
        createdAt: true,
        sender: { select: { email: true } },
      },
      orderBy,
      skip: (query.page - 1) * query.limit,
      take: query.limit,
    }),
  ]);

  return {
    engine: 'postgres-fallback',
    items: rows.map(mapDbEmailToSearchDocument),
    pagination: {
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

export async function searchTenantEmails(
  tenantId: string,
  query: SearchEmailsQuery,
  client: Client = getElasticsearchClient(),
  indexName = env.ELASTICSEARCH_INDEX_EMAILS,
): Promise<SearchEmailsResult> {
  try {
    await ensureEmailIndexExists(client, indexName);
    const esParams = buildElasticsearchEmailQuery(tenantId, query);

    const response = await client.search<IndexedEmailDocument>({
      index: indexName,
      query: esParams.query,
      sort: esParams.sort,
      from: esParams.from,
      size: esParams.size,
      track_total_hits: true,
    });

    const total =
      typeof response.hits.total === 'number'
        ? response.hits.total
        : (response.hits.total?.value ?? 0);

    const items = response.hits.hits
      .map((hit) => hit._source)
      .filter((doc): doc is IndexedEmailDocument => Boolean(doc && doc.tenantId === tenantId));

    return {
      engine: 'elasticsearch',
      items,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit),
      },
    };
  } catch (error) {
    resetIndexVerificationCache();
    logger.warn(
      { err: error, tenantId, index: indexName },
      'Elasticsearch search unavailable; falling back to tenant-scoped PostgreSQL query',
    );
    return searchTenantEmailsInPostgresFallback(tenantId, query);
  }
}
