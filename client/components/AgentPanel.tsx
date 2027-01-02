import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileDiff,
  FileText,
  FolderOpen,
  Globe,
  History,
  Loader2,
  Paperclip,
  Pause,
  Play,
  Plug,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type {
  AgentLogEntry,
  AgentSettings,
  AgentTaskSnapshot,
  BrowserSettings,
  NovaSection,
} from '../../shared/config.ts';
import {
  EFFORT_PRESETS,
  PROVIDER_DISPLAY_NAMES,
  resolveEffortTier,
} from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';
import {
  ModelSelectorPopover,
  ProviderLogo,
  getModelDisplayInfo,
} from './ModelSelectorPopover.tsx';
import {
  RunSettingsPopover,
  type IntegrationStatusSummary,
} from './RunSettingsPopover.tsx';
import {
  AlertBanner,
  Button,
  Surface,
} from './ui/Primitives.tsx';

interface AttachedContextFile {
  id: string;
  name: string;
  content: string;
  chars: number;
}

interface WorkspaceFileMeta {
  path: string;
  size: number;
}

interface AndroidDomInspection {
  ok: boolean;
  inspection_mode?: string;
  readyState?: string;
  headings_count?: number;
  links_count?: number;
  forms_count?: number;
  fields_count?: number;
  elements_truncated?: boolean;
}

interface AgentPanelProps {
  mode: 'ai' | 'browser';
  authToken?: string | null;
  agentSettings: AgentSettings;
  browserSettings: BrowserSettings;
  onAgentSettingChange: <K extends keyof AgentSettings>(key: K, value: AgentSettings[K]) => void;
  onBrowserSettingChange: <K extends keyof BrowserSettings>(key: K, value: BrowserSettings[K]) => void;
  logs: AgentLogEntry[];
  prompt: string;
  onPromptChange: (val: string) => void;
  status: 'idle' | 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error';
  paused: boolean;
  browserText: { url: string; title: string; excerpt: string } | null;
  remoteBackendConfigured: boolean;
  onSubmit: (composedTask?: string) => void;
  onPauseResume: () => void;
  onStop: () => void;
  onClear: () => void;
  onOpenStagedPatch?: (patchText: string, shaMap?: Record<string, string>) => void;
  onInspectWorkspaceFile?: (filePath: string) => void;
  onOpenProviders?: () => void;
  onOpenSection?: (section: NovaSection) => void;
  sessionHistory?: AgentTaskSnapshot[];
  onSelectSession?: (task: AgentTaskSnapshot) => void;
}


const QUICK_WORKFLOWS: Record<'ai' | 'browser', Array<{ title: string; prompt: string }>> = {
  ai: [
    {
      title: 'Inspect backend task dispatcher',
      prompt: 'Review backend/nova_api.py and summarize how DOM-only tasks and error states are handled.',
    },
    {
      title: 'Run Python unit checks',
      prompt: 'Locate the NOVA test suite in backend/tests, run the unittest check, and summarize the results.',
    },
    {
      title: 'Audit Android compatibility',
      prompt: 'Read backend/nova_diag.py and list the runtime requirements for Debian ARM64 PRoot and Android WebView.',
    },
  ],
  browser: [
    {
      title: 'Extract page heading & links',
      prompt: 'Open https://example.com and extract the main heading, summary paragraph, and link URL from DOM text.',
    },
    {
      title: 'Summarize top tech headlines',
      prompt: 'Navigate to https://news.ycombinator.com and extract the top 5 visible story titles and domains.',
    },
    {
      title: 'Inspect form fields cleanly',
      prompt: 'Open https://httpbin.org/forms/post and list every interactive form input and button in the DOM.',
    },
  ],
};

/**
 * Interlocked geometric emblem echoing high-precision agent dashboards while tailored to NOVA.
 */
const AgentHeroEmblem: React.FC<{ mode: 'ai' | 'browser' }> = ({ mode }) => (
  <svg
    viewBox="0 0 36 36"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="w-8 h-8 sm:w-9 sm:h-9 shrink-0"
    aria-hidden="true"
  >
    <rect
      x="5"
      y="5"
      width="17"
      height="17"
      rx="5.5"
      transform="rotate(12 13.5 13.5)"
      stroke="currentColor"
      strokeWidth="2.4"
    />
    <rect
      x="13"
      y="13"
      width="17"
      height="17"
      rx="5.5"
      transform="rotate(-14 21.5 21.5)"
      stroke="currentColor"
      strokeWidth="2.4"
    />
    {mode === 'browser' && <circle cx="18" cy="18" r="2.6" fill="var(--nova-accent)" />}
  </svg>
);

function getToolIcon(entry: AgentLogEntry) {
  const name = (entry.toolName || entry.title || '').toLowerCase();
  if (name.includes('find') || name.includes('search')) {
    return <Search className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0" />;
  }
  if (name.includes('read')) {
    return <FileText className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0" />;
  }
  if (name.includes('stage') || name.includes('patch')) {
    return <FileDiff className="w-3.5 h-3.5 text-[var(--nova-accent)] shrink-0" />;
  }
  if (name.includes('check') || name.includes('command')) {
    return <Terminal className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0" />;
  }
  if (name.includes('composio')) {
    return <Plug className="w-3.5 h-3.5 text-[var(--nova-accent)] shrink-0" />;
  }
  return <Globe className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0" />;
}

export const AgentPanel: React.FC<AgentPanelProps> = ({
  mode,
  authToken,
  agentSettings,
  browserSettings,
  onAgentSettingChange,
  onBrowserSettingChange,
  logs,
  prompt,
  onPromptChange,
  status,
  paused,
  browserText,
  remoteBackendConfigured,
  onSubmit,
  onPauseResume,
  onStop,
  onClear,
  onOpenStagedPatch,
  onInspectWorkspaceFile,
  onOpenProviders,
  onOpenSection,
  sessionHistory = [],
  onSelectSession,
}) => {
  const [openMenu, setOpenMenu] = useState<'settings' | 'model' | 'effort' | 'flash' | null>(null);
  const [attachedFiles, setAttachedFiles] = useState<AttachedContextFile[]>([]);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [configuredProviders, setConfiguredProviders] = useState<Record<string, boolean>>({});
  const [integrationStatus, setIntegrationStatus] = useState<IntegrationStatusSummary>({
    githubConnected: false,
    cloudflareConnected: false,
  });
  const [expandedTools, setExpandedTools] = useState<Record<number, boolean>>({});
  const [filesDrawerOpen, setFilesDrawerOpen] = useState(false);
  const [historyDrawerOpen, setHistoryDrawerOpen] = useState(false);
  const [domDrawerOpen, setDomDrawerOpen] = useState(true);
  const [androidInspection, setAndroidInspection] = useState<AndroidDomInspection | null>(null);
  const [androidInspecting, setAndroidInspecting] = useState(false);
  const [androidInspectError, setAndroidInspectError] = useState<string | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFileMeta[]>([]);
  const [workspaceFilesLoading, setWorkspaceFilesLoading] = useState(false);
  const [workspaceFilter, setWorkspaceFilter] = useState('');

  const composerRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  const isRunning = status === 'running' || status === 'paused' || status === 'waiting_help';
  const hasConversation =
    logs.length > 0 ||
    Boolean(browserText && (browserText.url || browserText.title)) ||
    Boolean(mode === 'ai' && androidInspection);
  const providerLabel = PROVIDER_DISPLAY_NAMES[agentSettings.llm_provider] || agentSettings.llm_provider;
  const activeModelMeta = useMemo(
    () => getModelDisplayInfo(agentSettings.llm_provider, agentSettings.llm_model_name),
    [agentSettings.llm_provider, agentSettings.llm_model_name]
  );

  const activeEffort = useMemo(
    () => resolveEffortTier(agentSettings.max_steps, agentSettings.reasoning_effort),
    [agentSettings.max_steps, agentSettings.reasoning_effort]
  );

  const activeTaskTitle = useMemo(() => {
    const firstUser = logs.find((entry) => entry.role === 'user' && entry.content.trim());
    if (!firstUser) return mode === 'browser' ? 'Browser Agent' : 'AI Agent';
    const singleLine = firstUser.content.replace(/\s+/g, ' ').trim();
    return singleLine.length > 68 ? `${singleLine.slice(0, 68)}...` : singleLine;
  }, [logs, mode]);

  const workspaceSummary = useMemo(() => {
    if (logs.length > 0 && activeTaskTitle) {
      return activeTaskTitle;
    }
    return agentSettings.auto_apply_patches !== false
      ? 'NOVA Workspace · Auto-apply & commands on'
      : 'NOVA Workspace · Preview-only patches';
  }, [logs.length, activeTaskTitle, agentSettings.auto_apply_patches]);

  const sessionTouchedFiles = useMemo(() => {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const entry of logs) {
      if (entry.kind !== 'tool' || !entry.toolTarget) continue;
      if (entry.toolName === 'read_file' || entry.toolName === 'stage_patch' || entry.toolName === 'apply_patch') {
        const candidates =
          entry.toolName === 'apply_patch' && entry.stagedShaMap && Object.keys(entry.stagedShaMap).length > 0
            ? Object.keys(entry.stagedShaMap)
            : entry.toolTarget
                .split(' (+')[0]
                .split(',')
                .map((p) => p.split(':')[0].split(' (')[0].trim());
        for (const clean of candidates) {
          if (clean && !clean.includes(' ') && !seen.has(clean)) {
            seen.add(clean);
            paths.push(clean);
          }
        }
      }
    }
    return paths;
  }, [logs]);

  const filteredWorkspaceFiles = useMemo(() => {
    const q = workspaceFilter.trim().toLowerCase();
    const list = q ? workspaceFiles.filter((f) => f.path.toLowerCase().includes(q)) : workspaceFiles;
    return list.slice(0, 50);
  }, [workspaceFiles, workspaceFilter]);

  const hasCustomRuntimeOverrides =
    mode === 'browser'
      ? Boolean(
          browserSettings.engine === 'android_webview' ||
            browserSettings.browser_binary_path ||
            browserSettings.cdp_url ||
            !browserSettings.headless ||
            browserSettings.keep_browser_open ||
            browserSettings.disable_security
        )
      : Boolean(
          agentSettings.override_system_prompt.trim() ||
            agentSettings.tool_calling_method !== 'auto' ||
            agentSettings.auto_apply_patches === false ||
            agentSettings.allow_run_command === false
        );

  useEffect(() => {
    if (logs.length === 0) {
      setExpandedTools({});
      setFilesDrawerOpen(false);
      setWorkspaceFilter('');
    }
  }, [logs.length]);

  useEffect(() => {
    if (hasConversation) {
      logEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [logs.length, hasConversation]);

  const fetchWorkspaceFiles = () => {
    if (!authToken) return;
    setWorkspaceFilesLoading(true);
    apiFetch<{ files?: WorkspaceFileMeta[] }>('/api/workspace/files', authToken)
      .then((res) => {
        if (Array.isArray(res.files)) setWorkspaceFiles(res.files);
      })
      .catch(() => {})
      .finally(() => setWorkspaceFilesLoading(false));
  };

  useEffect(() => {
    if (!filesDrawerOpen || !authToken) return;
    fetchWorkspaceFiles();
  }, [filesDrawerOpen, authToken]);

  const refreshIntegrationStatus = React.useCallback(async () => {
    if (!authToken) return;
    try {
      const res = await apiFetch<IntegrationStatusSummary>('/api/integrations/status', authToken);
      if (!res) return;
      setIntegrationStatus({
        composioConfigured: Boolean(res.composioConfigured),
        githubConnected: Boolean(res.githubConnected),
        githubVia: res.githubVia || 'none',
        githubAccountId: res.githubAccountId,
        cloudflareConnected: Boolean(res.cloudflareConnected),
        cloudflareVia: res.cloudflareVia || 'none',
        cloudflareAccountId: res.cloudflareAccountId,
        remoteBackendConfigured: Boolean(res.remoteBackendConfigured),
      });
    } catch {
      // Non-fatal
    }
  }, [authToken]);

  const refreshProvidersAndIntegrations = useCallback(() => {
    if (!authToken) return;
    apiFetch<{ providers?: Array<{ id: string; configured: boolean }> }>('/api/providers', authToken)
      .then((res) => {
        if (!Array.isArray(res.providers)) return;
        const next: Record<string, boolean> = {};
        for (const p of res.providers) {
          next[p.id] = Boolean(p.configured);
        }
        setConfiguredProviders(next);
      })
      .catch(() => {});
    void refreshIntegrationStatus();
  }, [authToken, refreshIntegrationStatus]);

  useEffect(() => {
    refreshProvidersAndIntegrations();
  }, [refreshProvidersAndIntegrations]);

  useEffect(() => {
    if (openMenu === 'model' || openMenu === 'settings') {
      refreshProvidersAndIntegrations();
    }
  }, [openMenu, refreshProvidersAndIntegrations]);

  useEffect(() => {
    if (!openMenu) return;
    const handlePointer = (e: MouseEvent) => {
      if (composerRef.current && !composerRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', handlePointer);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [openMenu]);

  const handleAttachFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const existingNames = new Set(attachedFiles.map((f) => f.name));
    const added: AttachedContextFile[] = [];
    for (const file of Array.from(fileList).slice(0, 4)) {
      if (existingNames.has(file.name)) continue;
      try {
        const rawText = await file.text();
        if (!rawText.trim()) continue;
        const clipped = rawText.slice(0, 32768);
        existingNames.add(file.name);
        added.push({
          id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          content: clipped,
          chars: clipped.length,
        });
      } catch {
        // Ignore unreadable binary file
      }
    }
    if (added.length > 0) {
      setAttachedFiles((prev) => [...prev, ...added].slice(0, 4));
    }
    e.target.value = '';
  };

  const resetRuntimeDefaults = () => {
    onAgentSettingChange('tool_calling_method', 'auto');
    onAgentSettingChange('llm_temperature', 0.4);
    if (mode === 'browser') {
      onBrowserSettingChange('engine', '');
      onBrowserSettingChange('headless', true);
      onBrowserSettingChange('keep_browser_open', false);
      onBrowserSettingChange('disable_security', false);
      onBrowserSettingChange('browser_binary_path', '');
      onBrowserSettingChange('cdp_url', '');
    } else {
      onAgentSettingChange('override_system_prompt', '');
      onAgentSettingChange('auto_apply_patches', true);
      onAgentSettingChange('allow_run_command', true);
    }
  };

  const submitPrompt = () => {
    if (isRunning && status !== 'waiting_help') return;
    const trimmed = prompt.trim();
    if (!trimmed && attachedFiles.length === 0) return;
    setOpenMenu(null);

    if (attachedFiles.length === 0) {
      onSubmit();
      return;
    }

    const attachmentBlock = attachedFiles
      .map((f) => `\n\n<attached_file name="${f.name}">\n${f.content}\n</attached_file>`)
      .join('');
    const composed = `${trimmed || 'Analyze the attached context.'}${attachmentBlock}`;
    setAttachedFiles([]);
    onSubmit(composed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitPrompt();
    }
  };

  const copyText = (text: string, idx: number) => {
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopiedIndex(idx);
        window.setTimeout(() => setCopiedIndex(null), 1600);
      })
      .catch(() => {});
  };

  const toggleToolExpanded = (idx: number) => {
    setExpandedTools((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  const statusDisplay = (() => {
    switch (status) {
      case 'running':
        return {
          icon: <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--nova-accent)]" />,
          label: 'Running',
          cls: 'text-[var(--nova-accent-text)]',
        };
      case 'paused':
        return {
          icon: <Pause className="w-3.5 h-3.5 text-[var(--nova-warning-fg)]" />,
          label: 'Paused',
          cls: 'text-[var(--nova-warning-fg)]',
        };
      case 'waiting_help':
        return {
          icon: <AlertCircle className="w-3.5 h-3.5 text-[var(--nova-warning-fg)]" />,
          label: 'Waiting for input',
          cls: 'text-[var(--nova-warning-fg)]',
        };
      case 'completed':
        return {
          icon: <CheckCircle2 className="w-3.5 h-3.5 text-[var(--nova-success-fg)]" />,
          label: 'Completed',
          cls: 'text-[var(--nova-success-fg)]',
        };
      case 'error':
        return {
          icon: <AlertCircle className="w-3.5 h-3.5 text-[var(--nova-error-fg)]" />,
          label: 'Error',
          cls: 'text-[var(--nova-error-fg)]',
        };
      case 'stopped':
        return {
          icon: <Square className="w-3.5 h-3.5 text-[var(--nova-text-muted)]" />,
          label: 'Stopped',
          cls: 'text-[var(--nova-text-secondary)]',
        };
      default:
        return {
          icon: <Terminal className="w-3.5 h-3.5 text-[var(--nova-text-muted)]" />,
          label: 'Ready',
          cls: 'text-[var(--nova-text-secondary)]',
        };
    }
  })();

  const canSubmit = Boolean(prompt.trim() || attachedFiles.length > 0);

  const composerBlock = (
    <div ref={composerRef} className="relative w-full">
      {openMenu === 'settings' && (
        <RunSettingsPopover
          mode={mode}
          authToken={authToken}
          workspaceSummary={workspaceSummary}
          agentSettings={agentSettings}
          browserSettings={browserSettings}
          configuredProviders={configuredProviders}
          integrationStatus={integrationStatus}
          hasCustomRuntimeOverrides={hasCustomRuntimeOverrides}
          onAgentSettingChange={onAgentSettingChange}
          onBrowserSettingChange={onBrowserSettingChange}
          onResetDefaults={resetRuntimeDefaults}
          onRefreshIntegrations={refreshIntegrationStatus}
          onOpenSection={(targetSection) => {
            if (onOpenSection) onOpenSection(targetSection);
            else if (targetSection === 'ai_providers') onOpenProviders?.();
          }}
          onClose={() => setOpenMenu(null)}
        />
      )}

      {openMenu === 'model' && (
        <ModelSelectorPopover
          selectedProvider={agentSettings.llm_provider}
          selectedModel={agentSettings.llm_model_name}
          configuredProviders={configuredProviders}
          hasInlineApiKey={Boolean(agentSettings.llm_api_key.trim())}
          onSelect={(pid, mid) => {
            onAgentSettingChange('llm_provider', pid);
            onAgentSettingChange('llm_model_name', mid);
          }}
          onOpenProviders={onOpenProviders}
          onClose={() => setOpenMenu(null)}
        />
      )}

      {openMenu === 'effort' && (
        <div className="w-full max-w-[min(340px,calc(100vw-2rem))] rounded-2xl bg-[var(--nova-surface)] border border-[var(--nova-border-strong)] shadow-2xl overflow-hidden z-30 mb-2.5">
          <div className="px-3.5 py-2.5 border-b border-[var(--nova-border)] flex items-center justify-between gap-2">
            <span className="text-[11px] uppercase tracking-wider font-semibold text-[var(--nova-text-muted)]">
              Step &amp; Reasoning Budget
            </span>
            <span className="text-[11px] font-mono text-[var(--nova-text-muted)] tabular-nums">
              {agentSettings.max_steps} steps · {agentSettings.max_actions} actions
            </span>
          </div>
          <div className="p-1.5 space-y-0.5 max-h-[55vh] overflow-y-auto">
            {EFFORT_PRESETS.map((tier, tierIdx) => {
              const active = activeEffort.id === tier.id;
              return (
                <button
                  key={tier.id}
                  type="button"
                  onClick={() => {
                    onAgentSettingChange('max_steps', tier.maxSteps);
                    onAgentSettingChange('max_actions', tier.maxActions);
                    onAgentSettingChange('reasoning_effort', tier.id);
                    setOpenMenu(null);
                  }}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-xl text-left flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                    active
                      ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)]'
                      : 'text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]/60'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex items-end gap-0.5 h-4 shrink-0" aria-hidden="true">
                      {[0, 1, 2, 3, 4].map((bar) => {
                        const filled = bar <= tierIdx;
                        const heights = ['h-1.5', 'h-2', 'h-2.5', 'h-3', 'h-3.5'];
                        return (
                          <span
                            key={bar}
                            className={`w-[3px] rounded-[1px] ${heights[bar]} ${
                              filled
                                ? active
                                  ? 'bg-[var(--nova-accent)]'
                                  : 'bg-[var(--nova-text-secondary)]'
                                : 'bg-[var(--nova-border-strong)]/60'
                            }`}
                          />
                        );
                      })}
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[var(--nova-text)] leading-tight">
                        {tier.label}
                      </div>
                      <div className="text-[11px] font-mono text-[var(--nova-text-muted)] truncate mt-0.5">
                        {tier.detail}
                      </div>
                    </div>
                  </div>
                  {active && <Check className="w-4 h-4 text-[var(--nova-accent)] shrink-0" />}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {openMenu === 'flash' && (
        <Surface className="p-3 space-y-2 shadow-xl z-30 mb-3">
          <div className="flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-semibold text-[var(--nova-text)] flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 text-[var(--nova-accent)]" />
              <span>Quick Task Templates</span>
            </span>
            {hasConversation && (
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onClear();
                }}
                className="text-xs text-[var(--nova-text-muted)] hover:text-[var(--nova-error-fg)] inline-flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear session</span>
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {QUICK_WORKFLOWS[mode].map((wf) => (
              <button
                key={wf.title}
                type="button"
                onClick={() => {
                  onPromptChange(wf.prompt);
                  setOpenMenu(null);
                }}
                className="min-h-[44px] p-2.5 rounded-lg border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] hover:bg-[var(--nova-surface-muted)] text-left transition-colors cursor-pointer space-y-1"
              >
                <div className="text-xs font-medium text-[var(--nova-text)]">{wf.title}</div>
                <div className="text-[11px] text-[var(--nova-text-muted)] line-clamp-2 leading-snug">
                  {wf.prompt}
                </div>
              </button>
            ))}
          </div>
        </Surface>
      )}

      {/* Prompt Composer matching Browser Use reference */}
      <div className="rounded-2xl bg-[var(--nova-surface)] border border-[var(--nova-border)] focus-within:border-[var(--nova-border-strong)] shadow-sm transition-colors">
        {attachedFiles.length > 0 && (
          <div className="px-4 pt-3 flex flex-wrap gap-2">
            {attachedFiles.map((f) => (
              <div
                key={f.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--nova-bg-subtle)] border border-[var(--nova-border)] text-xs text-[var(--nova-text)]"
              >
                <FileText className="w-3.5 h-3.5 text-[var(--nova-accent)] shrink-0" />
                <span className="font-mono max-w-[160px] truncate">{f.name}</span>
                <span className="text-[11px] font-mono text-[var(--nova-text-muted)] tabular-nums">
                  {Math.max(1, Math.round(f.chars / 1024))}KB
                </span>
                <button
                  type="button"
                  onClick={() => setAttachedFiles((prev) => prev.filter((item) => item.id !== f.id))}
                  aria-label={`Remove ${f.name}`}
                  className="text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer ml-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}

        <textarea
          rows={hasConversation ? 2 : 3}
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          onKeyDown={handleKeyDown}
          dir="auto"
          placeholder={
            status === 'waiting_help'
              ? 'Type your assistance response and submit...'
              : hasConversation
              ? 'Message the agent...'
              : 'Describe what you want the agent to do...'
          }
          className="w-full bg-transparent px-4 pt-4 pb-2 text-[15px] sm:text-base text-[var(--nova-text)] placeholder:text-[var(--nova-text-muted)] outline-none resize-none leading-relaxed"
        />

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept=".txt,.md,.json,.py,.ts,.tsx,.js,.jsx,.html,.css,.yml,.yaml,.sh,.log,.csv,.xml"
          onChange={handleAttachFiles}
          className="hidden"
        />

        <div className="px-2.5 sm:px-3.5 pb-2.5 pt-1 flex items-center justify-between gap-1.5">
          <div className="flex items-center flex-wrap gap-0.5 sm:gap-1 min-w-0">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="Attach text or code context"
              aria-label="Attach context file"
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] transition-colors cursor-pointer shrink-0"
            >
              <Paperclip className="w-[18px] h-[18px]" />
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'settings' ? null : 'settings'))}
              title="Runtime & execution settings"
              aria-label="Toggle runtime settings"
              className={`relative min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer shrink-0 ${
                openMenu === 'settings'
                  ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)]'
                  : 'text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)]'
              }`}
            >
              <SlidersHorizontal className="w-[18px] h-[18px]" />
              {hasCustomRuntimeOverrides && (
                <span className="absolute top-2.5 right-2.5 w-1.5 h-1.5 rounded-full bg-[var(--nova-accent)]" />
              )}
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'model' ? null : 'model'))}
              title={`${providerLabel}: ${agentSettings.llm_model_name}`}
              className={`min-h-[44px] px-2.5 rounded-lg inline-flex items-center gap-1.5 text-xs sm:text-sm font-medium transition-colors cursor-pointer shrink-0 ${
                openMenu === 'model'
                  ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)]'
                  : 'text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)]'
              }`}
            >
              <ProviderLogo providerId={agentSettings.llm_provider} className="w-4 h-4 shrink-0" />
              <span className="truncate max-w-[120px] sm:max-w-[190px]">
                {activeModelMeta.displayName || providerLabel}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'effort' ? null : 'effort'))}
              title={`Step budget: ${activeEffort.detail}`}
              className={`min-h-[44px] px-2.5 rounded-lg inline-flex items-center gap-1 text-xs sm:text-sm font-medium transition-colors cursor-pointer shrink-0 ${
                openMenu === 'effort'
                  ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)]'
                  : 'text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)]'
              }`}
            >
              <span>{activeEffort.label}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'flash' ? null : 'flash'))}
              title="Quick task templates"
              aria-label="Quick task templates"
              className={`min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg transition-colors cursor-pointer shrink-0 ${
                openMenu === 'flash'
                  ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)]'
                  : 'text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)]'
              }`}
            >
              <Zap className="w-[18px] h-[18px]" />
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {mode === 'browser' && isRunning && (
              <button
                type="button"
                onClick={onPauseResume}
                title={paused ? 'Resume browser task' : 'Pause browser task'}
                aria-label={paused ? 'Resume browser task' : 'Pause browser task'}
                className="min-h-[44px] px-3 rounded-lg bg-[var(--nova-surface-muted)] hover:bg-[var(--nova-border)] text-[var(--nova-text)] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{paused ? 'Resume' : 'Pause'}</span>
              </button>
            )}

            {isRunning && (
              <button
                type="button"
                onClick={onStop}
                title="Stop running task"
                aria-label="Stop running task"
                className="min-h-[44px] px-3 rounded-lg bg-[var(--nova-error-bg)] border border-[var(--nova-error-border)] text-[var(--nova-error-fg)] text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Stop</span>
              </button>
            )}

            <button
              type="button"
              onClick={submitPrompt}
              disabled={!canSubmit || (isRunning && status !== 'waiting_help')}
              title={status === 'waiting_help' ? 'Submit response' : 'Run task'}
              aria-label={status === 'waiting_help' ? 'Submit response' : 'Run task'}
              className={`w-11 h-11 min-w-[44px] min-h-[44px] rounded-full inline-flex items-center justify-center transition-colors shrink-0 ${
                canSubmit && (!isRunning || status === 'waiting_help')
                  ? 'bg-[var(--nova-cta-bg)] text-[var(--nova-cta-fg)] hover:bg-[var(--nova-cta-hover)] cursor-pointer'
                  : 'bg-[var(--nova-surface-muted)] text-[var(--nova-text-muted)] cursor-not-allowed'
              }`}
            >
              {isRunning && status !== 'waiting_help' ? (
                <Loader2 className="w-[18px] h-[18px] animate-spin" />
              ) : (
                <ArrowUp className="w-[18px] h-[18px]" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const inspectAndroidDom = async () => {
    if (!authToken || !remoteBackendConfigured || androidInspecting) return;

    setAndroidInspecting(true);
    setAndroidInspectError(null);
    try {
      const result = await apiFetch<AndroidDomInspection>(
        '/api/android-bridge/inspect',
        authToken,
        { method: 'POST', body: '{}' }
      );
      if (!result || result.ok !== true) {
        throw new Error('Android DOM inspection returned an invalid result.');
      }
      setAndroidInspection(result);
    } catch (error) {
      setAndroidInspectError(
        error instanceof Error ? error.message : 'Android DOM inspection failed.'
      );
    } finally {
      setAndroidInspecting(false);
    }
  };

  const androidInspectionPanel = mode === 'ai' ? (
    <Surface className="p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Globe className="w-4 h-4 text-[var(--nova-accent)] shrink-0" />
          <span className="text-sm font-semibold text-[var(--nova-text)]">Android DOM Inspect</span>
        </div>
        <button
          type="button"
          onClick={inspectAndroidDom}
          disabled={!authToken || !remoteBackendConfigured || androidInspecting}
          className="min-h-[38px] px-3 rounded-lg bg-[var(--nova-cta-bg)] text-[var(--nova-cta-fg)] text-xs font-medium inline-flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          {androidInspecting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Search className="w-3.5 h-3.5" />
          )}
          {androidInspecting ? 'Inspecting…' : 'Inspect Android DOM'}
        </button>
      </div>

      {!remoteBackendConfigured && (
        <AlertBanner tone="warning">
          Android DOM inspection requires a configured remote NOVA backend.
        </AlertBanner>
      )}
      {!authToken && (
        <AlertBanner tone="warning">
          Sign in to NOVA before inspecting the Android WebView.
        </AlertBanner>
      )}
      {androidInspectError && (
        <AlertBanner tone="warning">{androidInspectError}</AlertBanner>
      )}

      {androidInspection && (
        <div className="space-y-2 text-xs text-[var(--nova-text-secondary)]">
          <div className="font-medium text-[var(--nova-text)]">
            DOM inspection completed successfully.
          </div>
          <div>
            Page state: <span className="font-mono">{androidInspection.readyState || 'unknown'}</span>
          </div>
          {androidInspection.inspection_mode && (
            <div>
              Inspection mode: <span className="font-mono">{androidInspection.inspection_mode}</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>Headings: {androidInspection.headings_count ?? 0}</div>
            <div>Links: {androidInspection.links_count ?? 0}</div>
            <div>Forms: {androidInspection.forms_count ?? 0}</div>
            <div>Fields: {androidInspection.fields_count ?? 0}</div>
          </div>
          {androidInspection.elements_truncated && (
            <div className="text-[var(--nova-text-muted)]">
              Some page elements were omitted by the inspection limit.
            </div>
          )}
        </div>
      )}
    </Surface>
  ) : null;

  // --- Idle Hero Layout ---
  if (!hasConversation) {
    return (
      <div className="min-h-[calc(100vh-12rem)] flex flex-col justify-center py-6 sm:py-12">
        <div className="w-full max-w-3xl mx-auto space-y-6">
          <div className="space-y-3">
            <div className="text-[11px] font-mono tracking-[0.22em] uppercase text-[var(--nova-text-muted)]">
              CONSOLE / {mode === 'browser' ? 'BROWSER AGENT' : 'AI AGENT'}
            </div>
            <div className="flex items-center gap-3 text-[var(--nova-text)]">
              <AgentHeroEmblem mode={mode} />
              <h2 className="text-3xl sm:text-4xl font-bold tracking-tight">
                {mode === 'browser' ? 'Browser Agent' : 'AI Agent'}
              </h2>
            </div>
          </div>
        {composerBlock}
        {androidInspectionPanel}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--nova-text-muted)] px-1">
            <span>
              {mode === 'browser'
                ? `${
                    browserSettings.engine === 'android_webview'
                      ? 'Android WebView bridge'
                      : remoteBackendConfigured
                      ? browserSettings.headless
                        ? 'Remote Headless Chromium'
                        : 'Remote Windowed Chromium'
                      : 'Live Server HTTP DOM Engine'
                  } · DOM-only (use_vision=False)`
                : `${providerLabel} · Workspace tools · ${agentSettings.max_steps} max steps`}
            </span>
            <div className="flex items-center gap-3">
              {sessionHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => setHistoryDrawerOpen((v) => !v)}
                  className="inline-flex items-center gap-1.5 text-xs text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] cursor-pointer"
                >
                  <History className="w-3.5 h-3.5" />
                  <span>History ({sessionHistory.length})</span>
                </button>
              )}
              <span className={`inline-flex items-center gap-1.5 font-mono ${statusDisplay.cls}`}>
                {statusDisplay.icon}
                <span>{statusDisplay.label}</span>
              </span>
            </div>
          </div>

          {historyDrawerOpen && sessionHistory.length > 0 && (
            <Surface className="p-3.5 space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-[var(--nova-text)]">
                <span className="inline-flex items-center gap-1.5">
                  <History className="w-3.5 h-3.5 text-[var(--nova-accent)]" />
                  <span>Recent {mode === 'browser' ? 'Browser' : 'AI'} Sessions</span>
                </span>
                <button
                  type="button"
                  onClick={() => setHistoryDrawerOpen(false)}
                  aria-label="Close history"
                  className="text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="max-h-48 overflow-y-auto divide-y divide-[var(--nova-border)] rounded-lg border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)]">
                {sessionHistory.map((item) => (
                  <button
                    key={item.taskId}
                    type="button"
                    onClick={() => {
                      onSelectSession?.(item);
                      setHistoryDrawerOpen(false);
                    }}
                    className="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-[var(--nova-surface-muted)] cursor-pointer"
                  >
                    <span dir="auto" className="truncate text-[var(--nova-text)] font-medium">
                      {item.title}
                    </span>
                    <span className="font-mono text-[11px] text-[var(--nova-text-muted)] shrink-0">
                      {item.status}
                    </span>
                  </button>
                ))}
              </div>
            </Surface>
          )}

          {mode === 'browser' && !remoteBackendConfigured && browserSettings.engine === 'android_webview' && (
            <AlertBanner tone="warning">
              Android WebView Companion Bridge requires a connected remote Android runtime (
              <span className="font-mono font-medium">NOVA_BACKEND_URL</span>). Switch Browser Execution Engine to{' '}
              <span className="font-mono font-medium">Auto</span> to run live on the server DOM engine.
            </AlertBanner>
          )}
        </div>
      </div>
    );
  }

  // --- Active Browser-Use Execution Timeline Workspace ---
  return (
    <div className="max-w-3xl mx-auto flex flex-col min-h-[calc(100vh-7.5rem)] lg:min-h-[calc(100vh-9.5rem)] space-y-4">
      {/* Compact Session Top Bar */}
      <div className="flex items-center justify-between gap-3 pb-3 border-b border-[var(--nova-border)]">
        <div className="flex items-center gap-2.5 min-w-0">
          <AgentHeroEmblem mode={mode} />
          <div className="min-w-0">
            <div dir="auto" className="text-sm sm:text-base font-semibold text-[var(--nova-text)] truncate">
              {activeTaskTitle}
            </div>
            <div className="flex items-center gap-2 text-[11px] font-mono text-[var(--nova-text-muted)]">
              <span className={`inline-flex items-center gap-1 ${statusDisplay.cls}`}>
                {statusDisplay.icon}
                <span>{statusDisplay.label}</span>
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate">{agentSettings.llm_model_name}</span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {mode === 'browser' && browserText && (browserText.url || browserText.title) && (
            <button
              type="button"
              onClick={() => setDomDrawerOpen((v) => !v)}
              className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                domDrawerOpen
                  ? 'bg-[var(--nova-surface-muted)] border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                  : 'border-[var(--nova-border)] text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]'
              }`}
            >
              <Globe className="w-3.5 h-3.5" />
              <span>DOM</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setFilesDrawerOpen((v) => !v)}
            className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
              filesDrawerOpen
                ? 'bg-[var(--nova-surface-muted)] border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                : 'border-[var(--nova-border)] text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]'
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>Files</span>
            {sessionTouchedFiles.length > 0 && (
              <span className="font-mono text-[11px] text-[var(--nova-text-muted)] tabular-nums">
                ({sessionTouchedFiles.length})
              </span>
            )}
          </button>

          {sessionHistory.length > 0 && (
            <button
              type="button"
              onClick={() => setHistoryDrawerOpen((v) => !v)}
              className={`min-h-[38px] px-2.5 rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                historyDrawerOpen
                  ? 'bg-[var(--nova-surface-muted)] border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                  : 'border-[var(--nova-border)] text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]'
              }`}
            >
              <History className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">History</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClear}
            title="Start new session"
            aria-label="Start new session"
            className="min-h-[38px] px-2.5 rounded-lg border border-[var(--nova-border)] text-xs font-medium text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">New</span>
          </button>
        </div>
      </div>

      {historyDrawerOpen && sessionHistory.length > 0 && (
        <Surface className="p-3.5 space-y-2">
          <div className="flex items-center justify-between text-xs font-semibold text-[var(--nova-text)]">
            <span className="inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[var(--nova-accent)]" />
              <span>Saved {mode === 'browser' ? 'Browser' : 'AI'} Sessions</span>
            </span>
            <button
              type="button"
              onClick={() => setHistoryDrawerOpen(false)}
              aria-label="Close history"
              className="text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="max-h-48 overflow-y-auto divide-y divide-[var(--nova-border)] rounded-lg border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)]">
            {sessionHistory.map((item) => (
              <button
                key={item.taskId}
                type="button"
                onClick={() => {
                  onSelectSession?.(item);
                  setHistoryDrawerOpen(false);
                }}
                className="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-2 hover:bg-[var(--nova-surface-muted)] cursor-pointer"
              >
                <span dir="auto" className="truncate text-[var(--nova-text)] font-medium">
                  {item.title}
                </span>
                <span className="font-mono text-[11px] text-[var(--nova-text-muted)] shrink-0">
                  {item.status}
                </span>
              </button>
            ))}
          </div>
        </Surface>
      )}

      {/* Files Drawer */}
      {filesDrawerOpen && (
        <Surface className="p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--nova-text)]">
              <FolderOpen className="w-4 h-4 text-[var(--nova-accent)]" />
              <span>Workspace &amp; Session Files</span>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={fetchWorkspaceFiles}
                disabled={workspaceFilesLoading}
                aria-label="Refresh workspace files"
                title="Refresh workspace files"
                className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-md text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${workspaceFilesLoading ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => setFilesDrawerOpen(false)}
                aria-label="Close Files drawer"
                className="min-h-[32px] min-w-[32px] inline-flex items-center justify-center rounded-md text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {sessionTouchedFiles.length > 0 && (
            <div className="space-y-1.5">
              <div className="text-[11px] uppercase tracking-wider font-medium text-[var(--nova-text-muted)]">
                Touched in This Session
              </div>
              <div className="flex flex-wrap gap-1.5">
                {sessionTouchedFiles.map((filePath) => (
                  <button
                    key={filePath}
                    type="button"
                    onClick={() => onInspectWorkspaceFile?.(filePath)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[var(--nova-bg-subtle)] border border-[var(--nova-border)] hover:border-[var(--nova-border-strong)] text-xs font-mono text-[var(--nova-text)] cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-[var(--nova-accent)] shrink-0" />
                    <span className="truncate max-w-[240px]">{filePath}</span>
                    {onInspectWorkspaceFile && <ExternalLink className="w-3 h-3 text-[var(--nova-text-muted)]" />}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={workspaceFilter}
                onChange={(e) => setWorkspaceFilter(e.target.value)}
                placeholder="Filter workspace files (e.g. backend/, AgentPanel)..."
                className="nova-input text-xs font-mono min-h-[38px]"
              />
            </div>

            {workspaceFilesLoading ? (
              <div className="flex items-center gap-2 text-xs text-[var(--nova-text-muted)] py-2">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Indexing workspace files...</span>
              </div>
            ) : (
              <div className="max-h-48 overflow-y-auto divide-y divide-[var(--nova-border)] rounded-lg border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)]">
                {filteredWorkspaceFiles.map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => onInspectWorkspaceFile?.(f.path)}
                    className="w-full px-3 py-2 text-left text-xs font-mono flex items-center justify-between gap-2 hover:bg-[var(--nova-surface-muted)] cursor-pointer"
                  >
                    <span className="truncate text-[var(--nova-text)]">{f.path}</span>
                    <span className="text-[11px] text-[var(--nova-text-muted)] tabular-nums shrink-0">
                      {f.size} B
                    </span>
                  </button>
                ))}
                {filteredWorkspaceFiles.length === 0 && (
                  <div className="px-3 py-3 text-xs text-[var(--nova-text-muted)]">
                    No matching workspace files.
                  </div>
                )}
              </div>
            )}
          </div>
        </Surface>
      )}

      {mode === 'browser' && !remoteBackendConfigured && browserSettings.engine === 'android_webview' && (
        <AlertBanner tone="warning">
          Android WebView Companion Bridge requires a connected remote Android runtime (
          <span className="font-mono font-medium">NOVA_BACKEND_URL</span>). Switch Browser Execution Engine to Auto to run live on the server DOM engine.
        </AlertBanner>
      )}

      {status === 'waiting_help' && (
        <AlertBanner tone="warning">
          Browser Agent is paused and waiting for your assistance. Enter your guidance below and press submit to continue.
        </AlertBanner>
      )}

      {androidInspectionPanel}

      {mode === 'browser' && domDrawerOpen && browserText && (browserText.url || browserText.title) && (
        <Surface className="p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 min-w-0">
              <Globe className="w-4 h-4 text-[var(--nova-accent)] shrink-0" />
              <span className="font-semibold text-[var(--nova-text)] truncate">
                {browserText.title || 'Active DOM Page'}
              </span>
            </div>
            <span className="font-mono text-[var(--nova-text-muted)] truncate max-w-full">
              {browserText.url}
            </span>
          </div>
          {browserText.excerpt && (
            <pre className="nova-code-block text-xs font-mono p-3 overflow-x-auto max-h-36 leading-relaxed">
              {browserText.excerpt}
            </pre>
          )}
        </Surface>
      )}

      {/* Browser-Use-Style Vertical Execution Timeline */}
      <div className="flex-1 overflow-y-auto space-y-3 pr-1 pb-2">
        {logs.map((entry, idx) => {
          const kind = entry.kind || 'message';

          if (kind === 'divider') {
            return (
              <div key={idx} className="flex items-center gap-3 py-2 text-xs text-[var(--nova-text-muted)]">
                <div className="h-px flex-1 bg-[var(--nova-border)]" />
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] shrink-0">
                  <Sparkles className="w-3 h-3" />
                  <span>{entry.content}</span>
                </span>
                <div className="h-px flex-1 bg-[var(--nova-border)]" />
              </div>
            );
          }

          if (kind === 'milestone') {
            const active = entry.toolStatus === 'running' && isRunning;
            const failed = entry.toolStatus === 'error' || (entry.toolStatus === 'running' && status === 'error');
            const halted = entry.toolStatus === 'running' && status === 'stopped';
            return (
              <div key={idx} className="flex items-start gap-2.5 pt-2">
                {active ? (
                  <Loader2 className="w-4 h-4 animate-spin text-[var(--nova-accent)] shrink-0 mt-0.5" />
                ) : failed ? (
                  <AlertCircle className="w-4 h-4 text-[var(--nova-error-fg)] shrink-0 mt-0.5" />
                ) : halted ? (
                  <Square className="w-3.5 h-3.5 text-[var(--nova-text-muted)] shrink-0 mt-1" />
                ) : (
                  <CheckCircle2 className="w-4 h-4 text-[var(--nova-text)] shrink-0 mt-0.5" />
                )}
                <div dir="auto" className="text-[14px] font-medium text-[var(--nova-text)] leading-snug">
                  {entry.title || entry.content}
                </div>
              </div>
            );
          }

          if (kind === 'tool') {
            const expanded = Boolean(expandedTools[idx]);
            const hasDetails = Boolean(
              entry.toolOutput?.trim() ||
                entry.stagedPatch ||
                entry.toolCommand ||
                entry.exitCode !== undefined
            );
            const isCommandEntry =
              entry.toolName === 'run_command' ||
              entry.toolName === 'run_workspace_check' ||
              Boolean(entry.toolCommand);
            return (
              <div key={idx} className="pl-5 ml-2 border-l border-[var(--nova-border)]">
                <button
                  type="button"
                  onClick={() => hasDetails && toggleToolExpanded(idx)}
                  className={`w-full text-left flex items-center gap-2 py-1.5 px-2 rounded-lg transition-colors ${
                    hasDetails ? 'hover:bg-[var(--nova-surface-muted)]/75 cursor-pointer' : 'cursor-default'
                  }`}
                >
                  {getToolIcon(entry)}
                  <span className="text-xs text-[var(--nova-text-secondary)] whitespace-nowrap shrink-0">
                    {entry.title || entry.toolName || 'Action'}
                  </span>
                  {entry.toolTarget && (
                    <span
                      className={`px-2 py-0.5 rounded-md border text-xs font-mono truncate max-w-[210px] sm:max-w-[380px] ${
                        entry.toolStatus === 'error'
                          ? 'bg-[var(--nova-error-bg)] border-[var(--nova-error-border)] text-[var(--nova-error-fg)]'
                          : 'bg-[var(--nova-surface-muted)] border-[var(--nova-border)] text-[var(--nova-text)]'
                      }`}
                    >
                      {entry.toolTarget}
                    </span>
                  )}
                  {hasDetails && (
                    <ChevronRight
                      className={`w-3.5 h-3.5 text-[var(--nova-text-muted)] ml-auto shrink-0 transition-transform ${
                        expanded ? 'rotate-90' : ''
                      }`}
                    />
                  )}
                </button>

                {expanded && hasDetails && (
                  <div className="mt-1 mb-1.5 ml-2 space-y-2">
                    {isCommandEntry && entry.toolCommand && (
                      <pre className="nova-code-block px-3 py-2 text-xs font-mono overflow-x-auto whitespace-pre-wrap break-words text-[var(--nova-text)]">
                        $ {entry.toolCommand}
                      </pre>
                    )}
                    {entry.toolOutput && (
                      <pre className="nova-code-block p-3 text-xs font-mono max-h-56 overflow-auto whitespace-pre-wrap break-words leading-relaxed">
                        {entry.toolOutput}
                      </pre>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono text-[var(--nova-text-muted)]">
                      <span className="inline-flex items-center gap-2">
                        <span>{entry.durationSec ? `Completed in ${entry.durationSec}s` : 'Completed'}</span>
                        {entry.exitCode !== undefined && (
                          <span
                            className={
                              entry.exitCode === 0
                                ? 'text-[var(--nova-success-fg)]'
                                : 'text-[var(--nova-error-fg)]'
                            }
                          >
                            exit {entry.exitCode}
                          </span>
                        )}
                        {(entry.appliedPatch || entry.toolName === 'apply_patch') && (
                          <span className="inline-flex items-center gap-1 text-[var(--nova-success-fg)]">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Applied automatically</span>
                          </span>
                        )}
                      </span>
                      {(entry.appliedPatch || entry.toolName === 'apply_patch') &&
                      onInspectWorkspaceFile &&
                      (() => {
                        const targetPath =
                          (entry.stagedShaMap && Object.keys(entry.stagedShaMap)[0]) ||
                          entry.toolTarget?.split(' (+')[0]?.split(',')[0]?.trim();
                        return targetPath ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => onInspectWorkspaceFile(targetPath)}
                          >
                            <FolderOpen className="w-3.5 h-3.5" />
                            <span>Inspect File</span>
                          </Button>
                        ) : null;
                      })()}
                      {!entry.appliedPatch &&
                        entry.toolName !== 'apply_patch' &&
                        entry.stagedPatch &&
                        onOpenStagedPatch && (
                          <Button
                            type="button"
                            size="sm"
                            variant="primary"
                            onClick={() => onOpenStagedPatch(entry.stagedPatch || '', entry.stagedShaMap)}
                          >
                            <FileDiff className="w-3.5 h-3.5" />
                            <span>Review in Apply Patches</span>
                          </Button>
                        )}
                    </div>
                  </div>
                )}
              </div>
            );
          }

          if (kind === 'thought') {
            return (
              <div key={idx} className="pt-1 text-xs font-medium text-[var(--nova-text-muted)]">
                {entry.content || `Thought for ${entry.durationSec ?? 1}s`}
              </div>
            );
          }

          if (entry.role === 'user') {
            return (
              <div
                key={idx}
                className="rounded-2xl bg-[var(--nova-surface-muted)] border border-[var(--nova-border-strong)] px-4 py-3 text-[15px] text-[var(--nova-text)] leading-relaxed"
              >
                <div dir="auto" className="whitespace-pre-wrap break-words">
                  {entry.content}
                </div>
              </div>
            );
          }

          return (
            <div key={idx} className="group space-y-1.5 pt-1">
              <div
                dir="auto"
                className="max-w-none break-words text-[15px] leading-relaxed text-[var(--nova-text)] space-y-2 [&_p]:leading-relaxed [&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:bg-[var(--nova-code-bg)] [&_pre]:border [&_pre]:border-[var(--nova-border)] [&_pre]:overflow-x-auto [&_pre]:text-xs [&_code]:font-mono [&_code]:text-[0.85em] [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_a]:text-[var(--nova-accent-text)] [&_a]:underline"
              >
                <Markdown>{entry.content}</Markdown>
              </div>
              <div className="flex items-center gap-3 pt-0.5">
                <button
                  type="button"
                  onClick={() => copyText(entry.content, idx)}
                  aria-label="Copy response"
                  className="inline-flex items-center gap-1 text-[11px] text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
                >
                  {copiedIndex === idx ? (
                    <>
                      <Check className="w-3 h-3 text-[var(--nova-success-fg)]" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3 h-3" />
                      <span>Copy</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          );
        })}

        {isRunning && logs[logs.length - 1]?.role === 'user' && (
          <div className="flex items-center gap-2 pt-2 text-xs font-medium text-[var(--nova-text-muted)]">
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--nova-accent)]" />
            <span>Planning next step...</span>
          </div>
        )}

        <div ref={logEndRef} />
      </div>

      {/* Bottom Sticky Composer */}
      <div className="sticky bottom-2 z-20 pt-2 bg-[var(--nova-bg)]/95 backdrop-blur-sm">
        {composerBlock}
      </div>
    </div>
  );
};
