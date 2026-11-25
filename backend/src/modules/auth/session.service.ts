import crypto from 'node:crypto';
import type { CookieOptions, Response } from 'express';
import { env } from '../../config/env';
import { prisma, type PrismaTransactionClient } from '../../database';
import type { AuthenticatedContext } from '../../types/auth';
import { sha256Hex } from '../../utils/crypto';
import type { CreatedSessionResult } from './auth.types';

function sessionTtlMs(): number {
  return env.SESSION_TTL_HOURS * 60 * 60 * 1000;
}

export function buildSessionCookieOptions(maxAgeMs?: number): CookieOptions {
  return {
    httpOnly: true,
    secure: env.isProduction || env.SESSION_COOKIE_SAME_SITE === 'none',
    sameSite: env.SESSION_COOKIE_SAME_SITE,
    path: '/',
    ...(env.SESSION_COOKIE_DOMAIN ? { domain: env.SESSION_COOKIE_DOMAIN } : {}),
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function buildCsrfCookieOptions(maxAgeMs?: number): CookieOptions {
  return {
    httpOnly: false,
    secure: env.isProduction || env.SESSION_COOKIE_SAME_SITE === 'none',
    sameSite: env.SESSION_COOKIE_SAME_SITE,
    path: '/',
    ...(env.SESSION_COOKIE_DOMAIN ? { domain: env.SESSION_COOKIE_DOMAIN } : {}),
    ...(maxAgeMs !== undefined ? { maxAge: maxAgeMs } : {}),
  };
}

export function setAuthCookies(
  res: Response,
  rawSessionToken: string,
  rawCsrfToken: string,
): void {
  const maxAge = sessionTtlMs();
  res.cookie(env.SESSION_COOKIE_NAME, rawSessionToken, buildSessionCookieOptions(maxAge));
  res.cookie(env.CSRF_COOKIE_NAME, rawCsrfToken, buildCsrfCookieOptions(maxAge));
}

export function clearAuthCookies(res: Response): void {
  res.clearCookie(env.SESSION_COOKIE_NAME, buildSessionCookieOptions());
  res.clearCookie(env.CSRF_COOKIE_NAME, buildCsrfCookieOptions());
}

export async function createSessionInTransaction(
  tx: PrismaTransactionClient,
  params: {
    userId: string;
    activeTenantId: string;
    ipAddress?: string;
    userAgent?: string;
  },
): Promise<CreatedSessionResult> {
  const rawSessionToken = crypto.randomBytes(32).toString('base64url');
  const rawCsrfToken = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + sessionTtlMs());

  const session = await tx.userSession.create({
    data: {
      userId: params.userId,
      activeTenantId: params.activeTenantId,
      tokenHash: sha256Hex(rawSessionToken),
      csrfTokenHash: sha256Hex(rawCsrfToken),
      ipAddress: params.ipAddress?.slice(0, 64) ?? null,
      userAgent: params.userAgent?.slice(0, 512) ?? null,
      expiresAt,
    },
    select: {
      id: true,
      expiresAt: true,
    },
  });

  return {
    sessionId: session.id,
    rawSessionToken,
    rawCsrfToken,
    expiresAt: session.expiresAt,
  };
}

export async function resolveSessionContext(
  rawSessionToken: string,
): Promise<AuthenticatedContext | null> {
  const tokenHash = sha256Hex(rawSessionToken);
  const now = new Date();

  const session = await prisma.userSession.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
          avatar: true,
          memberships: {
            include: {
              tenant: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      },
    },
  });

  if (!session || session.revokedAt !== null || session.expiresAt <= now) {
    return null;
  }

  const memberships = session.user.memberships.map((m) => ({
    id: m.tenant.id,
    name: m.tenant.name,
    role: m.role,
  }));

  const activeTenant = memberships.find((m) => m.id === session.activeTenantId);
  if (!activeTenant) {
    return null;
  }

  if (now.getTime() - session.lastAccessedAt.getTime() > 5 * 60 * 1000) {
    void prisma.userSession
      .update({
        where: { id: session.id },
        data: { lastAccessedAt: now },
      })
      .catch(() => undefined);
  }

  return {
    sessionId: session.id,
    csrfTokenHash: session.csrfTokenHash,
    sessionExpiresAt: session.expiresAt,
    user: {
      id: session.user.id,
      email: session.user.email,
      name: session.user.name,
      avatar: session.user.avatar,
    },
    tenant: activeTenant,
    memberships,
  };
}

export async function revokeSession(sessionId: string): Promise<void> {
  await prisma.userSession.updateMany({
    where: {
      id: sessionId,
      revokedAt: null,
    },
    data: {
      revokedAt: new Date(),
    },
  });
}
