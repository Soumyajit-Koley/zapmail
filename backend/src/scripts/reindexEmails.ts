import { z } from 'zod';
import { closeElasticsearchClient } from '../config/elasticsearch';
import { logger } from '../config/logger';
import { connectDatabase, disconnectDatabase } from '../database';
import { reindexEmailsFromPostgres } from '../modules/search';

const argsSchema = z.object({
  tenantId: z.string().uuid().optional(),
  recreateIndex: z.boolean().default(false),
  batchSize: z.coerce.number().int().min(50).max(5_000).optional(),
});

function parseArgs(argv: string[]) {
  const map = new Map<string, string>();
  let recreateIndex = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--recreate') {
      recreateIndex = true;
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

  return argsSchema.parse({
    tenantId: map.get('tenant-id'),
    recreateIndex,
    batchSize: map.get('batch-size'),
  });
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  await connectDatabase();

  const summary = await reindexEmailsFromPostgres(options);
  console.log(JSON.stringify({ status: 'completed', ...summary }, null, 2));
}

void main()
  .catch((error) => {
    logger.error({ err: error }, 'Email reindex command failed');
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([closeElasticsearchClient(), disconnectDatabase()]);
  });
