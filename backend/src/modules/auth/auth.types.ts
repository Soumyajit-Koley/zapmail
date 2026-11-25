export interface OAuthStatePayload {
  nonce: string;
  codeVerifier: string;
  txBindingHash: string;
  returnTo: string;
  createdAt: number;
}

export interface VerifiedGoogleProfile {
  googleId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatar: string | null;
}

export interface CreatedSessionResult {
  sessionId: string;
  rawSessionToken: string;
  rawCsrfToken: string;
  expiresAt: Date;
}
