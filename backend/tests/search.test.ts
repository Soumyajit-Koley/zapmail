import type { Client } from '@elastic/elasticsearch';
import { EmailStatus } from '@prisma/client';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '../src/utils/crypto';

const mockResolveSessionContext = vi.hoisted(() => vi.fn());
vi.mock('../src/modules/auth/session.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/modules/auth/session.service')>();
  return {
    ...actual,
    resolveSessionContext: (...args: unknown[]) => mockResolveSessionContext(...args),
  };
});

const prismaEmailMock = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
}));

vi.mock('../src/database', () => ({
  prisma: { emailMessage: prismaEmailMock },
}));

const esClientMock = vi.hoisted(() => ({
  indices: {
    exists: vi.fn(),
    create: vi.fn(),
    delete: vi.fn(),
    refresh: vi.fn(),
  },
  bulk: vi.fn(),
  search: vi.fn(),
}));

vi.mock('../src/config/elasticsearch', () => ({
  getElasticsearchClient: () => esClientMock as unknown as Client,
  closeElasticsearchClient: vi.fn().mockResolvedValue(undefined),
}));

import { createApp } from '../src/app';
import {
  ElasticsearchBulkIndexError,
  reindexEmailsFromPostgres,
  resetIndexVerificationCache,
  syncEmailsToElasticsearch,
} from '../src/modules/search/emailIndex.service';
import { buildElasticsearchEmailQuery, searchTenantEmails } from '../src/modules/search/emailSearch.service';
import { searchEmailsQuerySchema } from '../src/modules/search/search.schemas';
import { EMAIL_INDEX_DEFINITION } from '../src/modules/search/emailIndex.mapping';

describe('Elasticsearch Indexing & Tenant-Isolated Email Search', () => {
  const app = createApp();
  const rawCsrf = 'search-test-csrf-token';
  const tenantId = '33333333-3333-4333-8333-333333333333';
  const senderId = '44444444-4444-4444-8444-444444444444';
  const emailId = '66666666-6666-4666-8666-666666666661';

  const ownerAuth = {
    sessionId: '11111111-1111-4111-8111-111111111111',
    csrfTokenHash: sha256Hex(rawCsrf),
    sessionExpiresAt: new Date(Date.now() + 60_000),
    user: {
      id: '22222222-2222-4222-8222-222222222222',
      email: 'owner@example.com',
      name: 'Owner',
      avatar: null,
    },
    tenant: {
      id: tenantId,
      name: 'Acme Workspace',
      role: 'OWNER',
    },
    memberships: [{ id: tenantId, name: 'Acme Workspace', role: 'OWNER' }],
  };

  const indexedDbRow = () => ({
    id: emailId,
    tenantId,
    campaignId: '55555555-5555-4555-8555-555555555555',
    senderId,
    recipientEmail: 'customer@example.com',
    subject: 'Quarterly Invoice',
    bodyText: 'Your invoice is attached.',
    status: EmailStatus.SENT,
    scheduledAt: new Date('2026-12-01T10:00:00.000Z'),
    sentAt: new Date('2026-12-01T10:00:02.000Z'),
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
    esVersion: 4,
    sender: { email: 'billing@example.com' },
  });

  beforeEach(() => {
    vi.resetAllMocks();
    resetIndexVerificationCache();
    mockResolveSessionContext.mockResolvedValue(ownerAuth);
    esClientMock.indices.exists.mockResolvedValue(true);
  });

  it('uses strict mappings with keyword identity/status fields and date-typed timestamps', () => {
    const properties = EMAIL_INDEX_DEFINITION.mappings?.properties as Record<string, { type?: string }>;
    expect(EMAIL_INDEX_DEFINITION.mappings?.dynamic).toBe('strict');
    expect(properties.emailId.type).toBe('keyword');
    expect(properties.tenantId.type).toBe('keyword');
    expect(properties.status.type).toBe('keyword');
    expect(properties.scheduledAt.type).toBe('date');
    expect(properties.sentAt.type).toBe('date');
    expect(properties.createdAt.type).toBe('date');
    expect(properties.bodyText.type).toBe('text');
  });

  it('always injects authenticated tenantId as a mandatory bool.filter clause', () => {
    const built = buildElasticsearchEmailQuery(tenantId, {
      q: 'invoice',
      senderId,
      statuses: [EmailStatus.SENT, EmailStatus.SCHEDULED],
      dateField: 'scheduledAt',
      dateFrom: new Date('2026-12-01T00:00:00.000Z'),
      dateTo: new Date('2026-12-31T23:59:59.000Z'),
      page: 2,
      limit: 25,
      sortBy: 'scheduledAt',
      sortOrder: 'desc',
    });

    const filters = built.query.bool?.filter as Array<Record<string, unknown>>;
    expect(filters).toEqual(
      expect.arrayContaining([
        { term: { tenantId } },
        { term: { senderId } },
        { terms: { status: ['sent', 'scheduled'] } },
      ]),
    );
    expect(built.from).toBe(25);
    expect(built.size).toBe(25);
  });

  it('syncs emails using consistent _id = emailId, external_gte versioning, and ignores stale 409 conflicts', async () => {
    prismaEmailMock.findMany.mockResolvedValueOnce([
      {
        id: emailId,
        tenantId,
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId,
        recipientEmail: 'Customer@Example.com',
        subject: 'Quarterly Invoice',
        bodyText: 'Your invoice is attached.',
        status: EmailStatus.SENT,
        scheduledAt: new Date('2026-12-01T10:00:00.000Z'),
        sentAt: new Date('2026-12-01T10:00:02.000Z'),
        createdAt: new Date('2026-12-01T09:00:00.000Z'),
        esVersion: 4,
        sender: { email: 'Billing@Ethereal.Email' },
      },
    ]);

    esClientMock.bulk.mockResolvedValueOnce({
      errors: false,
      items: [{ index: { _id: emailId, status: 200 } }],
    });

    const res = await syncEmailsToElasticsearch({ tenantId, emailIds: [emailId] });
    expect(res).toEqual({
      indexedCount: 1,
      skippedVersionConflicts: 0,
      missingInDbCount: 0,
    });

    const bulkArgs = esClientMock.bulk.mock.calls[0][0];
    expect(bulkArgs.operations[0]).toEqual({
      index: {
        _index: 'zapmail_emails_v1',
        _id: emailId,
        version: 4,
        version_type: 'external_gte',
      },
    });
    expect(bulkArgs.operations[1]).toEqual({
      emailId,
      tenantId,
      campaignId: '55555555-5555-4555-8555-555555555555',
      senderId,
      senderEmail: 'billing@ethereal.email',
      recipientEmail: 'customer@example.com',
      subject: 'Quarterly Invoice',
      bodyText: 'Your invoice is attached.',
      status: 'sent',
      scheduledAt: '2026-12-01T10:00:00.000Z',
      sentAt: '2026-12-01T10:00:02.000Z',
      createdAt: '2026-12-01T09:00:00.000Z',
    });

    prismaEmailMock.findMany.mockResolvedValueOnce([
      {
        id: emailId,
        tenantId,
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId,
        recipientEmail: 'customer@example.com',
        subject: 'Quarterly Invoice',
        bodyText: 'Your invoice is attached.',
        status: EmailStatus.QUEUED,
        scheduledAt: new Date('2026-12-01T10:00:00.000Z'),
        sentAt: null,
        createdAt: new Date('2026-12-01T09:00:00.000Z'),
        esVersion: 2,
        sender: { email: 'billing@ethereal.email' },
      },
    ]);
    esClientMock.bulk.mockResolvedValueOnce({
      errors: true,
      items: [
        {
          index: {
            _id: emailId,
            status: 409,
            error: { type: 'version_conflict_engine_exception', reason: 'version conflict' },
          },
        },
      ],
    });

    const conflictRes = await syncEmailsToElasticsearch({ tenantId, emailIds: [emailId] });
    expect(conflictRes.skippedVersionConflicts).toBe(1);
  });

  it('throws on per-document bulk failures so BullMQ retries indexing', async () => {
    prismaEmailMock.findMany.mockResolvedValueOnce([indexedDbRow()]);
    esClientMock.bulk.mockResolvedValueOnce({
      errors: true,
      items: [
        {
          index: {
            _id: emailId,
            status: 429,
            error: { type: 'es_rejected_execution_exception', reason: 'bulk queue is full' },
          },
        },
      ],
    });

    let thrown: unknown;
    try {
      await syncEmailsToElasticsearch({ tenantId, emailIds: [emailId] });
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(ElasticsearchBulkIndexError);
    expect(thrown).toMatchObject({ retryable: true });
  });

  it('classifies permanent mapping failures separately from retryable Elasticsearch failures', async () => {
    prismaEmailMock.findMany.mockResolvedValueOnce([indexedDbRow()]);
    esClientMock.bulk.mockResolvedValueOnce({
      errors: true,
      items: [
        {
          index: {
            _id: emailId,
            status: 400,
            error: { type: 'mapper_parsing_exception', reason: 'invalid field mapping' },
          },
        },
      ],
    });

    await expect(
      syncEmailsToElasticsearch({ tenantId, emailIds: [emailId] }),
    ).rejects.toMatchObject({
      name: 'ElasticsearchBulkIndexError',
      retryable: false,
    });
  });

  it('retries a bulk batch when at least one document has a transient failure', async () => {
    prismaEmailMock.findMany.mockResolvedValueOnce([indexedDbRow()]);
    esClientMock.bulk.mockResolvedValueOnce({
      errors: true,
      items: [
        {
          index: {
            _id: emailId,
            status: 429,
            error: { type: 'es_rejected_execution_exception', reason: 'temporarily overloaded' },
          },
        },
        {
          index: {
            _id: '77777777-7777-4777-8777-777777777777',
            status: 400,
            error: { type: 'mapper_parsing_exception', reason: 'permanent mapping error' },
          },
        },
      ],
    });

    await expect(syncEmailsToElasticsearch({ tenantId, emailIds: [emailId] })).rejects.toMatchObject({
      name: 'ElasticsearchBulkIndexError',
      retryable: true,
    });
  });

  it('filters by recipient, sender, subject and status with tenant-scoped pagination and sorting', () => {
    const parsed = searchEmailsQuerySchema.parse({
      recipient: 'customer@example.com',
      senderEmail: 'billing@example.com',
      subject: 'Quarterly Invoice',
      status: 'sent',
      page: '3',
      limit: '10',
      sortBy: 'sentAt',
      sortOrder: 'asc',
    });

    const built = buildElasticsearchEmailQuery(tenantId, parsed);
    const filters = built.query.bool?.filter as Array<Record<string, unknown>>;
    const clauses = built.query.bool?.must as Array<Record<string, unknown>>;

    expect(filters).toEqual(
      expect.arrayContaining([
        { term: { tenantId } },
        { term: { 'senderEmail.keyword': 'billing@example.com' } },
        { terms: { status: ['sent'] } },
      ]),
    );
    expect(clauses).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ bool: expect.any(Object) }),
        { match: { subject: { query: 'Quarterly Invoice', operator: 'and' } } },
      ]),
    );
    expect(built.from).toBe(20);
    expect(built.size).toBe(10);
    expect(built.sort[0]).toEqual({ sentAt: { order: 'asc', missing: '_last' } });
  });

  it('supports independent scheduled and sent date ranges in Elasticsearch filters', () => {
    const scheduledFrom = new Date('2026-12-01T00:00:00.000Z');
    const scheduledTo = new Date('2026-12-31T23:59:59.000Z');
    const sentFrom = new Date('2027-01-01T00:00:00.000Z');
    const sentTo = new Date('2027-01-31T23:59:59.000Z');
    const parsed = searchEmailsQuerySchema.parse({
      scheduledFrom: scheduledFrom.toISOString(),
      scheduledTo: scheduledTo.toISOString(),
      sentFrom: sentFrom.toISOString(),
      sentTo: sentTo.toISOString(),
      page: '2',
      limit: '25',
    });

    const built = buildElasticsearchEmailQuery(tenantId, parsed);
    const filters = built.query.bool?.filter as Array<Record<string, unknown>>;
    expect(filters).toEqual(
      expect.arrayContaining([
        { term: { tenantId } },
        { range: { scheduledAt: { gte: scheduledFrom.toISOString(), lte: scheduledTo.toISOString() } } },
        { range: { sentAt: { gte: sentFrom.toISOString(), lte: sentTo.toISOString() } } },
      ]),
    );
    expect(built.from).toBe(25);
    expect(built.size).toBe(25);
  });

  it('rejects invalid independent date ranges and pagination beyond the Elasticsearch result window', () => {
    expect(() =>
      searchEmailsQuerySchema.parse({
        scheduledFrom: '2026-12-31T00:00:00.000Z',
        scheduledTo: '2026-12-01T00:00:00.000Z',
      }),
    ).toThrow();
    expect(() => searchEmailsQuerySchema.parse({ page: 101, limit: 100 })).toThrow();
  });

  it('reindexes existing PostgreSQL email records in idempotent document batches', async () => {
    prismaEmailMock.findMany
      .mockResolvedValueOnce([indexedDbRow()])
      .mockResolvedValueOnce([]);
    esClientMock.bulk.mockResolvedValueOnce({
      errors: false,
      items: [{ index: { _id: emailId, status: 200 } }],
    });

    const result = await reindexEmailsFromPostgres({ batchSize: 50 });

    expect(result).toMatchObject({ totalProcessed: 1, totalIndexed: 1, batches: 1 });
    expect(esClientMock.bulk).toHaveBeenCalledTimes(1);
    expect(esClientMock.indices.refresh).toHaveBeenCalledWith({ index: 'zapmail_emails_v1' });
  });

  it('GET /api/v1/emails/search returns tenant-isolated ES results and blocks tenantId spoofing', async () => {
    esClientMock.search.mockResolvedValueOnce({
      hits: {
        total: { value: 1 },
        hits: [
          {
            _source: {
              emailId,
              tenantId,
              campaignId: '55555555-5555-4555-8555-555555555555',
              senderId,
              senderEmail: 'billing@ethereal.email',
              recipientEmail: 'customer@example.com',
              subject: 'Quarterly Invoice',
              bodyText: 'Your invoice is attached.',
              status: 'sent',
              scheduledAt: '2026-12-01T10:00:00.000Z',
              sentAt: '2026-12-01T10:00:02.000Z',
              createdAt: '2026-12-01T09:00:00.000Z',
            },
          },
        ],
      },
    });

    const res = await request(app)
      .get('/api/v1/emails/search?q=invoice&status=sent,scheduled&page=1&limit=20')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.headers['x-search-engine']).toBe('elasticsearch');
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.items[0].emailId).toBe(emailId);
    expect(res.body.data.items[0].smtpPassword).toBeUndefined();

    const spoofed = await request(app)
      .get('/api/v1/emails/search?q=invoice&tenantId=99999999-9999-4999-8999-999999999999')
      .set('Cookie', ['zapmail_session=valid-token']);
    expect(spoofed.status).toBe(403);
  });

  it('applies independent scheduled and sent ranges in the tenant-scoped PostgreSQL fallback', async () => {
    esClientMock.search.mockRejectedValueOnce(new Error('ConnectionError: connect ECONNREFUSED'));
    prismaEmailMock.count.mockResolvedValueOnce(0);
    prismaEmailMock.findMany.mockResolvedValueOnce([]);

    const scheduledFrom = new Date('2026-12-01T00:00:00.000Z');
    const scheduledTo = new Date('2026-12-31T23:59:59.000Z');
    const sentFrom = new Date('2027-01-01T00:00:00.000Z');
    const sentTo = new Date('2027-01-31T23:59:59.000Z');
    const query = searchEmailsQuerySchema.parse({
      scheduledFrom: scheduledFrom.toISOString(),
      scheduledTo: scheduledTo.toISOString(),
      sentFrom: sentFrom.toISOString(),
      sentTo: sentTo.toISOString(),
    });

    const result = await searchTenantEmails(tenantId, query);
    expect(result.engine).toBe('postgres-fallback');

    const where = prismaEmailMock.findMany.mock.calls[0]?.[0]?.where;
    expect(where.AND).toEqual(
      expect.arrayContaining([
        { tenantId },
        { scheduledAt: { gte: scheduledFrom, lte: scheduledTo } },
        { sentAt: { gte: sentFrom, lte: sentTo } },
      ]),
    );
  });

  it('falls back to tenant-scoped PostgreSQL search when Elasticsearch is disconnected', async () => {
    esClientMock.search.mockRejectedValueOnce(new Error('ConnectionError: connect ECONNREFUSED'));
    prismaEmailMock.count.mockResolvedValueOnce(1);
    prismaEmailMock.findMany.mockResolvedValueOnce([
      {
        id: emailId,
        tenantId,
        campaignId: '55555555-5555-4555-8555-555555555555',
        senderId,
        recipientEmail: 'customer@example.com',
        subject: 'Quarterly Invoice',
        bodyText: 'Your invoice is attached.',
        status: EmailStatus.SENT,
        scheduledAt: new Date('2026-12-01T10:00:00.000Z'),
        sentAt: new Date('2026-12-01T10:00:02.000Z'),
        createdAt: new Date('2026-12-01T09:00:00.000Z'),
        sender: { email: 'billing@ethereal.email' },
      },
    ]);

    const res = await request(app)
      .get('/api/v1/emails/search?q=invoice')
      .set('Cookie', ['zapmail_session=valid-token']);

    expect(res.status).toBe(200);
    expect(res.headers['x-search-engine']).toBe('postgres-fallback');
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.pagination.total).toBe(1);
  });
});
