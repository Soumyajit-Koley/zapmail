import { Router } from 'express';
import { requireResourceOwnership } from '../../middleware/authorizeTenant';
import { validateRequest } from '../../middleware/validateRequest';
import { asyncHandler } from '../../utils/asyncHandler';
import { searchEmailsController, searchEmailsQuerySchema } from '../search';
import {
  getEmailDetailController,
  listScheduledEmailsController,
  listSentEmailsController,
} from './email.controller';
import {
  emailIdParamsSchema,
  listScheduledEmailsQuerySchema,
  listSentEmailsQuerySchema,
} from './email.schemas';

export const emailsRouter = Router();

emailsRouter.get(
  '/search',
  validateRequest({ query: searchEmailsQuerySchema }),
  asyncHandler(searchEmailsController),
);

emailsRouter.get(
  '/scheduled',
  validateRequest({ query: listScheduledEmailsQuerySchema }),
  asyncHandler(listScheduledEmailsController),
);

emailsRouter.get(
  '/sent',
  validateRequest({ query: listSentEmailsQuerySchema }),
  asyncHandler(listSentEmailsController),
);

emailsRouter.get(
  '/:id',
  validateRequest({ params: emailIdParamsSchema }),
  requireResourceOwnership('email'),
  asyncHandler(getEmailDetailController),
);
