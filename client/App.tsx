import React, { useEffect, useRef, useState } from 'react';
import {
  Bot,
  Cloud,
  Cpu,
  FileDiff,
  FolderCode,
  GitBranch,
  Globe,
  Lock,
  Menu,
  Settings as SettingsIcon,
  X,
} from 'lucide-react';
import {
  DEFAULT_AGENT_SETTINGS,
  DEFAULT_BROWSER_SETTINGS,
} from '../shared/config.ts';
import type {
  AgentLogEntry,
  AgentSettings,
  BrowserSettings,
  NovaSection,
} from '../shared/config.ts';
import { apiFetch } from './lib/api.ts';
import { AgentPanel } from './components/AgentPanel.tsx';
import { ProvidersPanel } from './components/ProvidersPanel.tsx';
import { GitHubPanel } from './components/GitHubPanel.tsx';
import { CloudflarePanel } from './components/CloudflarePanel.tsx';
import { WorkspacePatchesPanel } from './components/WorkspacePatchesPanel.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';

const NAV_ITEMS: Array<{ id: NovaSection; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'ai_agent', label: 'AI Agent', icon: Bot },
  { id: 'browser_agent', label: 'Browser Agent', icon: Globe },
  { id: 'ai_providers', label: 'AI Providers', icon: Cpu },
  { id: 'github', label: 'GitHub', icon: GitBranch },
  { id: 'cloudflare', label: 'Cloudflare', icon: Cloud },
  { id: 'code_workspace', label: 'Code Workspace', icon: FolderCode },
  { id: 'apply_patches', label: 'Apply Patches', icon: FileDiff },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
];

export default function App() {
  // Auth token kept strictly in React memory (never persisted in localStorage/sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<'loading' | 'setup_required' | 'env_token' | 'claimed'>('loading');
  const [remoteBackendConfigured, setRemoteBackendConfigured] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState('');

  const [section, setSection] = useState<NovaSection>('ai_agent');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [agentSettings, setAgentSettings] = useState<AgentSettings>(DEFAULT_AGENT_SETTINGS);
  const [browserSettings, setBrowserSettings] = useState<BrowserSettings>(DEFAULT_BROWSER_SETTINGS);

  // AI Agent task state
  const [aiTaskId, setAiTaskId] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<'idle' | 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error'>('idle');
  const [aiLogs, setAiLogs] = useState<AgentLogEntry[]>([]);
  const [aiPrompt, setAiPrompt] = useState('');

  // Browser Agent task state
  const [brTaskId, setBrTaskId] = useState<string | null>(null);
  const [brStatus, setBrStatus] = useState<'idle' | 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error'>('idle');
  const [brPaused, setBrPaused] = useState(false);
  const [brLogs, setBrLogs] = useState<AgentLogEntry[]>([]);
  const [brPrompt, setBrPrompt] = useState('');
  const [brText, setBrText] = useState<{ url: string; title: string; excerpt: string } | null>(null);

  // Workspace & Apply Patches state
  const [stagedPatch, setStagedPatch] = useState('');
  const [stagedShaMap, setStagedShaMap] = useState<Record<string, string>>({});
  const [externalFileRequest, setExternalFileRequest] = useState<{ path: string; content: string } | null>(null);

  const aiPollRef = useRef<number | null>(null);
  const brPollRef = useRef<number | null>(null);

  useEffect(() => {
    fetch('/api/auth/status')
      .then((r) => r.json())
      .then((data: { mode: 'setup_required' | 'env_token' | 'claimed'; remoteBackendConfigured?: boolean }) => {
        setAuthMode(data.mode);
        setRemoteBackendConfigured(Boolean(data.remoteBackendConfigured));
      })
      .catch(() => {
        setAuthMode('env_token');
      });
  }, []);

  // Poll AI task
  useEffect(() => {
    if (!authToken || !aiTaskId || (aiStatus !== 'running' && aiStatus !== 'paused')) return;
    const poll = async () => {
      try {
        const res = await apiFetch<{ status: typeof aiStatus; logs: AgentLogEntry[] }>(
          `/api/agent/state/${aiTaskId}`,
          authToken
        );
        setAiStatus(res.status);
        setAiLogs(res.logs || []);
      } catch {
        // Retry next tick
      }
    };
    void poll();
    aiPollRef.current = window.setInterval(poll, 700);
    return () => {
      if (aiPollRef.current) window.clearInterval(aiPollRef.current);
    };
  }, [authToken, aiTaskId, aiStatus]);

  // Poll Browser task
  useEffect(() => {
    if (!authToken || !brTaskId) return;
    if (brStatus === 'completed' || brStatus === 'stopped' || brStatus === 'error' || brStatus === 'idle') return;
    const poll = async () => {
      try {
        const res = await apiFetch<{
          status: typeof brStatus;
          paused?: boolean;
          logs: AgentLogEntry[];
          browserText?: { url: string; title: string; excerpt: string };
        }>(`/api/agent/state/${brTaskId}`, authToken);
        setBrStatus(res.status);
        setBrPaused(Boolean(res.paused));
        setBrLogs(res.logs || []);
        if (res.browserText) setBrText(res.browserText);
      } catch {
        // Retry next tick
      }
    };
    void poll();
    brPollRef.current = window.setInterval(poll, 700);
    return () => {
      if (brPollRef.current) window.clearInterval(brPollRef.current);
    };
  }, [authToken, brTaskId, brStatus]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'setup_required' ? '/api/auth/claim' : '/api/auth/verify';
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tokenInput.trim() }),
      });
      const data = (await resp.json()) as { ok?: boolean; sessionToken?: string; error?: string };
      if (!resp.ok || !data.sessionToken) {
        setAuthError(data.error || 'Authentication failed.');
        return;
      }
      setAuthToken(data.sessionToken);
      setTokenInput('');
      if (authMode === 'setup_required') setAuthMode('claimed');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const runTask = async (mode: 'ai' | 'browser') => {
    const prompt = mode === 'ai' ? aiPrompt.trim() : brPrompt.trim();
    if (mode === 'browser' && brStatus === 'waiting_help' && brTaskId) {
      await apiFetch(`/api/agent/respond/${brTaskId}`, authToken, {
        method: 'POST',
        body: JSON.stringify({ response: prompt }),
      });
      setBrPrompt('');
      setBrStatus('running');
      return;
    }
    if (!prompt) return;

    if (mode === 'ai') {
      setAiPrompt('');
      setAiStatus('running');
      setAiLogs([{ role: 'user', content: prompt }]);
      try {
        const res = await apiFetch<{ taskId: string }>('/api/agent/run', authToken, {
          method: 'POST',
          body: JSON.stringify({ task: prompt, mode: 'ai', agent_settings: agentSettings }),
        });
        setAiTaskId(res.taskId);
      } catch (err) {
        setAiStatus('error');
        setAiLogs((prev) => [
          ...prev,
          { role: 'assistant', content: `Error: ${err instanceof Error ? err.message : String(err)}` },
        ]);
      }
    } else {
      setBrPrompt('');
      setBrStatus('running');
      setBrPaused(false);
      setBrLogs([{ role: 'user', content: prompt }]);
      try {
        const res = await apiFetch<{ taskId: string }>('/api/agent/run', authToken, {
          method: 'POST',
          body: JSON.stringify({
            task: prompt,
            mode: 'browser',
            agent_settings: { ...agentSettings, use_vision: false },
            browser_settings: browserSettings,
          }),
        });
        setBrTaskId(res.taskId);
      } catch (err) {
        setBrStatus('error');
        setBrLogs((prev) => [
          ...prev,
          { role: 'assistant', content: `Runtime notice: ${err instanceof Error ? err.message : String(err)}` },
        ]);
      }
    }
  };

  const stopTask = async (mode: 'ai' | 'browser') => {
    const id = mode === 'ai' ? aiTaskId : brTaskId;
    if (!id) return;
    await apiFetch(`/api/agent/stop/${id}`, authToken, { method: 'POST', body: '{}' }).catch(() => {});
    if (mode === 'ai') setAiStatus('stopped');
    else setBrStatus('stopped');
  };

  const pauseResumeBrowser = async () => {
    if (!brTaskId) return;
    const res = await apiFetch<{ paused: boolean; status: typeof brStatus }>(
      `/api/agent/pause/${brTaskId}`,
      authToken,
      { method: 'POST', body: '{}' }
    );
    setBrPaused(res.paused);
    setBrStatus(res.status);
  };

  // --- Owner Unlock / First-Run Setup Gate ---
  if (!authToken) {
    return (
      <div className="min-h-screen bg-[#090d16] text-slate-100 flex items-center justify-center px-4">
        <div className="w-full max-w-md nova-surface p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-sky-400 text-xs font-medium">
              <Lock className="w-4 h-4" />
              <span>Private Owner Access</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-100">NOVA AI Browser</h1>
            <p className="text-sm text-slate-400">
              {authMode === 'setup_required'
                ? 'Set an owner passphrase (minimum 8 characters) to lock this preview session, or set NOVA_OWNER_TOKEN in server environment secrets.'
                : 'Enter your owner token to unlock the agent console.'}
            </p>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1.5">
                {authMode === 'setup_required' ? 'Create Owner Passphrase' : 'Owner Token'}
              </label>
              <input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={authMode === 'setup_required' ? 'At least 8 characters' : 'Enter NOVA_OWNER_TOKEN'}
                autoFocus
                className="nova-input font-mono"
              />
            </div>

            {authError && <p className="text-xs text-red-400">{authError}</p>}

            <button
              type="submit"
              disabled={authMode === 'loading' || !tokenInput.trim()}
              className="w-full min-h-[44px] px-4 py-2.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium transition-colors cursor-pointer"
            >
              {authMode === 'setup_required' ? 'Claim Owner Session' : 'Unlock NOVA'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#090d16] text-slate-100 flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-[#0d1320] border-r border-slate-800/90 p-4 justify-between">
        <div className="space-y-6">
          <div className="px-2 pt-1">
            <div className="text-lg font-bold tracking-tight text-slate-100 whitespace-nowrap">
              NOVA AI Browser
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Single-owner · DOM-only runtime
            </p>
          </div>

          <nav className="space-y-1">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? 'bg-sky-600/20 text-sky-300 border border-sky-500/30'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="px-2 pt-4 border-t border-slate-800/80 text-xs text-slate-500">
          {remoteBackendConfigured ? 'Remote runtime configured' : 'Preview gateway mode'}
        </div>
      </aside>

      {/* Mobile Top Bar (compact <= 56px) */}
      <header className="lg:hidden sticky top-0 z-30 h-14 px-4 bg-[#0d1320]/95 backdrop-blur-md border-b border-slate-800 flex items-center justify-between gap-4">
        <span className="text-base font-bold tracking-tight text-slate-100 whitespace-nowrap shrink-0">
          NOVA AI Browser
        </span>
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          aria-label="Toggle navigation menu"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 cursor-pointer"
        >
          {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </header>

      {/* Mobile Navigation Sheet */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 top-14 z-40 bg-[#090d16]/95 p-4 overflow-y-auto space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setSection(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full min-h-[48px] px-4 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 cursor-pointer ${
                  active ? 'bg-sky-600/20 text-sky-300' : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 lg:pl-64 pb-20 lg:pb-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {section === 'ai_agent' && (
            <AgentPanel
              mode="ai"
              agentSettings={agentSettings}
              browserSettings={browserSettings}
              onBrowserSettingChange={(k, v) => setBrowserSettings((p) => ({ ...p, [k]: v }))}
              logs={aiLogs}
              prompt={aiPrompt}
              onPromptChange={setAiPrompt}
              status={aiStatus}
              paused={false}
              browserText={null}
              remoteBackendConfigured={remoteBackendConfigured}
              onSubmit={() => void runTask('ai')}
              onPauseResume={() => {}}
              onStop={() => void stopTask('ai')}
              onClear={() => {
                setAiTaskId(null);
                setAiStatus('idle');
                setAiLogs([]);
              }}
            />
          )}

          {section === 'browser_agent' && (
            <AgentPanel
              mode="browser"
              agentSettings={agentSettings}
              browserSettings={browserSettings}
              onBrowserSettingChange={(k, v) => setBrowserSettings((p) => ({ ...p, [k]: v }))}
              logs={brLogs}
              prompt={brPrompt}
              onPromptChange={setBrPrompt}
              status={brStatus}
              paused={brPaused}
              browserText={brText}
              remoteBackendConfigured={remoteBackendConfigured}
              onSubmit={() => void runTask('browser')}
              onPauseResume={() => void pauseResumeBrowser()}
              onStop={() => void stopTask('browser')}
              onClear={() => {
                setBrTaskId(null);
                setBrStatus('idle');
                setBrPaused(false);
                setBrLogs([]);
                setBrText(null);
              }}
            />
          )}

          {section === 'ai_providers' && (
            <ProvidersPanel
              authToken={authToken}
              agentSettings={agentSettings}
              onChange={(k, v) => setAgentSettings((p) => ({ ...p, [k]: v }))}
            />
          )}

          {section === 'github' && (
            <GitHubPanel
              authToken={authToken}
              onLoadFileToWorkspace={(path, content) => {
                setExternalFileRequest({ path, content });
                setSection('code_workspace');
              }}
            />
          )}

          {section === 'cloudflare' && <CloudflarePanel authToken={authToken} />}

          {(section === 'code_workspace' || section === 'apply_patches') && (
            <WorkspacePatchesPanel
              authToken={authToken}
              section={section}
              stagedPatch={stagedPatch}
              onStagedPatchChange={setStagedPatch}
              stagedShaMap={stagedShaMap}
              onStagedShaMapChange={setStagedShaMap}
              onJumpToPatches={() => setSection('apply_patches')}
              externalFileRequest={externalFileRequest}
            />
          )}

          {section === 'settings' && (
            <SettingsPanel authToken={authToken} onLockSession={() => setAuthToken(null)} />
          )}
        </div>
      </main>

      {/* Mobile Bottom Thumb-Zone Quick Bar (4 core views, compact height) */}
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-30 h-14 bg-[#0d1320]/95 backdrop-blur-md border-t border-slate-800 grid grid-cols-4">
        {[
          { id: 'ai_agent' as const, label: 'AI', icon: Bot },
          { id: 'browser_agent' as const, label: 'Browser', icon: Globe },
          { id: 'apply_patches' as const, label: 'Patches', icon: FileDiff },
          { id: 'settings' as const, label: 'Settings', icon: SettingsIcon },
        ].map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSection(item.id);
                setMobileMenuOpen(false);
              }}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
                active ? 'text-sky-400' : 'text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
