import type { ScheduledEmail } from '@/types/email';

export type ScheduledFixtureScenario =
  | 'empty'
  | 'single'
  | 'multiple'
  | 'long-email'
  | 'long-subject'
  | 'long'
  | 'loading'
  | 'error';

const SINGLE_RECORD: ScheduledEmail[] = [
  {
    id: 'dev-fixture-1',
    recipientEmail: 'john.smith@acme.example',
    subject: 'Meeting follow-up - Scheduled',
    bodyPreview: 'Hi John, just wanted to follow up on our meeting...',
    scheduledAt: '2026-12-01T09:15:12.000Z',
    status: 'scheduled',
    isStarred: false,
  },
];

const LONG_EMAIL_RECORDS: ScheduledEmail[] = [
  {
    id: 'dev-fixture-long-email-1',
    recipientEmail:
      'alexandra.christopher.montgomery.operations.lead@global-enterprise-partnerships.subdomain.example.com',
    subject: 'Q1 partnership timeline confirmation',
    bodyPreview: 'Sharing the updated schedule for next Tuesday...',
    scheduledAt: '2026-12-03T14:30:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-long-email-2',
    recipientEmail:
      'procurement.vendor.onboarding.notifications+emea-region-2026@international-logistics-corp.example.org',
    subject: 'Vendor registration documents attached',
    bodyPreview: 'Please review the compliance summary before Friday...',
    scheduledAt: '2026-12-04T10:05:45.000Z',
    status: 'queued',
    isStarred: true,
  },
];

const LONG_SUBJECT_RECORDS: ScheduledEmail[] = [
  {
    id: 'dev-fixture-long-subject-1',
    recipientEmail: 'olive@domain.example',
    subject:
      'Comprehensive Enterprise Onboarding Checklist, Implementation Milestones, Security Review Notes, and Final Sign-Off Schedule for Q1 Rollout Across Regional Teams',
    bodyPreview:
      'Hi Olive, please find the complete checklist and scheduling notes for each regional deployment group...',
    scheduledAt: '2026-12-03T20:15:12.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-long-subject-2',
    recipientEmail: 'sarah.wilson@company.example',
    subject:
      'Follow-up on Multi-Department Migration Plan Including Infrastructure Cutover Windows, Fallback Procedures, and Stakeholder Communication Templates',
    bodyPreview:
      'Sharing the finalized runbook ahead of our Thursday sync...',
    scheduledAt: '2026-12-05T11:45:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
];

const MULTIPLE_RECORDS: ScheduledEmail[] = [
  ...SINGLE_RECORD,
  {
    id: 'dev-fixture-2',
    recipientEmail: 'olive@domain.example',
    subject: "Ramit, great to meet you - you'll love it",
    bodyPreview: 'Hi Olive, just wanted to follow up on our meeting...',
    scheduledAt: '2026-12-03T20:15:12.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  ...LONG_EMAIL_RECORDS,
  ...LONG_SUBJECT_RECORDS,
  {
    id: 'dev-fixture-3',
    recipientEmail: 'priya.nair@northstar.example',
    subject: 'Product walkthrough deck & recording',
    bodyPreview: 'Here is the link to the walkthrough we discussed...',
    scheduledAt: '2026-12-06T08:00:00.000Z',
    status: 'scheduled',
    isStarred: true,
  },
  {
    id: 'dev-fixture-4',
    recipientEmail: 'david.chen@veritas.example',
    subject: 'Invoice #4082 reminder',
    bodyPreview: 'Friendly reminder regarding the upcoming invoice due date...',
    scheduledAt: '2026-12-06T09:30:00.000Z',
    status: 'sending',
    isStarred: false,
  },
  {
    id: 'dev-fixture-5',
    recipientEmail: 'maya.patel@studio.example',
    subject: 'Design review feedback notes',
    bodyPreview: 'Captured all layout notes from this morning’s review...',
    scheduledAt: '2026-12-07T13:20:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-6',
    recipientEmail: 'ops@cloudgrid.example',
    subject: 'SMTP relay rate limit check',
    bodyPreview: 'Confirming our hourly dispatch ceiling for next week...',
    scheduledAt: '2026-12-07T15:45:30.000Z',
    status: 'failed',
    isStarred: false,
  },
  {
    id: 'dev-fixture-7',
    recipientEmail: 'hannah.brooks@ledger.example',
    subject: 'Contract renewal summary',
    bodyPreview: 'Attached is the redlined renewal agreement for review...',
    scheduledAt: '2026-12-08T10:10:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-8',
    recipientEmail: 'liam.oconnor@foundry.example',
    subject: 'Weekly campaign cadence update',
    bodyPreview: 'Updating the batch interval to 30 seconds between sends...',
    scheduledAt: '2026-12-08T16:00:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-9',
    recipientEmail: 'elena.rossi@atelier.example',
    subject: 'Intro call confirmation',
    bodyPreview: 'Looking forward to speaking with your team on Wednesday...',
    scheduledAt: '2026-12-09T11:00:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-10',
    recipientEmail: 'marcus.wright@harbor.example',
    subject: 'Release notes draft v2.4',
    bodyPreview: 'Please check the API changelog section before publishing...',
    scheduledAt: '2026-12-09T17:30:00.000Z',
    status: 'cancelled',
    isStarred: false,
  },
  {
    id: 'dev-fixture-11',
    recipientEmail: 'claire.dubois@meridian.example',
    subject: 'Customer advisory board invitation',
    bodyPreview: 'We would love to include you in our January roundtable...',
    scheduledAt: '2026-12-10T09:00:00.000Z',
    status: 'scheduled',
    isStarred: true,
  },
  {
    id: 'dev-fixture-12',
    recipientEmail: 'arjun.mehta@vertex.example',
    subject: 'API webhook verification checklist',
    bodyPreview: 'Confirming signing secret rotation and retry backoff...',
    scheduledAt: '2026-12-10T14:15:00.000Z',
    status: 'scheduled',
    isStarred: false,
  },
];

export function isValidFixtureScenario(
  value: string | null
): value is ScheduledFixtureScenario {
  return (
    value === 'empty' ||
    value === 'single' ||
    value === 'multiple' ||
    value === 'long-email' ||
    value === 'long-subject' ||
    value === 'long' ||
    value === 'loading' ||
    value === 'error'
  );
}

export function getDevScheduledEmailsFixture(
  scenario: ScheduledFixtureScenario
): ScheduledEmail[] {
  switch (scenario) {
    case 'empty':
      return [];
    case 'single':
      return SINGLE_RECORD;
    case 'long-email':
      return LONG_EMAIL_RECORDS;
    case 'long-subject':
      return LONG_SUBJECT_RECORDS;
    case 'long':
      return [...LONG_EMAIL_RECORDS, ...LONG_SUBJECT_RECORDS];
    case 'multiple':
    default:
      return MULTIPLE_RECORDS;
  }
}
