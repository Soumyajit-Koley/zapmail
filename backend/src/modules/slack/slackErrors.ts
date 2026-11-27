const REVOKED_WEBHOOK_BODIES = new Set([
  'invalid_token',
  'token_revoked',
  'account_inactive',
  'no_service',
  'no_service_id',
  'team_not_found',
  'action_prohibited',
  'not_authed',
]);

const PERMANENT_CONFIG_BODIES = new Set([
  'channel_not_found',
  'channel_is_archived',
  'no_active_hooks',
  'invalid_payload',
]);

export interface ClassifiedSlackError {
  isRevokedOrExpired: boolean;
  isPermanentConfigError: boolean;
  isTransient: boolean;
  httpStatus: number | null;
  retryAfterMs: number | null;
  safeMessage: string;
}

export class SlackDeliveryError extends Error {
  public readonly isRevokedOrExpired: boolean;
  public readonly isPermanentConfigError: boolean;
  public readonly isTransient: boolean;
  public readonly httpStatus: number | null;
  public readonly retryAfterMs: number | null;

  constructor(classified: ClassifiedSlackError, cause?: unknown) {
    super(classified.safeMessage, { cause });
    this.name = 'SlackDeliveryError';
    this.isRevokedOrExpired = classified.isRevokedOrExpired;
    this.isPermanentConfigError = classified.isPermanentConfigError;
    this.isTransient = classified.isTransient;
    this.httpStatus = classified.httpStatus;
    this.retryAfterMs = classified.retryAfterMs;
    Error.captureStackTrace(this, this.constructor);
  }
}

export function classifySlackWebhookHttpFailure(params: {
  status: number;
  bodyText: string;
  retryAfterHeader?: string | null;
}): ClassifiedSlackError {
  const normalizedBody = params.bodyText.trim().toLowerCase().slice(0, 120);

  if (params.status === 429) {
    const retrySec = params.retryAfterHeader ? Number(params.retryAfterHeader) : NaN;
    const retryAfterMs =
      Number.isFinite(retrySec) && retrySec > 0 ? Math.min(retrySec * 1000, 300_000) : null;

    return {
      isRevokedOrExpired: false,
      isPermanentConfigError: false,
      isTransient: true,
      httpStatus: 429,
      retryAfterMs,
      safeMessage: 'Slack webhook rate limited (HTTP 429); retry scheduled',
    };
  }

  if (params.status >= 500) {
    return {
      isRevokedOrExpired: false,
      isPermanentConfigError: false,
      isTransient: true,
      httpStatus: params.status,
      retryAfterMs: null,
      safeMessage: `Slack webhook returned transient server error (HTTP ${params.status})`,
    };
  }

  if (
    params.status === 401 ||
    params.status === 403 ||
    params.status === 404 ||
    params.status === 410 ||
    REVOKED_WEBHOOK_BODIES.has(normalizedBody)
  ) {
    return {
      isRevokedOrExpired: true,
      isPermanentConfigError: false,
      isTransient: false,
      httpStatus: params.status,
      retryAfterMs: null,
      safeMessage: `Slack webhook credentials expired or revoked (HTTP ${params.status}: ${normalizedBody || 'unauthorized'})`,
    };
  }

  if (PERMANENT_CONFIG_BODIES.has(normalizedBody) || params.status === 400) {
    return {
      isRevokedOrExpired: false,
      isPermanentConfigError: true,
      isTransient: false,
      httpStatus: params.status,
      retryAfterMs: null,
      safeMessage: `Slack rejected notification payload or channel (HTTP ${params.status}: ${normalizedBody || 'bad_request'})`,
    };
  }

  return {
    isRevokedOrExpired: false,
    isPermanentConfigError: false,
    isTransient: true,
    httpStatus: params.status,
    retryAfterMs: null,
    safeMessage: `Unexpected Slack webhook HTTP status ${params.status}`,
  };
}

export function classifySlackNetworkError(_error: unknown): ClassifiedSlackError {
  // Fetch errors may contain the full incoming-webhook URL. Never persist or log
  // the raw error message because that URL is a bearer secret.
  return {
    isRevokedOrExpired: false,
    isPermanentConfigError: false,
    isTransient: true,
    httpStatus: null,
    retryAfterMs: null,
    safeMessage: 'Slack webhook network/timeout failure; delivery outcome is unknown.',
  };
}
