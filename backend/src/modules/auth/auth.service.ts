import { TenantRole } from '@prisma/client';
import { withTransaction } from '../../database';
import type { CreatedSessionResult, VerifiedGoogleProfile } from './auth.types';
import { createSessionInTransaction } from './session.service';

export interface CompleteGoogleSignInResult {
  session: CreatedSessionResult;
  userId: string;
  tenantId: string;
}

export async function authenticateWithGoogleProfile(params: {
  profile: VerifiedGoogleProfile;
  ipAddress?: string;
  userAgent?: string;
}): Promise<CompleteGoogleSignInResult> {
  const { profile, ipAddress, userAgent } = params;

  return withTransaction(async (tx) => {
    let user = await tx.user.findUnique({
      where: { googleId: profile.googleId },
    });

    if (!user) {
      const existingByEmail = await tx.user.findUnique({
        where: { email: profile.email },
      });

      if (existingByEmail) {
        user = await tx.user.update({
          where: { id: existingByEmail.id },
          data: {
            googleId: profile.googleId,
            name: existingByEmail.name || profile.name,
            avatar: profile.avatar ?? existingByEmail.avatar,
          },
        });
      } else {
        user = await tx.user.create({
          data: {
            email: profile.email,
            name: profile.name,
            avatar: profile.avatar,
            googleId: profile.googleId,
          },
        });
      }
    } else {
      user = await tx.user.update({
        where: { id: user.id },
        data: {
          avatar: profile.avatar ?? user.avatar,
        },
      });
    }

    let membership = await tx.tenantMembership.findFirst({
      where: { userId: user.id },
      orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
    });

    if (!membership) {
      const tenant = await tx.tenant.create({
        data: {
          name: `${user.name}'s Workspace`,
        },
      });

      membership = await tx.tenantMembership.create({
        data: {
          tenantId: tenant.id,
          userId: user.id,
          role: TenantRole.OWNER,
        },
      });
    }

    const session = await createSessionInTransaction(tx, {
      userId: user.id,
      activeTenantId: membership.tenantId,
      ipAddress,
      userAgent,
    });

    return {
      session,
      userId: user.id,
      tenantId: membership.tenantId,
    };
  });
}
