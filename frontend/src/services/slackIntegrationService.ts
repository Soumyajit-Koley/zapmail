import { authService } from '@/services/authService';

export interface SlackConnectionSummary {
  id: string;
  workspaceId: string;
  workspaceName: string;
  defaultChannelId: string | null;
  defaultChannelName: string | null;
  webhookConfigurationUrl: string | null;
  scopes: string;
  status: 'ACTIVE' | 'REVOKED' | 'ERROR';
  lastError: string | null;
  disconnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SlackConnectionStatusResponse {
  connected: boolean;
  connection: SlackConnectionSummary | null;
}

export class SlackIntegrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SlackIntegrationError';
  }
}

const ENDPOINTS = {
  connect: '/api/v1/integrations/slack/connect',
  status: '/api/v1/integrations/slack/status',
  disconnect: '/api/v1/integrations/slack/disconnect',
} as const;

function getBaseUrl(): string {
  if (import.meta.env.DEV) return '';
  const configured = import.meta.env.VITE_API_BASE_URL?.trim() ?? '';
  if (!configured) {
    throw new SlackIntegrationError(
      'The backend is not configured. Set VITE_API_BASE_URL before connecting Slack.',
    );
  }
  return configured.replace(/\/+$/, '');
}

async function responseMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.json()) as {
      message?: unknown;
      error?: { message?: unknown };
    };
    if (typeof payload.message === 'string') return payload.message;
    if (typeof payload.error?.message === 'string') return payload.error.message;
  } catch {
    // Use the safe fallback when the backend returns non-JSON content.
  }
  return fallback;
}

export const slackIntegrationService = {
  startConnect(returnTo = '/dashboard/settings/integrations'): void {
    const baseUrl = getBaseUrl();
    const query = new URLSearchParams({ returnTo });
    window.location.assign(`${baseUrl}${ENDPOINTS.connect}?${query.toString()}`);
  },

  async getStatus(signal?: AbortSignal): Promise<SlackConnectionStatusResponse> {
    let response: Response;
    try {
      response = await fetch(`${getBaseUrl()}${ENDPOINTS.status}`, {
        method: 'GET',
        credentials: 'include',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new SlackIntegrationError('Unable to reach the backend to check Slack status.');
    }

    if (!response.ok) {
      throw new SlackIntegrationError(
        await responseMessage(response, 'Could not load the Slack connection status.'),
      );
    }

    const payload = (await response.json()) as {
      success?: unknown;
      data?: Partial<SlackConnectionStatusResponse>;
    };
    if (
      payload.success !== true ||
      typeof payload.data?.connected !== 'boolean' ||
      !(payload.data.connection === null || typeof payload.data.connection === 'object')
    ) {
      throw new SlackIntegrationError('The backend returned an invalid Slack connection status.');
    }

    return payload.data as SlackConnectionStatusResponse;
  },

  async disconnect(): Promise<void> {
    const csrfToken = authService.getCsrfToken();
    if (!csrfToken) {
      throw new SlackIntegrationError('Your session needs verification. Please sign in again.');
    }

    let response: Response;
    try {
      response = await fetch(`${getBaseUrl()}${ENDPOINTS.disconnect}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': csrfToken,
        },
      });
    } catch {
      throw new SlackIntegrationError('Unable to reach the backend to disconnect Slack.');
    }

    if (!response.ok) {
      throw new SlackIntegrationError(
        await responseMessage(response, 'Could not disconnect the Slack workspace.'),
      );
    }
  },
};
