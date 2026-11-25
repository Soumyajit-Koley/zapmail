import nodemailer from 'nodemailer';
import { z } from 'zod';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { connectDatabase, disconnectDatabase, prisma } from '../database';
import { createTenantSender } from '../modules/senders';

const cliArgsSchema = z.object({
  tenantId: z.string().uuid('Provide a valid --tenant-id=<uuid>'),
  displayName: z.string().trim().min(1).max(255).optional(),
  hourlyLimit: z.coerce
    .number()
    .int()
    .min(1)
    .max(env.MAX_EMAILS_PER_HOUR_PER_SENDER)
    .default(env.DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER),
  minDelayMs: z.coerce
    .number()
    .int()
    .min(0)
    .max(3_600_000)
    .default(env.MIN_DELAY_BETWEEN_SENDS_MS),
  isDefault: z.boolean().default(false),
});

function parseCliArgs(argv: string[]): z.infer<typeof cliArgsSchema> {
  const map = new Map<string, string>();
  let isDefault = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--default') {
      isDefault = true;
      continue;
    }

    if (arg.startsWith('--')) {
      const [key, inlineVal] = arg.slice(2).split('=');
      if (inlineVal !== undefined) {
        map.set(key, inlineVal);
      } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        map.set(key, argv[i + 1]);
        i += 1;
      }
    }
  }

  return cliArgsSchema.parse({
    tenantId: map.get('tenant-id'),
    displayName: map.get('display-name'),
    hourlyLimit: map.get('hourly-limit') ?? env.DEFAULT_MAX_EMAILS_PER_HOUR_PER_SENDER,
    minDelayMs: map.get('min-delay-ms') ?? env.MIN_DELAY_BETWEEN_SENDS_MS,
    isDefault,
  });
}

async function main(): Promise<void> {
  if (env.isProduction) {
    throw new Error('Ethereal test account provisioning is disabled in production');
  }

  const args = parseCliArgs(process.argv.slice(2));
  await connectDatabase();

  const tenant = await prisma.tenant.findUnique({
    where: { id: args.tenantId },
    select: { id: true, name: true },
  });

  if (!tenant) {
    throw new Error(`Tenant ${args.tenantId} does not exist`);
  }

  logger.info({ tenantId: tenant.id, tenantName: tenant.name }, 'Provisioning Ethereal account');
  const testAccount = await nodemailer.createTestAccount();

  const sender = await createTenantSender(tenant.id, {
    email: testAccount.user,
    displayName: args.displayName ?? `${tenant.name} Ethereal Sender`,
    smtpHost: testAccount.smtp.host,
    smtpPort: testAccount.smtp.port,
    smtpSecure: testAccount.smtp.secure,
    smtpUsername: testAccount.user,
    smtpPassword: testAccount.pass,
    hourlyLimit: args.hourlyLimit,
    minDelayMs: args.minDelayMs,
    isDefault: args.isDefault,
  });

  console.log(
    JSON.stringify(
      {
        status: 'provisioned',
        tenantId: tenant.id,
        sender,
        etherealWebInbox: testAccount.web,
      },
      null,
      2,
    ),
  );
}

void main()
  .catch((error) => {
    logger.error({ err: error }, 'Failed to provision Ethereal sender account');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectDatabase().catch(() => undefined);
  });
