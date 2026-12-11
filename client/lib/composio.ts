import { apiFetch } from './api.ts';

export type ComposioToolkit = 'github' | 'cloudflare';

export interface ComposioToolkitStatus {
  toolkit: ComposioToolkit;
  connected: boolean;
  status: string;
  accountId?: string;
  authConfigId?: string;
  authConfigConfigured: boolean;
}

export interface ComposioStatusSnapshot {
  configured: boolean;
  userId: string;
  callbackUrl: string;
  github: ComposioToolkitStatus;
  cloudflare: ComposioToolkitStatus;
}

export interface ComposioToolItem {
  slug: string;
  name: string;
  description: string;
  toolkit: ComposioToolkit;
}

export function fetchComposioStatus(authToken: string | null): Promise<ComposioStatusSnapshot> {
  return apiFetch<ComposioStatusSnapshot>('/api/composio/status', authToken);
}

export function disconnectComposioAccountClient(
  authToken: string | null,
  accountId: string
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>('/api/composio/disconnect', authToken, {
    method: 'POST',
    body: JSON.stringify({ account_id: accountId }),
  });
}

export function listComposioToolsClient(
  authToken: string | null,
  toolkit: ComposioToolkit,
  search = ''
): Promise<{ ok: boolean; tools: ComposioToolItem[]; error?: string }> {
  const qs = new URLSearchParams({ toolkit });
  if (search.trim()) qs.set('search', search.trim());
  return apiFetch<{ ok: boolean; tools: ComposioToolItem[]; error?: string }>(
    `/api/composio/tools?${qs.toString()}`,
    authToken
  );
}

export function executeComposioToolClient(
  authToken: string | null,
  toolSlug: string,
  args: Record<string, unknown>
): Promise<{ ok: boolean; data?: unknown; raw?: string; error?: string }> {
  return apiFetch<{ ok: boolean; data?: unknown; raw?: string; error?: string }>(
    '/api/composio/execute',
    authToken,
    {
      method: 'POST',
      body: JSON.stringify({ tool_slug: toolSlug, arguments: args }),
    }
  );
}

export interface StartComposioPopupOptions {
  toolkit: ComposioToolkit;
  authToken: string | null;
  onSuccess: () => void | Promise<void>;
  onError: (message: string) => void;
  onSettled?: () => void;
}

/**
 * Initiates a Composio Connect Link popup directly on the external authorization URL.
 * Validates exact same-origin postMessage events and polls popup.closed so COOP or manual closure
 * recovers cleanly and re-checks server connection status.
 */
export async function launchComposioConnectPopup({
  toolkit,
  authToken,
  onSuccess,
  onError,
  onSettled,
}: StartComposioPopupOptions): Promise<() => void> {
  let settled = false;
  let timer: number | null = null;
  let popup: Window | null = null;

  const cleanup = () => {
    window.removeEventListener('message', handleMessage);
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };

  const finish = () => {
    if (settled) return;
    settled = true;
    cleanup();
    onSettled?.();
  };

  const handleMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    if (popup && event.source && event.source !== popup) return;
    const payload = event.data as { type?: string; toolkit?: string; error?: string } | null;
    if (!payload || typeof payload !== 'object') return;
    if (payload.toolkit && payload.toolkit !== toolkit) return;

    if (payload.type === 'COMPOSIO_AUTH_SUCCESS') {
      cleanup();
      try {
        popup?.close();
      } catch {
        // Ignore cross-window close restrictions
      }
      Promise.resolve(onSuccess()).finally(finish);
      return;
    }

    if (payload.type === 'COMPOSIO_AUTH_ERROR') {
      cleanup();
      try {
        popup?.close();
      } catch {
        // Ignore cross-window close restrictions
      }
      onError(payload.error || 'Composio authorization failed.');
      finish();
    }
  };

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }

    const res = await fetch('/api/composio/connect', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ toolkit }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      redirectUrl?: string;
      error?: string;
    };

    if (!res.ok || !data.redirectUrl) {
      onError(data.error || `Failed to create Composio Connect Link (${res.status}).`);
      finish();
      return cleanup;
    }

    popup = window.open(
      data.redirectUrl,
      `composio_connect_${toolkit}`,
      'width=640,height=740,scrollbars=yes,resizable=yes'
    );

    if (!popup) {
      onError('Pop-up blocked by browser. Allow pop-ups for this site and click Connect again.');
      finish();
      return cleanup;
    }

    window.addEventListener('message', handleMessage);

    timer = window.setInterval(() => {
      if (!popup || popup.closed) {
        cleanup();
        fetchComposioStatus(authToken)
          .then((snap) => {
            if (snap[toolkit]?.connected) {
              return Promise.resolve(onSuccess());
            }
            return undefined;
          })
          .catch(() => {})
          .finally(finish);
      }
    }, 400);
  } catch (err) {
    onError(err instanceof Error ? err.message : String(err));
    finish();
  }

  return cleanup;
}
