export interface User {
  id: string;
  name: string;
  email: string;
  avatar: string | null;
}

export interface EmailLoginCredentials {
  email: string;
  password: string;
}

export type AuthMethod = 'google' | 'email';

export type AuthStatus =
  | 'initializing'
  | 'authenticated'
  | 'unauthenticated';

export type AuthErrorCode =
  | 'BACKEND_NOT_CONFIGURED'
  | 'NETWORK_ERROR'
  | 'UNAUTHORIZED'
  | 'INVALID_RESPONSE'
  | 'OAUTH_INIT_FAILED'
  | 'REQUEST_FAILED';

export interface AuthError {
  code: AuthErrorCode;
  message: string;
}

export interface AuthSessionResponse {
  user: User;
}

export interface GoogleOAuthInitResponse {
  authorizationUrl: string;
}
