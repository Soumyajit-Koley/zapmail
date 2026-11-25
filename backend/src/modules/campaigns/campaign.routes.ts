import { Router } from 'express';
import { requireResourceOwnership } from '../../middleware/authorizeTenant';
import { parseOptionalAttachmentsUpload } from '../../middleware/uploadAttachments';
import { validateRequest } from '../../middleware/validateRequest';
import { asyncHandler } from '../../utils/asyncHandler';
import {
  getCampaignByIdController,
  listCampaignsController,
  scheduleCampaignController,
} from './campaign.controller';
import {
  campaignDetailQuerySchema,
  campaignIdParamsSchema,
  listCampaignsQuerySchema,
  scheduleCampaignBodySchema,
} from './campaign.schemas';

export const campaignsRouter = Router();

campaignsRouter.get(
  '/',
  validateRequest({ query: listCampaignsQuerySchema }),
  asyncHandler(listCampaignsController),
);

campaignsRouter.post(
  '/schedule',
  parseOptionalAttachmentsUpload,
  validateRequest({ body: scheduleCampaignBodySchema }),
  asyncHandler(scheduleCampaignController),
);

campaignsRouter.get(
  '/:id',
  validateRequest({ params: campaignIdParamsSchema, query: campaignDetailQuerySchema }),
  requireResourceOwnership('campaign'),
  asyncHandler(getCampaignByIdController),
);
