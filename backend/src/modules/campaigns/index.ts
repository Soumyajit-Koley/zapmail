export { campaignsRouter } from './campaign.routes';
export {
  computeEffectiveDelayMs,
  computeRecipientScheduledAt,
  normalizeAndDeduplicateRecipients,
  scheduleEmailCampaign,
} from './campaign.service';
export {
  getTenantCampaignDetailById,
  listTenantCampaigns,
  type CampaignDetailEmailsQuery,
  type CampaignStatusBreakdown,
  type ListCampaignsQuery,
} from './campaignQuery.service';
export type {
  ScheduleCampaignExecutionResult,
  ScheduleCampaignInput,
  ScheduleCampaignResponseData,
} from './campaign.types';
