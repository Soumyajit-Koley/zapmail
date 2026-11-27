import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  PlugZap,
  RefreshCw,
  Slack,
  Unplug,
} from 'lucide-react';
import { Button } from '@/components/ui';
import {
  slackIntegrationService,
  type SlackConnectionStatusResponse,
} from '@/services/slackIntegrationService';

type Notice = { kind: 'success' | 'error' | 'info'; message: string } | null;

export function SlackIntegrationsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<SlackConnectionStatusResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);

  const loadStatus = useCallback(async (signal?: AbortSignal) => {
    try {
      const nextStatus = await slackIntegrationService.getStatus(signal);
      setStatus(nextStatus);
      setNotice((current) => (current?.kind === 'error' ? current : null));
    } catch (error) {
      if (!signal?.aborted) {
        setNotice({
          kind: 'error',
          message: error instanceof Error ? error.message : 'Unable to load Slack status.',
        });
      }
    } finally {
      if (!signal?.aborted) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => controller.abort();
  }, [loadStatus]);

  useEffect(() => {
    const result = searchParams.get('slack');
    if (!result) return;

    if (result === 'connected') {
      const workspace = searchParams.get('workspace');
      setNotice({
        kind: 'success',
        message: workspace ? `Connected to ${workspace}.` : 'Slack workspace connected successfully.',
      });
      void loadStatus();
    } else if (result === 'error') {
      const reason = searchParams.get('reason');
      setNotice({
        kind: 'error',
        message:
          reason === 'access_denied'
            ? 'Slack authorization was cancelled. Your existing connection was not changed.'
            : 'Slack could not be connected. Check the Slack app configuration and try again.',
      });
    }

    const cleaned = new URLSearchParams(searchParams);
    cleaned.delete('slack');
    cleaned.delete('workspace');
    cleaned.delete('reason');
    setSearchParams(cleaned, { replace: true });
  }, [loadStatus, searchParams, setSearchParams]);

  const handleConnect = () => {
    setIsConnecting(true);
    setNotice(null);
    try {
      slackIntegrationService.startConnect('/dashboard/settings/integrations');
    } catch (error) {
      setIsConnecting(false);
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not start Slack authorization.',
      });
    }
  };

  const handleDisconnect = async () => {
    setIsDisconnecting(true);
    setNotice(null);
    try {
      await slackIntegrationService.disconnect();
      await loadStatus();
      setNotice({ kind: 'success', message: 'Slack has been disconnected from this workspace.' });
    } catch (error) {
      setNotice({
        kind: 'error',
        message: error instanceof Error ? error.message : 'Could not disconnect Slack.',
      });
    } finally {
      setIsDisconnecting(false);
    }
  };

  const connection = status?.connection;
  const connected = status?.connected === true;
  const needsReconnect = Boolean(connection && !connected);

  return (
    <section className="mx-auto w-full max-w-4xl space-y-6 py-2.5">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--zm-text-muted)]">
          Workspace settings
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--zm-text-primary)]">
          Integrations
        </h1>
        <p className="max-w-2xl text-sm leading-6 text-[var(--zm-text-secondary)]">
          Connect external services that help your team monitor email delivery and operational events.
        </p>
      </header>

      {notice ? (
        <div
          role="status"
          className={`flex items-start gap-3 rounded-xl border p-4 text-sm ${
            notice.kind === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : notice.kind === 'error'
                ? 'border-rose-200 bg-rose-50 text-rose-900'
                : 'border-[var(--zm-border-subtle)] bg-[var(--zm-bg-surface)] text-[var(--zm-text-secondary)]'
          }`}
        >
          {notice.kind === 'success' ? (
            <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
          ) : (
            <AlertCircle size={18} className="mt-0.5 shrink-0" />
          )}
          <span>{notice.message}</span>
        </div>
      ) : null}

      <article className="overflow-hidden rounded-2xl border border-[var(--zm-border-subtle)] bg-[var(--zm-bg-surface)] shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--zm-border-subtle)] p-5 sm:p-6">
          <div className="flex min-w-0 items-center gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#4A154B]/10 text-[#4A154B]">
              <Slack size={27} strokeWidth={1.8} />
            </div>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[var(--zm-text-primary)]">Slack</h2>
              <p className="mt-1 text-sm text-[var(--zm-text-secondary)]">
                Receive sender rate-limit alerts in a Slack channel.
              </p>
            </div>
          </div>
          {isLoading ? (
            <span className="inline-flex items-center gap-2 text-xs text-[var(--zm-text-muted)]">
              <Loader2 size={14} className="animate-spin" /> Checking connection
            </span>
          ) : connected ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 size={14} /> Connected
            </span>
          ) : needsReconnect ? (
            <span className="rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800">
              Reconnection required
            </span>
          ) : (
            <span className="rounded-full bg-[var(--zm-bg-surface-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--zm-text-secondary)]">
              Not connected
            </span>
          )}
        </div>

        <div className="space-y-5 p-5 sm:p-6">
          {isLoading ? (
            <div className="flex items-center gap-2 py-3 text-sm text-[var(--zm-text-secondary)]">
              <Loader2 size={16} className="animate-spin" /> Loading Slack connection...
            </div>
          ) : connected && connection ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="rounded-xl bg-[var(--zm-bg-surface-subtle)] p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-[var(--zm-text-muted)]">
                  Workspace
                </p>
                <p className="mt-2 text-sm font-semibold text-[var(--zm-text-primary)]">
                  {connection.workspaceName}
                </p>
                <p className="mt-1 text-xs text-[var(--zm-text-secondary)]">{connection.workspaceId}</p>
              </div>
              <div className="rounded-xl bg-[var(--zm-bg-surface-subtle)] p-4">
                <p className="text-xs font-medium uppercase tracking-wide text-[var(--zm-text-muted)]">
                  Notification channel
                </p>
                <p className="mt-2 text-sm font-semibold text-[var(--zm-text-primary)]">
                  {connection.defaultChannelName || 'Selected during Slack authorization'}
                </p>
                {connection.defaultChannelId ? (
                  <p className="mt-1 text-xs text-[var(--zm-text-secondary)]">
                    {connection.defaultChannelId}
                  </p>
                ) : null}
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-[var(--zm-bg-surface-subtle)] p-4">
              <p className="text-sm font-medium text-[var(--zm-text-primary)]">
                {needsReconnect ? 'Your Slack connection needs attention.' : 'Connect a Slack workspace'}
              </p>
              <p className="mt-1 max-w-2xl text-sm leading-6 text-[var(--zm-text-secondary)]">
                When a sender reaches its hourly sending limit, ZapMail can post an alert with the sender, quota, current window, pending email count, and next eligible sending window. Email recipients and message bodies are never included.
              </p>
              {connection?.lastError ? (
                <p className="mt-3 text-xs text-rose-700">{connection.lastError}</p>
              ) : null}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={isLoading || isConnecting || isDisconnecting}
              onClick={handleConnect}
              leftIcon={isConnecting ? <Loader2 size={16} className="animate-spin" /> : <PlugZap size={16} />}
            >
              {connected ? 'Reconnect Slack' : 'Connect Slack'}
            </Button>
            {connected ? (
              <Button
                type="button"
                variant="ghost"
                size="md"
                disabled={isDisconnecting || isConnecting}
                onClick={() => void handleDisconnect()}
                leftIcon={isDisconnecting ? <Loader2 size={16} className="animate-spin" /> : <Unplug size={16} />}
              >
                {isDisconnecting ? 'Disconnecting...' : 'Disconnect'}
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="md"
              disabled={isLoading || isConnecting || isDisconnecting}
              onClick={() => void loadStatus()}
              leftIcon={<RefreshCw size={15} />}
            >
              Refresh status
            </Button>
            {connected && connection?.webhookConfigurationUrl ? (
              <a
                href={connection.webhookConfigurationUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--zm-text-secondary)] hover:text-[var(--zm-text-primary)]"
              >
                Slack app settings <ExternalLink size={13} />
              </a>
            ) : null}
          </div>

          {/* <p className="text-xs leading-5 text-[var(--zm-text-muted)]">
            Workspace owners and admins can connect or disconnect Slack. Disconnecting Slack does not pause email scheduling, SMTP delivery, or rate limiting. Alerts are skipped until a workspace is connected again.
          </p> */}
        </div>
      </article>
    </section>
  );
}
