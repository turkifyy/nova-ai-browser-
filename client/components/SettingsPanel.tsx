import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { RuntimeDiagnostics } from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';
import {
  AlertBanner,
  Button,
  SectionHeader,
  Surface,
} from './ui/Primitives.tsx';

interface SettingsPanelProps {
  authToken: string | null;
  onLockSession: () => void;
}

export const SettingsPanel: React.FC<SettingsPanelProps> = ({ authToken, onLockSession }) => {
  const [diagResponse, setDiagResponse] = useState<{
    backendMode: string;
    backendOnline: boolean;
    remoteBackendConfigured: boolean;
    error?: string;
    diagnostics: RuntimeDiagnostics | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [cleanupResult, setCleanupResult] = useState<{ ok: boolean; text: string } | null>(null);

  const refreshDiagnostics = async () => {
    if (!authToken) return;
    setLoading(true);
    try {
      const data = await apiFetch<{
        backendMode: string;
        backendOnline: boolean;
        remoteBackendConfigured: boolean;
        error?: string;
        diagnostics: RuntimeDiagnostics | null;
      }>('/api/diagnostics', authToken);
      setDiagResponse(data);
    } catch (err) {
      setDiagResponse({
        backendMode: 'unknown',
        backendOnline: false,
        remoteBackendConfigured: false,
        error: err instanceof Error ? err.message : String(err),
        diagnostics: null,
      });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!authToken) return;
    void refreshDiagnostics();
  }, [authToken]);

  const cleanupSessions = async () => {
    if (cleaning) return;
    setCleaning(true);
    setCleanupResult(null);
    try {
      const res = await apiFetch<{ closed_sessions: number; note?: string }>(
        '/api/agent/cleanup',
        authToken,
        { method: 'POST', body: '{}' }
      );
      setCleanupResult({
        ok: true,
        text: res.note || `Closed ${res.closed_sessions} browser session(s).`,
      });
    } catch (err) {
      setCleanupResult({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setCleaning(false);
    }
  };

  const d = diagResponse?.diagnostics;
  const hasValidDiag = Boolean(d && d.platform && d.dependencies);

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Settings & Runtime Diagnostics"
        description="Inspect actual Python, Android Termux PRoot Debian, Chromium, and zero-storage DOM enforcement directly from the host."
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={refreshDiagnostics}
              disabled={loading}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              <span>Re-check Runtime</span>
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={onLockSession}>
              <Lock className="w-4 h-4" />
              <span>Lock Session</span>
            </Button>
          </div>
        }
      />

      {/* Runtime Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Surface className="p-4 sm:p-5 space-y-1.5">
          <div className="text-xs font-medium text-[var(--nova-text-muted)]">Gateway Mode</div>
          <div className="text-base font-semibold text-[var(--nova-text)]">
            {diagResponse?.remoteBackendConfigured
              ? diagResponse.backendOnline
                ? 'Connected to Remote Android/Python Runtime'
                : 'Remote Runtime Offline'
              : 'Live Production Gateway (Server DOM Engine)'}
          </div>
          {diagResponse?.error && (
            <p className="text-xs text-[var(--nova-warning-fg)] pt-1">{diagResponse.error}</p>
          )}
        </Surface>

        <Surface className="p-4 sm:p-5 space-y-1.5">
          <div className="text-xs font-medium text-[var(--nova-text-muted)]">Browser Storage Policy</div>
          <div className="text-base font-semibold text-[var(--nova-success-fg)] flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Screenshots, Video &amp; Traces Disabled</span>
          </div>
          <p className="text-xs text-[var(--nova-text-secondary)]">
            DOM &amp; accessibility observations only (<span className="font-mono text-[var(--nova-text)]">use_vision=False</span>).
          </p>
        </Surface>
      </div>

      {hasValidDiag && d && (
        <Surface className="p-5 sm:p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[var(--nova-border)]">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {d.can_run_browser_use ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-[var(--nova-success-fg)]" />
                  <span className="text-[var(--nova-success-fg)]">Browser Engine Ready</span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-4 h-4 text-[var(--nova-warning-fg)]" />
                  <span className="text-[var(--nova-warning-fg)]">Browser Engine Blocked on This Host</span>
                </>
              )}
            </div>
            <span className="text-xs font-mono text-[var(--nova-text-muted)]">
              {d.platform.system} · {d.platform.machine} · Python {d.platform.python_version} · {d.platform.libc}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div>
              <div className="text-[var(--nova-text-muted)]">Termux / Android</div>
              <div className="font-mono text-[var(--nova-text)] mt-1">{d.platform.is_termux ? 'Yes' : 'No'}</div>
            </div>
            <div>
              <div className="text-[var(--nova-text-muted)]">proot-distro</div>
              <div className="font-mono text-[var(--nova-text)] mt-1">{d.platform.is_proot ? 'Yes' : 'No'}</div>
            </div>
            <div>
              <div className="text-[var(--nova-text-muted)]">System Chromium</div>
              <div className="font-mono text-[var(--nova-text)] mt-1 truncate">
                {d.dependencies.chromium_path || 'Not found'}
              </div>
            </div>
            <div>
              <div className="text-[var(--nova-text-muted)]">Available RAM</div>
              <div className="font-mono text-[var(--nova-text)] mt-1 tabular-nums">
                {d.memory_mb?.MemAvailable ? `${d.memory_mb.MemAvailable} MB` : 'Unknown'}
              </div>
            </div>
          </div>

          {(d.blockers || []).length > 0 && (
            <AlertBanner tone="error">
              <div className="font-medium mb-1">Detected Blockers</div>
              <ul className="space-y-1 font-mono text-xs">
                {d.blockers.map((b, i) => (
                  <li key={i}>• {b}</li>
                ))}
              </ul>
            </AlertBanner>
          )}

          {(d.warnings || []).length > 0 && (
            <AlertBanner tone="warning">
              <div className="font-medium mb-1">Warnings</div>
              <ul className="space-y-1 font-mono text-xs">
                {d.warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </AlertBanner>
          )}

          <div className="pt-3 border-t border-[var(--nova-border)]">
            <div className="text-xs font-medium text-[var(--nova-text-muted)] mb-2.5">
              Python Package Availability
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
              {Object.entries(d.dependencies.packages || {}).map(([pkg, installed]) => (
                <div
                  key={pkg}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--nova-bg-subtle)] border border-[var(--nova-border)]"
                >
                  <span className="text-[var(--nova-text)] truncate">{pkg}</span>
                  <span className={installed ? 'text-[var(--nova-success-fg)]' : 'text-[var(--nova-text-muted)]'}>
                    {installed ? 'installed' : 'missing'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </Surface>
      )}

      {/* Session Controls */}
      <Surface className="p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-sm font-medium text-[var(--nova-text)]">Close Active Browser Contexts</div>
            <p className="text-xs text-[var(--nova-text-secondary)]">
              Reclaim memory on your Android device if any browser context was left open.
            </p>
          </div>
          <Button type="button" variant="secondary" onClick={cleanupSessions} disabled={cleaning}>
            {cleaning ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
            <span>{cleaning ? 'Closing...' : 'Close Sessions'}</span>
          </Button>
        </div>
        {cleanupResult && (
          <AlertBanner tone={cleanupResult.ok ? 'success' : 'error'}>{cleanupResult.text}</AlertBanner>
        )}
      </Surface>
    </div>
  );
};
