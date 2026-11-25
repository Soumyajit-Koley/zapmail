import { Router } from 'express';
import { requireAuth } from '../../middleware/authenticate';
import { requireTenantAccess } from '../../middleware/authorizeTenant';
import { requireCsrfProtection } from '../../middleware/csrfProtection';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  getCurrentSession,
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
