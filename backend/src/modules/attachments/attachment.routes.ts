import { Router } from 'express';
import { z } from 'zod';
import {
  getAuthenticatedTenantId,
  requireResourceOwnership,
} from '../../middleware/authorizeTenant';
import { requireAttachmentsUpload } from '../../middleware/uploadAttachments';
import { validateRequest } from '../../middleware/validateRequest';
import { ApiError } from '../../utils/ApiError';
import { asyncHandler } from '../../utils/asyncHandler';
import { sendSuccess } from '../../utils/response';
import {
  deleteUnattachedTenantAttachment,
  importTenantAttachments,
} from './attachment.service';

const attachmentIdParamsSchema = z.object({
  id: z.string().uuid('Invalid attachment ID'),
});

export const attachmentsRouter = Router();

attachmentsRouter.post(
  '/upload',
  requireAttachmentsUpload,
  asyncHandler(async (req, res) => {
    const tenantId = getAuthenticatedTenantId(req);
    const userId = req.auth?.user.id;
    if (!userId) {
      throw ApiError.unauthorized('Authentication required');
    }

    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const attachments = await importTenantAttachments({
      tenantId,
      uploadedByUserId: userId,
      files,
    });

    sendSuccess(req, res, { attachments }, 201);
  }),
);

attachmentsRouter.delete(
  '/:id',
  validateRequest({ params: attachmentIdParamsSchema }),
  requireResourceOwnership('attachment'),
  asyncHandler(async (req, res) => {
    const tenantId = getAuthenticatedTenantId(req);
    const result = await deleteUnattachedTenantAttachment(tenantId, req.params.id);
    sendSuccess(req, res, result);
  }),
);
