import { TenantRole } from '@prisma/client';
import { Router } from 'express';
import { env } from '../../config/env';
import { requireResourceOwnership, requireRoles } from '../../middleware/authorizeTenant';
import { validateRequest } from '../../middleware/validateRequest';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  createDemoSenderController,
  createSenderController,
  deleteSenderController,
  getSenderByIdController,
  listSendersController,
  updateSenderStatusController,
  verifySenderController,
} from './sender.controller';
import {
  createDemoSenderBodySchema,
  createSenderBodySchema,
  listSendersQuerySchema,
  senderIdParamsSchema,
  updateSenderStatusBodySchema,
} from './sender.schemas';

export const sendersRouter = Router();

sendersRouter.get(
  '/',
  validateRequest({ query: listSendersQuerySchema }),
  asyncHandler(listSendersController),
);

sendersRouter.post(
  '/',
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  validateRequest({ body: createSenderBodySchema }),
  asyncHandler(createSenderController),
);

if (env.isDevelopment || env.isTest) {
  sendersRouter.post(
    '/demo',
    requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
    validateRequest({ body: createDemoSenderBodySchema }),
    asyncHandler(createDemoSenderController),
  );
}

sendersRouter.get(
  '/:id',
  validateRequest({ params: senderIdParamsSchema }),
  requireResourceOwnership('sender'),
  asyncHandler(getSenderByIdController),
);

sendersRouter.post(
  '/:id/verify',
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  validateRequest({ params: senderIdParamsSchema }),
  requireResourceOwnership('sender'),
  asyncHandler(verifySenderController),
);

sendersRouter.patch(
  '/:id/status',
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  validateRequest({ params: senderIdParamsSchema, body: updateSenderStatusBodySchema }),
  requireResourceOwnership('sender'),
  asyncHandler(updateSenderStatusController),
);

sendersRouter.delete(
  '/:id',
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  validateRequest({ params: senderIdParamsSchema }),
  requireResourceOwnership('sender'),
  asyncHandler(deleteSenderController),
);
