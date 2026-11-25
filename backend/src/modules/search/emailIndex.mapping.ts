import type { IndicesCreateRequest } from '@elastic/elasticsearch/lib/api/types';
import { env } from '../../config/env';

export const EMAIL_INDEX_NAME = env.ELASTICSEARCH_INDEX_EMAILS;

export const EMAIL_INDEX_DEFINITION: Omit<IndicesCreateRequest, 'index'> = {
  settings: {
    number_of_shards: 1,
    number_of_replicas: 0,
    analysis: {
      normalizer: {
        lowercase_normalizer: {
          type: 'custom',
          filter: ['lowercase', 'asciifolding'],
        },
      },
      analyzer: {
        email_search_analyzer: {
          type: 'custom',
          tokenizer: 'uax_url_email',
          filter: ['lowercase', 'asciifolding'],
        },
        email_part_analyzer: {
          type: 'custom',
          tokenizer: 'standard',
          filter: ['lowercase', 'asciifolding'],
        },
        text_search_analyzer: {
          type: 'custom',
          tokenizer: 'standard',
          filter: ['lowercase', 'asciifolding'],
        },
      },
    },
  },
  mappings: {
    dynamic: 'strict',
    properties: {
      emailId: { type: 'keyword' },
      tenantId: { type: 'keyword' },
      campaignId: { type: 'keyword' },
      senderId: { type: 'keyword' },
      senderEmail: {
        type: 'text',
        analyzer: 'email_search_analyzer',
        fields: {
          keyword: {
            type: 'keyword',
            normalizer: 'lowercase_normalizer',
            ignore_above: 320,
          },
          parts: {
            type: 'text',
            analyzer: 'email_part_analyzer',
          },
        },
      },
      recipientEmail: {
        type: 'text',
        analyzer: 'email_search_analyzer',
        fields: {
          keyword: {
            type: 'keyword',
            normalizer: 'lowercase_normalizer',
            ignore_above: 320,
          },
          parts: {
            type: 'text',
            analyzer: 'email_part_analyzer',
          },
        },
      },
      subject: {
        type: 'text',
        analyzer: 'text_search_analyzer',
        fields: {
          keyword: {
            type: 'keyword',
            normalizer: 'lowercase_normalizer',
            ignore_above: 512,
          },
        },
      },
      bodyText: {
        type: 'text',
        analyzer: 'text_search_analyzer',
      },
      status: {
        type: 'keyword',
        normalizer: 'lowercase_normalizer',
      },
      scheduledAt: { type: 'date' },
      sentAt: { type: 'date' },
      createdAt: { type: 'date' },
    },
  },
};
