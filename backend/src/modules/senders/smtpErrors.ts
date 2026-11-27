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
  'EAI_AGAIN',
]);
const DEFINITE_PRE_SMTP_CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EDNS',
  'EAI_AGAIN',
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

/** Extract the leading three-digit SMTP response code from Nodemailer's response string. */
export function extractSmtpResponseCode(response: unknown): number | null {
  if (typeof response !== 'string') return null;
  const match = response.trimStart().match(/^(\d{3})(?:\s|-|$)/);
  if (!match) return null;
  const code = Number(match[1]);
  return Number.isInteger(code) && code >= 100 && code <= 599 ? code : null;
}

function normalizeMailbox(value: unknown): string {
  // Nodemailer normally returns mailbox strings, but its Address type may also be
  // represented as { name, address }. Normalize both shapes before comparing.
  const mailbox =
    typeof value === 'object' && value !== null && 'address' in value
      ? (value as { address?: unknown }).address
      : value;
  return String(mailbox ?? '').trim().replace(/^<|>$/g, '').toLowerCase();
}

/**
 * Nodemailer can resolve sendMail() even when an envelope recipient was rejected.
 * A resolved promise alone is not proof that this email's recipient was accepted.
 * Returns null only when the requested recipient is explicitly in `accepted`.
 */
export function classifySmtpRecipientResult(params: {
  recipient: string;
  accepted: unknown;
  rejected: unknown;
  response: unknown;
}): ClassifiedSmtpError | null {
  const target = normalizeMailbox(params.recipient);
  const accepted = Array.isArray(params.accepted) ? params.accepted : null;
  const rejected = Array.isArray(params.rejected) ? params.rejected : [];

  const explicitlyAccepted =
    accepted?.some((address) => normalizeMailbox(address) === target) ?? false;
  const explicitlyRejected = rejected.some((address) => normalizeMailbox(address) === target);
  const responseCode = extractSmtpResponseCode(params.response);

  if (explicitlyAccepted && !explicitlyRejected) {
    return null;
  }

  if (explicitlyRejected && !explicitlyAccepted) {
    return {
      isAuthError: false,
      isTransient: responseCode !== null && responseCode >= 400 && responseCode < 500,
      isAmbiguousDelivery: false,
      smtpCommand: 'RCPT TO',
      smtpCode: 'ERECIPIENTREJECTED',
      smtpResponseCode: responseCode,
      safeMessage: `SMTP server rejected the recipient${responseCode ? ` (response ${responseCode})` : ''}`,
    };
  }

  // Missing or contradictory recipient outcome metadata must not be treated as success.
  // Delivery might have been accepted, so retrying could duplicate the email.
  return {
    isAuthError: false,
    isTransient: false,
    isAmbiguousDelivery: true,
    smtpCommand: null,
    smtpCode: 'EDELIVERYUNKNOWN',
    smtpResponseCode: responseCode,
    safeMessage: 'SMTP did not confirm whether the recipient was accepted; delivery outcome is unknown',
  };
}

export function classifySmtpError(error: unknown): ClassifiedSmtpError {
  if (error instanceof SmtpDeliveryError) {
    return {
      isAuthError: error.isAuthError,
      isTransient: error.isTransient,
      isAmbiguousDelivery: error.isAmbiguousDelivery,
      smtpCommand: error.smtpCommand,
      smtpCode: error.smtpCode,
      smtpResponseCode: error.smtpResponseCode,
      safeMessage: error.message,
    };
  }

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

  // If the connection drops during DATA or at an otherwise unknown SMTP stage
  // without an explicit reply code, delivery outcome cannot be established safely.
  // Definite TCP/DNS connection failures are known to occur before SMTP delivery.
  const isNetworkDrop =
    smtpCode !== null && TRANSIENT_ERROR_CODES.has(smtpCode);
  const isKnownPreDataCommand = new Set([
    'CONN',
    'CONNECT',
    'EHLO',
    'HELO',
    'STARTTLS',
    'AUTH',
    'MAIL FROM',
    'RCPT TO',
  ]).has(smtpCommand ?? '');
  const isKnownPreSmtpFailure =
    isKnownPreDataCommand ||
    (smtpCode !== null && DEFINITE_PRE_SMTP_CONNECTION_CODES.has(smtpCode));
  const isAmbiguousDelivery =
    isNetworkDrop &&
    smtpResponseCode === null &&
    !isKnownPreSmtpFailure;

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
