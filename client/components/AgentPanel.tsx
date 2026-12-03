import React from 'react';
import Markdown from 'react-markdown';
import { Pause, Play, Send, Square, Trash2 } from 'lucide-react';
import type { AgentLogEntry, AgentSettings, BrowserSettings } from '../../shared/config.ts';
import { PROVIDER_DISPLAY_NAMES } from '../../shared/config.ts';

interface AgentPanelProps {
  mode: 'ai' | 'browser';
  agentSettings: AgentSettings;
  browserSettings: BrowserSettings;
  onBrowserSettingChange: <K extends keyof BrowserSettings>(key: K, value: BrowserSettings[K]) => void;
  logs: AgentLogEntry[];
  prompt: string;
  onPromptChange: (val: string) => void;
  status: 'idle' | 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error';
  paused: boolean;
  browserText: { url: string; title: string; excerpt: string } | null;
  remoteBackendConfigured: boolean;
  onSubmit: () => void;
  onPauseResume: () => void;
  onStop: () => void;
  onClear: () => void;
}

export const AgentPanel: React.FC<AgentPanelProps> = ({
  mode,
  agentSettings,
  browserSettings,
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
}) => {
  const isRunning = status === 'running' || status === 'paused' || status === 'waiting_help';
  const providerLabel = PROVIDER_DISPLAY_NAMES[agentSettings.llm_provider] || agentSettings.llm_provider;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      onSubmit();
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">
            {mode === 'browser' ? 'DOM Browser Agent' : 'AI Assistant'}
          </h2>
          <p className="text-xs text-slate-400 mt-1 flex flex-wrap items-center gap-2">
            <span>{providerLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono text-slate-300">{agentSettings.llm_model_name}</span>
            {mode === 'browser' && (
              <>
                <span aria-hidden="true">·</span>
                <span>DOM-only (screenshots disabled)</span>
                <span aria-hidden="true">·</span>
                <span>{browserSettings.headless ? 'Headless' : 'Windowed'}</span>
              </>
            )}
          </p>
        </div>
        <div className="text-xs font-mono text-slate-300">
          State: <span className={status === 'error' ? 'text-red-400' : status === 'completed' ? 'text-emerald-400' : 'text-sky-400'}>{status}</span>
        </div>
      </div>

      {mode === 'browser' && (
        <div className="nova-surface p-4 space-y-4">
          {!remoteBackendConfigured && (
            <p className="text-sm text-amber-300">
              No Android or Python browser runtime URL is connected to this gateway. Set{' '}
              <span className="font-mono">NOVA_BACKEND_URL</span> to execute live DOM browser tasks on your device.
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer text-sm text-slate-200">
              <input
                type="checkbox"
                checked={browserSettings.headless}
                onChange={(e) => onBrowserSettingChange('headless', e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
              />
              <span>Headless browser</span>
            </label>
            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer text-sm text-slate-200">
              <input
                type="checkbox"
                checked={browserSettings.keep_browser_open}
                onChange={(e) => onBrowserSettingChange('keep_browser_open', e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
              />
              <span>Keep session open</span>
            </label>
            <label className="flex items-center gap-3 min-h-[44px] cursor-pointer text-sm text-slate-200">
              <input
                type="checkbox"
                checked={browserSettings.disable_security}
                onChange={(e) => onBrowserSettingChange('disable_security', e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
              />
              <span>Disable security flags</span>
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Chromium Binary Path (optional)</label>
              <input
                type="text"
                value={browserSettings.browser_binary_path}
                onChange={(e) => onBrowserSettingChange('browser_binary_path', e.target.value)}
                placeholder="/usr/bin/chromium"
                className="nova-input font-mono text-xs"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">CDP Endpoint (optional)</label>
              <input
                type="text"
                value={browserSettings.cdp_url}
                onChange={(e) => onBrowserSettingChange('cdp_url', e.target.value)}
                placeholder="http://127.0.0.1:9222"
                className="nova-input font-mono text-xs"
              />
            </div>
          </div>
        </div>
      )}

      {mode === 'browser' && browserText && (browserText.url || browserText.title) && (
        <div className="nova-surface p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span className="font-medium text-slate-200">{browserText.title || 'Active Page'}</span>
            <span className="font-mono truncate max-w-full">{browserText.url}</span>
          </div>
          {browserText.excerpt && (
            <pre className="text-xs font-mono text-slate-300 bg-slate-950/70 p-3 rounded-lg overflow-x-auto max-h-40">
              {browserText.excerpt}
            </pre>
          )}
        </div>
      )}

      {/* Conversation / Step Log */}
      <div className="nova-surface p-4 min-h-[300px] max-h-[520px] overflow-y-auto space-y-4">
        {logs.length === 0 ? (
          <div className="py-12 text-center space-y-2">
            <p className="text-sm font-medium text-slate-300">
              {mode === 'browser' ? 'Ready for DOM-based navigation' : 'Ready for tasks and code reasoning'}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {mode === 'browser'
                ? 'Browser tasks run headless with use_vision=False and zero screenshot or video recording.'
                : 'Uses your configured AI provider on the server without fabricating outputs.'}
            </p>
          </div>
        ) : (
          logs.map((entry, idx) => (
            <div
              key={idx}
              className={`flex ${entry.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[92%] sm:max-w-[82%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                  entry.role === 'user'
                    ? 'bg-sky-950/70 border border-sky-800/60 text-slate-100'
                    : 'bg-slate-950/70 border border-slate-800 text-slate-200'
                }`}
              >
                <div className="prose prose-invert prose-sm max-w-none break-words">
                  <Markdown>{entry.content}</Markdown>
                </div>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Prompt Composer & Actions */}
      <div className="space-y-3">
        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => onPromptChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            status === 'waiting_help'
              ? 'Type your assistance response and submit...'
              : mode === 'browser'
                ? 'Describe the browser task (navigation, form input, extraction)...'
                : 'Ask NOVA AI Agent to analyze code, draft patches, or answer a question...'
          }
          className="nova-input resize-y"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onSubmit}
            disabled={!prompt.trim() && status !== 'waiting_help'}
            className="min-h-[44px] px-5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>{status === 'waiting_help' ? 'Submit Response' : 'Run Task'}</span>
          </button>

          {mode === 'browser' && isRunning && (
            <button
              type="button"
              onClick={onPauseResume}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              {paused ? <Play className="w-4 h-4" /> : <Pause className="w-4 h-4" />}
              <span>{paused ? 'Resume' : 'Pause'}</span>
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              onClick={onStop}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-red-900/60 hover:bg-red-800/70 border border-red-800 text-red-100 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer"
            >
              <Square className="w-4 h-4" />
              <span>Stop</span>
            </button>
          )}

          <button
            type="button"
            onClick={onClear}
            className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-300 text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors cursor-pointer ml-auto"
          >
            <Trash2 className="w-4 h-4" />
            <span>Clear</span>
          </button>
        </div>
      </div>
    </div>
  );
};
