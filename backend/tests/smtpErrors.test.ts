import { describe, expect, it } from 'vitest';
import {
  classifySmtpError,
  classifySmtpRecipientResult,
  extractSmtpResponseCode,
  SmtpDeliveryError,
} from '../src/modules/senders/smtpErrors';

describe('SMTP response classification', () => {
  it('extracts SMTP response codes from Nodemailer responses', () => {
    expect(extractSmtpResponseCode('250 2.0.0 queued')).toBe(250);
    expect(extractSmtpResponseCode('550-5.1.1 User unknown')).toBe(550);
    expect(extractSmtpResponseCode('not an SMTP response')).toBeNull();
    expect(extractSmtpResponseCode(undefined)).toBeNull();
  });

  it('accepts only an explicit recipient acceptance', () => {
    expect(
      classifySmtpRecipientResult({
        recipient: 'Recipient@example.com',
        accepted: ['recipient@example.com'],
        rejected: [],
        response: '250 2.0.0 queued',
      }),
    ).toBeNull();
  });

  it('supports Nodemailer Address objects in accepted and rejected recipient lists', () => {
    expect(
      classifySmtpRecipientResult({
        recipient: 'recipient@example.com',
        accepted: [{ name: 'Recipient', address: 'Recipient@Example.com' }],
        rejected: [],
        response: '250 2.0.0 queued',
      }),
    ).toBeNull();

    expect(
      classifySmtpRecipientResult({
        recipient: 'recipient@example.com',
        accepted: [],
        rejected: [{ name: 'Recipient', address: 'recipient@example.com' }],
        response: '550 5.1.1 User unknown',
      }),
    ).toMatchObject({ isTransient: false, isAmbiguousDelivery: false, smtpResponseCode: 550 });
  });

  it('classifies an explicit 5xx recipient rejection as permanent', () => {
    const result = classifySmtpRecipientResult({
      recipient: 'recipient@example.com',
      accepted: [],
      rejected: ['recipient@example.com'],
      response: '550 5.1.1 User unknown',
    });

    expect(result).toMatchObject({
      isTransient: false,
      isAmbiguousDelivery: false,
      smtpCommand: 'RCPT TO',
      smtpResponseCode: 550,
    });
  });

  it('classifies an explicit 4xx recipient rejection as retryable', () => {
    const result = classifySmtpRecipientResult({
      recipient: 'recipient@example.com',
      accepted: [],
      rejected: ['recipient@example.com'],
      response: '450 4.2.0 Mailbox temporarily unavailable',
    });

    expect(result).toMatchObject({
      isTransient: true,
      isAmbiguousDelivery: false,
      smtpResponseCode: 450,
    });
  });

  it('treats a network drop with no known SMTP stage as ambiguous', () => {
    expect(
      classifySmtpError({
        code: 'ECONNRESET',
        message: 'Connection reset after SMTP write',
      }),
    ).toMatchObject({
      isTransient: false,
      isAmbiguousDelivery: true,
    });
  });

  it('treats definite TCP and DNS connection failures as safely retryable', () => {
    for (const code of ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EDNS', 'EAI_AGAIN']) {
      expect(classifySmtpError({ code, message: 'Connection could not be established' })).toMatchObject({
        isTransient: true,
        isAmbiguousDelivery: false,
      });
    }
  });

  it('keeps known pre-DATA connection failures retryable', () => {
    expect(
      classifySmtpError({
        code: 'ECONNREFUSED',
        command: 'CONN',
        message: 'Connection refused',
      }),
    ).toMatchObject({
      isTransient: true,
      isAmbiguousDelivery: false,
    });
  });

  it('treats a recipient appearing in both accepted and rejected as ambiguous', () => {
    expect(
      classifySmtpRecipientResult({
        recipient: 'recipient@example.com',
        accepted: ['recipient@example.com'],
        rejected: ['recipient@example.com'],
        response: '250 2.0.0 queued',
      }),
    ).toMatchObject({ isTransient: false, isAmbiguousDelivery: true });
  });

  it('classifies missing or contradictory acceptance metadata as ambiguous', () => {
    const result = classifySmtpRecipientResult({
      recipient: 'recipient@example.com',
      accepted: [],
      rejected: [],
      response: '',
    });

    expect(result).toMatchObject({
      isTransient: false,
      isAmbiguousDelivery: true,
      smtpCode: 'EDELIVERYUNKNOWN',
    });
    expect(classifySmtpError(new SmtpDeliveryError(result!))).toMatchObject({
      isAmbiguousDelivery: true,
      smtpCode: 'EDELIVERYUNKNOWN',
    });
  });
});
