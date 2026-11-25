const AUTH_RESPONSE_CODES = new Set([530, 534, 535, 538]);
const TRANSIENT_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ESOCKET',
  'ECONNECTION',
  'EDNS',
]);

export interface ClassifiedSmtpError {
  isAuthError: boolean;
  isTransient: boolean;
  isAmbiguousDelivery: boolean;
  smtpCommand: string | null;
  smtpCode: string | null;
  smtpResponseCode: number | null;
  safeMessage: string;
}

export class SmtpDeliveryError extends Error {
  public readonly isAuthError: boolean;
  public readonly isTransient: boolean;
  public readonly isAmbiguousDelivery: boolean;
  public readonly smtpCommand: string | null;
  public readonly smtpCode: string | null;
  public readonly smtpResponseCode: number | null;

  constructor(classified: ClassifiedSmtpError, cause?: unknown) {
    super(classified.safeMessage, { cause });
    this.name = 'SmtpDeliveryError';
    this.isAuthError = classified.isAuthError;
    this.isTransient = classified.isTransient;
    this.isAmbiguousDelivery = classified.isAmbiguousDelivery;
    this.smtpCommand = classified.smtpCommand;
    this.smtpCode = classified.smtpCode;
    this.smtpResponseCode = classified.smtpResponseCode;
    Error.captureStackTrace(this, this.constructor);
  }
}

export function classifySmtpError(error: unknown): ClassifiedSmtpError {
  const errObj = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    responseCode?: unknown;
    command?: unknown;
    message?: unknown;
  };

  const smtpCode = typeof errObj.code === 'string' ? errObj.code : null;
  const smtpResponseCode =
    typeof errObj.responseCode === 'number' && Number.isFinite(errObj.responseCode)
      ? errObj.responseCode
      : null;
  const smtpCommand =
    typeof errObj.command === 'string' ? errObj.command.toUpperCase() : null;
  const rawMessage =
    typeof errObj.message === 'string' && errObj.message.trim().length > 0
      ? errObj.message
      : 'SMTP operation failed';

  const isAuthError =
    smtpCode === 'EAUTH' ||
    smtpCommand === 'AUTH' ||
    (smtpResponseCode !== null && AUTH_RESPONSE_CODES.has(smtpResponseCode));

  if (isAuthError) {
    return {
      isAuthError: true,
      isTransient: false,
      isAmbiguousDelivery: false,
      smtpCommand,
      smtpCode: smtpCode ?? 'EAUTH',
      smtpResponseCode,
      safeMessage: 'SMTP authentication failed for sender account; verify SMTP credentials',
    };
  }

  // If the connection timed out or dropped during DATA without an explicit SMTP reply code,
  // delivery outcome cannot be established safely—mark delivery_unknown instead of resending.
  const isNetworkDrop =
    smtpCode !== null && TRANSIENT_ERROR_CODES.has(smtpCode);
  const isAmbiguousDelivery =
    smtpCommand === 'DATA' && smtpResponseCode === null && isNetworkDrop;

  if (isAmbiguousDelivery) {
    return {
      isAuthError: false,
      isTransient: false,
      isAmbiguousDelivery: true,
      smtpCommand,
      smtpCode,
      smtpResponseCode: null,
      safeMessage: `Ambiguous SMTP outcome during DATA phase (${smtpCode ?? 'UNKNOWN'}): delivery status cannot be verified`,
    };
  }

  const isTransient =
    isNetworkDrop ||
    (smtpResponseCode !== null && smtpResponseCode >= 400 && smtpResponseCode < 500);

  return {
    isAuthError: false,
    isTransient,
    isAmbiguousDelivery: false,
    smtpCommand,
    smtpCode,
    smtpResponseCode,
    safeMessage: rawMessage.slice(0, 500),
  };
}
