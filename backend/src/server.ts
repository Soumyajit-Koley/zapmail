import http from 'node:http';
import { env } from './config/env';
import { logger } from './config/logger';
import { connectRedis, disconnectRedis } from './config/redis';
import { connectDatabase, disconnectDatabase } from './database/prisma';
import { closeElasticsearchClient } from './config/elasticsearch';
import {
  closeEmailDispatchQueue,
  closeSearchIndexingQueue,
  closeSlackNotificationsQueue,
} from './modules/queue';
import { senderTransportPool } from './modules/senders';
import { createApp } from './app';

let server: http.Server | null = null;
let isShuttingDown = false;

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info({ signal }, 'API server graceful shutdown initiated');

  const forceExitTimer = setTimeout(() => {
    logger.fatal('Forced exit after shutdown timeout');
    process.exit(1);
  }, 15_000);
  forceExitTimer.unref();

  try {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server?.close((err) => (err ? reject(err) : resolve()));
      });
      logger.info('HTTP server closed');
    }

    senderTransportPool.closeAll();
    await Promise.allSettled([
      closeEmailDispatchQueue(),
      closeSlackNotificationsQueue(),
      closeSearchIndexingQueue(),
      closeElasticsearchClient(),
      disconnectRedis(),
      disconnectDatabase(),
    ]);
    logger.info('API server shutdown complete');
    process.exit(exitCode);
  } catch (error) {
    logger.error({ err: error }, 'Error during API shutdown');
    process.exit(1);
  }
}

async function bootstrap(): Promise<void> {
  await connectDatabase();
  await connectRedis();

  const app = createApp();
  server = http.createServer(app);

  server.listen(env.PORT, () => {
    logger.info(
      { port: env.PORT, environment: env.NODE_ENV, processType: 'api' },
      'ZapMail API server listening',
    );
  });
}

process.on('SIGINT', () => void shutdown('SIGINT', 0));
process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection in API process');
  void shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Uncaught exception in API process');
  void shutdown('uncaughtException', 1);
});

void bootstrap().catch((error) => {
  logger.fatal({ err: error }, 'Failed to start ZapMail API server');
  process.exit(1);
});
