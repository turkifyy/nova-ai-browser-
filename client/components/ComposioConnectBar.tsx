import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  PlugZap,
  RefreshCw,
  Unplug,
} from 'lucide-react';
import {
  type ComposioStatusSnapshot,
  type ComposioToolkit,
  disconnectComposioAccountClient,
  fetchComposioStatus,
  launchComposioConnectPopup,
} from '../lib/composio.ts';
import { AlertBanner, Button, Surface } from './ui/Primitives.tsx';

interface ComposioConnectBarProps {
  toolkit: ComposioToolkit;
  authToken: string | null;
  onConnectionChange?: (connected: boolean, snapshot: ComposioStatusSnapshot) => void;
}

export const ComposioConnectBar: React.FC<ComposioConnectBarProps> = ({
  toolkit,
  authToken,
  onConnectionChange,
}) => {
  const [snapshot, setSnapshot] = useState<ComposioStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState<'connect' | 'disconnect' | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedCb, setCopiedCb] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  const label = toolkit === 'github' ? 'GitHub' : 'Cloudflare';
  const runtimeCallbackUri =
    typeof window !== 'undefined'
      ? `${window.location.origin}/auth/composio/callback`
      : snapshot?.callbackUrl || '';

  const refreshStatus = useCallback(
    async (notify = false) => {
      if (!authToken) return;
      setErrorMsg(null);
      setLoading(true);
      try {
        const snap = await fetchComposioStatus(authToken);
        setSnapshot(snap);
        if (notify) {
          onConnectionChange?.(snap[toolkit].connected, snap);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [authToken, onConnectionChange, toolkit]
  );

  useEffect(() => {
    void refreshStatus(false);
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, [refreshStatus]);

  const handleConnect = async () => {
    setErrorMsg(null);
    setBusyAction('connect');
    cleanupRef.current?.();
    cleanupRef.current = await launchComposioConnectPopup({
      toolkit,
      authToken,
      onSuccess: async () => {
        await refreshStatus(true);
      },
      onError: (msg) => {
        setErrorMsg(msg);
      },
      onSettled: () => {
        setBusyAction(null);
      },
    });
  };

  const handleDisconnect = async () => {
    const accountId = snapshot?.[toolkit]?.accountId;
    if (!accountId) return;
    setErrorMsg(null);
    setBusyAction('disconnect');
    try {
      await disconnectComposioAccountClient(authToken, accountId);
      await refreshStatus(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAction(null);
    }
  };

  const copyCallbackUrl = () => {
    if (!runtimeCallbackUri) return;
    if (!navigator.clipboard?.writeText) {
      setErrorMsg('Clipboard access is unavailable in this browser context.');
      return;
    }
    navigator.clipboard
      .writeText(runtimeCallbackUri)
      .then(() => {
        setCopiedCb(true);
        window.setTimeout(() => setCopiedCb(false), 1600);
      })
      .catch(() => {
        setErrorMsg('Could not copy callback URI to clipboard.');
      });
  };

  const tkStatus = snapshot?.[toolkit];

  return (
    <Surface className="p-4 sm:p-5 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <PlugZap className="w-4 h-4 text-[var(--nova-accent)] shrink-0" />
            <span className="text-sm font-semibold text-[var(--nova-text)]">
              Composio {label} Connection
            </span>
            {tkStatus?.connected ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--nova-success-bg)] border border-[var(--nova-success-border)] text-[var(--nova-success-fg)] text-[11px] font-medium">
                <CheckCircle2 className="w-3 h-3" />
                <span>Connected via Composio</span>
              </span>
            ) : snapshot && !snapshot.configured ? (
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--nova-warning-bg)] border border-[var(--nova-warning-border)] text-[var(--nova-warning-fg)] text-[11px] font-medium">
                Server key required
              </span>
            ) : (
              <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-[var(--nova-surface-muted)] border border-[var(--nova-border)] text-[var(--nova-text-muted)] text-[11px] font-medium">
                Not connected
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--nova-text-secondary)]">
            {tkStatus?.connected
              ? `Active account ${tkStatus.accountId || ''} · AI Agent & ${label} tools automatically execute via Composio.`
              : snapshot && !snapshot.configured
              ? `Add COMPOSIO_API_KEY on the server to enable one-click Composio OAuth & managed tool execution for ${label}.`
              : `Authorize your ${label} account through Composio Connect Link without storing personal tokens in the browser.`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => void refreshStatus(true)}
            disabled={loading || busyAction !== null}
            aria-label={`Refresh ${label} Composio status`}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </Button>

          {tkStatus?.connected ? (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleConnect}
                disabled={busyAction !== null}
              >
                {busyAction === 'connect' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ExternalLink className="w-3.5 h-3.5" />
                )}
                <span>Reconnect</span>
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={handleDisconnect}
                disabled={busyAction !== null}
              >
                {busyAction === 'disconnect' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Unplug className="w-3.5 h-3.5" />
                )}
                <span>Disconnect</span>
              </Button>
            </>
          ) : (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={handleConnect}
              disabled={busyAction !== null || (snapshot !== null && !snapshot.configured)}
            >
              {busyAction === 'connect' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Link2 className="w-3.5 h-3.5" />
              )}
              <span>Connect {label} via Composio</span>
            </Button>
          )}
        </div>
      </div>

      {runtimeCallbackUri && (
        <div className="pt-2 border-t border-[var(--nova-border)]/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--nova-text-muted)]">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="shrink-0">OAuth Callback URL:</span>
            <code className="font-mono text-[var(--nova-text-secondary)] truncate">{runtimeCallbackUri}</code>
          </div>
          <button
            type="button"
            onClick={copyCallbackUrl}
            className="inline-flex items-center gap-1 text-[var(--nova-accent-text)] hover:underline cursor-pointer shrink-0"
          >
            <Copy className="w-3 h-3" />
            <span>{copiedCb ? 'Copied' : 'Copy URI'}</span>
          </button>
        </div>
      )}

      {errorMsg && <AlertBanner tone="error">{errorMsg}</AlertBanner>}
    </Surface>
  );
};
