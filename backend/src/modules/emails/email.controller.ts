import type { Request, Response } from 'express';
import { getAuthenticatedTenantId } from '../../middleware/authorizeTenant';
import { sendSuccess } from '../../utils/response';
import { getTenantEmailDetailById, listTenantEmails } from './email.service';
import type { ListEmailsFilterInput } from './email.types';

export async function listScheduledEmailsController(
  req: Request,
  res: Response,
): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const filter = req.query as unknown as ListEmailsFilterInput;

  const result = await listTenantEmails(tenantId, filter);
  res.setHeader('X-Query-Engine', result.engine);

  sendSuccess(req, res, {
    items: result.items,
    pagination: result.pagination,
  });
}

export async function listSentEmailsController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const filter = req.query as unknown as ListEmailsFilterInput;

  const result = await listTenantEmails(tenantId, filter);
  res.setHeader('X-Query-Engine', result.engine);

  sendSuccess(req, res, {
    items: result.items,
    pagination: result.pagination,
  });
}

export async function getEmailDetailController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const email = await getTenantEmailDetailById(tenantId, req.params.id);

  sendSuccess(req, res, email);
}
