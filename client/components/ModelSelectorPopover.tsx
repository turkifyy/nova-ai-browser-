import React, { useEffect, useMemo, useState } from 'react';
import { Check, Lock, Plus, Settings2 } from 'lucide-react';
import {
  MODEL_NAMES,
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_METADATA,
} from '../../shared/config.ts';

export interface ModelCatalogInfo {
  displayName: string;
  tagline: string;
}

const MODEL_CATALOG_META: Record<string, ModelCatalogInfo> = {
  // Google Gemini
  'google:gemini-2.5-flash': {
    displayName: 'Gemini 2.5 Flash',
    tagline: 'Start here · Fast reasoning & tool calling',
  },
  'google:gemini-2.5-pro': {
    displayName: 'Gemini 2.5 Pro',
    tagline: 'Deep coding & multi-step reasoning',
  },
  'google:gemini-4-hydrogen': {
    displayName: 'Gemini 4 Hydrogen',
    tagline: 'Next-gen Gemini reasoning & tool calling',
  },

  // OpenAI
  'openai:gpt-6-astra': {
    displayName: 'GPT-6 Astra',
    tagline: 'Flagship OpenAI · Frontier reasoning & web agents',
  },
  'openai:gpt-6-luna': {
    displayName: 'GPT-6 Luna',
    tagline: 'Start here · Balanced GPT-6 speed & intelligence',
  },
  'openai:gpt-6.2-sol': {
    displayName: 'GPT-6.2 Sol',
    tagline: 'High-compute Sol multi-step execution',
  },
  'openai:gpt-5.5': {
    displayName: 'GPT-5.5',
    tagline: 'Precision coding, patches & low hallucination',
  },
  'openai:gpt-5.5-pro': {
    displayName: 'GPT-5.5 Pro',
    tagline: 'Parallel deep compute for complex engineering',
  },
  'openai:gpt-5.6-sol': {
    displayName: 'GPT-5.6 Sol',
    tagline: 'High-throughput Sol agentic reasoning',
  },
  'openai:gpt-4o': {
    displayName: 'GPT-4o',
    tagline: 'Proven balanced intelligence & tool calling',
  },
  'openai:o3-mini': {
    displayName: 'o3-mini',
    tagline: 'Fast STEM & logic reasoning',
  },

  // Anthropic
  'anthropic:claude-opus-5-5': {
    displayName: 'Claude Opus 5.5',
    tagline: 'Flagship Anthropic · Adaptive reasoning & coding',
  },
  'anthropic:claude-opus-5-6': {
    displayName: 'Claude Opus 5.6',
    tagline: 'Frontier Opus 5.6 · Extended workspace synthesis',
  },
  'anthropic:claude-opus-5': {
    displayName: 'Claude Opus 5',
    tagline: 'Deep architectural engineering & tool precision',
  },
  'anthropic:claude-fable-5-2': {
    displayName: 'Claude Fable 5.2',
    tagline: 'Latest Fable 5 · Creative synthesis & automation',
  },
  'anthropic:claude-fable-5': {
    displayName: 'Claude Fable 5',
    tagline: 'Fable 5 · High-speed coding, writing & agents',
  },
  'anthropic:claude-sonnet-5-5': {
    displayName: 'Claude Sonnet 5.5',
    tagline: 'Fast precision coding & workspace patches',
  },
  'anthropic:claude-3-5-sonnet-20241022': {
    displayName: 'Claude 3.5 Sonnet',
    tagline: 'Legacy Anthropic compatibility tier',
  },

  // DeepSeek
  'deepseek:deepseek-chat': {
    displayName: 'DeepSeek V3',
    tagline: 'Cheapest intelligence',
  },
  'deepseek:deepseek-reasoner': {
    displayName: 'DeepSeek R1',
    tagline: 'Step-by-step chain of thought',
  },

  // Grok (xAI)
  'grok:grok-3': {
    displayName: 'Grok 3',
    tagline: 'Full-capacity xAI reasoning',
  },
  'grok:grok-3-fast': {
    displayName: 'Grok 3 Fast',
    tagline: 'Low-latency xAI execution',
  },
  'grok:grok-3-mini': {
    displayName: 'Grok 3 Mini',
    tagline: 'Compact reasoning model',
  },
  'grok:grok-2': {
    displayName: 'Grok 2',
    tagline: 'General purpose assistant',
  },

  // Ollama (local)
  'ollama:qwen2.5:7b': {
    displayName: 'Qwen 2.5 7B',
    tagline: 'Local Ollama · Fast & private',
  },
  'ollama:qwen2.5:14b': {
    displayName: 'Qwen 2.5 14B',
    tagline: 'Local Ollama · Strong tool calling',
  },
  'ollama:qwen2.5-coder:14b': {
    displayName: 'Qwen 2.5 Coder 14B',
    tagline: 'Local Ollama · Code & patch specialist',
  },
  'ollama:deepseek-r1:14b': {
    displayName: 'DeepSeek R1 14B',
    tagline: 'Local Ollama · Reasoning mode',
  },

  // Mistral
  'mistral:mistral-large-latest': {
    displayName: 'Mistral Large',
    tagline: 'Flagship multilingual coding',
  },
  'mistral:mistral-small-latest': {
    displayName: 'Mistral Small',
    tagline: 'Fast & cost-efficient',
  },
  'mistral:ministral-8b-latest': {
    displayName: 'Ministral 8B',
    tagline: 'Compact high-speed edge model',
  },

  // Alibaba / Qwen
  'alibaba:qwen-plus': {
    displayName: 'Qwen Plus',
    tagline: 'Balanced Qwen cloud intelligence',
  },
  'alibaba:qwen-max': {
    displayName: 'Qwen Max',
    tagline: 'Top-tier complex reasoning',
  },
  'alibaba:qwen-turbo': {
    displayName: 'Qwen Turbo',
    tagline: 'Ultra-fast cloud inference',
  },
  'alibaba:qwen-long': {
    displayName: 'Qwen Long',
    tagline: 'Extended workspace context',
  },

  // MoonShot
  'moonshot:moonshot-v1-32k': {
    displayName: 'Moonshot v1 32K',
    tagline: 'Long-context Chinese & English',
  },
  'moonshot:moonshot-v1-8k': {
    displayName: 'Moonshot v1 8K',
    tagline: 'Fast concise tasks',
  },
};

export function getModelDisplayInfo(providerId: string, modelId: string): ModelCatalogInfo {
  const exact = MODEL_CATALOG_META[`${providerId}:${modelId}`];
  if (exact) return exact;
  const providerName = PROVIDER_DISPLAY_NAMES[providerId] || providerId;
  return {
    displayName: modelId || providerName,
    tagline: `${providerName} · Custom model`,
  };
}

export const ProviderLogo: React.FC<{ providerId: string; className?: string }> = ({
  providerId,
  className = 'w-5 h-5 shrink-0',
}) => {
  switch (providerId) {
    case 'openai':
    case 'azure_openai':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M22.28 9.82a5.98 5.98 0 0 0-.52-4.91 6.05 6.05 0 0 0-6.51-2.9A6.07 6.07 0 0 0 4.98 4.18a5.98 5.98 0 0 0-4 2.9 6.05 6.05 0 0 0 .74 7.1 5.98 5.98 0 0 0 .51 4.91 6.05 6.05 0 0 0 6.51 2.9A5.98 5.98 0 0 0 13.26 24a6.06 6.06 0 0 0 5.77-4.21 5.99 5.99 0 0 0 4-2.9 6.06 6.06 0 0 0-.75-7.07Zm-9.02 12.6a4.47 4.47 0 0 1-2.88-1.04l.14-.08 4.78-2.76a.79.79 0 0 0 .4-.68v-6.74l2.02 1.17a.07.07 0 0 1 .04.05v5.58a4.5 4.5 0 0 1-4.5 4.5Zm-9.66-4.13a4.47 4.47 0 0 1-.54-3.01l.14.08 4.78 2.76a.77.77 0 0 0 .78 0l5.84-3.37v2.33a.08.08 0 0 1-.03.06L9.74 19.95a4.5 4.5 0 0 1-6.14-1.66ZM2.34 7.9a4.49 4.49 0 0 1 2.37-1.97V11.6a.77.77 0 0 0 .39.68l5.84 3.37-2.02 1.17a.08.08 0 0 1-.07 0L4.03 14a4.5 4.5 0 0 1-1.69-6.1Zm16.6 3.86L13.1 8.39l2.02-1.16a.08.08 0 0 1 .07 0l4.83 2.79a4.49 4.49 0 0 1-.7 8.1v-5.67a.79.79 0 0 0-.38-.69Zm2.01-3.02-.14-.09-4.77-2.78a.78.78 0 0 0-.79 0L9.41 9.24V6.91a.07.07 0 0 1 .03-.06l4.83-2.79a4.5 4.5 0 0 1 6.68 4.66ZM8.31 12.86 6.29 11.7a.08.08 0 0 1-.04-.06V6.07a4.5 4.5 0 0 1 7.38-3.45l-.14.08L8.7 5.46a.79.79 0 0 0-.39.68v6.72Zm1.1-2.37 2.6-1.5 2.6 1.5v3l-2.6 1.5-2.6-1.5v-3Z"
            fill="currentColor"
          />
        </svg>
      );

    case 'anthropic':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <g stroke="#d97757" strokeWidth="2.1" strokeLinecap="round">
            <line x1="12" y1="3" x2="12" y2="21" />
            <line x1="4.2" y1="7.5" x2="19.8" y2="16.5" />
            <line x1="19.8" y1="7.5" x2="4.2" y2="16.5" />
            <line x1="7.5" y1="4.2" x2="16.5" y2="19.8" />
            <line x1="16.5" y1="4.2" x2="7.5" y2="19.8" />
          </g>
        </svg>
      );

    case 'google':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M12 2.5c.6 5.2 4.3 8.9 9.5 9.5-5.2.6-8.9 4.3-9.5 9.5-.6-5.2-4.3-8.9-9.5-9.5 5.2-.6 8.9-4.3 9.5-9.5Z"
            fill="#60a5fa"
          />
        </svg>
      );

    case 'grok':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M17.5 3.5h3.1l-6.8 7.8 8 9.2h-6.3l-4.9-6.1-5.6 6.1H1.9l7.3-8.3L1.5 3.5H8l4.4 5.5 5.1-5.5Zm-1.1 15.2h1.7L7.1 5.2H5.3l11.1 13.5Z"
            fill="currentColor"
          />
        </svg>
      );

    case 'deepseek':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M19.8 11.4c.1-2.5-1.4-4.7-3.7-5.6-1.3-.5-2.8-.4-4 .3-.8-.7-1.9-1.1-3-1-2.3.2-4.1 2-4.3 4.3-.1 1.2.3 2.4 1 3.3-.4 1-.5 2.1-.1 3.2.8 2.2 3.1 3.5 5.4 3.2 1.6-.2 3-.9 4-2.1 1.7.3 3.4-.5 4.2-2 .7-1.1.8-2.4.5-3.6ZM10.5 13.5a1.2 1.2 0 1 1 0-2.4 1.2 1.2 0 0 1 0 2.4Z"
            fill="#4d6bfe"
          />
        </svg>
      );

    case 'ollama':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M8.5 4.5c-.8 0-1.5.7-1.5 1.8v2.2A5.5 5.5 0 0 0 5.5 12v3.5A4.5 4.5 0 0 0 10 20h4a4.5 4.5 0 0 0 4.5-4.5V12A5.5 5.5 0 0 0 17 8.5V6.3c0-1.1-.7-1.8-1.5-1.8s-1.5.8-1.5 2v1h-4v-1c0-1.2-.7-2-1.5-2Zm1.5 7.7a1 1 0 1 1 0 2 1 1 0 0 1 0-2Zm4 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'mistral':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path d="M3 5h4v4H3V5Zm14 0h4v4h-4V5ZM3 10h8v4H3v-4Zm10 0h8v4h-8v-4ZM3 15h4v4H3v-4Zm7 0h4v4h-4v-4Zm7 0h4v4h-4v-4Z" fill="#f97316" />
        </svg>
      );

    case 'alibaba':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M12 3.2 4.5 7.5v9L12 20.8l7.5-4.3v-9L12 3.2Zm0 3.2 4.6 2.6v5.9L12 17.5l-4.6-2.6V9L12 6.4Z"
            fill="#8b5cf6"
          />
        </svg>
      );

    case 'moonshot':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M15.8 4.2a8 8 0 1 0 4 13.7 6.5 6.5 0 0 1-4-13.7Z"
            fill="#38bdf8"
          />
        </svg>
      );

    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect
            x="4"
            y="4"
            width="16"
            height="16"
            rx="4.5"
            stroke="currentColor"
            strokeWidth="1.8"
          />
          <circle cx="12" cy="12" r="2.8" fill="var(--nova-accent)" />
        </svg>
      );
  }
};

interface ModelEntry {
  providerId: string;
  modelId: string;
  displayName: string;
  tagline: string;
  ready: boolean;
}

interface ModelSelectorPopoverProps {
  selectedProvider: string;
  selectedModel: string;
  configuredProviders: Record<string, boolean>;
  hasInlineApiKey: boolean;
  onSelect: (providerId: string, modelId: string) => void;
  onOpenProviders?: () => void;
  onClose: () => void;
}

export const ModelSelectorPopover: React.FC<ModelSelectorPopoverProps> = ({
  selectedProvider,
  selectedModel,
  configuredProviders,
  hasInlineApiKey,
  onSelect,
  onOpenProviders,
  onClose,
}) => {
  const [showCustomInput, setShowCustomInput] = useState(false);
  const [customProvider, setCustomProvider] = useState(selectedProvider || 'google');
  const [customModelId, setCustomModelId] = useState('');
  const [lockedNotice, setLockedNotice] = useState<{ providerName: string; envVar: string } | null>(null);

  useEffect(() => {
    if (!showCustomInput && selectedProvider) {
      setCustomProvider(selectedProvider);
    }
  }, [selectedProvider, showCustomInput]);

  const applyCustomModel = () => {
    const trimmed = customModelId.trim();
    if (!trimmed) return;
    onSelect(customProvider, trimmed);
    setCustomModelId('');
    setShowCustomInput(false);
    setLockedNotice(null);
    onClose();
  };

  const entries = useMemo<ModelEntry[]>(() => {
    const list: ModelEntry[] = [];
    const seen = new Set<string>();

    const isProviderReady = (pid: string) => {
      const meta = PROVIDER_METADATA[pid];
      if (meta && !meta.requiresApiKey) return true;
      if (configuredProviders[pid]) return true;
      if (pid === selectedProvider && hasInlineApiKey) return true;
      return false;
    };

    const pushItem = (providerId: string, modelId: string) => {
      const key = `${providerId}:${modelId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const info = getModelDisplayInfo(providerId, modelId);
      const ready = isProviderReady(providerId);
      const meta = PROVIDER_METADATA[providerId];
      list.push({
        providerId,
        modelId,
        displayName: info.displayName,
        tagline: ready
          ? info.tagline
          : `Set ${meta?.envVar || 'API key'} in AI Providers to unlock`,
        ready,
      });
    };

    // Keep currently active custom selection visible first if outside preset catalog
    if (selectedProvider && selectedModel) {
      pushItem(selectedProvider, selectedModel);
    }

    // Add all preset models grouped naturally, sorting ready/configured models to top
    const allPresets: Array<{ pid: string; mid: string; ready: boolean }> = [];
    for (const pid of Object.keys(PROVIDER_METADATA)) {
      const models = MODEL_NAMES[pid] || [];
      const ready = isProviderReady(pid);
      for (const mid of models) {
        allPresets.push({ pid, mid, ready });
      }
    }

    for (const item of allPresets) {
      if (item.ready) pushItem(item.pid, item.mid);
    }
    for (const item of allPresets) {
      if (!item.ready) pushItem(item.pid, item.mid);
    }

    return list;
  }, [configuredProviders, hasInlineApiKey, selectedModel, selectedProvider]);

  const handleRowClick = (entry: ModelEntry) => {
    if (entry.ready) {
      onSelect(entry.providerId, entry.modelId);
      onClose();
      return;
    }
    const meta = PROVIDER_METADATA[entry.providerId];
    onSelect(entry.providerId, entry.modelId);
    setLockedNotice({
      providerName: meta?.name || entry.providerId,
      envVar: meta?.envVar || 'API_KEY',
    });
  };

  return (
    <div
      role="listbox"
      aria-label="Select AI model"
      className="w-full max-w-[min(360px,calc(100vw-2rem))] sm:max-w-[380px] rounded-2xl bg-[var(--nova-surface)] border border-[var(--nova-border-strong)] shadow-2xl overflow-hidden z-30 mb-2.5"
    >
      <div className="max-h-[52vh] sm:max-h-[340px] overflow-y-auto py-1.5 divide-y divide-[var(--nova-border)]/40">
        {entries.map((entry) => {
          const isSelected =
            selectedProvider === entry.providerId && selectedModel === entry.modelId;
          return (
            <button
              key={`${entry.providerId}:${entry.modelId}`}
              type="button"
              role="option"
              aria-selected={isSelected}
              onClick={() => handleRowClick(entry)}
              className={`w-full px-3.5 py-2.5 flex items-center gap-3 text-left cursor-pointer transition-colors ${
                isSelected
                  ? 'bg-[var(--nova-surface-muted)]/90'
                  : 'hover:bg-[var(--nova-surface-muted)]/60'
              }`}
            >
              <div
                className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                  entry.ready
                    ? 'text-[var(--nova-text)]'
                    : 'text-[var(--nova-text-muted)] opacity-75'
                }`}
              >
                <ProviderLogo providerId={entry.providerId} className="w-5 h-5" />
              </div>

              <div className="flex-1 min-w-0">
                <div
                  className={`text-[13.5px] font-medium leading-tight truncate ${
                    entry.ready
                      ? 'text-[var(--nova-text)]'
                      : 'text-[var(--nova-text-secondary)]'
                  }`}
                >
                  {entry.displayName}
                </div>
                <div className="text-[11.5px] text-[var(--nova-text-muted)] leading-snug truncate mt-0.5">
                  {entry.tagline}
                </div>
              </div>

              <div className="shrink-0 pl-1">
                {isSelected ? (
                  <Check className="w-4 h-4 text-[var(--nova-text)]" />
                ) : !entry.ready ? (
                  <Lock className="w-3.5 h-3.5 text-[var(--nova-text-muted)]" />
                ) : null}
              </div>
            </button>
          );
        })}
      </div>

      {lockedNotice && (
        <div className="px-3.5 py-2.5 border-t border-[var(--nova-border)] bg-[var(--nova-bg-subtle)] flex items-center justify-between gap-2 text-xs">
          <span className="text-[var(--nova-text-secondary)] truncate">
            {lockedNotice.providerName} needs{' '}
            <span className="font-mono text-[var(--nova-text)]">{lockedNotice.envVar}</span>
          </span>
          {onOpenProviders && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenProviders();
              }}
              className="text-[var(--nova-accent-text)] font-medium hover:underline inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Settings2 className="w-3.5 h-3.5" />
              <span>AI Providers</span>
            </button>
          )}
        </div>
      )}

      <div className="border-t border-[var(--nova-border)] bg-[var(--nova-bg-subtle)]/60 px-3 py-2">
        {!showCustomInput ? (
          <div className="flex items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={() => {
                setCustomProvider(selectedProvider || 'google');
                setLockedNotice(null);
                setShowCustomInput(true);
              }}
              className="inline-flex items-center gap-1.5 text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] cursor-pointer py-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Custom model ID</span>
            </button>
            {onOpenProviders && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenProviders();
                }}
                className="text-[var(--nova-text-muted)] hover:text-[var(--nova-text)] cursor-pointer py-1"
              >
                Manage keys
              </button>
            )}
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <select
                value={customProvider}
                onChange={(e) => setCustomProvider(e.target.value)}
                aria-label="Provider for custom model"
                className="nova-input text-xs py-1.5 min-h-[34px] max-w-[130px]"
              >
                {Object.values(PROVIDER_METADATA).map((meta) => (
                  <option key={meta.id} value={meta.id}>
                    {meta.name}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={customModelId}
                onChange={(e) => setCustomModelId(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyCustomModel();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setShowCustomInput(false);
                  }
                }}
                placeholder="Model ID..."
                className="nova-input font-mono text-xs py-1.5 min-h-[34px] flex-1"
              />
              <button
                type="button"
                disabled={!customModelId.trim()}
                onClick={applyCustomModel}
                className="min-h-[34px] px-2.5 rounded-lg bg-[var(--nova-cta-bg)] text-[var(--nova-cta-fg)] disabled:opacity-40 text-xs font-medium cursor-pointer shrink-0"
              >
                Use
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
