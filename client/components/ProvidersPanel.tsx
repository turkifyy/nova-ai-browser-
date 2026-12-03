import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, PlugZap, XCircle } from 'lucide-react';
import {
  MODEL_NAMES,
  PROVIDER_METADATA,
  TOOL_CALLING_METHODS,
} from '../../shared/config.ts';
import type { AgentSettings } from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';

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
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    latency_ms?: number;
    reply_preview?: string;
    error?: string;
    supports_tool_calling?: boolean;
  } | null>(null);

  useEffect(() => {
    apiFetch<{ providers: ProviderInfo[] }>('/api/providers', authToken)
      .then((data) => setProviders(data.providers || []))
      .catch(() => {
        // Fallback to static provider catalog if request fails
        setProviders(
          Object.values(PROVIDER_METADATA).map((m) => ({
            ...m,
            configured: false,
            models: MODEL_NAMES[m.id] || [],
          }))
        );
      });
  }, [authToken]);

  const currentMeta = PROVIDER_METADATA[agentSettings.llm_provider];
  const modelsForProvider = MODEL_NAMES[agentSettings.llm_provider] || [];
  const serverConfigured = providers.find((p) => p.id === agentSettings.llm_provider)?.configured;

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
      <div className="pb-4 border-b border-slate-800">
        <h2 className="text-xl font-semibold text-slate-100">AI Providers</h2>
        <p className="text-xs text-slate-400 mt-1">
          Configure LLM providers, endpoints, tool-calling modes, and run explicit connection tests.
          No paid requests run automatically.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Provider Selector List */}
        <div className="nova-surface p-3 space-y-1 max-h-[540px] overflow-y-auto">
          {Object.values(PROVIDER_METADATA).map((meta) => {
            const active = agentSettings.llm_provider === meta.id;
            const info = providers.find((p) => p.id === meta.id);
            return (
              <button
                key={meta.id}
                type="button"
                onClick={() => handleProviderSelect(meta.id)}
                className={`w-full min-h-[44px] px-3 py-2 rounded-lg text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                  active
                    ? 'bg-sky-600/20 border border-sky-500/40 text-sky-200'
                    : 'hover:bg-slate-800/70 text-slate-300 border border-transparent'
                }`}
              >
                <span className="text-sm font-medium truncate">{meta.name}</span>
                <span className="text-xs text-slate-400 whitespace-nowrap shrink-0">
                  {info?.configured ? 'Env ready' : meta.requiresApiKey ? 'Key needed' : 'Local'}
                </span>
              </button>
            );
          })}
        </div>

        {/* Provider Form & Connection Test */}
        <div className="lg:col-span-2 nova-surface p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800">
            <div>
              <h3 className="text-base font-semibold text-slate-100">
                {currentMeta?.name || agentSettings.llm_provider}
              </h3>
              <p className="text-xs text-slate-400 mt-0.5 flex flex-wrap items-center gap-2">
                <span>Env var: <span className="font-mono text-slate-300">{currentMeta?.envVar}</span></span>
                <span aria-hidden="true">·</span>
                <span>Server secret: {serverConfigured ? 'Detected' : 'Not set'}</span>
                <span aria-hidden="true">·</span>
                <span>Tool calling: {currentMeta?.supportsToolCalling ? 'Supported' : 'Text mode'}</span>
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Model Name</label>
              <input
                type="text"
                list="nova-model-list"
                value={agentSettings.llm_model_name}
                onChange={(e) => onChange('llm_model_name', e.target.value)}
                className="nova-input font-mono text-xs"
              />
              <datalist id="nova-model-list">
                {modelsForProvider.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Tool Calling Method</label>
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
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">API Endpoint Override (optional)</label>
              <input
                type="text"
                value={agentSettings.llm_base_url}
                onChange={(e) => onChange('llm_base_url', e.target.value)}
                placeholder={currentMeta?.defaultEndpoint || 'Default provider endpoint'}
                className="nova-input font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">
                Session API Key Override (memory-only, optional)
              </label>
              <input
                type="password"
                value={agentSettings.llm_api_key}
                onChange={(e) => onChange('llm_api_key', e.target.value)}
                placeholder={serverConfigured ? 'Using server environment key' : 'Enter key for this session only'}
                autoComplete="off"
                className="nova-input font-mono text-xs"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">
                Temperature ({agentSettings.llm_temperature.toFixed(2)})
              </label>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={agentSettings.llm_temperature}
                onChange={(e) => onChange('llm_temperature', Number(e.target.value))}
                className="w-full h-11 accent-sky-500"
              />
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1.5">Max Steps</label>
              <input
                type="number"
                min={1}
                max={100}
                value={agentSettings.max_steps}
                onChange={(e) => onChange('max_steps', Number(e.target.value) || 25)}
                className="nova-input font-mono"
              />
            </div>
          </div>

          <div className="pt-2 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={testing}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
            >
              {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <PlugZap className="w-4 h-4" />}
              <span>{testing ? 'Testing...' : 'Test Connection'}</span>
            </button>
          </div>

          {testResult && (
            <div
              className={`p-4 rounded-lg border text-sm ${
                testResult.ok
                  ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                  : 'bg-red-950/30 border-red-800/60 text-red-200'
              }`}
            >
              <div className="flex items-center gap-2 font-medium">
                {testResult.ok ? <CheckCircle2 className="w-4 h-4 text-emerald-400" /> : <XCircle className="w-4 h-4 text-red-400" />}
                <span>{testResult.ok ? 'Connection verified' : 'Connection failed'}</span>
                {typeof testResult.latency_ms === 'number' && (
                  <span className="font-mono text-xs text-slate-400 ml-auto">{testResult.latency_ms} ms</span>
                )}
              </div>
              {testResult.reply_preview && (
                <p className="text-xs font-mono mt-2 text-slate-300">Response: {testResult.reply_preview}</p>
              )}
              {testResult.error && <p className="text-xs mt-2 text-red-300 break-words">{testResult.error}</p>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
