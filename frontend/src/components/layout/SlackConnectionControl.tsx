import { useEffect, useState } from 'react';
import { MessageSquare, Unplug } from 'lucide-react';
import { authService } from '@/services/authService';

interface SlackConnectionState {
  connected: boolean;
  oauthConfigured: boolean;
  workspaceName: string | null;
  channelName: string | null;
  error: string | null;
}

interface SlackStatusPayload {
  success?: unknown;
  data?: {
    connected?: unknown;
    oauthConfigured?: unknown;
    connection?: {
      workspaceName?: unknown;
      defaultChannelName?: unknown;
    } | null;
  };
}

function getApiBaseUrl(): string {
  if (import.meta.env.DEV) return '';
  return import.meta.env.VITE_API_BASE_URL?.trim().replace(/\/+$/, '') ?? '';
}

async function getErrorMessage(response: Response): Promise<string> {
  try {
    const payload = (await response.json()) as {
      message?: unknown;
      error?: { message?: unknown };
    };
    if (typeof payload.message === 'string') return payload.message;
    if (typeof payload.error?.message === 'string') {
      return payload.error.message;
    }
  } catch {
    // Use the status-based fallback for non-JSON responses.
  }
  return `Slack request failed (${response.status}).`;
}

export interface SlackConnectionControlProps {
  isPreviewMode: boolean;
}

export function SlackConnectionControl({
  isPreviewMode,
}: SlackConnectionControlProps) {
  const [connection, setConnection] = useState<SlackConnectionState>({
    connected: false,
    oauthConfigured: false,
    workspaceName: null,
    channelName: null,
    error: null,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isDisconnecting, setIsDisconnecting] = useState(false);

  useEffect(() => {
    if (isPreviewMode) return;

    const controller = new AbortController();
    let isActive = true;

    const loadStatus = async () => {
      try {
        const response = await fetch(
          `${getApiBaseUrl()}/api/v1/integrations/slack/status`,
          {
            credentials: 'include',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          }
        );

        if (!response.ok) {
          throw new Error(await getErrorMessage(response));
        }

        const payload = (await response.json()) as SlackStatusPayload;
        if (
          payload.success !== true ||
          typeof payload.data?.connected !== 'boolean' ||
          typeof payload.data.oauthConfigured !== 'boolean'
        ) {
          throw new Error('Slack returned an invalid connection status.');
        }

        if (!isActive) return;
        const slackConnection = payload.data.connection;
        setConnection({
          connected: payload.data.connected,
          oauthConfigured: payload.data.oauthConfigured,
          workspaceName:
            typeof slackConnection?.workspaceName === 'string'
              ? slackConnection.workspaceName
              : null,
          channelName:
            typeof slackConnection?.defaultChannelName === 'string'
              ? slackConnection.defaultChannelName
              : null,
          error: null,
        });
      } catch (error) {
        if (!isActive || controller.signal.aborted) return;
        setConnection((current) => ({
          ...current,
          error:
            error instanceof Error
              ? error.message
              : 'Unable to load Slack connection status.',
        }));
      } finally {
        if (isActive) setIsLoading(false);
      }
    };

    void loadStatus();
    return () => {
      isActive = false;
      controller.abort();
    };
  }, [isPreviewMode]);

  if (isPreviewMode) return null;

  const handleConnect = () => {
    const returnTo = `${window.location.pathname}${window.location.search}`;
    const connectUrl = new URL(
      `${getApiBaseUrl()}/api/v1/integrations/slack/connect`,
      window.location.origin
    );
    connectUrl.searchParams.set('returnTo', returnTo);
    window.location.assign(connectUrl.toString());
  };

  const handleDisconnect = async () => {
    const csrfToken = authService.getCsrfToken();
    if (!csrfToken) {
      setConnection((current) => ({
        ...current,
        error: 'Your session needs to be refreshed before disconnecting Slack.',
      }));
      return;
    }

    setIsDisconnecting(true);
    setConnection((current) => ({ ...current, error: null }));
    try {
      const response = await fetch(
        `${getApiBaseUrl()}/api/v1/integrations/slack/disconnect`,
        {
          method: 'DELETE',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'X-CSRF-Token': csrfToken,
          },
        }
      );
      if (!response.ok) throw new Error(await getErrorMessage(response));
      setConnection((current) => ({
        ...current,
        connected: false,
        workspaceName: null,
        channelName: null,
      }));
    } catch (error) {
      setConnection((current) => ({
        ...current,
        error:
          error instanceof Error ? error.message : 'Unable to disconnect Slack.',
      }));
    } finally {
      setIsDisconnecting(false);
    }
  };

  return (
    <div className="mt-auto border-t border-[var(--zm-border-subtle)] pt-3">
      {connection.connected ? (
        <div className="flex items-center gap-2.5 px-3 py-2">
          <MessageSquare
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className="shrink-0 text-[var(--zm-color-primary)]"
          />
          <div className="min-w-0 flex-1">
            <p className="truncate text-[12.5px] font-medium text-[var(--zm-text-primary)]">
              {connection.workspaceName ?? 'Slack connected'}
            </p>
            {connection.channelName ? (
              <p className="truncate text-[11px] text-[var(--zm-text-muted)]">
                {connection.channelName}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            disabled={isDisconnecting}
            onClick={() => void handleDisconnect()}
            aria-label="Disconnect Slack"
            title="Disconnect Slack"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-[var(--zm-text-muted)] hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)] disabled:opacity-50"
          >
            <Unplug size={15} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      ) : isLoading ? (
        <p className="px-3 py-2 text-[12px] text-[var(--zm-text-muted)]">
          Checking Slack connection...
        </p>
      ) : connection.oauthConfigured ? (
        <button
          type="button"
          onClick={handleConnect}
          className="flex h-10 w-full items-center gap-2.5 rounded-[var(--zm-radius-md)] px-3 text-[13px] font-medium text-[var(--zm-text-secondary)] transition-colors hover:bg-[var(--zm-bg-surface-subtle)] hover:text-[var(--zm-text-primary)]"
        >
          <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" />
          <span>Connect Slack</span>
        </button>
      ) : (
        <p className="px-3 py-2 text-[12px] text-[var(--zm-text-muted)]">
          Slack OAuth is not configured
        </p>
      )}

      {connection.error ? (
        <p role="alert" className="px-3 pb-2 text-[11px] text-[var(--zm-color-danger)]">
          {connection.error}
        </p>
      ) : null}
    </div>
  );
}