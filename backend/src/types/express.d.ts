import type { AuthenticatedContext } from './auth';

export type {
  AuthenticatedContext,
  AuthenticatedTenant,
  AuthenticatedUser,
} from './auth';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
      auth?: AuthenticatedContext;
    }
  }
}

export {};
