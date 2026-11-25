import { Client } from '@elastic/elasticsearch';
import { env } from './env';
import { logger } from './logger';

let esClientInstance: Client | null = null;

export function getElasticsearchClient(): Client {
  if (esClientInstance) {
    return esClientInstance;
  }

  esClientInstance = new Client({
    node: env.ELASTICSEARCH_NODE,
    requestTimeout: env.ELASTICSEARCH_REQUEST_TIMEOUT_MS,
    maxRetries: 3,
    ...(env.ELASTICSEARCH_API_KEY
      ? {
          auth: {
            apiKey: env.ELASTICSEARCH_API_KEY,
          },
        }
      : {}),
  });

  return esClientInstance;
}

export async function closeElasticsearchClient(): Promise<void> {
  if (!esClientInstance) return;
  const client = esClientInstance;
  esClientInstance = null;
  await client.close();
  logger.info('Elasticsearch client closed');
}
