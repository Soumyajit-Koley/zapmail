import { Prisma, PrismaClient } from '@prisma/client';
import { env } from '../config/env';
import { logger } from '../config/logger';
import type { DependencyHealth } from '../types/common';

function createPrismaClient() {
  return new PrismaClient({
    log: [
      { emit: 'event', level: 'error' },
      { emit: 'event', level: 'warn' },
      { emit: 'event', level: 'query' },
    ],
  });
}

export type AppPrismaClient = ReturnType<typeof createPrismaClient>;
export type PrismaTransactionClient = Prisma.TransactionClient;

const globalForPrisma = globalThis as unknown as {
  prisma?: AppPrismaClient;
};

export const prisma: AppPrismaClient = globalForPrisma.prisma ?? createPrismaClient();

prisma.$on('error', (event) => {
  logger.error({ target: event.target, message: event.message }, 'Prisma error');
});

prisma.$on('warn', (event) => {
  logger.warn({ target: event.target, message: event.message }, 'Prisma warning');
});

if (env.isDevelopment) {
  prisma.$on('query', (event) => {
    logger.debug({ durationMs: event.duration, query: event.query }, 'Prisma query');
  });
}

if (!env.isProduction) {
  globalForPrisma.prisma = prisma;
}

export async function connectDatabase(): Promise<void> {
  await prisma.$connect();

  const [row] = await prisma.$queryRaw<Array<{ tz: string; now_utc: Date }>>`
    SELECT current_setting('TIMEZONE') AS tz, (NOW() AT TIME ZONE 'UTC') AS now_utc
  `;

  logger.info(
    { dbTimezone: row?.tz ?? 'unknown', nowUtc: row?.now_utc },
    'PostgreSQL connection established via Prisma',
  );
}

export async function disconnectDatabase(): Promise<void> {
  await prisma.$disconnect();
  logger.info('PostgreSQL connection closed');
}

export async function checkDatabaseHealth(): Promise<DependencyHealth> {
  const start = Date.now();
  try {
    await prisma.$queryRaw`SELECT 1`;
    return {
      status: 'up',
      latencyMs: Date.now() - start,
    };
  } catch (error) {
    return {
      status: 'down',
      latencyMs: Date.now() - start,
      message: error instanceof Error ? error.message : 'PostgreSQL health check failed',
    };
  }
}
