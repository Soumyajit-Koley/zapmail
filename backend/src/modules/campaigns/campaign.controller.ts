import type { Request, Response } from 'express';
import { getAuthenticatedTenantId } from '../../middleware/authorizeTenant';
import { ApiError } from '../../utils/ApiError';
import { sendSuccess } from '../../utils/response';
import {
  idempotencyKeySchema,
  type ValidatedScheduleCampaignBody,
} from './campaign.schemas';
import { scheduleEmailCampaign } from './campaign.service';
import {
  getTenantCampaignDetailById,
  listTenantCampaigns,
  type CampaignDetailEmailsQuery,
  type ListCampaignsQuery,
} from './campaignQuery.service';

export async function listCampaignsController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const query = req.query as unknown as ListCampaignsQuery;
  const result = await listTenantCampaigns(tenantId, query);

  sendSuccess(req, res, result);
}

export async function getCampaignByIdController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const emailsQuery = req.query as unknown as CampaignDetailEmailsQuery;
  const detail = await getTenantCampaignDetailById(tenantId, req.params.id, emailsQuery);

  sendSuccess(req, res, detail);
}

export async function scheduleCampaignController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const userId = req.auth?.user.id;
  if (!userId) {
    throw ApiError.unauthorized('Authentication required');
  }

  const rawIdempotencyKey = req.get('idempotency-key');
  const parsedKey = idempotencyKeySchema.safeParse(rawIdempotencyKey);
  if (!parsedKey.success) {
    throw ApiError.badRequest(
      parsedKey.error.issues[0]?.message ?? 'Valid Idempotency-Key header is required',
      { code: 'MISSING_OR_INVALID_IDEMPOTENCY_KEY' },
    );
  }

  const body = req.body as ValidatedScheduleCampaignBody;
  const uploadedFiles = (req.files as Express.Multer.File[] | undefined) ?? [];

  const result = await scheduleEmailCampaign({
    tenantId,
    userId,
    idempotencyKey: parsedKey.data,
    input: {
      senderId: body.senderId,
      recipients: body.recipients,
      subject: body.subject,
      bodyHtml: body.bodyHtml,
      bodyText: body.bodyText,
      startAt: body.startAt,
      delayBetweenEmailsMs: body.delayBetweenEmailsMs,
      hourlyLimit: body.hourlyLimit,
      attachmentIds: body.attachments,
    },
    uploadedFiles,
  });

  if (result.replayed) {
    res.setHeader('X-Idempotent-Replayed', 'true');
  }

  sendSuccess(req, res, result.data, result.statusCode);
}
