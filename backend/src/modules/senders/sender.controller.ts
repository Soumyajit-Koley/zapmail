import type { SenderStatus } from '@prisma/client';
import type { Request, Response } from 'express';
import { getAuthenticatedTenantId } from '../../middleware/authorizeTenant';
import { sendSuccess } from '../../utils/response';
import {
  createTenantDemoSender,
  createTenantSender,
  deleteOrDisconnectTenantSender,
  getTenantSenderById,
  listTenantSenders,
  updateSenderActivationStatus,
  verifyExistingSenderConnection,
} from './sender.service';
import type { CreateDemoSenderInput, CreateSenderInput } from './sender.types';

export async function listSendersController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const status = req.query.status as SenderStatus | undefined;

  const senders = await listTenantSenders(tenantId, status);
  sendSuccess(req, res, senders);
}

export async function createSenderController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const sender = await createTenantSender(tenantId, req.body as CreateSenderInput);

  sendSuccess(req, res, sender, 201);
}

export async function createDemoSenderController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const sender = await createTenantDemoSender(
    tenantId,
    req.body as CreateDemoSenderInput,
  );

  sendSuccess(req, res, sender, 201);
}

export async function getSenderByIdController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const sender = await getTenantSenderById(tenantId, req.params.id);

  sendSuccess(req, res, sender);
}

export async function verifySenderController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const result = await verifyExistingSenderConnection(tenantId, req.params.id);

  sendSuccess(req, res, result);
}

export async function updateSenderStatusController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const { status } = req.body as { status: 'ACTIVE' | 'DISABLED' };
  const sender = await updateSenderActivationStatus(tenantId, req.params.id, status);

  sendSuccess(req, res, sender);
}

export async function deleteSenderController(req: Request, res: Response): Promise<void> {
  const tenantId = getAuthenticatedTenantId(req);
  const result = await deleteOrDisconnectTenantSender(tenantId, req.params.id);

  sendSuccess(req, res, result);
}
