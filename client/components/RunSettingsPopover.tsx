import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Cloud,
  FolderCode,
  GitBranch,
  Globe,
  HardDrive,
  KeyRound,
  Link2,
  Loader2,
  Plug,
  RotateCcw,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import type { AgentSettings, BrowserSettings, NovaSection } from '../../shared/config.ts';
import {
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_METADATA,
  TOOL_CALLING_METHODS,
} from '../../shared/config.ts';
import { type ComposioToolkit, launchComposioConnectPopup } from '../lib/composio.ts';
import { AlertBanner, Button, CheckboxRow, FormField } from './ui/Primitives.tsx';

export interface IntegrationStatusSummary {
  composioConfigured?: boolean;
  githubConnected: boolean;
  githubVia?: 'composio' | 'token' | 'none';
  githubAccountId?: string;
  cloudflareConnected: boolean;
  cloudflareVia?: 'composio' | 'token' | 'none';
  cloudflareAccountId?: string;
  remoteBackendConfigured?: boolean;
}

interface RunSettingsPopoverProps {
  mode: 'ai' | 'browser';
  authToken?: string | null;
  workspaceSummary: string;
  agentSettings: AgentSettings;
  browserSettings: BrowserSettings;
  configuredProviders: Record<string, boolean>;
  integrationStatus: IntegrationStatusSummary;
  hasCustomRuntimeOverrides: boolean;
  onAgentSettingChange: <K extends keyof AgentSettings>(key: K, value: AgentSettings[K]) => void;
  onBrowserSettingChange: <K extends keyof BrowserSettings>(key: K, value: BrowserSettings[K]) => void;
  onResetDefaults: () => void;
  onRefreshIntegrations?: () => void | Promise<void>;
  onOpenSection?: (section: NovaSection) => void;
  onClose: () => void;
}

type RunSettingsSubView = 'home' | 'workspace' | 'runtime' | 'integrations' | 'credentials';

/**
 * Subtle dotted halftone globe graphic matching the Run settings card header accent.
 */
const DottedGlobeAccent: React.FC = () => (
  <svg
    viewBox="0 0 140 88"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    className="w-36 h-22 pointer-events-none select-none opacity-85"
    aria-hidden="true"
  >
    {/* Subtle grid dots forming a curved globe horizon */}
    {[
      [54, 14], [64, 12], [74, 11], [84, 11], [94, 12], [104, 14], [114, 17],
      [44, 21], [54, 19], [64, 18], [74, 17], [84, 17], [94, 18], [104, 20], [114, 23], [124, 27],
      [38, 28], [48, 26], [58, 25], [68, 24], [78, 24], [88, 24], [98, 25], [108, 27], [118, 30], [128, 34],
      [34, 36], [44, 34], [54, 32], [64, 31], [74, 31], [84, 31], [94, 32], [104, 34], [114, 37], [124, 41],
      [32, 44], [42, 42], [52, 40], [62, 39], [72, 39], [82, 39], [92, 40], [102, 42], [112, 45], [122, 49],
      [34, 52], [44, 50], [54, 48], [64, 47], [74, 47], [84, 47], [94, 48], [104, 50], [114, 53], [124, 57],
      [40, 60], [50, 58], [60, 56], [70, 55], [80, 55], [90, 56], [100, 58], [110, 61], [120, 65],
      [48, 68], [58, 66], [68, 64], [78, 64], [88, 65], [98, 67], [108, 70],
    ].map(([cx, cy], idx) => {
      const isAccent =
        (cx >= 68 && cx <= 98 && cy >= 24 && cy <= 40) ||
        (cx === 84 && cy === 17);
      return (
        <circle
          key={idx}
          cx={cx}
          cy={cy}
          r={isAccent ? 1.55 : 1.15}
          fill={isAccent ? '#ea580c' : 'currentColor'}
          className={isAccent ? 'opacity-90' : 'text-[var(--nova-text-muted)] opacity-30'}
        />
      );
    })}
    <path
      d="M28 56C46 20 96 6 132 28"
      stroke="currentColor"
      strokeWidth="0.8"
      className="text-[var(--nova-border-strong)] opacity-50"
    />
  </svg>
);

export const RunSettingsPopover: React.FC<RunSettingsPopoverProps> = ({
  mode,
  authToken = null,
  workspaceSummary,
  agentSettings,
  browserSettings,
  configuredProviders,
  integrationStatus,
  hasCustomRuntimeOverrides,
  onAgentSettingChange,
  onBrowserSettingChange,
  onResetDefaults,
  onRefreshIntegrations,
  onOpenSection,
  onClose,
}) => {
  const [subView, setSubView] = useState<RunSettingsSubView>('home');
  const [connectingToolkit, setConnectingToolkit] = useState<ComposioToolkit | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const connectCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      connectCleanupRef.current?.();
      connectCleanupRef.current = null;
    };
  }, []);

  const startComposioConnect = async (toolkit: ComposioToolkit) => {
    setConnectError(null);
    setConnectingToolkit(toolkit);
    connectCleanupRef.current?.();
    connectCleanupRef.current = await launchComposioConnectPopup({
      toolkit,
      authToken,
      onSuccess: async () => {
        await onRefreshIntegrations?.();
      },
      onError: (msg) => {
        setConnectError(msg);
      },
      onSettled: () => {
        setConnectingToolkit(null);
      },
    });
  };

  const providerLabel =
    PROVIDER_DISPLAY_NAMES[agentSettings.llm_provider] || agentSettings.llm_provider;
  const activeProviderMeta = PROVIDER_METADATA[agentSettings.llm_provider];
  const providerReady = activeProviderMeta
    ? !activeProviderMeta.requiresApiKey ||
      Boolean(configuredProviders[agentSettings.llm_provider]) ||
      Boolean(agentSettings.llm_api_key.trim())
    : false;
  const configuredCount = Object.values(PROVIDER_METADATA).filter(
    (m) => !m.requiresApiKey || Boolean(configuredProviders[m.id])
  ).length;

  const integrationsSummary = (() => {
    const gh = integrationStatus.githubConnected;
    const cf = integrationStatus.cloudflareConnected;
    const bothComposio =
      integrationStatus.githubVia === 'composio' &&
      integrationStatus.cloudflareVia === 'composio';
    if (gh && cf) {
      return bothComposio
        ? 'GitHub & Cloudflare via Composio'
        : 'GitHub & Cloudflare connected';
    }
    if (gh) {
      return integrationStatus.githubVia === 'composio'
        ? 'GitHub via Composio'
        : 'GitHub connected';
    }
    if (cf) {
      return integrationStatus.cloudflareVia === 'composio'
        ? 'Cloudflare via Composio'
        : 'Cloudflare connected';
    }
    return 'Not connected';
  })();

  const credentialsSummary = (() => {
    if (activeProviderMeta && !activeProviderMeta.requiresApiKey) {
      return `${providerLabel} ready (local)`;
    }
    if (providerReady) {
      return `${providerLabel} connected`;
    }
    return `${providerLabel} not configured`;
  })();

  const runtimeSummary =
    mode === 'browser'
      ? `${
          browserSettings.engine === 'android_webview'
            ? 'Android WebView'
            : browserSettings.headless
            ? 'Headless Chromium'
            : 'Windowed Chromium'
        } · Temp ${agentSettings.llm_temperature.toFixed(2)}`
      : `${agentSettings.tool_calling_method} tools · Temp ${agentSettings.llm_temperature.toFixed(2)}`;

  if (subView !== 'home') {
    const subTitles: Record<Exclude<RunSettingsSubView, 'home'>, string> = {
      workspace: 'Workspace & Automation',
      runtime: mode === 'browser' ? 'Browser Runtime' : 'Execution Parameters',
      integrations: 'Integrations',
      credentials: 'Credentials',
    };

    return (
      <div className="w-full max-w-[min(440px,calc(100vw-2rem))] rounded-2xl bg-[var(--nova-surface)] border border-[var(--nova-border-strong)] shadow-2xl overflow-hidden z-30 mb-2.5">
        <div className="px-3.5 py-3 border-b border-[var(--nova-border)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setConnectError(null);
                setSubView('home');
              }}
              aria-label="Back to Run settings"
              className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="text-sm font-semibold text-[var(--nova-text)] truncate">
              {subTitles[subView]}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Run settings"
            className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5 max-h-[55vh] sm:max-h-[380px] overflow-y-auto">
          {subView === 'workspace' && (
            <>
              <div className="space-y-2">
                <CheckboxRow
                  checked={agentSettings.auto_apply_patches !== false}
                  onChange={(v) => onAgentSettingChange('auto_apply_patches', v)}
                  label="Auto-validate & apply patches"
                  description="Validate diffs and write changes automatically without manual approval"
                />
                <CheckboxRow
                  checked={agentSettings.allow_run_command !== false}
                  onChange={(v) => onAgentSettingChange('allow_run_command', v)}
                  label="Allow workspace commands"
                  description="Run safe non-interactive commands (Ran command) inside the workspace"
                />
              </div>

              {onOpenSection && (
                <Button
                  type="button"
                  variant="secondary"
                  className="w-full justify-between"
                  onClick={() => {
                    onClose();
                    onOpenSection('code_workspace');
                  }}
                >
                  <span className="inline-flex items-center gap-2">
                    <FolderCode className="w-4 h-4 text-[var(--nova-accent)]" />
                    <span>Open Code Workspace</span>
                  </span>
                  <ChevronRight className="w-4 h-4 text-[var(--nova-text-muted)]" />
                </Button>
              )}
            </>
          )}

          {subView === 'runtime' && mode === 'browser' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormField label="Browser Engine">
                  <select
                    value={browserSettings.engine || ''}
                    onChange={(e) =>
                      onBrowserSettingChange('engine', e.target.value as BrowserSettings['engine'])
                    }
                    className="nova-input text-xs"
                  >
                    <option value="">Auto / Chromium (Default)</option>
                    <option value="android_webview">Android WebView Bridge</option>
                  </select>
                </FormField>
                <FormField label="Tool Calling">
                  <select
                    value={agentSettings.tool_calling_method}
                    onChange={(e) => onAgentSettingChange('tool_calling_method', e.target.value)}
                    className="nova-input text-xs"
                  >
                    {TOOL_CALLING_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </FormField>
              </div>

              <div className="space-y-2">
                <CheckboxRow
                  checked={browserSettings.headless}
                  onChange={(v) => onBrowserSettingChange('headless', v)}
                  label="Headless browser"
                  description="Termux / server mode"
                />
                <CheckboxRow
                  checked={browserSettings.keep_browser_open}
                  onChange={(v) => onBrowserSettingChange('keep_browser_open', v)}
                  label="Keep session open"
                  description="Reuse active DOM context"
                />
                <CheckboxRow
                  checked={browserSettings.disable_security}
                  onChange={(v) => onBrowserSettingChange('disable_security', v)}
                  label="Disable security flags"
                  description="Cross-origin DOM mode"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormField label="Chromium Binary Path" hint="Optional">
                  <input
                    type="text"
                    value={browserSettings.browser_binary_path}
                    onChange={(e) => onBrowserSettingChange('browser_binary_path', e.target.value)}
                    placeholder="/usr/bin/chromium"
                    className="nova-input font-mono text-xs"
                  />
                </FormField>
                <FormField label="CDP Endpoint" hint="Optional">
                  <input
                    type="text"
                    value={browserSettings.cdp_url}
                    onChange={(e) => onBrowserSettingChange('cdp_url', e.target.value)}
                    placeholder="http://127.0.0.1:9222"
                    className="nova-input font-mono text-xs"
                  />
                </FormField>
              </div>

              <FormField label="Temperature" hint={agentSettings.llm_temperature.toFixed(2)}>
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.05}
                  value={agentSettings.llm_temperature}
                  onChange={(e) => onAgentSettingChange('llm_temperature', Number(e.target.value))}
                  className="w-full accent-[var(--nova-accent)] cursor-pointer"
                />
              </FormField>

              <div className="text-[11px] font-mono text-[var(--nova-text-muted)]">
                DOM-only · use_vision=False · zero screenshots
              </div>
            </>
          )}

          {subView === 'runtime' && mode === 'ai' && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <FormField label="Tool Calling Method">
                  <select
                    value={agentSettings.tool_calling_method}
                    onChange={(e) => onAgentSettingChange('tool_calling_method', e.target.value)}
                    className="nova-input text-xs"
                  >
                    {TOOL_CALLING_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </FormField>
                <FormField
                  label="Temperature"
                  hint={
                    /^(o1|o3|o4|gpt-5|gpt-6)([.\-_]|$)|^gemini-4-|^deepseek-reasoner$/i.test(
                      agentSettings.llm_model_name.trim()
                    )
                      ? `${agentSettings.llm_temperature.toFixed(2)} (auto-omitted for reasoning model)`
                      : agentSettings.llm_temperature.toFixed(2)
                  }
                >
                  <div className="min-h-[44px] flex items-center">
                    <input
                      type="range"
                      min={0}
                      max={1.5}
                      step={0.05}
                      value={agentSettings.llm_temperature}
                      onChange={(e) => onAgentSettingChange('llm_temperature', Number(e.target.value))}
                      className="w-full accent-[var(--nova-accent)] cursor-pointer"
                    />
                  </div>
                </FormField>
              </div>
              <FormField label="System Prompt Override" hint="Optional">
                <textarea
                  rows={3}
                  value={agentSettings.override_system_prompt}
                  onChange={(e) => onAgentSettingChange('override_system_prompt', e.target.value)}
                  placeholder="Optional custom instructions for AI Agent..."
                  className="nova-input text-xs"
                />
              </FormField>
            </>
          )}

          {subView === 'integrations' && (
            <div className="space-y-2.5">
              <div className="px-3.5 py-3 rounded-xl border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-teal-500/15 text-teal-400 flex items-center justify-center shrink-0">
                      <GitBranch className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[var(--nova-text)]">GitHub</div>
                      <div className="text-[11px] text-[var(--nova-text-muted)] truncate">
                        {integrationStatus.githubVia === 'composio'
                          ? 'Connected via Composio'
                          : integrationStatus.githubConnected
                          ? 'GITHUB_TOKEN configured on server'
                          : integrationStatus.composioConfigured
                          ? 'Ready to connect via Composio'
                          : 'Configure COMPOSIO_API_KEY on server'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSection?.('github');
                    }}
                    aria-label="Open GitHub integration"
                    className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-medium text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <span>Open</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={integrationStatus.githubVia === 'composio' ? 'secondary' : 'primary'}
                  className="w-full"
                  disabled={connectingToolkit !== null || integrationStatus.composioConfigured === false}
                  onClick={() => void startComposioConnect('github')}
                >
                  {connectingToolkit === 'github' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {integrationStatus.githubVia === 'composio'
                      ? 'Reconnect GitHub via Composio'
                      : 'Connect GitHub via Composio'}
                  </span>
                </Button>
              </div>

              <div className="px-3.5 py-3 rounded-xl border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-8 h-8 rounded-lg bg-orange-500/15 text-orange-400 flex items-center justify-center shrink-0">
                      <Cloud className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[var(--nova-text)]">Cloudflare</div>
                      <div className="text-[11px] text-[var(--nova-text-muted)] truncate">
                        {integrationStatus.cloudflareVia === 'composio'
                          ? 'Connected via Composio'
                          : integrationStatus.cloudflareConnected
                          ? 'CLOUDFLARE_API_TOKEN configured on server'
                          : integrationStatus.composioConfigured
                          ? 'Ready to connect via Composio'
                          : 'Configure COMPOSIO_API_KEY on server'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenSection?.('cloudflare');
                    }}
                    aria-label="Open Cloudflare integration"
                    className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-medium text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] inline-flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <span>Open</span>
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={integrationStatus.cloudflareVia === 'composio' ? 'secondary' : 'primary'}
                  className="w-full"
                  disabled={connectingToolkit !== null || integrationStatus.composioConfigured === false}
                  onClick={() => void startComposioConnect('cloudflare')}
                >
                  {connectingToolkit === 'cloudflare' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Link2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {integrationStatus.cloudflareVia === 'composio'
                      ? 'Reconnect Cloudflare via Composio'
                      : 'Connect Cloudflare via Composio'}
                  </span>
                </Button>
              </div>

              {connectError && <AlertBanner tone="error">{connectError}</AlertBanner>}
            </div>
          )}

          {subView === 'credentials' && (
            <div className="space-y-3">
              <div className="px-3.5 py-3 rounded-xl border border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-[var(--nova-text)]">
                    Active Provider: {providerLabel}
                  </div>
                  <div className="text-[11px] text-[var(--nova-text-muted)] mt-0.5">
                    {providerReady
                      ? `Credentials ready · ${configuredCount} provider(s) available`
                      : `Set ${activeProviderMeta?.envVar || 'API_KEY'} on server or in AI Providers`}
                  </div>
                </div>
              </div>

              {onOpenSection && (
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      onClose();
                      onOpenSection('ai_providers');
                    }}
                  >
                    AI Providers
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      onClose();
                      onOpenSection('settings');
                    }}
                  >
                    Runtime Settings
                  </Button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-[min(440px,calc(100vw-2rem))] rounded-2xl bg-[var(--nova-surface)] border border-[var(--nova-border-strong)] shadow-2xl overflow-hidden z-30 mb-2.5">
      {/* Header matching Browser Use Run settings */}
      <div className="relative px-4 pt-4 pb-3.5 border-b border-[var(--nova-border)] overflow-hidden">
        <div className="absolute right-0 top-0 pointer-events-none">
          <DottedGlobeAccent />
        </div>
        <div className="relative flex items-start justify-between gap-2">
          <div>
            <div className="text-[15px] font-semibold text-[var(--nova-text)] leading-tight">
              Run settings
            </div>
            <div className="text-xs text-[var(--nova-text-muted)] mt-0.5">
              For this run
            </div>
          </div>
          <div className="flex items-center gap-1">
            {hasCustomRuntimeOverrides && (
              <button
                type="button"
                onClick={onResetDefaults}
                title="Reset run defaults"
                className="min-h-[30px] px-2 rounded-md text-[11px] font-medium text-[var(--nova-accent-text)] hover:bg-[var(--nova-surface-muted)] inline-flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reset</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Run settings"
              className="min-h-[30px] min-w-[30px] inline-flex items-center justify-center rounded-md text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] hover:bg-[var(--nova-surface-muted)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Clean Browser Use-style Settings List (without Proxy or Browser Profile) */}
      <div className="py-1.5 divide-y divide-[var(--nova-border)]/45">
        <button
          type="button"
          onClick={() => setSubView('workspace')}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left hover:bg-[var(--nova-surface-muted)]/60 transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-blue-500/15 border border-blue-500/20 text-blue-400 flex items-center justify-center shrink-0">
            <HardDrive className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[11.5px] text-[var(--nova-text-muted)] leading-tight">Workspace</div>
            <div dir="auto" className="text-[13.5px] font-medium text-[var(--nova-text)] truncate mt-0.5">
              {workspaceSummary}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--nova-text-muted)] shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setSubView('runtime')}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left hover:bg-[var(--nova-surface-muted)]/60 transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
            {mode === 'browser' ? (
              <Globe className="w-4 h-4" />
            ) : (
              <SlidersHorizontal className="w-4 h-4" />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[11.5px] text-[var(--nova-text-muted)] leading-tight">
              {mode === 'browser' ? 'Browser runtime' : 'Execution parameters'}
            </div>
            <div className="text-[13.5px] font-medium text-[var(--nova-text)] truncate mt-0.5">
              {runtimeSummary}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--nova-text-muted)] shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setSubView('integrations')}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left hover:bg-[var(--nova-surface-muted)]/60 transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-teal-500/15 border border-teal-500/20 text-teal-400 flex items-center justify-center shrink-0">
            <Plug className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[11.5px] text-[var(--nova-text-muted)] leading-tight">Integrations</div>
            <div className="text-[13.5px] font-medium text-[var(--nova-text)] truncate mt-0.5">
              {integrationsSummary}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--nova-text-muted)] shrink-0" />
        </button>

        <button
          type="button"
          onClick={() => setSubView('credentials')}
          className="w-full px-4 py-3 flex items-center gap-3.5 text-left hover:bg-[var(--nova-surface-muted)]/60 transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/20 text-amber-400 flex items-center justify-center shrink-0">
            <KeyRound className="w-4 h-4" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[11.5px] text-[var(--nova-text-muted)] leading-tight">Credentials</div>
            <div className="text-[13.5px] font-medium text-[var(--nova-text)] truncate mt-0.5">
              {credentialsSummary}
            </div>
          </div>
          <ChevronRight className="w-4 h-4 text-[var(--nova-text-muted)] shrink-0" />
        </button>
      </div>
    </div>
  );
};
