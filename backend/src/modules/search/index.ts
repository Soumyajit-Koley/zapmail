export { searchRouter } from './search.routes';
export {
  reindexTenantEmailsController,
  searchEmailsController,
} from './search.controller';
export {
  searchEmailsQuerySchema,
  type ValidatedSearchEmailsQuery,
} from './search.schemas';
export {
  EMAIL_INDEX_DEFINITION,
  EMAIL_INDEX_NAME,
} from './emailIndex.mapping';
export {
  ensureEmailIndexExists,
  ElasticsearchBulkIndexError,
  mapDbEmailToSearchDocument,
  reindexEmailsFromPostgres,
  resetIndexVerificationCache,
  syncEmailsToElasticsearch,
} from './emailIndex.service';
export {
  buildElasticsearchEmailQuery,
  searchTenantEmails,
} from './emailSearch.service';
export type {
  EmailSearchDateField,
  EmailSearchSortBy,
  IndexedEmailDocument,
  SearchEmailsQuery,
  SearchEmailsResult,
  SearchIndexJobPayload,
} from './search.types';
