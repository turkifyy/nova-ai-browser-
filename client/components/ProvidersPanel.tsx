import React, { useEffect, useState } from 'react';
import { CheckCircle2, Eye, EyeOff, Loader2, PlugZap, Search, XCircle } from 'lucide-react';
import {
  MODEL_NAMES,
  PROVIDER_METADATA,
  TOOL_CALLING_METHODS,
  resolveEffortTier,
} from '../../shared/config.ts';
import type { AgentSettings } from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';
import {
  AlertBanner,
  Button,
  FormField,
  SectionHeader,
  Surface,
} from './ui/Primitives.tsx';

interface ProviderInfo {
  id: string;
  name: string;
  envVar: string;
  defaultEndpoint: string;
  supportsToolCalling: boolean;
  requiresApiKey: boolean;
  configured: boolean;
  models: string[];
}

interface ProvidersPanelProps {
  authToken: string | null;
  agentSettings: AgentSettings;
  onChange: <K extends keyof AgentSettings>(key: K, value: AgentSettings[K]) => void;
}

export const ProvidersPanel: React.FC<ProvidersPanelProps> = ({
  authToken,
  agentSettings,
  onChange,
}) => {
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [filterText, setFilterText] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [stepsDraft, setStepsDraft] = useState(String(agentSettings.max_steps));
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latency_ms?: number;
    reply_preview?: string;
    error?: string;
    supports_tool_calling?: boolean;
  } | null>(null);

  useEffect(() => {
    setStepsDraft(String(agentSettings.max_steps));
  }, [agentSettings.max_steps]);

  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    apiFetch<{ providers: ProviderInfo[] }>('/api/providers', authToken)
      .then((data) => {
        if (!cancelled) setProviders(data.providers || []);
      })
      .catch(() => {
        if (!cancelled) {
          setProviders(
            Object.values(PROVIDER_METADATA).map((m) => ({
              ...m,
              configured: false,
              models: MODEL_NAMES[m.id] || [],
            }))
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const currentMeta = PROVIDER_METADATA[agentSettings.llm_provider];
  const modelsForProvider = MODEL_NAMES[agentSettings.llm_provider] || [];
  const serverConfigured = providers.find((p) => p.id === agentSettings.llm_provider)?.configured;
  const isReasoningModel = (() => {
    const p = agentSettings.llm_provider;
    const m = (agentSettings.llm_model_name || '').trim().toLowerCase();
    if (p === 'google') return m.startsWith('gemini-4-');
    if (p === 'openai' || p === 'azure_openai') return /^(o1|o3|o4|gpt-5|gpt-6)/.test(m);
    if (p === 'deepseek') return m === 'deepseek-reasoner';
    return false;
  })();

  const filteredProviders = Object.values(PROVIDER_METADATA).filter((meta) =>
    meta.name.toLowerCase().includes(filterText.trim().toLowerCase()) ||
    meta.id.toLowerCase().includes(filterText.trim().toLowerCase())
  );

  const handleProviderSelect = (providerId: string) => {
    onChange('llm_provider', providerId);
    const defaultModel = MODEL_NAMES[providerId]?.[0] || '';
    onChange('llm_model_name', defaultModel);
    setTestResult(null);
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        latency_ms?: number;
        reply_preview?: string;
        error?: string;
        supports_tool_calling?: boolean;
      }>('/api/providers/test', authToken, {
        method: 'POST',
        body: JSON.stringify({
          provider: agentSettings.llm_provider,
          model_name: agentSettings.llm_model_name,
          base_url: agentSettings.llm_base_url,
          api_key: agentSettings.llm_api_key,
          temperature: agentSettings.llm_temperature,
        }),
      });
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="AI Providers"
        description="Configure LLM providers, custom base endpoints, tool-calling modes, and verify connectivity on demand. No requests run automatically."
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Provider Selector Rail */}
        <Surface className="p-3 space-y-3 flex flex-col max-h-[560px]">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--nova-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter 14 providers..."
              className="nova-input pl-9 text-xs"
            />
          </div>

          <div className="space-y-1 overflow-y-auto flex-1 pr-0.5">
            {filteredProviders.map((meta) => {
              const active = agentSettings.llm_provider === meta.id;
              const info = providers.find((p) => p.id === meta.id);
              return (
                <button
                  key={meta.id}
                  type="button"
                  onClick={() => handleProviderSelect(meta.id)}
                  className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--nova-surface-muted)] border border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                      : 'hover:bg-[var(--nova-surface-muted)]/60 text-[var(--nova-text-secondary)] border border-transparent'
                  }`}
                >
                  <span className="text-sm font-medium truncate flex items-center gap-2">
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        active ? 'bg-[var(--nova-accent)]' : 'bg-transparent'
                      }`}
                    />
                    <span className="truncate">{meta.name}</span>
                  </span>
                  <span
                    className={`text-xs whitespace-nowrap shrink-0 font-mono ${
                      info?.configured ? 'text-[var(--nova-success-fg)]' : 'text-[var(--nova-text-muted)]'
                    }`}
                  >
                    {info?.configured ? 'Env ready' : meta.requiresApiKey ? 'Key needed' : 'Local'}
                  </span>
                </button>
              );
            })}
          </div>
        </Surface>

        {/* Provider Form & Connection Test */}
        <Surface className="lg:col-span-2 p-5 sm:p-6 space-y-6">
          <div className="pb-4 border-b border-[var(--nova-border)] flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-lg font-semibold text-[var(--nova-text)]">
                {currentMeta?.name || agentSettings.llm_provider}
              </h3>
              <div className="text-xs text-[var(--nova-text-secondary)] flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  Env: <span className="font-mono text-[var(--nova-text)]">{currentMeta?.envVar}</span>
                </span>
                <span aria-hidden="true">·</span>
                <span className={serverConfigured ? 'text-[var(--nova-success-fg)]' : 'text-[var(--nova-text-muted)]'}>
                  {serverConfigured ? 'Server secret detected' : 'No server secret detected'}
                </span>
                <span aria-hidden="true">·</span>
                <span>{currentMeta?.supportsToolCalling ? 'Tool calling supported' : 'Text prompt mode'}</span>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField label="Model Name" hint={`${modelsForProvider.length} presets`}>
              <input
                type="text"
                list="nova-model-list"
                value={agentSettings.llm_model_name}
                onChange={(e) => {
                  setTestResult(null);
                  onChange('llm_model_name', e.target.value);
                }}
                className="nova-input font-mono text-xs"
              />
              <datalist id="nova-model-list">
                {modelsForProvider.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </FormField>

            <FormField label="Tool Calling Method">
              <select
                value={agentSettings.tool_calling_method}
                onChange={(e) => onChange('tool_calling_method', e.target.value)}
                className="nova-input"
              >
                {TOOL_CALLING_METHODS.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </FormField>

            <FormField label="API Endpoint Override" hint="Optional">
              <input
                type="text"
                value={agentSettings.llm_base_url}
                onChange={(e) => {
                  setTestResult(null);
                  onChange('llm_base_url', e.target.value);
                }}
                placeholder={currentMeta?.defaultEndpoint || 'Default provider endpoint'}
                className="nova-input font-mono text-xs"
              />
            </FormField>

            <FormField label="Session API Key Override" hint="Memory-only">
              <div className="relative">
                <input
                  type={showApiKey ? 'text' : 'password'}
                  value={agentSettings.llm_api_key}
                  onChange={(e) => {
                    setTestResult(null);
                    onChange('llm_api_key', e.target.value);
                  }}
                  placeholder={serverConfigured ? 'Using server environment key' : 'Enter key for this session'}
                  autoComplete="off"
                  className="nova-input font-mono text-xs pr-11"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((v) => !v)}
                  aria-label={showApiKey ? 'Hide API key' : 'Show API key'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-md text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer"
                >
                  {showApiKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </FormField>

            <FormField
              label="Temperature"
              hint={
                isReasoningModel
                  ? 'Auto-omitted for reasoning model'
                  : agentSettings.llm_provider === 'anthropic' && agentSettings.llm_temperature > 1
                    ? '1.00 max (Anthropic)'
                    : agentSettings.llm_temperature.toFixed(2)
              }
            >
              <div className="min-h-[44px] flex items-center">
                <input
                  type="range"
                  min={0}
                  max={agentSettings.llm_provider === 'anthropic' ? 1 : 1.5}
                  step={0.05}
                  disabled={isReasoningModel}
                  value={
                    agentSettings.llm_provider === 'anthropic'
                      ? Math.min(1, agentSettings.llm_temperature)
                      : agentSettings.llm_temperature
                  }
                  onChange={(e) => onChange('llm_temperature', Number(e.target.value))}
                  className="w-full accent-[var(--nova-accent)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
                />
              </div>
            </FormField>

            <FormField label="Max Steps" hint="1–100">
              <input
                type="number"
                min={1}
                max={100}
                value={stepsDraft}
                onChange={(e) => {
                  const raw = e.target.value;
                  setStepsDraft(raw);
                  const parsed = Number.parseInt(raw, 10);
                  if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 100) {
                    onChange('max_steps', parsed);
                    onChange('reasoning_effort', resolveEffortTier(parsed).id);
                  }
                }}
                onBlur={() => {
                  const parsed = Number.parseInt(stepsDraft, 10);
                  const clamped = Number.isFinite(parsed)
                    ? Math.max(1, Math.min(100, parsed))
                    : agentSettings.max_steps;
                  setStepsDraft(String(clamped));
                  if (clamped !== agentSettings.max_steps) {
                    onChange('max_steps', clamped);
                    onChange('reasoning_effort', resolveEffortTier(clamped).id);
                  }
                }}
                className="nova-input font-mono tabular-nums"
              />
            </FormField>
          </div>

          <div className="pt-2 border-t border-[var(--nova-border)] flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="primary"
              onClick={handleTestConnection}
              disabled={testing}
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
              <span>{testing ? 'Testing Connection...' : 'Test Connection'}</span>
            </Button>

            <span className="text-xs text-[var(--nova-text-muted)]">
              Credentials stay strictly in server memory or request headers.
            </span>
          </div>

          {testResult && (
            <AlertBanner tone={testResult.ok ? 'success' : 'error'}>
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 font-medium">
                  <span className="inline-flex items-center gap-1.5">
                    {testResult.ok ? <CheckCircle2 className="w-4 h-4" /> : <XCircle className="w-4 h-4" />}
                    {testResult.ok ? 'Connection verified' : 'Connection failed'}
                  </span>
                  {typeof testResult.latency_ms === 'number' && (
                    <span className="font-mono text-xs tabular-nums">{testResult.latency_ms} ms</span>
                  )}
                </div>
                {testResult.reply_preview && (
                  <p className="text-xs font-mono opacity-90">Response: {testResult.reply_preview}</p>
                )}
                {testResult.error && <p className="text-xs break-words">{testResult.error}</p>}
              </div>
            </AlertBanner>
          )}
        </Surface>
      </div>
    </div>
  );
};
