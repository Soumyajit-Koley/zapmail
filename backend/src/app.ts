import express, { type Express } from 'express';
import { env } from './config/env';
import { requireAuth } from './middleware/authenticate';
import { requireTenantAccess } from './middleware/authorizeTenant';
import { requireCsrfProtection } from './middleware/csrfProtection';
import { errorHandler } from './middleware/errorHandler';
import { notFoundHandler } from './middleware/notFoundHandler';
import { requestLogger } from './middleware/requestLogger';
import { applySecurityMiddleware } from './middleware/security';
import { attachmentsRouter } from './modules/attachments';
import { campaignsRouter } from './modules/campaigns';
import { emailsRouter } from './modules/emails';
import { healthRouter } from './modules/health/health.routes';
import { BULL_BOARD_BASE_PATH, createBullBoardAdminRouter } from './modules/queue';
import { searchRouter } from './modules/search';
import { sendersRouter } from './modules/senders';
import { slackRouter } from './modules/slack';
import { usersRouter } from './modules/users';
import { authRouter, frontendAuthRouter } from './modules/auth';

export function createApp(): Express {
  const app = express();

  applySecurityMiddleware(app);
  app.use(requestLogger);

  // Public infrastructure probes
  app.use('/health', healthRouter);
  app.use('/api/v1/health', healthRouter);

  // Real Google OAuth & session management
  app.use('/api/v1/auth', authRouter);
  app.use('/api/auth', frontendAuthRouter);

  // Secured Bull Board Queue Monitoring Dashboard (Authenticated Admins Only)
  if (env.BULL_BOARD_ENABLED) {
    app.use(BULL_BOARD_BASE_PATH, createBullBoardAdminRouter());
  }

  // All tenant-scoped domain routers enforce session auth + tenant isolation + CSRF
  const tenantGuard = [requireAuth, requireTenantAccess, requireCsrfProtection];
  app.use('/api/v1/users', ...tenantGuard, usersRouter);
  app.use('/api/v1/senders', ...tenantGuard, sendersRouter);
  app.use('/api/v1/campaigns', ...tenantGuard, campaignsRouter);
  app.use('/api/v1/attachments', ...tenantGuard, attachmentsRouter);
  app.use('/api/v1/emails', ...tenantGuard, emailsRouter);
  app.use('/api/v1/search', ...tenantGuard, searchRouter);
  // Slack OAuth 2.0 integration (per-route auth/CSRF guards inside slackRouter)
  app.use('/api/v1/integrations/slack', slackRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
