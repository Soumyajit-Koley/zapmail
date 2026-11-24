import { useContext } from 'react';
import {
  EmailMailboxContext,
  type EmailMailboxContextValue,
} from '@/features/email-mailbox/EmailMailboxContext';

export function useEmailMailbox(): EmailMailboxContextValue {
  const context = useContext(EmailMailboxContext);

  if (!context) {
    throw new Error(
      'useEmailMailbox must be used within an EmailMailboxProvider.'
    );
  }

  return context;
}
