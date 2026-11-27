import { TenantRole } from '@prisma/client';
import { Router } from 'express';
import { requireAuth } from '../../middleware/authenticate';
import { requireRoles, requireTenantAccess } from '../../middleware/authorizeTenant';
import { requireCsrfProtection } from '../../middleware/csrfProtection';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  connectSlackController,
  disconnectSlackController,
  getSlackStatusController,
  slackCallbackController,
} from './slack.controller';

export const slackRouter = Router();

slackRouter.get(
  '/connect',
  requireAuth,
  requireTenantAccess,
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  asyncHandler(connectSlackController),
);

slackRouter.get('/callback', asyncHandler(slackCallbackController));

slackRouter.get(
  '/status',
  requireAuth,
  requireTenantAccess,
  asyncHandler(getSlackStatusController),
);

slackRouter.delete(
  '/disconnect',
  requireAuth,
  requireTenantAccess,
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  requireCsrfProtection,
  asyncHandler(disconnectSlackController),
);
