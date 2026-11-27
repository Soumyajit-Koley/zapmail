import { env } from './config/env';
import { logger } from './config/logger';
import { connectDatabase, disconnectDatabase } from './database/prisma';
import {
  QUEUE_NAMES,
  bullmqConnectionOptions,
  createBullMQHealthClient,
} from './modules/queue';
import { senderTransportPool } from './modules/senders';
import {
  EMAIL_WORKER_INSTANCE_ID,
  initializeWorkers,
  type WorkerRuntimeHandle,
} from './modules/workers';

const bullmqRedis = createBullMQHealthClient();
let workerHandle: WorkerRuntimeHandle | null = null;
let isShuttingDown = false;

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal, workerId: EMAIL_WORKER_INSTANCE_ID }, 'Worker graceful shutdown initiated');

  const forceExitTimer = setTimeout(() => {
    logger.fatal('Forced worker exit after shutdown timeout');
    process.exit(1);
  }, 35_000);
  forceExitTimer.unref();

  try {
    if (workerHandle) {
      await workerHandle.close();
    }

    senderTransportPool.closeAll();

    if (bullmqRedis.status !== 'end') {
      await bullmqRedis.quit();
    }

    await disconnectDatabase();
    logger.info({ workerId: EMAIL_WORKER_INSTANCE_ID }, 'Worker shutdown complete');
    process.exit(exitCode);
  } catch (error) {
    logger.error({ err: error }, 'Error during worker shutdown');
    process.exit(1);
  }
}

async function bootstrapWorker(): Promise<void> {
  await connectDatabase();

  if (bullmqRedis.status === 'wait') {
    await bullmqRedis.connect();
  }
  await bullmqRedis.ping();

  workerHandle = await initializeWorkers();

  bullmqRedis.on('ready', () => {
    workerHandle?.onRedisReady();
  });

  bullmqRedis.on('close', () => {
    workerHandle?.onRedisDisconnect();
  });

  bullmqRedis.on('reconnecting', (delayMs: number) => {
    logger.warn(
      { workerId: EMAIL_WORKER_INSTANCE_ID, reconnectDelayMs: delayMs },
      'Worker Redis reconnecting',
    );
  });

  logger.info(
    {
      processType: 'worker',
      workerId: EMAIL_WORKER_INSTANCE_ID,
      concurrency: env.WORKER_CONCURRENCY,
      bullmqPrefix: env.BULLMQ_PREFIX,
      redisHost:
        'host' in bullmqConnectionOptions ? bullmqConnectionOptions.host : 'configured',
      queues: Object.values(QUEUE_NAMES),
    },
    'ZapMail worker process ready',
  );
}

process.on('SIGINT', () => void shutdown('SIGINT', 0));
process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection in worker process');
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Uncaught exception in worker process');
  void shutdown('uncaughtException', 1);
});

void bootstrapWorker().catch((error) => {
  logger.fatal({ err: error }, 'Failed to start ZapMail worker process');
  process.exit(1);
});
