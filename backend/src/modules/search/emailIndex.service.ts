import type { Client } from '@elastic/elasticsearch';
import { env } from '../../config/env';
import { getElasticsearchClient } from '../../config/elasticsearch';
import { logger } from '../../config/logger';
import { prisma } from '../../database';
import { EMAIL_INDEX_DEFINITION } from './emailIndex.mapping';
import type { IndexedEmailDocument } from './search.types';

let indexVerified = false;
let ensureIndexPromise: Promise<void> | null = null;

export function resetIndexVerificationCache(): void {
  indexVerified = false;
  ensureIndexPromise = null;
}

export function mapDbEmailToSearchDocument(row: {
  id: string;
  tenantId: string;
  campaignId: string;
  senderId: string;
  recipientEmail: string;
  subject: string;
  bodyText: string;
  status: string;
  scheduledAt: Date;
  sentAt: Date | null;
  createdAt: Date;
  sender: { email: string };
}): IndexedEmailDocument {
  return {
    emailId: row.id,
    tenantId: row.tenantId,
    campaignId: row.campaignId,
    senderId: row.senderId,
    senderEmail: row.sender.email.toLowerCase(),
    recipientEmail: row.recipientEmail.toLowerCase(),
    subject: row.subject,
    bodyText: row.bodyText,
    status: row.status.toLowerCase(),
    scheduledAt: row.scheduledAt.toISOString(),
    sentAt: row.sentAt ? row.sentAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function ensureEmailIndexExists(
  client: Client = getElasticsearchClient(),
  indexName = env.ELASTICSEARCH_INDEX_EMAILS,
): Promise<void> {
  if (indexVerified) return;
  if (ensureIndexPromise) return ensureIndexPromise;

  ensureIndexPromise = (async () => {
    const exists = await client.indices.exists({ index: indexName });
    if (!exists) {
      try {
        await client.indices.create({
          index: indexName,
          ...EMAIL_INDEX_DEFINITION,
        });
        logger.info({ index: indexName }, 'Created Elasticsearch email index with mappings');
      } catch (error: unknown) {
        const errorType = (error as { meta?: { body?: { error?: { type?: string } } } })
          ?.meta?.body?.error?.type;
        if (errorType !== 'resource_already_exists_exception') {
          throw error;
        }
      }
    }
    indexVerified = true;
  })();

  try {
    await ensureIndexPromise;
  } finally {
    ensureIndexPromise = null;
  }
}

export async function syncEmailsToElasticsearch(
  params: {
    tenantId: string;
    emailIds: string[];
  },
  client: Client = getElasticsearchClient(),
  indexName = env.ELASTICSEARCH_INDEX_EMAILS,
): Promise<{
  indexedCount: number;
  skippedVersionConflicts: number;
  missingInDbCount: number;
}> {
  const uniqueIds = Array.from(new Set(params.emailIds));
  if (uniqueIds.length === 0) {
    return { indexedCount: 0, skippedVersionConflicts: 0, missingInDbCount: 0 };
  }

  await ensureEmailIndexExists(client, indexName);

  const rows = await prisma.emailMessage.findMany({
    where: {
      tenantId: params.tenantId,
      id: { in: uniqueIds },
    },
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
      esVersion: true,
      sender: {
        select: {
          email: true,
        },
      },
    },
  });

  if (rows.length === 0) {
    return {
      indexedCount: 0,
      skippedVersionConflicts: 0,
      missingInDbCount: uniqueIds.length,
    };
  }

  const operations: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    operations.push({
      index: {
        _index: indexName,
        _id: row.id,
        version: row.esVersion,
        version_type: 'external_gte',
      },
    });
    operations.push(mapDbEmailToSearchDocument(row));
  }

  const bulkResponse = await client.bulk({
    operations,
    refresh: false,
  });

  let indexedCount = 0;
  let skippedVersionConflicts = 0;
  const hardErrors: Array<{ id?: string; status?: number; reason?: string }> = [];

  for (const item of bulkResponse.items) {
    const op = item.index;
    if (!op) continue;

    if (!op.error) {
      indexedCount += 1;
    } else if (op.status === 409) {
      skippedVersionConflicts += 1;
    } else {
      hardErrors.push({
        id: op._id,
        status: op.status,
        reason: typeof op.error === 'object' ? op.error.reason : String(op.error),
      });
    }
  }

  if (hardErrors.length > 0) {
    indexVerified = false;
    const summary = hardErrors
      .slice(0, 5)
      .map((e) => `${e.id ?? 'unknown'}(${e.status ?? '?'}:${e.reason ?? 'error'})`)
      .join(', ');
    throw new Error(
      `Elasticsearch bulk indexing failed for ${hardErrors.length} email(s): ${summary}`,
    );
  }

  return {
    indexedCount,
    skippedVersionConflicts,
    missingInDbCount: uniqueIds.length - rows.length,
  };
}

export async function reindexEmailsFromPostgres(
  options: {
    tenantId?: string;
    recreateIndex?: boolean;
    batchSize?: number;
  } = {},
  client: Client = getElasticsearchClient(),
  indexName = env.ELASTICSEARCH_INDEX_EMAILS,
): Promise<{
  totalProcessed: number;
  totalIndexed: number;
  totalSkippedVersionConflicts: number;
  batches: number;
}> {
  const batchSize = options.batchSize ?? env.SEARCH_REINDEX_BATCH_SIZE;

  if (options.recreateIndex) {
    if (options.tenantId) {
      throw new Error('Cannot recreate the shared index during a single-tenant reindex');
    }
    const exists = await client.indices.exists({ index: indexName });
    if (exists) {
      await client.indices.delete({ index: indexName });
      logger.warn({ index: indexName }, 'Deleted Elasticsearch index prior to full reindex');
    }
    resetIndexVerificationCache();
  }

  await ensureEmailIndexExists(client, indexName);

  let cursorId: string | undefined;
  let totalProcessed = 0;
  let totalIndexed = 0;
  let totalSkippedVersionConflicts = 0;
  let batches = 0;

  while (true) {
    const rows = await prisma.emailMessage.findMany({
      where: options.tenantId ? { tenantId: options.tenantId } : undefined,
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
        esVersion: true,
        sender: {
          select: {
            email: true,
          },
        },
      },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursorId ? { cursor: { id: cursorId }, skip: 1 } : {}),
    });

    if (rows.length === 0) break;

    const operations: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      operations.push({
        index: {
          _index: indexName,
          _id: row.id,
          version: row.esVersion,
          version_type: 'external_gte',
        },
      });
      operations.push(mapDbEmailToSearchDocument(row));
    }

    const bulkResponse = await client.bulk({ operations, refresh: false });

    const hardErrors: string[] = [];
    for (const item of bulkResponse.items) {
      const op = item.index;
      if (!op) continue;
      if (!op.error) {
        totalIndexed += 1;
      } else if (op.status === 409) {
        totalSkippedVersionConflicts += 1;
      } else {
        hardErrors.push(`${op._id ?? 'unknown'}:${op.status ?? '?'}`);
      }
    }

    if (hardErrors.length > 0) {
      throw new Error(
        `Reindex batch failed for ${hardErrors.length} docs: ${hardErrors.slice(0, 5).join(', ')}`,
      );
    }

    batches += 1;
    totalProcessed += rows.length;
    cursorId = rows[rows.length - 1].id;

    if (rows.length < batchSize) break;
  }

  await client.indices.refresh({ index: indexName });

  logger.info(
    {
      index: indexName,
      tenantId: options.tenantId ?? 'ALL',
      totalProcessed,
      totalIndexed,
      totalSkippedVersionConflicts,
      batches,
    },
    'Completed Elasticsearch email reindex from PostgreSQL',
  );

  return {
    totalProcessed,
    totalIndexed,
    totalSkippedVersionConflicts,
    batches,
  };
}
