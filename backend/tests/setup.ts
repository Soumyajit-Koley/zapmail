import 'dotenv/config';

const postgresUser = encodeURIComponent(process.env.POSTGRES_USER || 'zapmail');
const postgresPassword = encodeURIComponent(
  process.env.POSTGRES_PASSWORD || 'zapmail_dev_password',
);
const postgresPort = process.env.POSTGRES_PORT || '5432';

process.env.NODE_ENV = 'test';
process.env.PORT = '4001';
process.env.LOG_LEVEL = 'silent';
process.env.DATABASE_URL = `postgresql://${postgresUser}:${postgresPassword}@localhost:${postgresPort}/zapmail_test?schema=public`;
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ELASTICSEARCH_NODE = 'http://localhost:9200';
process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
process.env.CLOUDINARY_API_KEY = 'test-key';
process.env.CLOUDINARY_API_SECRET = 'test-secret';
process.env.JWT_ACCESS_SECRET = 'test_access_secret_minimum_32_characters_long';
process.env.JWT_REFRESH_SECRET = 'test_refresh_secret_minimum_32_characters_long';
process.env.CREDENTIALS_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';
process.env.GOOGLE_CALLBACK_URL = 'http://localhost:4000/api/v1/auth/google/callback';
process.env.SLACK_CLIENT_ID = 'test-slack-client-id';
process.env.SLACK_CLIENT_SECRET = 'test-slack-client-secret';
process.env.SLACK_REDIRECT_URI = 'http://localhost:4000/api/v1/integrations/slack/callback';
