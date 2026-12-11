import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot,
  ChevronRight,
  Cloud,
  Cpu,
  Eye,
  EyeOff,
  FileDiff,
  FolderCode,
  GitBranch,
  Globe,
  Lock,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Settings as SettingsIcon,
  Sun,
  X,
} from 'lucide-react';
import {
  DEFAULT_AGENT_SETTINGS,
  DEFAULT_BROWSER_SETTINGS,
  PROVIDER_DISPLAY_NAMES,
} from '../shared/config.ts';
import type {
  AgentLogEntry,
  AgentSettings,
  AgentTaskSnapshot,
  BrowserSettings,
  NovaSection,
} from '../shared/config.ts';
import { apiFetch, setUnauthorizedHandler } from './lib/api.ts';
import { AgentPanel } from './components/AgentPanel.tsx';
import { ProvidersPanel } from './components/ProvidersPanel.tsx';
import { GitHubPanel } from './components/GitHubPanel.tsx';
import { CloudflarePanel } from './components/CloudflarePanel.tsx';
import { WorkspacePatchesPanel } from './components/WorkspacePatchesPanel.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { NovaLogo } from './components/ui/NovaLogo.tsx';
import { AlertBanner, Button, Surface, ToastViewport } from './components/ui/Primitives.tsx';
import type { ToastItem } from './components/ui/Primitives.tsx';

interface NavGroup {
  group: string;
  items: Array<{
    id: NovaSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    group: 'Agents',
    items: [
      { id: 'ai_agent', label: 'AI Agent', icon: Bot },
      { id: 'browser_agent', label: 'Browser Agent', icon: Globe },
    ],
  },
  {
    group: 'Platform',
    items: [
      { id: 'ai_providers', label: 'AI Providers', icon: Cpu },
      { id: 'github', label: 'GitHub', icon: GitBranch },
      { id: 'cloudflare', label: 'Cloudflare', icon: Cloud },
    ],
  },
  {
    group: 'Developer',
    items: [
      { id: 'code_workspace', label: 'Code Workspace', icon: FolderCode },
      { id: 'apply_patches', label: 'Apply Patches', icon: FileDiff },
    ],
  },
  {
    group: 'System',
    items: [{ id: 'settings', label: 'Settings', icon: SettingsIcon }],
  },
];

function getInitialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem('nova_ui_theme');
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage read failure
  }
  return 'dark';
}

export default function App() {
  // Auth token kept strictly in React memory (never persisted in localStorage/sessionStorage)
  const [authToken, setAuthToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<'loading' | 'setup_required' | 'env_token' | 'claimed'>('loading');
  const [remoteBackendConfigured, setRemoteBackendConfigured] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [authError, setAuthError] = useState('');

  const [theme, setTheme] = useState<'dark' | 'light'>(getInitialTheme);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [section, setSection] = useState<NovaSection>('ai_agent');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const [agentSettings, setAgentSettings] = useState<AgentSettings>(DEFAULT_AGENT_SETTINGS);
  const [browserSettings, setBrowserSettings] = useState<BrowserSettings>(DEFAULT_BROWSER_SETTINGS);

  // AI Agent task state
  const [aiTaskId, setAiTaskId] = useState<string | null>(null);
  const [aiStatus, setAiStatus] = useState<
    'idle' | 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error'
  >('idle');
  const [aiLogs, setAiLogs] = useState<AgentLogEntry[]>([]);
  const [aiPrompt, setAiPrompt] = useState('');

  // Browser Agent task state
  const [brTaskId, setBrTaskId] = useState<string | null>(null);
  const [brStatus, setBrStatus] = useState<
    'idle' | 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error'
  >('idle');
  const [brPaused, setBrPaused] = useState(false);
  const [brLogs, setBrLogs] = useState<AgentLogEntry[]>([]);
  const [brPrompt, setBrPrompt] = useState('');
  const [brText, setBrText] = useState<{ url: string; title: string; excerpt: string } | null>(null);

  // Workspace & Apply Patches state
  const [stagedPatch, setStagedPatch] = useState('');
  const [stagedShaMap, setStagedShaMap] = useState<Record<string, string>>({});
  const [externalFileRequest, setExternalFileRequest] = useState<{
    path: string;
    content: string;
    sha256?: string;
  } | null>(null);

  // Persisted task history
  const [sessionHistory, setSessionHistory] = useState<AgentTaskSnapshot[]>([]);

  const aiPollRef = useRef<number | null>(null);
  const brPollRef = useRef<number | null>(null);
  const aiRunSeqRef = useRef(0);
  const brRunSeqRef = useRef(0);
  const aiHistoryBaseRef = useRef<AgentLogEntry[]>([]);
  const brHistoryBaseRef = useRef<AgentLogEntry[]>([]);
  const settingsHydratedRef = useRef(false);
  const settingsSaveTimerRef = useRef<number | null>(null);

  const pushToast = useCallback((tone: ToastItem['tone'], message: string) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-2), { id, tone, message }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 3600);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    try {
      localStorage.setItem('nova_ui_theme', theme);
    } catch {
      // Ignore storage write failure
    }
  }, [theme]);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setAuthError('Session expired or invalidated. Enter your owner token to unlock.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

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

  const refreshSessionHistory = useCallback(async (token: string) => {
    try {
      const data = await apiFetch<{ tasks?: AgentTaskSnapshot[] }>('/api/agent/history', token);
      if (Array.isArray(data.tasks)) {
        setSessionHistory(data.tasks);
      }
    } catch {
      // Non-fatal history fetch failure
    }
  }, []);

  useEffect(() => {
    if (!authToken) {
      settingsHydratedRef.current = false;
      setSessionHistory([]);
      return;
    }
    let cancelled = false;
    apiFetch<{
      agentSettings?: Partial<AgentSettings>;
      browserSettings?: Partial<BrowserSettings>;
    }>('/api/settings', authToken)
      .then((res) => {
        if (cancelled) return;
        if (res.agentSettings) {
          setAgentSettings((prev) => ({
            ...prev,
            ...res.agentSettings,
            llm_api_key: prev.llm_api_key,
            use_vision: false,
          }));
        }
        if (res.browserSettings) {
          setBrowserSettings((prev) => ({
            ...prev,
            ...res.browserSettings,
          }));
        }
        settingsHydratedRef.current = true;
      })
      .catch(() => {
        if (!cancelled) settingsHydratedRef.current = true;
      });
    void refreshSessionHistory(authToken);
    return () => {
      cancelled = true;
    };
  }, [authToken, refreshSessionHistory]);

  // Debounced persistence of non-secret user preferences (excludes llm_api_key)
  useEffect(() => {
    if (!authToken || !settingsHydratedRef.current) return;
    if (settingsSaveTimerRef.current) {
      window.clearTimeout(settingsSaveTimerRef.current);
    }
    settingsSaveTimerRef.current = window.setTimeout(() => {
      const { llm_api_key: _omitKey, use_vision: _omitVision, ...safeAgentPrefs } = agentSettings;
      void apiFetch('/api/settings', authToken, {
        method: 'PUT',
        body: JSON.stringify({
          agentSettings: safeAgentPrefs,
          browserSettings,
        }),
      }).catch(() => {});
    }, 450);
    return () => {
      if (settingsSaveTimerRef.current) {
        window.clearTimeout(settingsSaveTimerRef.current);
      }
    };
  }, [
    authToken,
    agentSettings.override_system_prompt,
    agentSettings.extend_system_prompt,
    agentSettings.llm_provider,
    agentSettings.llm_model_name,
    agentSettings.llm_temperature,
    agentSettings.llm_base_url,
    agentSettings.max_steps,
    agentSettings.max_actions,
    agentSettings.reasoning_effort,
    agentSettings.tool_calling_method,
    agentSettings.auto_apply_patches,
    agentSettings.allow_run_command,
    browserSettings,
  ]);

  // Poll AI task
  useEffect(() => {
    if (!authToken || !aiTaskId || (aiStatus !== 'running' && aiStatus !== 'paused')) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await apiFetch<{ status: AgentTaskSnapshot['status']; logs: AgentLogEntry[] }>(
          `/api/agent/state/${aiTaskId}`,
          authToken
        );
        if (cancelled) return;
        setAiStatus(res.status);
        setAiLogs([...aiHistoryBaseRef.current, ...(res.logs || [])]);
        if (res.status === 'completed' || res.status === 'stopped' || res.status === 'error') {
          void refreshSessionHistory(authToken);
        }
      } catch {
        // Retry next tick
      }
    };
    void poll();
    aiPollRef.current = window.setInterval(poll, 700);
    return () => {
      cancelled = true;
      if (aiPollRef.current) window.clearInterval(aiPollRef.current);
    };
  }, [authToken, aiTaskId, aiStatus, refreshSessionHistory]);

  // Poll Browser task
  useEffect(() => {
    if (!authToken || !brTaskId) return;
    if (brStatus === 'completed' || brStatus === 'stopped' || brStatus === 'error' || brStatus === 'idle') return;
    let cancelled = false;
    const poll = async () => {
      try {
        const res = await apiFetch<{
          status: AgentTaskSnapshot['status'];
          paused?: boolean;
          logs: AgentLogEntry[];
          browserText?: { url: string; title: string; excerpt: string };
        }>(`/api/agent/state/${brTaskId}`, authToken);
        if (cancelled) return;
        setBrStatus(res.status);
        setBrPaused(Boolean(res.paused));
        setBrLogs([...brHistoryBaseRef.current, ...(res.logs || [])]);
        if (res.browserText) setBrText(res.browserText);
        if (res.status === 'completed' || res.status === 'stopped' || res.status === 'error') {
          void refreshSessionHistory(authToken);
        }
      } catch {
        // Retry next tick
      }
    };
    void poll();
    brPollRef.current = window.setInterval(poll, 700);
    return () => {
      cancelled = true;
      if (brPollRef.current) window.clearInterval(brPollRef.current);
    };
  }, [authToken, brTaskId, brStatus, refreshSessionHistory]);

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
      setShowToken(false);
      if (authMode === 'setup_required') setAuthMode('claimed');
      pushToast('success', 'Session unlocked');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const runTask = async (mode: 'ai' | 'browser', taskOverride?: string) => {
    const rawPrompt = (taskOverride !== undefined ? taskOverride : mode === 'ai' ? aiPrompt : brPrompt).trim();
    if (mode === 'browser' && brStatus === 'waiting_help' && brTaskId) {
      if (!rawPrompt) return;
      try {
        await apiFetch(`/api/agent/respond/${brTaskId}`, authToken, {
          method: 'POST',
          body: JSON.stringify({ response: rawPrompt }),
        });
        setBrPrompt('');
        setBrStatus('running');
      } catch (err) {
        pushToast('error', err instanceof Error ? err.message : String(err));
      }
      return;
    }
    if (!rawPrompt) return;

    const finalizeInterruptedMilestones = (entries: AgentLogEntry[]): AgentLogEntry[] =>
      entries.map((entry) =>
        entry.kind === 'milestone' && entry.toolStatus === 'running'
          ? { ...entry, toolStatus: 'error' as const }
          : entry
      );

    if (mode === 'ai') {
      const seq = ++aiRunSeqRef.current;
      const priorLogs = finalizeInterruptedMilestones(aiLogs);
      const baseLogs: AgentLogEntry[] =
        priorLogs.length > 0
          ? [
              ...priorLogs,
              {
                role: 'assistant',
                kind: 'divider',
                content: `Turn · ${agentSettings.llm_model_name}`,
                timestamp: new Date().toISOString(),
              },
            ]
          : priorLogs;
      aiHistoryBaseRef.current = baseLogs;
      const historyPayload = priorLogs
        .filter((entry) => (!entry.kind || entry.kind === 'message') && Boolean(entry.content?.trim()))
        .slice(-8)
        .map((entry) => ({ role: entry.role, content: entry.content }));
      setAiPrompt('');
      setAiTaskId(null);
      setAiStatus('running');
      setAiLogs([...baseLogs, { role: 'user', kind: 'message', content: rawPrompt }]);
      try {
        const res = await apiFetch<{ taskId: string }>('/api/agent/run', authToken, {
          method: 'POST',
          body: JSON.stringify({
            task: rawPrompt,
            mode: 'ai',
            history: historyPayload,
            agent_settings: agentSettings,
          }),
        });
        if (aiRunSeqRef.current === seq) {
          setAiTaskId(res.taskId);
        }
      } catch (err) {
        if (aiRunSeqRef.current === seq) {
          setAiStatus('error');
          setAiLogs((prev) => [
            ...prev,
            { role: 'assistant', kind: 'message', content: `Error: ${err instanceof Error ? err.message : String(err)}` },
          ]);
        }
      }
    } else {
      const seq = ++brRunSeqRef.current;
      const priorLogs = finalizeInterruptedMilestones(brLogs);
      const baseLogs: AgentLogEntry[] =
        priorLogs.length > 0
          ? [
              ...priorLogs,
              {
                role: 'assistant',
                kind: 'divider',
                content: `Turn · ${agentSettings.llm_model_name}`,
                timestamp: new Date().toISOString(),
              },
            ]
          : priorLogs;
      brHistoryBaseRef.current = baseLogs;
      const historyPayload = priorLogs
        .filter((entry) => (!entry.kind || entry.kind === 'message') && Boolean(entry.content?.trim()))
        .slice(-8)
        .map((entry) => ({ role: entry.role, content: entry.content }));
      setBrPrompt('');
      setBrTaskId(null);
      setBrStatus('running');
      setBrPaused(false);
      setBrText(null);
      setBrLogs([...baseLogs, { role: 'user', kind: 'message', content: rawPrompt }]);
      try {
        const res = await apiFetch<{ taskId: string }>('/api/agent/run', authToken, {
          method: 'POST',
          body: JSON.stringify({
            task: rawPrompt,
            mode: 'browser',
            history: historyPayload,
            agent_settings: { ...agentSettings, use_vision: false },
            browser_settings: browserSettings,
          }),
        });
        if (brRunSeqRef.current === seq) {
          setBrTaskId(res.taskId);
        }
      } catch (err) {
        if (brRunSeqRef.current === seq) {
          setBrStatus('error');
          setBrLogs((prev) => [
            ...prev,
            { role: 'assistant', kind: 'message', content: `Runtime notice: ${err instanceof Error ? err.message : String(err)}` },
          ]);
        }
      }
    }
  };

  const stopTask = async (mode: 'ai' | 'browser') => {
    const id = mode === 'ai' ? aiTaskId : brTaskId;
    if (!id) return;
    const markStopped = (entries: AgentLogEntry[]): AgentLogEntry[] =>
      entries.map((entry) =>
        entry.kind === 'milestone' && entry.toolStatus === 'running'
          ? { ...entry, toolStatus: 'error' as const }
          : entry
      );
    if (mode === 'ai') {
      aiHistoryBaseRef.current = markStopped(aiHistoryBaseRef.current);
      setAiLogs((prev) => markStopped(prev));
      setAiStatus('stopped');
    } else {
      brHistoryBaseRef.current = markStopped(brHistoryBaseRef.current);
      setBrLogs((prev) => markStopped(prev));
      setBrPaused(false);
      setBrStatus('stopped');
    }
    await apiFetch(`/api/agent/stop/${id}`, authToken, { method: 'POST', body: '{}' }).catch(() => {});
    if (authToken) {
      void refreshSessionHistory(authToken);
    }
  };

  const pauseResumeBrowser = async () => {
    if (!brTaskId) return;
    try {
      const res = await apiFetch<{ paused: boolean; status: typeof brStatus }>(
        `/api/agent/pause/${brTaskId}`,
        authToken,
        { method: 'POST', body: '{}' }
      );
      setBrPaused(res.paused);
      setBrStatus(res.status);
    } catch (err) {
      pushToast('error', err instanceof Error ? err.message : String(err));
    }
  };

  const activeMeta = (() => {
    for (const grp of NAV_GROUPS) {
      const found = grp.items.find((item) => item.id === section);
      if (found) return { group: grp.group, label: found.label };
    }
    return { group: 'Workspace', label: 'NOVA' };
  })();

  const providerLabel = PROVIDER_DISPLAY_NAMES[agentSettings.llm_provider] || agentSettings.llm_provider;

  // --- Owner Unlock / First-Run Setup Gate ---
  if (!authToken) {
    return (
      <div className="min-h-screen bg-[var(--nova-bg)] text-[var(--nova-text)] flex flex-col">
        <div className="flex items-center justify-between px-4 sm:px-6 h-14 border-b border-[var(--nova-border)]">
          <div className="flex items-center gap-2.5">
            <NovaLogo className="w-7 h-7" />
            <span className="font-display text-sm font-bold tracking-tight">NOVA AI Browser</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </Button>
        </div>

        <div className="flex-1 flex items-center justify-center px-4 py-10">
          <Surface className="w-full max-w-md p-6 sm:p-8 space-y-6">
            <div className="space-y-2.5">
              <div className="inline-flex items-center gap-2 text-xs font-medium text-[var(--nova-accent-text)]">
                <Lock className="w-3.5 h-3.5" />
                <span>Private Owner Gateway</span>
              </div>
              <h1 className="text-2xl font-bold tracking-tight text-[var(--nova-text)]">
                {authMode === 'setup_required' ? 'Initialize Owner Access' : 'Unlock NOVA Console'}
              </h1>
              <p className="text-sm text-[var(--nova-text-secondary)] leading-relaxed">
                {authMode === 'setup_required'
                  ? 'Create an owner passphrase (minimum 8 characters) to secure this instance, or configure NOVA_OWNER_TOKEN in environment secrets.'
                  : 'Enter your owner token to access AI agents, DOM browser automation, and developer integrations.'}
              </p>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[var(--nova-text-secondary)]">
                  {authMode === 'setup_required' ? 'Create Owner Passphrase' : 'Owner Token'}
                </label>
                <div className="relative">
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={tokenInput}
                    onChange={(e) => setTokenInput(e.target.value)}
                    placeholder={authMode === 'setup_required' ? 'Minimum 8 characters' : 'Enter NOVA_OWNER_TOKEN'}
                    autoFocus
                    className="nova-input font-mono pr-11"
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    aria-label={showToken ? 'Hide token' : 'Show token'}
                    className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
                  >
                    {showToken ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {authError && <AlertBanner tone="error">{authError}</AlertBanner>}

              <Button
                type="submit"
                variant="primary"
                disabled={authMode === 'loading' || !tokenInput.trim()}
                className="w-full"
              >
                {authMode === 'setup_required' ? 'Claim Owner Session' : 'Unlock NOVA'}
              </Button>
            </form>

            <div className="pt-4 border-t border-[var(--nova-border)] text-xs text-[var(--nova-text-muted)] flex flex-wrap items-center justify-between gap-2">
              <span>DOM-only execution · use_vision=False</span>
              <span>Session stored in memory only</span>
            </div>
          </Surface>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--nova-bg)] text-[var(--nova-text)] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:flex lg:flex-col lg:fixed lg:inset-y-0 bg-[var(--nova-sidebar)] border-r border-[var(--nova-border)] transition-all duration-150 ${
          sidebarCollapsed ? 'lg:w-[72px]' : 'lg:w-64'
        }`}
      >
        <div className="h-14 px-3.5 border-b border-[var(--nova-border)] flex items-center justify-between gap-2">
          <div className={`flex items-center gap-2.5 min-w-0 ${sidebarCollapsed ? 'justify-center w-full' : ''}`}>
            <NovaLogo className="w-7 h-7 shrink-0" />
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="font-display text-sm font-bold tracking-tight text-[var(--nova-text)] truncate">
                  NOVA
                </div>
                <div className="text-[11px] text-[var(--nova-text-muted)] truncate leading-none mt-0.5">
                  AI Browser
                </div>
              </div>
            )}
          </div>
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(true)}
              aria-label="Collapse sidebar"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] cursor-pointer shrink-0"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-5" aria-label="Primary navigation">
          {sidebarCollapsed && (
            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              aria-label="Expand sidebar"
              className="w-full min-h-[44px] rounded-lg flex items-center justify-center text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          )}

          {NAV_GROUPS.map((grp) => (
            <div key={grp.group} className="space-y-1">
              {!sidebarCollapsed && (
                <div className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-[var(--nova-text-muted)]">
                  {grp.group}
                </div>
              )}
              {grp.items.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={sidebarCollapsed ? item.label : undefined}
                    onClick={() => setSection(item.id)}
                    className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      sidebarCollapsed ? 'justify-center px-0' : ''
                    } ${
                      active
                        ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)] border border-[var(--nova-border-strong)]'
                        : 'text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] border border-transparent'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-[var(--nova-accent)]' : 'text-[var(--nova-text-muted)]'
                      }`}
                    />
                    {!sidebarCollapsed && <span>{item.label}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="p-3 border-t border-[var(--nova-border)] space-y-2">
          {!sidebarCollapsed && (
            <div className="px-2 text-[11px] text-[var(--nova-text-muted)] leading-snug">
              <div>{remoteBackendConfigured ? 'Remote Android/Python runtime' : 'Live DOM gateway engine'}</div>
              <div className="mt-0.5">DOM-only · zero screenshots</div>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setAuthError('');
              setAuthToken(null);
              pushToast('info', 'Session locked');
            }}
            title="Lock Session"
            className={`w-full min-h-[44px] px-3 rounded-lg text-xs font-medium text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] border border-[var(--nova-border)] flex items-center gap-2.5 whitespace-nowrap shrink-0 cursor-pointer ${
              sidebarCollapsed ? 'justify-center px-0' : ''
            }`}
          >
            <Lock className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Lock Session</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Top Bar (compact 52px matching Browser Use mobile header) */}
      <header className="lg:hidden sticky top-0 z-30 h-[52px] px-3.5 bg-[var(--nova-sidebar)]/95 backdrop-blur-md border-b border-[var(--nova-border)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle navigation menu"
            className="min-h-[40px] min-w-[40px] -ml-1 flex items-center justify-center rounded-lg text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] cursor-pointer shrink-0"
          >
            {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
          <NovaLogo className="w-5 h-5 shrink-0" />
          <span className="font-display text-sm font-bold tracking-tight text-[var(--nova-text)] truncate">
            {activeMeta.label}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <div className="inline-flex items-center rounded-lg border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] p-0.5">
            <button
              type="button"
              onClick={() => {
                setSection('ai_agent');
                setMobileMenuOpen(false);
              }}
              aria-label="Switch to AI Agent"
              className={`min-h-[32px] px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                section === 'ai_agent'
                  ? 'bg-[var(--nova-surface)] text-[var(--nova-text)] shadow-xs'
                  : 'text-[var(--nova-text-muted)] hover:text-[var(--nova-text)]'
              }`}
            >
              <Bot className="w-3.5 h-3.5" />
              <span>AI</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSection('browser_agent');
                setMobileMenuOpen(false);
              }}
              aria-label="Switch to Browser Agent"
              className={`min-h-[32px] px-2 rounded-md text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer transition-colors ${
                section === 'browser_agent'
                  ? 'bg-[var(--nova-surface)] text-[var(--nova-text)] shadow-xs'
                  : 'text-[var(--nova-text-muted)] hover:text-[var(--nova-text)]'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>Browser</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)] cursor-pointer"
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      {/* Mobile Navigation Drawer Sheet */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 top-[52px] bottom-0 z-40 bg-[var(--nova-bg)] p-4 overflow-y-auto space-y-5">
          {NAV_GROUPS.map((grp) => (
            <div key={grp.group} className="space-y-1">
              <div className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-[var(--nova-text-muted)]">
                {grp.group}
              </div>
              {grp.items.map((item) => {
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
                    className={`w-full min-h-[48px] px-3.5 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 cursor-pointer ${
                      active
                        ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)] border border-[var(--nova-border-strong)]'
                        : 'text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]'
                    }`}
                  >
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-[var(--nova-accent)]' : 'text-[var(--nova-text-muted)]'
                      }`}
                    />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          ))}

          <div className="pt-3 border-t border-[var(--nova-border)]">
            <Button
              variant="ghost"
              className="w-full justify-start"
              onClick={() => {
                setMobileMenuOpen(false);
                setAuthToken(null);
              }}
            >
              <Lock className="w-4 h-4" />
              <span>Lock Session</span>
            </Button>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div
        className={`flex-1 flex flex-col min-w-0 transition-all duration-150 ${
          sidebarCollapsed ? 'lg:pl-[72px]' : 'lg:pl-64'
        }`}
      >
        {/* Desktop Top Utility Bar */}
        <header className="hidden lg:flex h-14 px-8 border-b border-[var(--nova-border)] bg-[var(--nova-bg)]/90 backdrop-blur-sm sticky top-0 z-20 items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-xs text-[var(--nova-text-muted)] min-w-0">
            <span>{activeMeta.group}</span>
            <ChevronRight className="w-3.5 h-3.5 shrink-0" />
            <span className="font-medium text-[var(--nova-text)] truncate">{activeMeta.label}</span>
          </div>

          <div className="flex items-center gap-4 shrink-0">
            <div className="text-xs text-[var(--nova-text-secondary)] flex items-center gap-2 whitespace-nowrap">
              <span>{providerLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-[var(--nova-text)]">{agentSettings.llm_model_name}</span>
            </div>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              <span>{theme === 'dark' ? 'Light' : 'Dark'}</span>
            </Button>
          </div>
        </header>

        <main className="flex-1 pb-4 lg:pb-10">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            {section === 'ai_agent' && (
              <AgentPanel
                mode="ai"
                authToken={authToken}
                agentSettings={agentSettings}
                browserSettings={browserSettings}
                onAgentSettingChange={(k, v) => setAgentSettings((p) => ({ ...p, [k]: v }))}
                onBrowserSettingChange={(k, v) => setBrowserSettings((p) => ({ ...p, [k]: v }))}
                logs={aiLogs}
                prompt={aiPrompt}
                onPromptChange={setAiPrompt}
                status={aiStatus}
                paused={false}
                browserText={null}
                remoteBackendConfigured={remoteBackendConfigured}
                onSubmit={(composedTask) => void runTask('ai', composedTask)}
                onPauseResume={() => {}}
                onStop={() => void stopTask('ai')}
                onOpenStagedPatch={(patchText, shaMap) => {
                  setStagedPatch(patchText);
                  if (shaMap) setStagedShaMap(shaMap);
                  setSection('apply_patches');
                  pushToast('info', 'Staged patch loaded in Apply Patches');
                }}
                onInspectWorkspaceFile={async (filePath) => {
                  try {
                    const f = await apiFetch<{ path: string; content: string; sha256?: string }>(
                      `/api/workspace/file?path=${encodeURIComponent(filePath)}`,
                      authToken
                    );
                    setExternalFileRequest({ path: f.path, content: f.content, sha256: f.sha256 });
                    setSection('code_workspace');
                  } catch (err) {
                    pushToast('error', err instanceof Error ? err.message : String(err));
                  }
                }}
                onOpenProviders={() => setSection('ai_providers')}
                onOpenSection={setSection}
                onClear={() => {
                  aiRunSeqRef.current += 1;
                  if (aiTaskId && (aiStatus === 'running' || aiStatus === 'paused')) {
                    void stopTask('ai');
                  }
                  aiHistoryBaseRef.current = [];
                  setAiTaskId(null);
                  setAiStatus('idle');
                  setAiLogs([]);
                }}
                sessionHistory={sessionHistory.filter((t) => t.mode === 'ai')}
                onSelectSession={(task) => {
                  aiHistoryBaseRef.current = [];
                  setAiTaskId(task.taskId);
                  setAiStatus(task.status);
                  setAiLogs(task.logs || []);
                }}
              />
            )}

            {section === 'browser_agent' && (
              <AgentPanel
                mode="browser"
                authToken={authToken}
                agentSettings={agentSettings}
                browserSettings={browserSettings}
                onAgentSettingChange={(k, v) => setAgentSettings((p) => ({ ...p, [k]: v }))}
                onBrowserSettingChange={(k, v) => setBrowserSettings((p) => ({ ...p, [k]: v }))}
                logs={brLogs}
                prompt={brPrompt}
                onPromptChange={setBrPrompt}
                status={brStatus}
                paused={brPaused}
                browserText={brText}
                remoteBackendConfigured={remoteBackendConfigured}
                onSubmit={(composedTask) => void runTask('browser', composedTask)}
                onPauseResume={() => void pauseResumeBrowser()}
                onStop={() => void stopTask('browser')}
                onOpenStagedPatch={(patchText, shaMap) => {
                  setStagedPatch(patchText);
                  if (shaMap) setStagedShaMap(shaMap);
                  setSection('apply_patches');
                  pushToast('info', 'Staged patch loaded in Apply Patches');
                }}
                onInspectWorkspaceFile={async (filePath) => {
                  try {
                    const f = await apiFetch<{ path: string; content: string; sha256?: string }>(
                      `/api/workspace/file?path=${encodeURIComponent(filePath)}`,
                      authToken
                    );
                    setExternalFileRequest({ path: f.path, content: f.content, sha256: f.sha256 });
                    setSection('code_workspace');
                  } catch (err) {
                    pushToast('error', err instanceof Error ? err.message : String(err));
                  }
                }}
                onOpenProviders={() => setSection('ai_providers')}
                onOpenSection={setSection}
                onClear={() => {
                  brRunSeqRef.current += 1;
                  if (brTaskId && (brStatus === 'running' || brStatus === 'paused' || brStatus === 'waiting_help')) {
                    void stopTask('browser');
                  }
                  brHistoryBaseRef.current = [];
                  setBrTaskId(null);
                  setBrStatus('idle');
                  setBrPaused(false);
                  setBrLogs([]);
                  setBrText(null);
                }}
                sessionHistory={sessionHistory.filter((t) => t.mode === 'browser')}
                onSelectSession={(task) => {
                  brHistoryBaseRef.current = [];
                  setBrTaskId(task.taskId);
                  setBrStatus(task.status);
                  setBrPaused(task.status === 'paused');
                  setBrLogs(task.logs || []);
                  setBrText(task.browserText ?? null);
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
                  pushToast('info', `Loaded ${path} into Code Workspace`);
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
      </div>

      <ToastViewport
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((item) => item.id !== id))}
      />
    </div>
  );
}
