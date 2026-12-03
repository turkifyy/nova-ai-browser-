import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Lock, RefreshCw, ShieldAlert, Trash2 } from 'lucide-react';
import type { RuntimeDiagnostics } from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';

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
  const [cleanupMsg, setCleanupMsg] = useState('');

  const refreshDiagnostics = async () => {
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
    void refreshDiagnostics();
  }, [authToken]);

  const cleanupSessions = async () => {
    try {
      const res = await apiFetch<{ closed_sessions: number; note?: string }>(
        '/api/agent/cleanup',
        authToken,
        { method: 'POST', body: '{}' }
      );
      setCleanupMsg(res.note || `Closed ${res.closed_sessions} browser session(s).`);
    } catch (err) {
      setCleanupMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const d = diagResponse?.diagnostics;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Settings &amp; Runtime Diagnostics</h2>
          <p className="text-xs text-slate-400 mt-1">
            Inspect actual Python, Android Termux, Chromium, and storage-free enforcement without simulated checks.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={refreshDiagnostics}
            disabled={loading}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            <span>Re-check Runtime</span>
          </button>
          <button
            type="button"
            onClick={onLockSession}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Lock className="w-4 h-4" />
            <span>Lock Session</span>
          </button>
        </div>
      </div>

      {/* Runtime Summary */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="nova-surface p-4 space-y-2">
          <div className="text-xs text-slate-400">Gateway Mode</div>
          <div className="text-base font-semibold text-slate-100">
            {diagResponse?.remoteBackendConfigured
              ? diagResponse.backendOnline
                ? 'Connected to Remote Android/Python Runtime'
                : 'Remote Runtime Offline'
              : 'Preview Gateway (No Remote Android URL)'}
          </div>
          {diagResponse?.error && <p className="text-xs text-amber-300">{diagResponse.error}</p>}
        </div>

        <div className="nova-surface p-4 space-y-2">
          <div className="text-xs text-slate-400">Browser Storage Policy</div>
          <div className="text-base font-semibold text-emerald-300 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Screenshots, Video &amp; Traces Disabled</span>
          </div>
          <p className="text-xs text-slate-400">
            DOM &amp; accessibility observations only (<span className="font-mono">use_vision=False</span>).
          </p>
        </div>
      </div>

      {d && (
        <div className="nova-surface p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
            <div className="flex items-center gap-2 text-sm font-semibold">
              {d.can_run_browser_use ? (
                <>
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span className="text-emerald-300">Browser Engine Ready</span>
                </>
              ) : (
                <>
                  <ShieldAlert className="w-4 h-4 text-amber-400" />
                  <span className="text-amber-300">Browser Engine Blocked on This Host</span>
                </>
              )}
            </div>
            <span className="text-xs font-mono text-slate-400">
              {d.platform.system} · {d.platform.machine} · Python {d.platform.python_version} · {d.platform.libc}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
            <div>
              <div className="text-slate-400">Termux / Android</div>
              <div className="font-mono text-slate-200 mt-0.5">{d.platform.is_termux ? 'Yes' : 'No'}</div>
            </div>
            <div>
              <div className="text-slate-400">proot-distro</div>
              <div className="font-mono text-slate-200 mt-0.5">{d.platform.is_proot ? 'Yes' : 'No'}</div>
            </div>
            <div>
              <div className="text-slate-400">System Chromium</div>
              <div className="font-mono text-slate-200 mt-0.5 truncate">{d.dependencies.chromium_path || 'Not found'}</div>
            </div>
            <div>
              <div className="text-slate-400">Available RAM</div>
              <div className="font-mono text-slate-200 mt-0.5 tabular-nums">
                {d.memory_mb.MemAvailable ? `${d.memory_mb.MemAvailable} MB` : 'Unknown'}
              </div>
            </div>
          </div>

          {d.blockers.length > 0 && (
            <div className="space-y-1.5 pt-3 border-t border-slate-800">
              <div className="text-xs font-medium text-red-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>Detected Blockers</span>
              </div>
              {d.blockers.map((b, i) => (
                <p key={i} className="text-xs font-mono text-red-200/90">
                  • {b}
                </p>
              ))}
            </div>
          )}

          {d.warnings.length > 0 && (
            <div className="space-y-1.5 pt-3 border-t border-slate-800">
              <div className="text-xs font-medium text-amber-300">Warnings</div>
              {d.warnings.map((w, i) => (
                <p key={i} className="text-xs font-mono text-amber-200/90">
                  • {w}
                </p>
              ))}
            </div>
          )}

          <div className="pt-3 border-t border-slate-800">
            <div className="text-xs text-slate-400 mb-2">Python Package Availability</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs font-mono">
              {Object.entries(d.dependencies.packages).map(([pkg, installed]) => (
                <div key={pkg} className="flex items-center justify-between px-2.5 py-1.5 rounded bg-slate-950 border border-slate-800">
                  <span className="text-slate-300">{pkg}</span>
                  <span className={installed ? 'text-emerald-400' : 'text-slate-500'}>
                    {installed ? 'installed' : 'missing'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Session Controls */}
      <div className="nova-surface p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-sm font-medium text-slate-200">Close Active Browser Contexts</div>
          <p className="text-xs text-slate-400">
            Reclaim memory on your Android device if any session was left open.
          </p>
          {cleanupMsg && <p className="text-xs text-sky-300 mt-1">{cleanupMsg}</p>}
        </div>
        <button
          type="button"
          onClick={cleanupSessions}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Trash2 className="w-4 h-4" />
          <span>Close Sessions</span>
        </button>
      </div>
    </div>
  );
};
