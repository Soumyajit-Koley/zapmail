import { TenantRole } from '@prisma/client';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { prisma } from '../database';
import { ApiError } from '../utils/ApiError';

export type TenantOwnedResource =
  | 'sender'
  | 'campaign'
  | 'email'
  | 'attachment'
  | 'slackConnection';

export interface ResourceOwnershipOptions {
  paramName?: string;
  requireCreatorForMembers?: boolean;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function hasUntrustedTenantField(obj: unknown): boolean {
  return (
    typeof obj === 'object' &&
    obj !== null &&
    ('tenantId' in obj || 'tenant_id' in obj)
  );
}

export function requireTenantAccess(
  req: Request,
  _res: Response,
  next: NextFunction,
): void {
  if (!req.auth || !req.auth.tenant?.id) {
    next(ApiError.unauthorized('Authenticated tenant context required'));
    return;
  }

  if (
    hasUntrustedTenantField(req.body) ||
    hasUntrustedTenantField(req.query) ||
    hasUntrustedTenantField(req.params) ||
    req.get('x-tenant-id') !== undefined
  ) {
    next(
      ApiError.forbidden(
        'Client-supplied tenantId is not permitted; tenant context is derived from your session',
      ),
    );
    return;
  }

  next();
}

export function requireRoles(...allowedRoles: TenantRole[]): RequestHandler {
  const allowedSet = new Set<TenantRole>(allowedRoles);

  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.auth?.tenant) {
      next(ApiError.unauthorized('Authenticated tenant context required'));
      return;
    }

    if (!allowedSet.has(req.auth.tenant.role)) {
      next(ApiError.forbidden('Insufficient role permissions for this tenant operation'));
      return;
    }

    next();
  };
}

export function requireResourceOwnership(
  resource: TenantOwnedResource,
  options: ResourceOwnershipOptions = {},
): RequestHandler {
  const { paramName = 'id', requireCreatorForMembers = false } = options;

  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.auth?.tenant) {
        next(ApiError.unauthorized('Authenticated tenant context required'));
        return;
      }

      const resourceId = req.params[paramName];
      if (!resourceId || !UUID_REGEX.test(resourceId)) {
        next(ApiError.badRequest(`Invalid resource identifier: ${paramName}`));
        return;
      }

      const tenantId = req.auth.tenant.id;
      const userId = req.auth.user.id;
      const role = req.auth.tenant.role;
      const isPrivilegedRole = role === TenantRole.OWNER || role === TenantRole.ADMIN;

      let existsInTenant = false;
      let ownerUserId: string | null | undefined;

      switch (resource) {
        case 'sender': {
          const record = await prisma.senderAccount.findUnique({
            where: { tenantId_id: { tenantId, id: resourceId } },
            select: { id: true },
          });
          existsInTenant = Boolean(record);
          break;
        }
        case 'campaign': {
          const record = await prisma.emailCampaign.findUnique({
            where: { tenantId_id: { tenantId, id: resourceId } },
            select: { id: true, createdByUserId: true },
          });
          existsInTenant = Boolean(record);
          ownerUserId = record?.createdByUserId;
          break;
        }
        case 'email': {
          const record = await prisma.emailMessage.findUnique({
            where: { tenantId_id: { tenantId, id: resourceId } },
            select: {
              id: true,
              campaign: { select: { createdByUserId: true } },
            },
          });
          existsInTenant = Boolean(record);
          ownerUserId = record?.campaign.createdByUserId;
          break;
        }
        case 'attachment': {
          const record = await prisma.emailAttachment.findFirst({
            where: { id: resourceId, tenantId },
            select: { id: true, uploadedByUserId: true },
          });
          existsInTenant = Boolean(record);
          ownerUserId = record?.uploadedByUserId;
          break;
        }
        case 'slackConnection': {
          const record = await prisma.slackConnection.findFirst({
            where: { id: resourceId, tenantId },
            select: { id: true, connectedByUserId: true },
          });
          existsInTenant = Boolean(record);
          ownerUserId = record?.connectedByUserId;
          break;
        }
      }

      if (!existsInTenant) {
        next(ApiError.notFound(`${resource} not found`));
        return;
      }

      if (
        requireCreatorForMembers &&
        !isPrivilegedRole &&
        ownerUserId &&
        ownerUserId !== userId
      ) {
        next(ApiError.forbidden('You do not have permission to modify this resource'));
        return;
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}

export const protectTenantRoute: RequestHandler[] = [requireTenantAccess];

export function getAuthenticatedTenantId(req: Request): string {
  if (!req.auth?.tenant?.id) {
    throw ApiError.unauthorized('Authenticated tenant context required');
  }
  return req.auth.tenant.id;
}
