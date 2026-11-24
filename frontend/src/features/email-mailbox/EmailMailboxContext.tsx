import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { emailDetailService } from '@/services/emailDetailService';
import type {
  ArchivedEmailItem,
  EmailDetail,
  EmailDetailService,
  EmailMailboxSource,
} from '@/types/emailDetail';

const STORAGE_KEY = 'zapmail.mailbox.state.v1';

interface PersistedMailboxState {
  deletedIds: string[];
  archivedEmails: ArchivedEmailItem[];
  starredOverrides: Record<string, boolean>;
}

export interface EmailMailboxContextValue {
  deletedIds: ReadonlySet<string>;
  archivedIds: ReadonlySet<string>;
  archivedEmails: readonly ArchivedEmailItem[];
  starredOverrides: Readonly<Record<string, boolean>>;
  isArchived: (emailId: string) => boolean;
  isDeleted: (emailId: string) => boolean;
  getStarredState: (emailId: string, fallback?: boolean) => boolean;
  toggleStar: (emailId: string, currentStarred: boolean) => Promise<boolean>;
  archiveEmail: (
    email: EmailDetail,
    sourceMailbox?: EmailMailboxSource
  ) => Promise<void>;
  unarchiveEmail: (emailId: string) => Promise<EmailMailboxSource>;
  deleteEmail: (emailId: string) => Promise<void>;
}

export const EmailMailboxContext =
  createContext<EmailMailboxContextValue | null>(null);

function loadInitialState(): PersistedMailboxState {
  if (typeof window === 'undefined') {
    return { deletedIds: [], archivedEmails: [], starredOverrides: {} };
  }

  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { deletedIds: [], archivedEmails: [], starredOverrides: {} };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedMailboxState>;
    return {
      deletedIds: Array.isArray(parsed.deletedIds)
        ? parsed.deletedIds.filter((id): id is string => typeof id === 'string')
        : [],
      archivedEmails: Array.isArray(parsed.archivedEmails)
        ? parsed.archivedEmails.filter(
            (item): item is ArchivedEmailItem =>
              typeof item === 'object' &&
              item !== null &&
              typeof item.id === 'string' &&
              typeof item.subject === 'string'
          )
        : [],
      starredOverrides:
        typeof parsed.starredOverrides === 'object' &&
        parsed.starredOverrides !== null
          ? parsed.starredOverrides
          : {},
    };
  } catch {
    return { deletedIds: [], archivedEmails: [], starredOverrides: {} };
  }
}

export interface EmailMailboxProviderProps {
  children: ReactNode;
  service?: EmailDetailService;
}

export function EmailMailboxProvider({
  children,
  service = emailDetailService,
}: EmailMailboxProviderProps) {
  const [deletedIdList, setDeletedIdList] = useState<string[]>(
    () => loadInitialState().deletedIds
  );
  const [archivedEmails, setArchivedEmails] = useState<ArchivedEmailItem[]>(
    () => loadInitialState().archivedEmails
  );
  const [starredOverrides, setStarredOverrides] = useState<
    Record<string, boolean>
  >(() => loadInitialState().starredOverrides);

  useEffect(() => {
    try {
      const payload: PersistedMailboxState = {
        deletedIds: deletedIdList,
        archivedEmails,
        starredOverrides,
      };
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or private-mode restrictions
    }
  }, [deletedIdList, archivedEmails, starredOverrides]);

  const deletedIds = useMemo(() => new Set(deletedIdList), [deletedIdList]);

  const archivedIds = useMemo(
    () => new Set(archivedEmails.map((item) => item.id)),
    [archivedEmails]
  );

  const isArchived = useCallback(
    (emailId: string) => archivedIds.has(emailId),
    [archivedIds]
  );

  const isDeleted = useCallback(
    (emailId: string) => deletedIds.has(emailId),
    [deletedIds]
  );

  const getStarredState = useCallback(
    (emailId: string, fallback = false): boolean => {
      const override = starredOverrides[emailId];
      return typeof override === 'boolean' ? override : fallback;
    },
    [starredOverrides]
  );

  const toggleStar = useCallback(
    async (emailId: string, currentStarred: boolean): Promise<boolean> => {
      const nextStarred = !currentStarred;

      setStarredOverrides((prev) => ({ ...prev, [emailId]: nextStarred }));
      setArchivedEmails((prev) =>
        prev.map((item) =>
          item.id === emailId ? { ...item, isStarred: nextStarred } : item
        )
      );

      try {
        await service.toggleStar(emailId, nextStarred);
        return nextStarred;
      } catch (err) {
        // Revert optimistic update if backend call fails
        setStarredOverrides((prev) => ({ ...prev, [emailId]: currentStarred }));
        setArchivedEmails((prev) =>
          prev.map((item) =>
            item.id === emailId ? { ...item, isStarred: currentStarred } : item
          )
        );
        throw err;
      }
    },
    [service]
  );

  const archiveEmail = useCallback(
    async (
      email: EmailDetail,
      sourceMailbox?: EmailMailboxSource
    ): Promise<void> => {
      await service.archiveEmail(email.id);

      const resolvedSource: EmailMailboxSource =
        sourceMailbox ?? (email.status === 'sent' ? 'sent' : 'scheduled');

      const resolvedStarred =
        typeof starredOverrides[email.id] === 'boolean'
          ? Boolean(starredOverrides[email.id])
          : email.isStarred;

      const archivedRecord: ArchivedEmailItem = {
        ...email,
        isStarred: resolvedStarred,
        archivedAt: new Date().toISOString(),
        sourceMailbox: resolvedSource,
      };

      setDeletedIdList((prev) => prev.filter((id) => id !== email.id));
      setArchivedEmails((prev) => {
        const filtered = prev.filter((item) => item.id !== email.id);
        return [archivedRecord, ...filtered];
      });
    },
    [service, starredOverrides]
  );

  const unarchiveEmail = useCallback(
    async (emailId: string): Promise<EmailMailboxSource> => {
      const existing = archivedEmails.find((item) => item.id === emailId);
      const returnMailbox: EmailMailboxSource =
        existing?.sourceMailbox ?? 'scheduled';

      setArchivedEmails((prev) => prev.filter((item) => item.id !== emailId));
      return returnMailbox;
    },
    [archivedEmails]
  );

  const deleteEmail = useCallback(
    async (emailId: string): Promise<void> => {
      await service.deleteEmail(emailId);

      setArchivedEmails((prev) => prev.filter((item) => item.id !== emailId));
      setDeletedIdList((prev) =>
        prev.includes(emailId) ? prev : [...prev, emailId]
      );
    },
    [service]
  );

  const value = useMemo<EmailMailboxContextValue>(
    () => ({
      deletedIds,
      archivedIds,
      archivedEmails,
      starredOverrides,
      isArchived,
      isDeleted,
      getStarredState,
      toggleStar,
      archiveEmail,
      unarchiveEmail,
      deleteEmail,
    }),
    [
      deletedIds,
      archivedIds,
      archivedEmails,
      starredOverrides,
      isArchived,
      isDeleted,
      getStarredState,
      toggleStar,
      archiveEmail,
      unarchiveEmail,
      deleteEmail,
    ]
  );

  return (
    <EmailMailboxContext.Provider value={value}>
      {children}
    </EmailMailboxContext.Provider>
  );
}
