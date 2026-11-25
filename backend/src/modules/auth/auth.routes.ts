import { Router } from 'express';
import { requireAuth } from '../../middleware/authenticate';
import { requireTenantAccess } from '../../middleware/authorizeTenant';
import { requireCsrfProtection } from '../../middleware/csrfProtection';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  frontendLogoutSession,
  getCurrentSession,
  getFrontendSession,
  getGoogleAuthUrl,
  handleGoogleCallback,
  initiateGoogleAuth,
  logoutSession,
} from './auth.controller';

export const authRouter = Router();

authRouter.get('/google', asyncHandler(initiateGoogleAuth));
authRouter.get('/google/callback', asyncHandler(handleGoogleCallback));
authRouter.get('/me', requireAuth, requireTenantAccess, asyncHandler(getCurrentSession));
authRouter.post(
  '/logout',
  requireAuth,
  requireTenantAccess,
  requireCsrfProtection,
  asyncHandler(logoutSession),
);

export const frontendAuthRouter = Router();

frontendAuthRouter.get('/google/url', asyncHandler(getGoogleAuthUrl));
frontendAuthRouter.get('/google/callback', asyncHandler(handleGoogleCallback));
frontendAuthRouter.get('/me', requireAuth, requireTenantAccess, asyncHandler(getFrontendSession));
frontendAuthRouter.post(
  '/logout',
  requireAuth,
  requireTenantAccess,
  requireCsrfProtection,
  asyncHandler(frontendLogoutSession),
);
