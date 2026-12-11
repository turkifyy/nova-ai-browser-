export type NovaSection =
  | 'ai_agent'
  | 'browser_agent'
  | 'ai_providers'
  | 'github'
  | 'cloudflare'
  | 'code_workspace'
  | 'apply_patches'
  | 'settings';

export interface ProviderMetadata {
  id: string;
  name: string;
  envVar: string;
  altEnvVar?: string;
  defaultEndpoint: string;
  supportsToolCalling: boolean;
  requiresApiKey: boolean;
}

export const PROVIDER_DISPLAY_NAMES: Record<string, string> = {
  google: 'Google Gemini',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  ollama: 'Ollama',
  azure_openai: 'Azure OpenAI',
  mistral: 'Mistral',
  grok: 'Grok',
  alibaba: 'Alibaba',
  moonshot: 'MoonShot',
  unbound: 'Unbound AI',
  siliconflow: 'SiliconFlow',
  ibm: 'IBM Watsonx',
  modelscope: 'ModelScope',
};

export const PROVIDER_METADATA: Record<string, ProviderMetadata> = {
  google: {
    id: 'google',
    name: 'Google Gemini',
    envVar: 'GOOGLE_API_KEY',
    altEnvVar: 'GEMINI_API_KEY',
    defaultEndpoint: '',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  anthropic: {
    id: 'anthropic',
    name: 'Anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    defaultEndpoint: 'https://api.anthropic.com',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  openai: {
    id: 'openai',
    name: 'OpenAI',
    envVar: 'OPENAI_API_KEY',
    defaultEndpoint: 'https://api.openai.com/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    envVar: 'DEEPSEEK_API_KEY',
    defaultEndpoint: 'https://api.deepseek.com/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  ollama: {
    id: 'ollama',
    name: 'Ollama',
    envVar: 'OLLAMA_ENDPOINT',
    defaultEndpoint: 'http://localhost:11434',
    supportsToolCalling: true,
    requiresApiKey: false,
  },
  azure_openai: {
    id: 'azure_openai',
    name: 'Azure OpenAI',
    envVar: 'AZURE_OPENAI_API_KEY',
    defaultEndpoint: '',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  mistral: {
    id: 'mistral',
    name: 'Mistral',
    envVar: 'MISTRAL_API_KEY',
    defaultEndpoint: 'https://api.mistral.ai/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  grok: {
    id: 'grok',
    name: 'Grok',
    envVar: 'GROK_API_KEY',
    defaultEndpoint: 'https://api.x.ai/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  alibaba: {
    id: 'alibaba',
    name: 'Alibaba',
    envVar: 'ALIBABA_API_KEY',
    defaultEndpoint: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  moonshot: {
    id: 'moonshot',
    name: 'MoonShot',
    envVar: 'MOONSHOT_API_KEY',
    defaultEndpoint: 'https://api.moonshot.cn/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  unbound: {
    id: 'unbound',
    name: 'Unbound AI',
    envVar: 'UNBOUND_API_KEY',
    defaultEndpoint: 'https://api.getunbound.ai',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  siliconflow: {
    id: 'siliconflow',
    name: 'SiliconFlow',
    envVar: 'SiliconFLOW_API_KEY',
    defaultEndpoint: 'https://api.siliconflow.cn/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
  ibm: {
    id: 'ibm',
    name: 'IBM Watsonx',
    envVar: 'IBM_API_KEY',
    defaultEndpoint: 'https://us-south.ml.cloud.ibm.com',
    supportsToolCalling: false,
    requiresApiKey: true,
  },
  modelscope: {
    id: 'modelscope',
    name: 'ModelScope',
    envVar: 'MODELSCOPE_API_KEY',
    defaultEndpoint: 'https://api-inference.modelscope.cn/v1',
    supportsToolCalling: true,
    requiresApiKey: true,
  },
};

export const MODEL_NAMES: Record<string, string[]> = {
  google: [
    'gemini-2.5-flash',
    'gemini-2.5-pro',
    'gemini-4-hydrogen',
  ],
  anthropic: [
    'claude-opus-5-5',
    'claude-opus-5-6',
    'claude-opus-5',
    'claude-fable-5-2',
    'claude-fable-5',
    'claude-sonnet-5-5',
    'claude-3-5-sonnet-20241022',
  ],
  openai: [
    'gpt-6-astra',
    'gpt-6-luna',
    'gpt-6.2-sol',
    'gpt-5.5',
    'gpt-5.5-pro',
    'gpt-5.6-sol',
    'gpt-4o',
    'o3-mini',
  ],
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  ollama: [
    'qwen2.5:7b',
    'qwen2.5:14b',
    'qwen2.5-coder:14b',
    'deepseek-r1:14b',
  ],
  azure_openai: ['gpt-5.5', 'gpt-4o', 'gpt-4', 'gpt-3.5-turbo'],
  mistral: ['mistral-large-latest', 'mistral-small-latest', 'ministral-8b-latest'],
  grok: ['grok-3', 'grok-3-fast', 'grok-3-mini', 'grok-2'],
  alibaba: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-long'],
  moonshot: ['moonshot-v1-32k', 'moonshot-v1-8k'],
  unbound: ['gpt-4o-mini', 'gpt-4o', 'gemini-2.5-flash'],
  siliconflow: [
    'deepseek-ai/DeepSeek-R1',
    'deepseek-ai/DeepSeek-V3',
    'Qwen/Qwen2.5-72B-Instruct',
    'Qwen/Qwen2.5-Coder-32B-Instruct',
  ],
  ibm: ['meta-llama/llama-4-maverick-17b-128e-instruct-fp8', 'ibm/granite-3-8b-instruct'],
  modelscope: [
    'Qwen/Qwen2.5-Coder-32B-Instruct',
    'Qwen/Qwen2.5-72B-Instruct',
    'deepseek-ai/DeepSeek-R1',
    'deepseek-ai/DeepSeek-V3',
  ],
};

export const TOOL_CALLING_METHODS = ['auto', 'function_calling', 'json_mode', 'raw', 'tools', 'None'];

export type EffortTier = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface EffortPreset {
  id: EffortTier;
  label: string;
  maxSteps: number;
  maxActions: number;
  maxOutputTokens: number;
  detail: string;
}

export const EFFORT_PRESETS: EffortPreset[] = [
  { id: 'low', label: 'Low', maxSteps: 10, maxActions: 5, maxOutputTokens: 1536, detail: '10 steps · Fast execution' },
  { id: 'medium', label: 'Medium', maxSteps: 25, maxActions: 8, maxOutputTokens: 2048, detail: '25 steps · Balanced depth' },
  { id: 'high', label: 'High', maxSteps: 50, maxActions: 12, maxOutputTokens: 4096, detail: '50 steps · Deep reasoning' },
  { id: 'xhigh', label: 'XHigh', maxSteps: 75, maxActions: 16, maxOutputTokens: 6144, detail: '75 steps · Extended reasoning' },
  { id: 'max', label: 'Max', maxSteps: 100, maxActions: 20, maxOutputTokens: 8192, detail: '100 steps · Maximum depth' },
];

export function resolveEffortTier(maxSteps: number, explicitTier?: string | null): EffortPreset {
  if (explicitTier) {
    const matched = EFFORT_PRESETS.find((t) => t.id === explicitTier);
    if (matched && Math.abs(matched.maxSteps - maxSteps) <= 12) {
      return matched;
    }
  }
  if (maxSteps <= 15) return EFFORT_PRESETS[0];
  if (maxSteps <= 35) return EFFORT_PRESETS[1];
  if (maxSteps <= 60) return EFFORT_PRESETS[2];
  if (maxSteps <= 85) return EFFORT_PRESETS[3];
  return EFFORT_PRESETS[4];
}

export interface AgentSettings {
  override_system_prompt: string;
  extend_system_prompt: string;
  llm_provider: string;
  llm_model_name: string;
  llm_temperature: number;
  llm_base_url: string;
  llm_api_key: string;
  max_steps: number;
  max_actions: number;
  reasoning_effort?: EffortTier;
  tool_calling_method: string;
  use_vision: false; // Hard-locked to false for zero-screenshot DOM-only execution
  auto_apply_patches?: boolean;
  allow_run_command?: boolean;
}

export interface BrowserSettings {
  browser_binary_path: string;
  headless: boolean;
  keep_browser_open: boolean;
  disable_security: boolean;
  window_w: number;
  window_h: number;
  cdp_url: string;
  engine?: '' | 'android_webview';
}

export type AgentLogKind = 'message' | 'milestone' | 'tool' | 'thought' | 'divider';

export interface AgentLogEntry {
  role: 'user' | 'assistant';
  content: string;
  timestamp?: string;
  kind?: AgentLogKind;
  title?: string;
  toolName?: string;
  toolTarget?: string;
  toolStatus?: 'running' | 'ok' | 'error';
  toolOutput?: string;
  durationSec?: number;
  stagedPatch?: string;
  stagedShaMap?: Record<string, string>;
  appliedPatch?: boolean;
  toolCommand?: string;
  exitCode?: number;
}

export interface BrowserDomSnapshot {
  url: string;
  title: string;
  excerpt: string;
}

export interface AgentTaskSnapshot {
  taskId: string;
  mode: 'ai' | 'browser';
  status: 'running' | 'paused' | 'waiting_help' | 'completed' | 'stopped' | 'error';
  title: string;
  createdAt: string;
  updatedAt: string;
  logs: AgentLogEntry[];
  browserText?: BrowserDomSnapshot | null;
  finalResult: string;
  error?: string;
}

export interface PersistedPreferences {
  agentSettings: Omit<AgentSettings, 'llm_api_key' | 'use_vision'>;
  browserSettings: BrowserSettings;
}

export interface RuntimeDiagnostics {
  status: 'ready' | 'blocked';
  can_run_browser_use: boolean;
  platform: {
    system: string;
    release: string;
    machine: string;
    is_arm64: boolean;
    python_version: string;
    libc: string;
    is_android_env: boolean;
    is_termux: boolean;
    is_proot: boolean;
    is_root: boolean;
  };
  dependencies: {
    packages: Record<string, boolean>;
    missing_packages: string[];
    chromium_path: string | null;
    git_available: boolean;
    dev_shm_writable: boolean;
  };
  memory_mb: Record<string, number>;
  screenshots_disabled: boolean;
  recordings_disabled: boolean;
  blockers: string[];
  warnings: string[];
}

export interface DiffLine {
  type: 'add' | 'del' | 'ctx';
  text: string;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

export interface PatchFileSummary {
  path: string;
  exists?: boolean;
  additions: number;
  deletions: number;
  before_sha256?: string;
  hunks: DiffHunk[];
}

export interface PatchPreview {
  valid: boolean;
  validation_method: string;
  files: PatchFileSummary[];
  total_additions: number;
  total_deletions: number;
}

export const DEFAULT_AGENT_SETTINGS: AgentSettings = {
  override_system_prompt: '',
  extend_system_prompt: '',
  llm_provider: 'google',
  llm_model_name: MODEL_NAMES.google[0],
  llm_temperature: 0.4,
  llm_base_url: '',
  llm_api_key: '',
  max_steps: 25,
  max_actions: 8,
  reasoning_effort: 'medium',
  tool_calling_method: 'auto',
  use_vision: false,
  auto_apply_patches: true,
  allow_run_command: true,
};

export const DEFAULT_BROWSER_SETTINGS: BrowserSettings = {
  browser_binary_path: '',
  headless: true,
  keep_browser_open: false,
  disable_security: false,
  window_w: 1280,
  window_h: 900,
  cdp_url: '',
  engine: '',
};
