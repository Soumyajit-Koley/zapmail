export { sendersRouter } from './sender.routes';
export {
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
export { classifySmtpError, SmtpDeliveryError } from './smtpErrors';
export type {
  CreateSenderInput,
  DecryptedSmtpConfig,
  DispatchEmailPayload,
  DispatchEmailResult,
  PublicSenderAccount,
} from './sender.types';
