import { Prisma } from '@prisma/client';
import { logger } from '../config/logger';
import { prisma, type PrismaTransactionClient } from './prisma';

export interface TransactionOptions {
  isolationLevel?: Prisma.TransactionIsolationLevel;
  maxWaitMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
}

const RETRYABLE_PRISMA_CODES = new Set(['P2034']);
const RETRYABLE_PG_CODES = new Set(['40001', '40P01']);

function isRetryableTransactionError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (RETRYABLE_PRISMA_CODES.has(error.code)) {
      return true;
    }
    const metaCode =
      typeof error.meta === 'object' && error.meta !== null && 'code' in error.meta
        ? String((error.meta as Record<string, unknown>).code)
        : undefined;
    if (metaCode && RETRYABLE_PG_CODES.has(metaCode)) {
      return true;
    }
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withTransaction<T>(
  operation: (tx: PrismaTransactionClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const {
    isolationLevel = Prisma.TransactionIsolationLevel.ReadCommitted,
    maxWaitMs = 5_000,
    timeoutMs = 15_000,
    maxRetries = 3,
  } = options;

  let attempt = 0;

  while (true) {
    attempt += 1;
    try {
      return await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SET LOCAL TIME ZONE 'UTC'`;
          return operation(tx);
        },
        {
          isolationLevel,
          maxWait: maxWaitMs,
          timeout: timeoutMs,
        },
      );
    } catch (error) {
      if (attempt <= maxRetries && isRetryableTransactionError(error)) {
        const backoffMs = Math.min(50 * 2 ** (attempt - 1) + Math.floor(Math.random() * 50), 1000);
        logger.warn(
          { attempt, maxRetries, backoffMs },
          'Retrying PostgreSQL transaction after transient conflict',
        );
        await sleep(backoffMs);
        continue;
      }
      throw error;
    }
  }
}

export async function withTenantTransaction<T>(
  tenantId: string,
  operation: (tx: PrismaTransactionClient) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  return withTransaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
    return operation(tx);
  }, options);
}

export async function withTransactionAdvisoryLock<T>(
  lockNamespace: number,
  lockKey: number,
  operation: (tx: PrismaTransactionClient) => Promise<T>,
): Promise<{ acquired: true; result: T } | { acquired: false }> {
  return withTransaction(
    async (tx) => {
      const [row] = await tx.$queryRaw<Array<{ locked: boolean }>>`
        SELECT pg_try_advisory_xact_lock(${lockNamespace}::int4, ${lockKey}::int4) AS locked
      `;

      if (!row?.locked) {
        return { acquired: false } as const;
      }

      const result = await operation(tx);
      return { acquired: true, result } as const;
    },
    { timeoutMs: 30_000, maxRetries: 1 },
  );
}
