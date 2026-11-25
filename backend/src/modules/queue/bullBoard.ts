import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { Router, type RequestHandler } from 'express';
import { env } from '../../config/env';
import { requireAuth } from '../../middleware/authenticate';
import { requireTenantAccess } from '../../middleware/authorizeTenant';
import {
  protectAdminQueueMutation,
  requireAdminAccess,
} from '../../middleware/requireAdminAccess';
import { emailDispatchQueue } from './email.queue';
import { searchIndexingQueue } from './search.queue';
import { slackNotificationsQueue } from './slack.queue';

export const BULL_BOARD_BASE_PATH = '/admin/queues';

const SENSITIVE_KEY_PATTERN =
  /(pass|password|secret|token|webhook|auth|cookie|bodyhtml|bodytext|html|credential|apikey|privatekey)/i;

export function sanitizeBullBoardData(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (value === null || value === undefined) return value;

  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeBullBoardData(item, depth + 1));
  }

  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        out[key] = '[REDACTED]';
      } else {
        out[key] = sanitizeBullBoardData(val, depth + 1);
      }
    }
    return out;
  }

  if (typeof value === 'string' && value.length > 500) {
    return `${value.slice(0, 500)}...[TRUNCATED]`;
  }

  return value;
}

function createSanitizedAdapter(
  queue: ConstructorParameters<typeof BullMQAdapter>[0],
): BullMQAdapter {
  const adapter = new BullMQAdapter(queue, {
    readOnlyMode: env.BULL_BOARD_READ_ONLY,
  });

  adapter.setFormatter('data', (data) => sanitizeBullBoardData(data));
  adapter.setFormatter('returnValue', (ret) => sanitizeBullBoardData(ret));

  return adapter;
}

const bullBoardCspMiddleware: RequestHandler = (_req, res, next) => {
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none';",
  );
  next();
};

export function createBullBoardAdminRouter(): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(BULL_BOARD_BASE_PATH);

  createBullBoard({
    queues: [
      createSanitizedAdapter(emailDispatchQueue),
      createSanitizedAdapter(slackNotificationsQueue),
      createSanitizedAdapter(searchIndexingQueue),
    ],
    serverAdapter,
    options: {
      uiConfig: {
        boardTitle: 'ZapMail Queue Monitor',
        miscLinks: [],
      },
    },
  });

  const router = Router();
  router.use(
    requireAuth,
    requireTenantAccess,
    requireAdminAccess,
    protectAdminQueueMutation,
    bullBoardCspMiddleware,
    serverAdapter.getRouter(),
  );

  return router;
}
