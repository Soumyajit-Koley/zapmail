import { OutboxEventStatus, Prisma } from '@prisma/client';
import type { PrismaTransactionClient } from '../../database';
import {
  OUTBOX_AGGREGATE_TYPES,
  OUTBOX_EVENT_TYPES,
  OUTBOX_NOTIFY_CHANNEL,
  type EmailSearchIndexOutboxPayload,
} from './outbox.constants';

export async function emitEmailSearchIndexOutboxInTx(
  tx: PrismaTransactionClient,
  params: {
    tenantId: string;
    aggregateId: string;
    aggregateType?: 'EMAIL_CAMPAIGN' | 'EMAIL_MESSAGE';
    emailIds: string[];
  },
): Promise<void> {
  const uniqueEmailIds = Array.from(new Set(params.emailIds));
  if (uniqueEmailIds.length === 0) return;

  const payload: EmailSearchIndexOutboxPayload = {
    tenantId: params.tenantId,
    emailIds: uniqueEmailIds,
  };

  const outboxEvent = await tx.outboxEvent.create({
    data: {
      tenantId: params.tenantId,
      aggregateType: params.aggregateType ?? OUTBOX_AGGREGATE_TYPES.EMAIL_MESSAGE,
      aggregateId: params.aggregateId,
      eventType: OUTBOX_EVENT_TYPES.EMAIL_SEARCH_INDEX_SYNC,
      payload: payload as unknown as Prisma.InputJsonValue,
      status: OutboxEventStatus.PENDING,
      availableAt: new Date(),
    },
    select: { id: true },
  });

  await tx.$executeRaw`SELECT pg_notify(${OUTBOX_NOTIFY_CHANNEL}, ${outboxEvent.id})`;
}
