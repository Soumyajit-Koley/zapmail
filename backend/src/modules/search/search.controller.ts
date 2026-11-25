import type { Request, Response } from 'express';
import { getAuthenticatedTenantId } from '../../middleware/authorizeTenant';
import { sendSuccess } from '../../utils/response';
import { reindexEmailsFromPostgres } from './emailIndex.service';
import { searchTenantEmails } from './emailSearch.service';
import type { ValidatedSearchEmailsQuery } from './search.schemas';

export async function searchEmailsController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const query = req.query as unknown as ValidatedSearchEmailsQuery;

  const result = await searchTenantEmails(tenantId, query);
  res.setHeader('X-Search-Engine', result.engine);

  sendSuccess(req, res, {
    items: result.items,
    pagination: result.pagination,
  });
}

export async function reindexTenantEmailsController(
  req: Request,
  res: Response,
): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const summary = await reindexEmailsFromPostgres({ tenantId });

  sendSuccess(req, res, summary);
}
