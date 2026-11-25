import type { TenantRole } from '@prisma/client';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  avatar: string | null;
}

export interface AuthenticatedTenant {
  id: string;
  name: string;
  role: TenantRole;
}

export interface AuthenticatedContext {
  sessionId: string;
  csrfTokenHash: string;
  sessionExpiresAt: Date;
  user: AuthenticatedUser;
  tenant: AuthenticatedTenant;
  memberships: AuthenticatedTenant[];
}
