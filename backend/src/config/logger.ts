import pino, { type LoggerOptions } from 'pino';
import { env } from './env';

const loggerOptions: LoggerOptions = {
  name: env.APP_NAME,
  level: env.isTest ? 'silent' : env.LOG_LEVEL,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'res.headers["set-cookie"]',
      '*.password',
      '*.passwordHash',
      '*.smtpPass',
      '*.smtpPassEncrypted',
      '*.smtpUsername',
      '*.smtpUsernameEncrypted',
      '*.smtpPassword',
      '*.smtpPasswordEncrypted',
      '*.auth.user',
      '*.auth.pass',
      '*.accessToken',
      '*.refreshToken',
      '*.apiSecret',
      '*.webhookUrl',
      '*.webhookUrlEncrypted',
      '*.incomingWebhookUrl',
      '*.accessTokenEncrypted',
      '*.refreshTokenEncrypted',
      '*.slackClientSecret',
    ],
    censor: '[REDACTED]',
  },
  timestamp: pino.stdTimeFunctions.isoTime,
  ...(env.isDevelopment
    ? {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        },
      }
    : {}),
};

export const logger = pino(loggerOptions);
