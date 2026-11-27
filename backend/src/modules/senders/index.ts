export { sendersRouter } from './sender.routes';
export {
  createTenantDemoSender,
  createTenantSender,
  deleteOrDisconnectTenantSender,
  getDecryptedSenderSmtpConfig,
  getTenantSenderById,
  listTenantSenders,
  markSenderAuthError,
  updateSenderActivationStatus,
  verifyExistingSenderConnection,
} from './sender.service';
export { dispatchEmailViaSender } from './smtpDelivery.service';
export {
  SenderTransportPool,
  senderTransportPool,
  verifySmtpConnection,
} from './senderTransportPool';
export {
  classifySmtpError,
  classifySmtpRecipientResult,
  extractSmtpResponseCode,
  SmtpDeliveryError,
} from './smtpErrors';
export type {
  CreateDemoSenderInput,
  CreateSenderInput,
  DecryptedSmtpConfig,
  DispatchEmailPayload,
  DispatchEmailResult,
  PublicSenderAccount,
} from './sender.types';
