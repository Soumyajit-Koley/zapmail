import { TenantRole } from '@prisma/client';
import { Router } from 'express';
import { requireRoles } from '../../middleware/authorizeTenant';
import { validateRequest } from '../../middleware/validateRequest';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  reindexTenantEmailsController,
  searchEmailsController,
} from './search.controller';
import { searchEmailsQuerySchema } from './search.schemas';

export const searchRouter = Router();

searchRouter.get(
  '/emails',
  validateRequest({ query: searchEmailsQuerySchema }),
  asyncHandler(searchEmailsController),
);

searchRouter.post(
  '/reindex',
  requireRoles(TenantRole.OWNER, TenantRole.ADMIN),
  asyncHandler(reindexTenantEmailsController),
);
