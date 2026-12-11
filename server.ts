import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI, Type } from '@google/genai';
import type { Content, FunctionDeclaration, Part, Schema } from '@google/genai';
import {
  DEFAULT_AGENT_SETTINGS,
  DEFAULT_BROWSER_SETTINGS,
  MODEL_NAMES,
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_METADATA,
  resolveEffortTier,
} from './shared/config.ts';
import type {
  AgentLogEntry,
  AgentSettings,
  AgentTaskSnapshot,
  BrowserDomSnapshot,
  BrowserSettings,
  PersistedPreferences,
} from './shared/config.ts';
import {
  ALLOWED_COMPOSIO_TOOLKITS,
  COMPOSIO_STATE_COOKIE,
  consumeComposioOAuthState,
  createComposioConnectLink,
  createComposioOAuthState,
  disconnectComposioAccount,
  executeComposioTool,
  getActiveConnectedAccount,
  getComposioCallbackUrl,
  getComposioStatusSnapshot,
  inferToolkitFromToolSlug,
  isComposioConfigured,
  listComposioTools,
  listConnectedAccounts,
  parseCookies,
  renderComposioCallbackHtml,
  type ComposioToolkitSlug,
} from './server/composio.ts';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const isProd = process.env.NODE_ENV === 'production';
const WORKSPACE_ROOT = path.resolve(process.cwd());
const DATA_DIR = path.resolve(process.env.NOVA_DATA_DIR || path.join(WORKSPACE_ROOT, '.nova-data'));
const RUNTIME_STATE_PATH = path.join(DATA_DIR, 'runtime-state.json');
const TASKS_STATE_PATH = path.join(DATA_DIR, 'tasks.json');
const GITHUB_API_BASE = 'https://api.github.com';
const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
const CLOUDFLARE_MCP_URL = process.env.CLOUDFLARE_MCP_URL || 'https://mcp.cloudflare.com/mcp';
const PROTECTED_BRANCHES = new Set(['main', 'master']);

interface StoredRuntimeState {
  sessionSecret?: string;
  claimedOwnerHash?: { salt: string; hashHex: string } | null;
  preferences?: PersistedPreferences;
}

function defaultPersistedPreferences(): PersistedPreferences {
  const { llm_api_key: _omitKey, use_vision: _omitVision, ...agentRest } = DEFAULT_AGENT_SETTINGS;
  return {
    agentSettings: { ...agentRest },
    browserSettings: { ...DEFAULT_BROWSER_SETTINGS },
  };
}

function sanitizePersistedPreferences(raw?: Partial<PersistedPreferences> | null): PersistedPreferences {
  const defaults = defaultPersistedPreferences();
  const rawAgent = (raw?.agentSettings || {}) as Partial<AgentSettings>;
  const provider =
    typeof rawAgent.llm_provider === 'string' && PROVIDER_METADATA[rawAgent.llm_provider]
      ? rawAgent.llm_provider
      : defaults.agentSettings.llm_provider;
  const fallbackModel = MODEL_NAMES[provider]?.[0] || defaults.agentSettings.llm_model_name;
  const rawBrowser = (raw?.browserSettings || {}) as Partial<BrowserSettings>;
  const sanitizedMaxSteps = Math.max(
    1,
    Math.min(100, Math.round(Number(rawAgent.max_steps) || defaults.agentSettings.max_steps))
  );
  const sanitizedEffort = resolveEffortTier(
    sanitizedMaxSteps,
    typeof rawAgent.reasoning_effort === 'string' ? rawAgent.reasoning_effort : null
  ).id;

  return {
    agentSettings: {
      override_system_prompt:
        typeof rawAgent.override_system_prompt === 'string'
          ? rawAgent.override_system_prompt.slice(0, 8000)
          : defaults.agentSettings.override_system_prompt,
      extend_system_prompt:
        typeof rawAgent.extend_system_prompt === 'string'
          ? rawAgent.extend_system_prompt.slice(0, 8000)
          : defaults.agentSettings.extend_system_prompt,
      llm_provider: provider,
      llm_model_name: (() => {
        const rawName =
          typeof rawAgent.llm_model_name === 'string' && rawAgent.llm_model_name.trim()
            ? rawAgent.llm_model_name.trim().slice(0, 200)
            : fallbackModel;
        if (
          provider === 'google' &&
          /^gemini-(1\.5|2\.0)-/i.test(rawName)
        ) {
          return MODEL_NAMES.google[0];
        }
        return rawName;
      })(),
      llm_temperature: Math.max(
        0,
        Math.min(1.5, Number.isFinite(Number(rawAgent.llm_temperature)) ? Number(rawAgent.llm_temperature) : defaults.agentSettings.llm_temperature)
      ),
      llm_base_url:
        typeof rawAgent.llm_base_url === 'string'
          ? rawAgent.llm_base_url.trim().slice(0, 500)
          : defaults.agentSettings.llm_base_url,
      max_steps: sanitizedMaxSteps,
      max_actions: Math.max(1, Math.min(25, Math.round(Number(rawAgent.max_actions) || defaults.agentSettings.max_actions))),
      reasoning_effort: sanitizedEffort,
      tool_calling_method:
        typeof rawAgent.tool_calling_method === 'string' && rawAgent.tool_calling_method.trim()
          ? rawAgent.tool_calling_method.trim().slice(0, 40)
          : defaults.agentSettings.tool_calling_method,
      auto_apply_patches:
        typeof rawAgent.auto_apply_patches === 'boolean'
          ? rawAgent.auto_apply_patches
          : true,
      allow_run_command:
        typeof rawAgent.allow_run_command === 'boolean'
          ? rawAgent.allow_run_command
          : true,
    },
    browserSettings: {
      browser_binary_path:
        typeof rawBrowser.browser_binary_path === 'string'
          ? rawBrowser.browser_binary_path.trim().slice(0, 400)
          : defaults.browserSettings.browser_binary_path,
      headless: typeof rawBrowser.headless === 'boolean' ? rawBrowser.headless : defaults.browserSettings.headless,
      keep_browser_open:
        typeof rawBrowser.keep_browser_open === 'boolean'
          ? rawBrowser.keep_browser_open
          : defaults.browserSettings.keep_browser_open,
      disable_security:
        typeof rawBrowser.disable_security === 'boolean'
          ? rawBrowser.disable_security
          : defaults.browserSettings.disable_security,
      window_w: Math.max(320, Math.min(3840, Math.round(Number(rawBrowser.window_w) || defaults.browserSettings.window_w))),
      window_h: Math.max(240, Math.min(2160, Math.round(Number(rawBrowser.window_h) || defaults.browserSettings.window_h))),
      cdp_url:
        typeof rawBrowser.cdp_url === 'string'
          ? rawBrowser.cdp_url.trim().slice(0, 400)
          : defaults.browserSettings.cdp_url,
      engine: rawBrowser.engine === 'android_webview' ? 'android_webview' : '',
    },
  };
}

function atomicWriteJson(targetPath: string, data: unknown): void {
  fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf-8', mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

function loadRuntimeStateFromDisk(): StoredRuntimeState {
  try {
    if (!fs.existsSync(RUNTIME_STATE_PATH)) return {};
    const parsed = JSON.parse(fs.readFileSync(RUNTIME_STATE_PATH, 'utf-8')) as StoredRuntimeState;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

const initialDiskState = loadRuntimeStateFromDisk();

// Persistent HMAC signing key (stored in .nova-data/runtime-state.json when NOVA_SESSION_SECRET is unset)
const SESSION_SIGNING_KEY =
  (process.env.NOVA_SESSION_SECRET || '').trim() ||
  initialDiskState.sessionSecret ||
  crypto.randomBytes(32).toString('hex');

// First-run owner passphrase hash persisted atomically in .nova-data/runtime-state.json
let claimedOwnerHash: { salt: string; hashHex: string } | null =
  initialDiskState.claimedOwnerHash &&
  typeof initialDiskState.claimedOwnerHash.salt === 'string' &&
  typeof initialDiskState.claimedOwnerHash.hashHex === 'string'
    ? initialDiskState.claimedOwnerHash
    : null;

let persistedPreferences: PersistedPreferences = sanitizePersistedPreferences(initialDiskState.preferences);

function saveRuntimeStateToDisk(): void {
  const payload: StoredRuntimeState = {
    sessionSecret: (process.env.NOVA_SESSION_SECRET || '').trim() ? undefined : SESSION_SIGNING_KEY,
    claimedOwnerHash,
    preferences: persistedPreferences,
  };
  atomicWriteJson(RUNTIME_STATE_PATH, payload);
}

interface LocalAgentTask extends AgentTaskSnapshot {
  paused?: boolean;
}

const localTasks = new Map<string, LocalAgentTask>();

function loadTasksFromDisk(): void {
  try {
    if (!fs.existsSync(TASKS_STATE_PATH)) return;
    const raw = JSON.parse(fs.readFileSync(TASKS_STATE_PATH, 'utf-8')) as AgentTaskSnapshot[];
    if (!Array.isArray(raw)) return;
    let mutated = false;
    for (const item of raw.slice(-50)) {
      if (!item || typeof item.taskId !== 'string') continue;
      const rec: LocalAgentTask = {
        taskId: item.taskId,
        mode: item.mode === 'browser' ? 'browser' : 'ai',
        status: item.status || 'completed',
        title: String(item.title || 'NOVA Task'),
        createdAt: String(item.createdAt || new Date().toISOString()),
        updatedAt: String(item.updatedAt || new Date().toISOString()),
        logs: Array.isArray(item.logs) ? item.logs : [],
        browserText: item.browserText ?? null,
        finalResult: String(item.finalResult || ''),
        error: item.error,
        paused: false,
      };
      if (rec.status === 'running' || rec.status === 'paused' || rec.status === 'waiting_help') {
        rec.status = 'error';
        rec.error = 'Task was interrupted by a server restart.';
        rec.updatedAt = new Date().toISOString();
        for (const entry of rec.logs) {
          if (entry.kind === 'milestone' && entry.toolStatus === 'running') {
            entry.toolStatus = 'error';
          }
        }
        mutated = true;
      }
      localTasks.set(rec.taskId, rec);
    }
    if (mutated) {
      persistTasksNow();
    }
  } catch {
    // Ignore corrupted history file on startup
  }
}

function persistTasksNow(): void {
  const snapshot: AgentTaskSnapshot[] = Array.from(localTasks.values())
    .slice(-50)
    .map((t) => ({
      taskId: t.taskId,
      mode: t.mode,
      status: t.status,
      title: t.title,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      logs: t.logs.slice(-120),
      browserText: t.browserText ?? null,
      finalResult: t.finalResult,
      error: t.error,
    }));
  try {
    atomicWriteJson(TASKS_STATE_PATH, snapshot);
  } catch {
    // Non-fatal if data dir temporarily unwritable
  }
}

let taskPersistTimer: ReturnType<typeof setTimeout> | null = null;
function schedulePersistTasks(): void {
  if (taskPersistTimer) return;
  taskPersistTimer = setTimeout(() => {
    taskPersistTimer = null;
    persistTasksNow();
  }, 250);
}

loadTasksFromDisk();

// --- Security Helpers ---
function getAllowedOrigins(): Set<string> {
  const raw = process.env.NOVA_ALLOWED_ORIGINS || '';
  return new Set(
    raw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== '*')
  );
}

function isOriginAllowed(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Same-origin or non-browser client
  const allowlist = getAllowedOrigins();
  if (allowlist.has(origin)) return true;
  try {
    const originHost = new URL(origin).host;
    const rawForwarded = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
    const forwardedHost = rawForwarded.split(',')[0].trim();
    if (originHost && forwardedHost && originHost === forwardedHost) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function timingSafeMatch(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signSessionToken(subject: string): string {
  const issuedAt = Date.now();
  const payload = Buffer.from(JSON.stringify({ sub: subject, iat: issuedAt }), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySessionToken(token: string): boolean {
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', SESSION_SIGNING_KEY).update(payload).digest('base64url');
  if (!timingSafeMatch(sig, expectedSig)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as { iat?: number };
    // Expire session tokens after 12 hours
    if (!decoded.iat || Date.now() - decoded.iat > 12 * 60 * 60 * 1000) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function getAuthMode(): 'env_token' | 'claimed' | 'setup_required' {
  if (process.env.NOVA_OWNER_TOKEN && process.env.NOVA_OWNER_TOKEN.trim()) {
    return 'env_token';
  }
  if (claimedOwnerHash) {
    return 'claimed';
  }
  return 'setup_required';
}

function isRequestAuthenticated(req: Request): boolean {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  if (!token) return false;

  const envToken = (process.env.NOVA_OWNER_TOKEN || '').trim();
  if (envToken && timingSafeMatch(token, envToken)) {
    return true;
  }
  return verifySessionToken(token);
}

function requireOwner(req: Request, res: Response, next: NextFunction): void {
  if (!isOriginAllowed(req)) {
    res.status(403).json({ error: 'Origin not allowed by NOVA security policy.' });
    return;
  }
  if (!isRequestAuthenticated(req)) {
    res.status(401).json({ error: 'Owner authentication required.' });
    return;
  }
  next();
}

function getRemoteBackendUrl(): string | null {
  const raw = (process.env.NOVA_BACKEND_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

async function proxyToPythonBackend(
  backendBase: string,
  reqPath: string,
  method: string,
  body?: unknown
): Promise<{ status: number; data: unknown }> {
  const token = (process.env.NOVA_BACKEND_TOKEN || process.env.NOVA_OWNER_TOKEN || '').trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const resp = await fetch(`${backendBase}${reqPath}`, {
      method,
      headers,
      body: method !== 'GET' && body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await resp.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text };
    }
    return { status: resp.status, data: parsed };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 20000
): Promise<globalThis.Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function normalizeIpv4MappedHex(cleanHost: string): string {
  // Convert ::ffff:7f00:1 or 0:0:0:0:0:ffff:7f00:0001 into dotted IPv4 for private/loopback inspection
  const fullHex = /^(?:0{1,4}:){5}ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(cleanHost);
  const shortHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(cleanHost);
  const match = shortHex || fullHex;
  if (!match) return cleanHost;
  const hi = parseInt(match[1], 16);
  const lo = parseInt(match[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

function isPrivateOrLoopbackHost(host: string): { isMetadataOrLinkLocal: boolean; isLocalOrPrivate: boolean } {
  let clean = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (clean.startsWith('::ffff:') && clean.includes('.')) {
    clean = clean.slice(7);
  } else {
    clean = normalizeIpv4MappedHex(clean);
  }
  const isMetadataHost =
    clean === 'metadata.google.internal' ||
    clean === 'metadata' ||
    clean === '169.254.169.254' ||
    clean.startsWith('169.254.') ||
    clean.startsWith('fe80:') ||
    clean === 'fd00:ec2::254';
  if (isMetadataHost) {
    return { isMetadataOrLinkLocal: true, isLocalOrPrivate: true };
  }
  if (clean === 'localhost' || clean === '::1' || clean === '::' || clean === '0.0.0.0' || clean.endsWith('.local')) {
    return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    const c = Number(ipv4Match[3]);
    const d = Number(ipv4Match[4]);
    if (a > 255 || b > 255 || c > 255 || d > 255) {
      return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
    }
    if (a === 127 || a === 10 || a === 0) {
      return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
    }
    if (a === 192 && b === 168) {
      return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
    }
    if (a === 172 && b >= 16 && b <= 31) {
      return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
    }
    if (a === 100 && b >= 64 && b <= 127) {
      return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
    }
  }
  // Unique Local IPv6 addresses (fc00::/7) always contain colons; do not block public domains starting with "fc" or "fd"
  if (clean.includes(':') && (clean.startsWith('fc') || clean.startsWith('fd'))) {
    return { isMetadataOrLinkLocal: false, isLocalOrPrivate: true };
  }
  return { isMetadataOrLinkLocal: false, isLocalOrPrivate: false };
}

async function assertResolvedPublicHost(rawUrl: string, label: string, allowPrivateLocal = false): Promise<void> {
  if (allowPrivateLocal) return;
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.trim().replace(/^\[|\]$/g, '');
  if (!host || net.isIP(host) !== 0) return;
  let records: Array<{ address: string }>;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch {
    return;
  }
  for (const rec of records) {
    const check = isPrivateOrLoopbackHost(rec.address);
    if (check.isMetadataOrLinkLocal || check.isLocalOrPrivate) {
      throw new Error(`${label} resolved to a restricted internal IP address.`);
    }
  }
}

function assertHttpUrl(rawUrl: string, label: string, allowPrivateLocal = false): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label} URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label} URL must use http:// or https://.`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label} URL cannot embed credentials.`);
  }
  const hostCheck = isPrivateOrLoopbackHost(parsed.hostname);
  if (hostCheck.isMetadataOrLinkLocal) {
    throw new Error(`${label} URL host is restricted.`);
  }
  if (!allowPrivateLocal && hostCheck.isLocalOrPrivate) {
    throw new Error(`${label} URL must target a public endpoint.`);
  }
  return rawUrl.replace(/\/+$/, '');
}

function pruneLocalTasks(maxRecords = 50): void {
  if (localTasks.size <= maxRecords) return;
  for (const [tid, rec] of localTasks.entries()) {
    if (localTasks.size <= maxRecords) break;
    if (rec.status !== 'running' && rec.status !== 'paused') {
      localTasks.delete(tid);
    }
  }
}

const AUTH_RATE_WINDOW_MS = 10 * 60 * 1000;
const AUTH_RATE_MAX_ATTEMPTS = 8;
const authFailuresByIp = new Map<string, number[]>();

function pruneAuthFailuresMap(now = Date.now()): void {
  if (authFailuresByIp.size < 200) return;
  for (const [key, list] of authFailuresByIp.entries()) {
    const fresh = list.filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
    if (fresh.length === 0) authFailuresByIp.delete(key);
    else authFailuresByIp.set(key, fresh);
  }
}

function getClientIp(req: Request): string {
  return String(req.ip || req.socket.remoteAddress || 'unknown');
}

function safeObjectBody<T extends Record<string, unknown> = Record<string, unknown>>(req: Request): Partial<T> {
  return req.body && typeof req.body === 'object' && !Array.isArray(req.body)
    ? (req.body as Partial<T>)
    : {};
}

function asPlainObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function normalizeSamplingTemperature(raw: unknown, fallback = 0.4): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(0, Math.min(1.5, num));
}

function clampAnthropicTemperature(temp: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(temp) ? temp : 0.4));
}

function isSafeGitHubSlug(value: string): boolean {
  const cleaned = value.trim();
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.length > 100) return false;
  return /^[A-Za-z0-9._-]+$/.test(cleaned);
}

async function safeReadJsonResponse<T = unknown>(
  resp: globalThis.Response,
  contextLabel: string
): Promise<T> {
  const raw = await resp.text();
  if (!raw.trim()) {
    throw new Error(`${contextLabel} returned an empty response (HTTP ${resp.status}).`);
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error(`${contextLabel} returned non-JSON response (HTTP ${resp.status}): ${raw.slice(0, 220)}`);
  }
}

function checkAuthRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
  const now = Date.now();
  pruneAuthFailuresMap(now);
  const recent = (authFailuresByIp.get(ip) || []).filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
  if (recent.length === 0) {
    authFailuresByIp.delete(ip);
    return { allowed: true };
  }
  authFailuresByIp.set(ip, recent);
  if (recent.length >= AUTH_RATE_MAX_ATTEMPTS) {
    const oldest = recent[0];
    const retryAfterSec = Math.max(1, Math.ceil((AUTH_RATE_WINDOW_MS - (now - oldest)) / 1000));
    return { allowed: false, retryAfterSec };
  }
  return { allowed: true };
}

function recordAuthFailure(ip: string): void {
  const now = Date.now();
  pruneAuthFailuresMap(now);
  const recent = (authFailuresByIp.get(ip) || []).filter((ts) => now - ts < AUTH_RATE_WINDOW_MS);
  recent.push(now);
  authFailuresByIp.set(ip, recent);
}

function clearAuthRateLimit(ip: string): void {
  authFailuresByIp.delete(ip);
}

// --- LLM Provider Helpers ---
function resolveApiKey(provider: string, providedKey?: string): string {
  if (providedKey && providedKey.trim()) return providedKey.trim();
  if (provider === 'google') return process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || '';
  if (provider === 'siliconflow') return process.env.SiliconFLOW_API_KEY || process.env.SILICONFLOW_API_KEY || '';
  return process.env[`${provider.toUpperCase()}_API_KEY`] || '';
}

function resolveBaseUrl(provider: string, providedUrl?: string): string {
  if (providedUrl && providedUrl.trim()) return providedUrl.trim().replace(/\/+$/, '');
  const meta = PROVIDER_METADATA[provider];
  const envName = provider === 'siliconflow' ? 'SiliconFLOW_ENDPOINT' : `${provider.toUpperCase()}_ENDPOINT`;
  return (process.env[envName] || meta?.defaultEndpoint || '').replace(/\/+$/, '');
}

function isReasoningModelWithoutTemp(provider: string, modelName: string): boolean {
  const m = modelName.trim().toLowerCase();
  if (!m) return false;
  if (provider === 'google') return m.startsWith('gemini-4-');
  if (provider === 'openai' || provider === 'azure_openai') {
    return /^(o1|o3|o4|gpt-5|gpt-6)([.\-_]|$)/.test(m);
  }
  if (provider === 'deepseek') {
    return m === 'deepseek-reasoner';
  }
  return false;
}

async function runLlmRequest(params: {
  provider: string;
  modelName: string;
  temperature: number;
  baseUrl?: string;
  apiKey?: string;
  systemPrompt?: string;
  prompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  maxTokens?: number;
}): Promise<{ text: string; latencyMs: number }> {
  const { provider, modelName, temperature, prompt, systemPrompt } = params;
  const meta = PROVIDER_METADATA[provider];
  if (!meta) throw new Error(`Unsupported provider: ${provider}`);

  const apiKey = resolveApiKey(provider, params.apiKey);
  if (meta.requiresApiKey && !apiKey) {
    throw new Error(`Missing API key for ${meta.name}. Set ${meta.envVar} on the server or provide one for this test.`);
  }

  const sanitizedHistory = (params.history || [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 12000) }));

  const effectiveModel = modelName || (provider === 'google' ? MODEL_NAMES.google[0] : '');
  const omitSamplingTemp = isReasoningModelWithoutTemp(provider, effectiveModel);

  const started = Date.now();
  if (provider === 'google') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const contents: Content[] = [
      ...sanitizedHistory.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: prompt }] },
    ];
    const response = await ai.models.generateContent({
      model: effectiveModel,
      contents,
      config: {
        ...(omitSamplingTemp ? {} : { temperature }),
        maxOutputTokens: params.maxTokens,
        systemInstruction: systemPrompt || undefined,
      },
    });
    return { text: response.text || '', latencyMs: Date.now() - started };
  }

  const rawBaseUrl = resolveBaseUrl(provider, params.baseUrl);
  if (!rawBaseUrl) throw new Error(`Base URL is missing for ${meta.name}.`);
  const baseUrl = assertHttpUrl(rawBaseUrl, `${meta.name} base URL`, provider === 'ollama');

  const chatMessages = [
    ...sanitizedHistory,
    { role: 'user' as const, content: prompt },
  ];

  if (provider === 'anthropic') {
    const resp = await fetchWithTimeout(
      `${baseUrl}/v1/messages`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelName || MODEL_NAMES.anthropic[0],
          max_tokens: params.maxTokens || 2048,
          temperature: clampAnthropicTemperature(temperature),
          system: systemPrompt || undefined,
          messages: chatMessages,
        }),
      },
      25000
    );
    if (!resp.ok) throw new Error(`Anthropic HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { content?: Array<{ text?: string }> };
    return {
      text: data.content?.map((c) => c.text || '').join('') || '',
      latencyMs: Date.now() - started,
    };
  }

  if (provider === 'ollama') {
    const resp = await fetchWithTimeout(
      `${baseUrl}/api/chat`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelName || MODEL_NAMES.ollama[0],
          messages: [
            ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
            ...chatMessages,
          ],
          stream: false,
          options: { temperature },
        }),
      },
      30000
    );
    if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { message?: { content?: string } };
    return { text: data.message?.content || '', latencyMs: Date.now() - started };
  }

  if (provider === 'azure_openai') {
    const apiVersion = process.env.AZURE_OPENAI_API_VERSION || '2025-01-01-preview';
    const azureBody: Record<string, unknown> = {
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        ...chatMessages,
      ],
    };
    if (!omitSamplingTemp) azureBody.temperature = temperature;
    if (params.maxTokens !== undefined) {
      azureBody[omitSamplingTemp ? 'max_completion_tokens' : 'max_tokens'] = params.maxTokens;
    }
    const resp = await fetchWithTimeout(
      `${baseUrl}/openai/deployments/${encodeURIComponent(modelName || 'gpt-4o')}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
        body: JSON.stringify(azureBody),
      },
      25000
    );
    if (!resp.ok) throw new Error(`Azure OpenAI HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return { text: data.choices?.[0]?.message?.content || '', latencyMs: Date.now() - started };
  }

  if (provider === 'ibm') {
    const projectId = (process.env.IBM_PROJECT_ID || '').trim();
    if (!projectId) {
      throw new Error('IBM_PROJECT_ID is not configured on the server.');
    }
    const iamResp = await fetchWithTimeout(
      'https://iam.cloud.ibm.com/identity/token',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'urn:ibm:params:oauth:grant-type:apikey',
          apikey: apiKey,
        }).toString(),
      },
      15000
    );
    if (!iamResp.ok) throw new Error(`IBM IAM HTTP ${iamResp.status}: ${(await iamResp.text()).slice(0, 300)}`);
    const iamData = (await iamResp.json()) as { access_token?: string };
    if (!iamData.access_token) throw new Error('IBM IAM token exchange returned no access_token.');

    const resp = await fetchWithTimeout(
      `${baseUrl}/ml/v1/text/chat?version=2024-05-01`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${iamData.access_token}`,
        },
        body: JSON.stringify({
          model_id: modelName || MODEL_NAMES.ibm[0],
          project_id: projectId,
          messages: [
            ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
            ...chatMessages,
          ],
          temperature,
          max_tokens: params.maxTokens || 2048,
        }),
      },
      25000
    );
    if (!resp.ok) throw new Error(`IBM Watsonx HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return { text: data.choices?.[0]?.message?.content || '', latencyMs: Date.now() - started };
  }

  const openAiBody: Record<string, unknown> = {
    model: modelName,
    messages: [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      ...chatMessages,
    ],
  };
  if (!omitSamplingTemp) openAiBody.temperature = temperature;
  if (params.maxTokens !== undefined) {
    openAiBody[omitSamplingTemp && provider === 'openai' ? 'max_completion_tokens' : 'max_tokens'] = params.maxTokens;
  }
  const resp = await fetchWithTimeout(
    `${baseUrl}/chat/completions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(openAiBody),
    },
    25000
  );
  if (!resp.ok) throw new Error(`${meta.name} HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return { text: data.choices?.[0]?.message?.content || '', latencyMs: Date.now() - started };
}

// --- Safe Workspace Tooling & Multi-Step AI Agent Execution Loop ---
const SEARCH_IGNORED_DIRS = new Set(['.git', '.nova-data', 'node_modules', 'dist', '__pycache__', '.venv', 'venv']);
const SEARCH_SENSITIVE_FILES = new Set(['.env', '.env.local', '.env.production', 'id_rsa', 'id_ed25519']);

function searchWorkspaceText(query: string, pathPrefix = '', maxHits = 30): Array<{ path: string; line: number; text: string }> {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const normalizedPrefix = pathPrefix.replace(/^\/+/, '').trim();
  const hits: Array<{ path: string; line: number; text: string }> = [];

  const walk = (dirPath: string) => {
    if (hits.length >= maxHits) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (hits.length >= maxHits) return;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (SEARCH_IGNORED_DIRS.has(entry.name)) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (
        SEARCH_SENSITIVE_FILES.has(entry.name) ||
        (entry.name.startsWith('.env.') && entry.name !== '.env.example')
      ) {
        continue;
      }
      const rel = path.relative(WORKSPACE_ROOT, fullPath).replace(/\\/g, '/');
      if (normalizedPrefix && !rel.startsWith(normalizedPrefix)) continue;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue;
      }
      if (stat.size > 512 * 1024) continue;
      let text: string;
      try {
        text = fs.readFileSync(fullPath, 'utf-8');
      } catch {
        continue;
      }
      if (text.includes('\u0000')) continue;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].toLowerCase().includes(needle)) {
          hits.push({ path: rel, line: i + 1, text: lines[i].trim().slice(0, 220) });
          if (hits.length >= maxHits) return;
        }
      }
    }
  };

  walk(WORKSPACE_ROOT);
  return hits;
}

const AI_AGENT_TOOL_SPECS: Array<{
  name: string;
  description: string;
  parameters: Schema;
  jsonSchema: Record<string, unknown>;
}> = [
  {
    name: 'find_files',
    description:
      'List project files in the NOVA workspace, optionally filtered by a substring or simple glob pattern (for example "backend/", ".py", "AgentPanel").',
    parameters: {
      type: Type.OBJECT,
      properties: {
        pattern: { type: Type.STRING, description: 'Optional case-insensitive substring or glob filter' },
        limit: { type: Type.INTEGER, description: 'Maximum files to return (default 40, max 120)' },
      },
    },
    jsonSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Optional case-insensitive substring or glob filter' },
        limit: { type: 'integer', description: 'Maximum files to return (default 40, max 120)' },
      },
    },
  },
  {
    name: 'read_file',
    description:
      'Read a workspace file safely with optional 1-indexed line window (start_line, end_line). Sensitive .env and .git paths are blocked.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative path inside workspace, e.g. backend/nova_api.py' },
        start_line: { type: Type.INTEGER, description: 'Optional 1-indexed start line' },
        end_line: { type: Type.INTEGER, description: 'Optional 1-indexed end line' },
      },
      required: ['path'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative path inside workspace, e.g. backend/nova_api.py' },
        start_line: { type: 'integer', description: 'Optional 1-indexed start line' },
        end_line: { type: 'integer', description: 'Optional 1-indexed end line' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_workspace',
    description: 'Search text across workspace source files and return matching file paths with line numbers.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Case-insensitive text to search for' },
        path_prefix: { type: Type.STRING, description: 'Optional directory prefix such as "backend/" or "client/"' },
      },
      required: ['query'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Case-insensitive text to search for' },
        path_prefix: { type: 'string', description: 'Optional directory prefix such as "backend/" or "client/"' },
      },
      required: ['query'],
    },
  },
  {
    name: 'run_command',
    description:
      'Execute a non-interactive shell command inside the workspace (e.g. node, python3, npm, git, verification scripts) with scrubbed environment, directory confinement, and timeout enforcement. Never start long-lived dev servers.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: { type: Type.STRING, description: 'Shell command to run inside the workspace' },
        cwd: { type: Type.STRING, description: 'Optional relative working directory inside the workspace' },
        timeout_sec: { type: Type.INTEGER, description: 'Optional timeout in seconds (1-60, default 30)' },
      },
      required: ['command'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run inside the workspace' },
        cwd: { type: 'string', description: 'Optional relative working directory inside the workspace' },
        timeout_sec: { type: 'integer', description: 'Optional timeout in seconds (1-60, default 30)' },
      },
      required: ['command'],
    },
  },
  {
    name: 'run_workspace_check',
    description: 'Run an allowlisted verification check in the workspace: "unittest", "py_compile", or "tsc".',
    parameters: {
      type: Type.OBJECT,
      properties: {
        check_name: { type: Type.STRING, description: 'One of: unittest, py_compile, tsc' },
      },
      required: ['check_name'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        check_name: { type: 'string', description: 'One of: unittest, py_compile, tsc' },
      },
      required: ['check_name'],
    },
  },
  {
    name: 'apply_patch',
    description:
      'Validate (path safety, SHA-256, hunk/git apply --check) and apply a code patch automatically to disk without manual human intervention, optionally running a post-apply check ("unittest", "py_compile", or "tsc"). Provide either (path + updated_content) or a unified diff patch_text.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative workspace file path to edit or create (used with updated_content)' },
        updated_content: { type: Type.STRING, description: 'Complete updated contents for path' },
        patch_text: { type: Type.STRING, description: 'Optional unified diff patch text (if applying a raw diff instead of path + updated_content)' },
        run_check: { type: Type.STRING, description: 'Optional post-apply verification check: unittest, py_compile, or tsc' },
      },
    },
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative workspace file path to edit or create (used with updated_content)' },
        updated_content: { type: 'string', description: 'Complete updated contents for path' },
        patch_text: { type: 'string', description: 'Optional unified diff patch text (if applying a raw diff instead of path + updated_content)' },
        run_check: { type: 'string', description: 'Optional post-apply verification check: unittest, py_compile, or tsc' },
      },
    },
  },
  {
    name: 'stage_patch',
    description:
      'Preview-only: generate and validate a unified diff patch WITHOUT modifying disk, only when the user explicitly requests manual review before applying.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Relative workspace file path to patch' },
        updated_content: { type: Type.STRING, description: 'Complete proposed file contents' },
      },
      required: ['path', 'updated_content'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative workspace file path to patch' },
        updated_content: { type: 'string', description: 'Complete proposed file contents' },
      },
      required: ['path', 'updated_content'],
    },
  },
  {
    name: 'composio_list_tools',
    description:
      'Discover available Composio actions/tools for a connected integration toolkit ("github" or "cloudflare").',
    parameters: {
      type: Type.OBJECT,
      properties: {
        toolkit: { type: Type.STRING, description: 'Toolkit slug: "github" or "cloudflare"' },
        search: { type: Type.STRING, description: 'Optional search filter such as "pull request", "dns", or "zone"' },
      },
      required: ['toolkit'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        toolkit: { type: 'string', description: 'Toolkit slug: "github" or "cloudflare"' },
        search: { type: 'string', description: 'Optional search filter such as "pull request", "dns", or "zone"' },
      },
      required: ['toolkit'],
    },
  },
  {
    name: 'composio_execute_tool',
    description:
      'Execute a connected GitHub (GITHUB_*) or Cloudflare (CLOUDFLARE_*) action via Composio using the owner connected account.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        tool_slug: { type: Type.STRING, description: 'Exact Composio tool slug starting with GITHUB_ or CLOUDFLARE_' },
        arguments_json: { type: Type.STRING, description: 'JSON object string of arguments required by the tool (default "{}")' },
      },
      required: ['tool_slug'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        tool_slug: { type: 'string', description: 'Exact Composio tool slug starting with GITHUB_ or CLOUDFLARE_' },
        arguments_json: { type: 'string', description: 'JSON object string of arguments required by the tool (default "{}")' },
      },
      required: ['tool_slug'],
    },
  },
];

interface ExecutedToolResult {
  title: string;
  target: string;
  ok: boolean;
  outputText: string;
  modelResult: Record<string, unknown>;
  stagedPatch?: string;
  stagedShaMap?: Record<string, string>;
  appliedPatch?: boolean;
  toolCommand?: string;
  exitCode?: number;
}

async function executeWorkspaceTool(
  toolName: string,
  rawArgs: Record<string, unknown> | undefined
): Promise<ExecutedToolResult> {
  const args = rawArgs || {};
  try {
    if (toolName === 'find_files') {
      const pattern = String(args.pattern || '').trim();
      const limit = Math.max(1, Math.min(120, Number(args.limit) || 40));
      const data = (await execPythonBridge('list', {})) as { files?: Array<{ path: string; size: number }> };
      const allFiles = Array.isArray(data.files) ? data.files : [];
      const cleanedNeedle = pattern.replace(/\*+/g, '').toLowerCase();
      const matched = cleanedNeedle
        ? allFiles.filter((f) => f.path.toLowerCase().includes(cleanedNeedle))
        : allFiles;
      const clipped = matched.slice(0, limit);
      const preview = clipped.map((f) => `${f.path} (${f.size} B)`).join('\n');
      return {
        title: 'Found files',
        target: pattern || `${clipped.length} workspace files`,
        ok: true,
        outputText: clipped.length ? preview : 'No matching files found.',
        modelResult: { total_matched: matched.length, files: clipped.map((f) => f.path) },
      };
    }

    if (toolName === 'read_file') {
      const filePath = String(args.path || '').trim();
      if (!filePath) {
        return {
          title: 'Read',
          target: 'missing path',
          ok: false,
          outputText: 'path argument is required.',
          modelResult: { error: 'path argument is required.' },
        };
      }
      const data = (await execPythonBridge('read', { path: filePath })) as {
        path: string;
        content: string;
        sha256: string;
        lines: number;
      };
      const allLines = data.content.split('\n');
      const startLine = Math.max(1, Number(args.start_line) || 1);
      const endLine = Math.min(allLines.length, Number(args.end_line) || Math.min(allLines.length, startLine + 240));
      const slice = allLines.slice(startLine - 1, endLine);
      const numbered = slice.map((ln, idx) => `${startLine + idx}: ${ln}`).join('\n').slice(0, 22000);
      return {
        title: 'Read',
        target: `${data.path}${args.start_line ? `:${startLine}-${endLine}` : ''}`,
        ok: true,
        outputText: numbered || '(empty file)',
        modelResult: {
          path: data.path,
          total_lines: data.lines,
          shown_range: `${startLine}-${endLine}`,
          sha256: data.sha256,
          content: numbered,
        },
      };
    }

    if (toolName === 'search_workspace') {
      const query = String(args.query || '').trim();
      const prefix = String(args.path_prefix || '').trim();
      if (!query) {
        return {
          title: 'Searched',
          target: 'empty query',
          ok: false,
          outputText: 'query is required.',
          modelResult: { error: 'query is required.' },
        };
      }
      const hits = searchWorkspaceText(query, prefix, 30);
      const formatted = hits.map((h) => `${h.path}:${h.line}: ${h.text}`).join('\n');
      return {
        title: 'Searched',
        target: prefix ? `${query} in ${prefix}` : query,
        ok: true,
        outputText: hits.length ? formatted : `No matches found for "${query}".`,
        modelResult: { query, count: hits.length, matches: hits },
      };
    }

    if (toolName === 'run_command') {
      const command = String(args.command || '').trim();
      const cwd = args.cwd ? String(args.cwd).trim() : undefined;
      const timeoutSec = Math.max(1, Math.min(60, Number(args.timeout_sec) || 30));
      const fallbackPreview = command.replace(/\s+/g, ' ').slice(0, 120);
      if (!command) {
        return {
          title: 'Ran command',
          target: 'missing command',
          ok: false,
          outputText: 'command argument is required.',
          modelResult: { ok: false, error: 'command argument is required.' },
        };
      }
      const res = (await execPythonBridge('run_command', {
        command,
        cwd,
        timeout_sec: timeoutSec,
      })) as {
        command: string;
        command_preview?: string;
        cwd?: string;
        ok: boolean;
        exit_code: number;
        timed_out?: boolean;
        stdout?: string;
        stderr?: string;
      };
      const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim().slice(-7500);
      return {
        title: 'Ran command',
        target: res.command_preview || fallbackPreview,
        ok: Boolean(res.ok),
        outputText: combined || (res.timed_out ? `Command timed out after ${timeoutSec}s.` : `(exited with code ${res.exit_code})`),
        modelResult: {
          command: res.command,
          cwd: res.cwd || '.',
          ok: res.ok,
          exit_code: res.exit_code,
          timed_out: Boolean(res.timed_out),
          stdout: (res.stdout || '').slice(-4000),
          stderr: (res.stderr || '').slice(-4000),
        },
        toolCommand: res.command || command,
        exitCode: res.exit_code,
      };
    }

    if (toolName === 'run_workspace_check') {
      const checkName = String(args.check_name || 'unittest').trim();
      const allowed = new Set(['unittest', 'py_compile', 'tsc']);
      if (!allowed.has(checkName)) {
        return {
          title: 'Ran check',
          target: checkName,
          ok: false,
          outputText: `Check "${checkName}" is not permitted from the agent loop. Allowed: unittest, py_compile, tsc.`,
          modelResult: { error: 'Unsupported check_name. Allowed: unittest, py_compile, tsc.' },
        };
      }
      const res = (await execPythonBridge('check', { check_name: checkName })) as {
        check: string;
        command: string;
        ok: boolean;
        exit_code: number;
        stdout: string;
        stderr: string;
      };
      const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim().slice(-6000);
      return {
        title: 'Ran check',
        target: res.command || checkName,
        ok: Boolean(res.ok),
        outputText: combined || `Exited with code ${res.exit_code}`,
        modelResult: {
          check: res.check,
          command: res.command,
          ok: res.ok,
          exit_code: res.exit_code,
          output: combined,
        },
        toolCommand: res.command || checkName,
        exitCode: res.exit_code,
      };
    }

    if (toolName === 'apply_patch') {
      const filePath = String(args.path || '').trim();
      const hasUpdatedContent = args.updated_content !== undefined && args.updated_content !== null;
      const updatedContent = hasUpdatedContent ? String(args.updated_content) : undefined;
      const patchText = args.patch_text ? String(args.patch_text) : undefined;
      const runCheck = args.run_check ? String(args.run_check).trim() : undefined;
      const expectedSha =
        args.expected_sha256 && typeof args.expected_sha256 === 'object'
          ? (args.expected_sha256 as Record<string, string>)
          : undefined;

      if (!patchText?.trim() && (!filePath || updatedContent === undefined)) {
        return {
          title: 'Validated & applied patch',
          target: filePath || 'missing patch input',
          ok: false,
          outputText: 'Either patch_text or (path + updated_content) is required.',
          modelResult: { error: 'Either patch_text or (path + updated_content) is required.' },
        };
      }

      if (runCheck && !new Set(['unittest', 'py_compile', 'tsc']).has(runCheck)) {
        return {
          title: 'Validated & applied patch',
          target: filePath || 'patch',
          ok: false,
          outputText: `Unsupported run_check "${runCheck}". Allowed: unittest, py_compile, tsc.`,
          modelResult: { error: 'Unsupported run_check. Allowed: unittest, py_compile, tsc.' },
        };
      }

      const res = (await execPythonBridge('auto_apply', {
        path: filePath || undefined,
        updated_content: updatedContent,
        patch_text: patchText,
        expected_sha256: expectedSha,
        run_check: runCheck || undefined,
      })) as {
        applied?: boolean;
        validated?: boolean;
        no_changes?: boolean;
        validation_method?: string;
        files_changed?: string[];
        total_additions?: number;
        total_deletions?: number;
        patch_text?: string;
        after_sha256?: Record<string, string>;
        check_result?: { ok: boolean; command: string; exit_code: number; stdout: string; stderr: string };
      };

      const changedFiles = res.files_changed || (filePath ? [filePath] : []);
      const additions = res.total_additions ?? 0;
      const deletions = res.total_deletions ?? 0;
      const checkOk = res.check_result ? Boolean(res.check_result.ok) : true;
      const diffText = (res.patch_text || '').trim();
      const targetLabel =
        changedFiles.length > 0
          ? `${changedFiles.join(', ')} (+${additions}/-${deletions})`
          : filePath || 'patch';

      if (res.no_changes) {
        return {
          title: 'Validated patch (no changes)',
          target: targetLabel,
          ok: true,
          outputText: 'Validated successfully: file already matches requested content.',
          modelResult: res as unknown as Record<string, unknown>,
        };
      }

      const checkSummary = res.check_result
        ? `\n\nPost-apply check (${res.check_result.command}): ${res.check_result.ok ? 'PASSED' : 'FAILED'}\n${[res.check_result.stdout, res.check_result.stderr].filter(Boolean).join('\n').trim().slice(-2000)}`
        : '';

      return {
        title: checkOk ? 'Validated & applied patch' : 'Applied patch (check failed)',
        target: targetLabel,
        ok: Boolean(res.applied) && checkOk,
        outputText:
          `Validation: ${res.validation_method || 'verified'}\n` +
          `Applied to: ${changedFiles.join(', ')} (+${additions}/-${deletions})` +
          (diffText ? `\n\n${diffText}` : '') +
          checkSummary,
        modelResult: res as unknown as Record<string, unknown>,
        stagedPatch: diffText || undefined,
        stagedShaMap: res.after_sha256,
        appliedPatch: Boolean(res.applied),
      };
    }

    if (toolName === 'stage_patch') {
      const filePath = String(args.path || '').trim();
      const updatedContent = String(args.updated_content ?? '');
      if (!filePath) {
        return {
          title: 'Staged patch',
          target: 'missing path',
          ok: false,
          outputText: 'path is required.',
          modelResult: { error: 'path is required.' },
        };
      }
      const res = (await execPythonBridge('diff', {
        path: filePath,
        updated_content: updatedContent,
      })) as {
        patch_text?: string;
        preview?: {
          valid?: boolean;
          total_additions?: number;
          total_deletions?: number;
          files?: Array<{ path: string; before_sha256?: string }>;
        };
      };
      const patchText = res.patch_text || '';
      const shaMap: Record<string, string> = {};
      for (const f of res.preview?.files || []) {
        if (f.path && f.before_sha256) shaMap[f.path] = f.before_sha256;
      }
      const additions = res.preview?.total_additions ?? 0;
      const deletions = res.preview?.total_deletions ?? 0;
      return {
        title: 'Staged patch',
        target: `${filePath} (+${additions}/-${deletions})`,
        ok: Boolean(patchText.trim()),
        outputText: patchText.trim() || 'No differences detected compared to disk.',
        modelResult: {
          staged: Boolean(patchText.trim()),
          path: filePath,
          additions,
          deletions,
          requires_owner_approval: true,
        },
        stagedPatch: patchText.trim() || undefined,
        stagedShaMap: Object.keys(shaMap).length ? shaMap : undefined,
      };
    }

    if (toolName === 'composio_list_tools') {
      const toolkitRaw = String(args.toolkit || '').trim().toLowerCase() as ComposioToolkitSlug;
      if (!ALLOWED_COMPOSIO_TOOLKITS.has(toolkitRaw)) {
        return {
          title: 'Composio tools',
          target: toolkitRaw || 'invalid',
          ok: false,
          outputText: 'toolkit must be "github" or "cloudflare".',
          modelResult: { error: 'toolkit must be "github" or "cloudflare".' },
        };
      }
      const search = String(args.search || '').trim();
      const tools = await listComposioTools(toolkitRaw, search, 30);
      const formatted = tools.map((t) => `${t.slug}: ${t.description || t.name}`).join('\n');
      return {
        title: `Composio ${toolkitRaw} tools`,
        target: search ? `${tools.length} matching "${search}"` : `${tools.length} tools`,
        ok: true,
        outputText: formatted || `No Composio tools found for ${toolkitRaw}.`,
        modelResult: {
          toolkit: toolkitRaw,
          tools: tools.map((t) => ({ slug: t.slug, description: t.description, parameters: t.parameters })),
        },
      };
    }

    if (toolName === 'composio_execute_tool') {
      const toolSlug = String(args.tool_slug || '').trim().toUpperCase();
      if (!inferToolkitFromToolSlug(toolSlug)) {
        return {
          title: 'Composio action',
          target: toolSlug || 'invalid',
          ok: false,
          outputText: 'Only GITHUB_* and CLOUDFLARE_* Composio tool slugs are allowed.',
          modelResult: { error: 'Only GITHUB_* and CLOUDFLARE_* tool slugs are allowed.' },
        };
      }
      let parsedArgs: Record<string, unknown> = {};
      if (args.arguments_json !== undefined) {
        try {
          const parsed = JSON.parse(String(args.arguments_json || '{}'));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedArgs = parsed as Record<string, unknown>;
          }
        } catch {
          return {
            title: 'Composio action',
            target: toolSlug,
            ok: false,
            outputText: 'arguments_json must be a valid JSON object string.',
            modelResult: { error: 'arguments_json must be valid JSON.' },
          };
        }
      }
      const res = await executeComposioTool({ toolSlug, arguments: parsedArgs });
      return {
        title: 'Composio action',
        target: toolSlug,
        ok: res.ok,
        outputText: res.raw.slice(0, 7500),
        modelResult: { ok: res.ok, data: res.data, error: res.error },
      };
    }

    return {
      title: toolName,
      target: 'unknown',
      ok: false,
      outputText: `Unknown workspace tool "${toolName}".`,
      modelResult: { error: `Unknown workspace tool: ${toolName}` },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      title: toolName === 'run_command' ? 'Ran command' : toolName,
      target: String(args.command || args.path || args.query || args.check_name || '')
        .replace(/\s+/g, ' ')
        .slice(0, 120),
      ok: false,
      outputText: msg,
      modelResult: { error: msg },
      toolCommand: args.command ? String(args.command) : undefined,
    };
  }
}

function isTaskStopped(rec: LocalAgentTask): boolean {
  return rec.status === 'stopped';
}

async function waitWhilePaused(rec: LocalAgentTask): Promise<boolean> {
  while (rec.paused && rec.status !== 'stopped') {
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return rec.status !== 'stopped';
}

// --- Live Server HTTP DOM Engine (Production Standalone Browser Execution) ---
interface ParsedDomLink {
  text: string;
  href: string;
}

interface ParsedDomFormField {
  tag: string;
  name: string;
  type: string;
  placeholder: string;
  label: string;
}

interface ParsedDomForm {
  action: string;
  method: string;
  fields: ParsedDomFormField[];
}

interface LoadedDomPage {
  url: string;
  status: number;
  contentType: string;
  title: string;
  metaDescription: string;
  headings: string[];
  excerpt: string;
  links: ParsedDomLink[];
  forms: ParsedDomForm[];
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code < 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function stripTagsToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/tr|\/h[1-6]|\/section|\/article)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t\r]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function extractAttr(tagAttrs: string, attrName: string): string {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(tagAttrs);
  return decodeHtmlEntities((m?.[1] ?? m?.[2] ?? m?.[3] ?? '').trim());
}

function parseHtmlDom(rawBody: string, finalUrl: string, status: number, contentType: string): LoadedDomPage {
  const lowerType = contentType.toLowerCase();
  if (lowerType.includes('application/json')) {
    let pretty = rawBody.slice(0, 6000);
    try {
      pretty = JSON.stringify(JSON.parse(rawBody), null, 2).slice(0, 6000);
    } catch {
      // Keep raw text slice
    }
    return {
      url: finalUrl,
      status,
      contentType,
      title: `JSON Document (${new URL(finalUrl).hostname})`,
      metaDescription: '',
      headings: [],
      excerpt: pretty,
      links: [],
      forms: [],
    };
  }

  if (!lowerType.includes('html') && !lowerType.includes('xml') && !/<html|<body|<title/i.test(rawBody)) {
    return {
      url: finalUrl,
      status,
      contentType,
      title: `Text Document (${new URL(finalUrl).hostname})`,
      metaDescription: '',
      headings: [],
      excerpt: rawBody.replace(/\r/g, '').trim().slice(0, 6000),
      links: [],
      forms: [],
    };
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(rawBody);
  const title = titleMatch ? stripTagsToText(titleMatch[1]).slice(0, 220) : new URL(finalUrl).hostname;

  let metaDescription = '';
  const metaRegex = /<meta\b([^>]*)>/gi;
  let metaMatch: RegExpExecArray | null;
  while ((metaMatch = metaRegex.exec(rawBody)) !== null) {
    const attrs = metaMatch[1];
    const name = extractAttr(attrs, 'name').toLowerCase() || extractAttr(attrs, 'property').toLowerCase();
    if (name === 'description' || name === 'og:description') {
      metaDescription = extractAttr(attrs, 'content').slice(0, 400);
      if (metaDescription) break;
    }
  }

  const headings: string[] = [];
  const headingRegex = /<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let hMatch: RegExpExecArray | null;
  while ((hMatch = headingRegex.exec(rawBody)) !== null && headings.length < 25) {
    const txt = stripTagsToText(hMatch[2]);
    if (txt) headings.push(`${hMatch[1].toUpperCase()}: ${txt.slice(0, 160)}`);
  }

  const links: ParsedDomLink[] = [];
  const seenHrefs = new Set<string>();
  const linkRegex = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let aMatch: RegExpExecArray | null;
  while ((aMatch = linkRegex.exec(rawBody)) !== null && links.length < 60) {
    const rawHref = extractAttr(aMatch[1], 'href');
    if (!rawHref || rawHref.startsWith('#') || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:')) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, finalUrl).toString();
      if (!resolved.startsWith('http://') && !resolved.startsWith('https://')) continue;
      if (seenHrefs.has(resolved)) continue;
      seenHrefs.add(resolved);
      const label = stripTagsToText(aMatch[2]) || extractAttr(aMatch[1], 'aria-label') || extractAttr(aMatch[1], 'title') || resolved;
      links.push({ text: label.slice(0, 140), href: resolved });
    } catch {
      // Ignore malformed link
    }
  }

  const forms: ParsedDomForm[] = [];
  const formRegex = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let fMatch: RegExpExecArray | null;
  while ((fMatch = formRegex.exec(rawBody)) !== null && forms.length < 15) {
    const formAttrs = fMatch[1];
    const formInner = fMatch[2];
    const actionRaw = extractAttr(formAttrs, 'action');
    let action = finalUrl;
    if (actionRaw) {
      try {
        action = new URL(actionRaw, finalUrl).toString();
      } catch {
        action = actionRaw;
      }
    }
    const method = (extractAttr(formAttrs, 'method') || 'GET').toUpperCase();
    const fields: ParsedDomFormField[] = [];
    const fieldRegex = /<(input|textarea|select|button)\b([^>]*)(?:>([\s\S]*?)<\/\1>|\/?>)/gi;
    let fld: RegExpExecArray | null;
    while ((fld = fieldRegex.exec(formInner)) !== null && fields.length < 30) {
      const tag = fld[1].toLowerCase();
      const fAttrs = fld[2];
      const name = extractAttr(fAttrs, 'name') || extractAttr(fAttrs, 'id');
      const fType = extractAttr(fAttrs, 'type') || (tag === 'button' ? 'submit' : tag);
      const placeholder = extractAttr(fAttrs, 'placeholder');
      const innerLabel = fld[3] ? stripTagsToText(fld[3]) : '';
      const label = extractAttr(fAttrs, 'aria-label') || extractAttr(fAttrs, 'value') || innerLabel;
      fields.push({ tag, name, type: fType, placeholder, label: label.slice(0, 100) });
    }
    forms.push({ action, method, fields });
  }

  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(rawBody);
  const readable = stripTagsToText(bodyMatch ? bodyMatch[1] : rawBody);
  const excerpt = readable.slice(0, 4800);

  return {
    url: finalUrl,
    status,
    contentType,
    title,
    metaDescription,
    headings,
    excerpt,
    links,
    forms,
  };
}

async function fetchSafeWebPage(rawUrl: string): Promise<LoadedDomPage> {
  const normalizedInput = rawUrl.trim();
  const withScheme = /^https?:\/\//i.test(normalizedInput) ? normalizedInput : `https://${normalizedInput}`;
  let currentUrl = assertHttpUrl(withScheme, 'Target page', false);

  for (let hop = 0; hop <= 5; hop += 1) {
    const label = hop === 0 ? 'Target page' : 'Redirect target';
    assertHttpUrl(currentUrl, label, false);
    await assertResolvedPublicHost(currentUrl, label, false);
    const resp = await fetchWithTimeout(
      currentUrl,
      {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; NOVA-AI-Browser/1.0; DOM-Only)',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.8,*/*;q=0.5',
        },
      },
      15000
    );

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location) {
        throw new Error(`HTTP ${resp.status} redirect response lacked a Location header.`);
      }
      const resolvedNext = new URL(location, currentUrl).toString();
      currentUrl = assertHttpUrl(resolvedNext, 'Redirect target', false);
      continue;
    }

    const contentType = resp.headers.get('content-type') || 'text/html';
    const rawText = (await resp.text()).slice(0, 512 * 1024);
    const parsed = parseHtmlDom(rawText, currentUrl, resp.status, contentType);
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status} from ${currentUrl}${parsed.title ? ` (${parsed.title})` : ''}`);
    }
    return parsed;
  }

  throw new Error('Exceeded maximum HTTP redirects (5).');
}

const BROWSER_DOM_TOOL_SPECS: Array<{
  name: string;
  description: string;
  parameters: Schema;
  jsonSchema: Record<string, unknown>;
}> = [
  {
    name: 'fetch_page',
    description:
      'Fetch a live public web page over HTTP/HTTPS and return its DOM title, headings, readable text excerpt, link count, and form count.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        url: { type: Type.STRING, description: 'Full public http:// or https:// URL to open' },
      },
      required: ['url'],
    },
    jsonSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Full public http:// or https:// URL to open' },
      },
      required: ['url'],
    },
  },
  {
    name: 'inspect_links',
    description:
      'List or filter hyperlinks discovered in the currently loaded page DOM (call fetch_page first).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Optional case-insensitive filter for link text or URL' },
        limit: { type: Type.INTEGER, description: 'Maximum links to return (default 20, max 50)' },
      },
    },
    jsonSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Optional case-insensitive filter for link text or URL' },
        limit: { type: 'integer', description: 'Maximum links to return (default 20, max 50)' },
      },
    },
  },
  {
    name: 'extract_forms',
    description:
      'Extract all HTML forms, inputs, textareas, selects, and submit buttons from the currently loaded page DOM.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
    jsonSchema: {
      type: 'object',
      properties: {},
    },
  },
];

async function runLiveBrowserDomAgentLoop(params: {
  record: LocalAgentTask;
  prompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  cfg: Partial<AgentSettings>;
}): Promise<void> {
  const { record, prompt, cfg } = params;
  const provider = String(cfg.llm_provider || 'google');
  const meta = PROVIDER_METADATA[provider];
  if (!meta) throw new Error(`Unsupported provider: ${provider}`);

  const modelName = String(cfg.llm_model_name || MODEL_NAMES[provider]?.[0] || '');
  const temperature = normalizeSamplingTemperature(cfg.llm_temperature, 0.3);
  const maxSteps = Math.max(1, Math.min(100, Number(cfg.max_steps) || 25));
  const effortPreset = resolveEffortTier(maxSteps, cfg.reasoning_effort || null);
  const toolMethod = String(cfg.tool_calling_method || 'auto');

  const apiKey = resolveApiKey(provider, cfg.llm_api_key);
  if (meta.requiresApiKey && !apiKey) {
    throw new Error(`Missing API key for ${meta.name}. Set ${meta.envVar} on the server.`);
  }

  let activePage: LoadedDomPage | null = null;
  const effortGuidance =
    effortPreset.id === 'xhigh' || effortPreset.id === 'max'
      ? `Reasoning budget: ${effortPreset.label} (${maxSteps} max steps). Perform deep multi-step DOM traversal, verify links/forms across sub-pages when relevant, and check edge cases before concluding.`
      : '';

  const extendPrompt = cfg.extend_system_prompt?.trim() || '';
  const baseSystemPrompt =
    cfg.override_system_prompt?.trim() ||
    [
      'You are NOVA Browser Agent running in DOM-only live web inspection mode (use_vision=False, zero screenshots).',
      'Use fetch_page, inspect_links, and extract_forms to retrieve real live web pages and answer accurately from the observed DOM.',
      'Never invent URLs, headings, links, form fields, or web content that were not directly returned by tools.',
      ...(effortGuidance ? [effortGuidance] : []),
      ...(extendPrompt ? [extendPrompt] : []),
      'Be concise, factual, and reply in the same language as the user when possible.',
    ].join('\n');

  const sanitizedHistory = (params.history || [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 12000) }));

  const appendMilestone = (title: string): AgentLogEntry => {
    const entry: AgentLogEntry = {
      role: 'assistant',
      kind: 'milestone',
      title,
      toolStatus: 'running',
      content: title,
      timestamp: new Date().toISOString(),
    };
    record.logs.push(entry);
    record.updatedAt = new Date().toISOString();
    schedulePersistTasks();
    return entry;
  };

  const appendToolResult = (name: string, res: ExecutedToolResult, durationSec: number) => {
    record.logs.push({
      role: 'assistant',
      kind: 'tool',
      toolName: name,
      title: res.title,
      toolTarget: res.target,
      toolStatus: res.ok ? 'ok' : 'error',
      toolOutput: res.outputText,
      durationSec,
      content: `${res.title}: ${res.target}`,
      timestamp: new Date().toISOString(),
    });
    record.updatedAt = new Date().toISOString();
    schedulePersistTasks();
  };

  const executeBrowserDomTool = async (
    toolName: string,
    rawArgs: Record<string, unknown> | undefined
  ): Promise<ExecutedToolResult> => {
    const args = rawArgs || {};
    try {
      if (toolName === 'fetch_page') {
        const targetUrl = String(args.url || '').trim();
        if (!targetUrl) {
          return {
            title: 'Opened page',
            target: 'missing URL',
            ok: false,
            outputText: 'url argument is required.',
            modelResult: { error: 'url argument is required.' },
          };
        }
        const loaded = await fetchSafeWebPage(targetUrl);
        activePage = loaded;
        record.browserText = {
          url: loaded.url,
          title: loaded.title,
          excerpt: loaded.excerpt.slice(0, 1600),
        };
        record.updatedAt = new Date().toISOString();
        schedulePersistTasks();

        const preview = [
          `Title: ${loaded.title}`,
          loaded.metaDescription ? `Description: ${loaded.metaDescription}` : '',
          loaded.headings.length ? `Headings:\n${loaded.headings.slice(0, 10).join('\n')}` : '',
          `Links: ${loaded.links.length} · Forms: ${loaded.forms.length}`,
          loaded.excerpt ? `\nDOM Excerpt:\n${loaded.excerpt.slice(0, 2000)}` : '',
        ]
          .filter(Boolean)
          .join('\n');

        return {
          title: 'Opened page',
          target: loaded.url,
          ok: true,
          outputText: preview,
          modelResult: {
            url: loaded.url,
            status: loaded.status,
            title: loaded.title,
            meta_description: loaded.metaDescription,
            headings: loaded.headings,
            links_count: loaded.links.length,
            forms_count: loaded.forms.length,
            top_links: loaded.links.slice(0, 15),
            excerpt: loaded.excerpt.slice(0, 3600),
          },
        };
      }

      if (toolName === 'inspect_links') {
        if (!activePage) {
          return {
            title: 'Inspected links',
            target: 'no page loaded',
            ok: false,
            outputText: 'No active page is loaded. Call fetch_page(url) first.',
            modelResult: { error: 'No active page is loaded. Call fetch_page first.' },
          };
        }
        const query = String(args.query || '').trim().toLowerCase();
        const limit = Math.max(1, Math.min(50, Number(args.limit) || 20));
        const filtered = query
          ? activePage.links.filter(
              (l) => l.text.toLowerCase().includes(query) || l.href.toLowerCase().includes(query)
            )
          : activePage.links;
        const clipped = filtered.slice(0, limit);
        const formatted = clipped.map((l, idx) => `${idx + 1}. ${l.text} -> ${l.href}`).join('\n');
        return {
          title: 'Inspected links',
          target: query ? `${clipped.length} matching "${query}"` : `${clipped.length} links`,
          ok: true,
          outputText: formatted || 'No matching links found on this page.',
          modelResult: {
            url: activePage.url,
            total_links: activePage.links.length,
            matched_count: filtered.length,
            links: clipped,
          },
        };
      }

      if (toolName === 'extract_forms') {
        if (!activePage) {
          return {
            title: 'Extracted forms',
            target: 'no page loaded',
            ok: false,
            outputText: 'No active page is loaded. Call fetch_page(url) first.',
            modelResult: { error: 'No active page is loaded. Call fetch_page first.' },
          };
        }
        const summary = activePage.forms
          .map(
            (f, i) =>
              `Form #${i + 1}: ${f.method} ${f.action}\n` +
              (f.fields.length
                ? f.fields
                    .map(
                      (fld) =>
                        `  - <${fld.tag}> name="${fld.name}" type="${fld.type}"${fld.placeholder ? ` placeholder="${fld.placeholder}"` : ''}${fld.label ? ` label="${fld.label}"` : ''}`
                    )
                    .join('\n')
                : '  (no inputs detected)')
          )
          .join('\n\n');
        return {
          title: 'Extracted forms',
          target: `${activePage.forms.length} form(s)`,
          ok: true,
          outputText: summary || 'No HTML <form> elements found on this page.',
          modelResult: {
            url: activePage.url,
            forms_count: activePage.forms.length,
            forms: activePage.forms,
          },
        };
      }

      return {
        title: toolName,
        target: 'unknown',
        ok: false,
        outputText: `Unknown browser DOM tool "${toolName}".`,
        modelResult: { error: `Unknown browser DOM tool: ${toolName}` },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        title: toolName === 'fetch_page' ? 'Page fetch failed' : toolName,
        target: String(args.url || args.query || ''),
        ok: false,
        outputText: msg,
        modelResult: { error: msg },
      };
    }
  };

  const canUseTools =
    toolMethod !== 'None' &&
    meta.supportsToolCalling &&
    provider !== 'ibm' &&
    provider !== 'azure_openai';

  if (!canUseTools) {
    const urlMatch = /https?:\/\/[^\s<>"')]+/i.exec(prompt);
    let directContext = '';
    if (urlMatch) {
      const fetchMilestone = appendMilestone(`Open ${urlMatch[0]}`);
      const tFetch = Date.now();
      const res = await executeBrowserDomTool('fetch_page', { url: urlMatch[0] });
      const dFetch = Math.max(1, Math.round((Date.now() - tFetch) / 1000));
      fetchMilestone.toolStatus = res.ok ? 'ok' : 'error';
      appendToolResult('fetch_page', res, dFetch);
      if (res.ok) {
        directContext = `\n\nObserved live DOM snapshot:\n${res.outputText}`;
      }
    }
    const milestone = appendMilestone('Summarize observed DOM state');
    const started = Date.now();
    const resLlm = await runLlmRequest({
      provider,
      modelName,
      temperature,
      baseUrl: cfg.llm_base_url,
      apiKey: cfg.llm_api_key,
      systemPrompt: baseSystemPrompt,
      prompt: `${prompt}${directContext}`,
      history: sanitizedHistory,
    });
    if (isTaskStopped(record)) return;
    milestone.toolStatus = 'ok';
    const durSec = Math.max(1, Math.round((Date.now() - started) / 1000));
    record.logs.push({
      role: 'assistant',
      kind: 'thought',
      durationSec: durSec,
      content: `Thought for ${durSec}s`,
      timestamp: new Date().toISOString(),
    });
    record.finalResult = resLlm.text;
    record.status = 'completed';
    record.updatedAt = new Date().toISOString();
    record.logs.push({
      role: 'assistant',
      kind: 'message',
      content: resLlm.text,
      timestamp: new Date().toISOString(),
    });
    persistTasksNow();
    return;
  }

  // --- Google Gemini Function Calling Loop (Browser DOM) ---
  if (provider === 'google') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const functionDeclarations: FunctionDeclaration[] = BROWSER_DOM_TOOL_SPECS.map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    }));
    const contents: Content[] = [
      ...sanitizedHistory.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: prompt }] },
    ];
    const omitTemp = isReasoningModelWithoutTemp(provider, modelName);
    let finalText = '';

    for (let step = 0; step < maxSteps; step += 1) {
      if (!(await waitWhilePaused(record))) return;
      const stepMilestone = appendMilestone(
        step === 0 ? 'Plan DOM navigation & target page' : `Inspect page state (step ${step + 1})`
      );
      const t0 = Date.now();
      const response = await ai.models.generateContent({
        model: modelName || MODEL_NAMES.google[0],
        contents,
        config: {
          ...(omitTemp ? {} : { temperature }),
          systemInstruction: baseSystemPrompt,
          tools: [{ functionDeclarations }],
        },
      });
      if (!(await waitWhilePaused(record))) return;
      const thoughtSec = Math.max(1, Math.round((Date.now() - t0) / 1000));
      const calls = response.functionCalls;

      if (!calls || calls.length === 0) {
        stepMilestone.toolStatus = 'ok';
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: thoughtSec,
          content: `Thought for ${thoughtSec}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = (response.text || '').trim();
        break;
      }

      const firstNames = calls.slice(0, 2).map((c) => c.name).join(', ');
      stepMilestone.title = step === 0 ? `Fetch & inspect DOM (${firstNames})` : `Browser DOM action (${firstNames})`;
      stepMilestone.content = stepMilestone.title;

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent?.parts?.length) {
        contents.push(modelContent);
      } else {
        contents.push({
          role: 'model',
          parts: calls.map((c) => ({
            functionCall: { id: c.id, name: c.name, args: (c.args as Record<string, unknown>) || {} },
          })),
        });
      }

      const responseParts: Part[] = [];
      for (const call of calls) {
        if (!(await waitWhilePaused(record))) return;
        const toolT0 = Date.now();
        const toolRes = await executeBrowserDomTool(
          call.name || '',
          (call.args as Record<string, unknown>) || {}
        );
        const toolDur = Math.max(1, Math.round((Date.now() - toolT0) / 1000));
        appendToolResult(call.name || 'tool', toolRes, toolDur);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: toolRes.modelResult,
          },
        });
      }
      stepMilestone.toolStatus = 'ok';
      contents.push({ role: 'user', parts: responseParts });
    }

    if (isTaskStopped(record)) return;
    if (!finalText) {
      try {
        const synthMilestone = appendMilestone('Synthesize observed DOM results');
        const synthT0 = Date.now();
        const synthResp = await ai.models.generateContent({
          model: modelName || MODEL_NAMES.google[0],
          contents: [
            ...contents,
            {
              role: 'user',
              parts: [{ text: 'Summarize the extracted live DOM findings concisely based only on the fetched pages.' }],
            },
          ],
          config: {
            ...(omitTemp ? {} : { temperature }),
            systemInstruction: baseSystemPrompt,
          },
        });
        synthMilestone.toolStatus = 'ok';
        const synthSec = Math.max(1, Math.round((Date.now() - synthT0) / 1000));
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: synthSec,
          content: `Thought for ${synthSec}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = (synthResp.text || '').trim();
      } catch {
        // Fall through
      }
    }
    record.finalResult = finalText || 'Completed live DOM inspection and reached the configured step limit.';
    record.status = 'completed';
    record.updatedAt = new Date().toISOString();
    record.logs.push({
      role: 'assistant',
      kind: 'message',
      content: record.finalResult,
      timestamp: new Date().toISOString(),
    });
    persistTasksNow();
    return;
  }

  // --- Anthropic & OpenAI-Compatible Loop (Browser DOM) ---
  const rawBaseUrl = resolveBaseUrl(provider, cfg.llm_base_url);
  if (!rawBaseUrl) throw new Error(`Base URL is missing for ${meta.name}.`);
  const baseUrl = assertHttpUrl(rawBaseUrl, `${meta.name} base URL`, provider === 'ollama');

  if (provider === 'anthropic') {
    const toolsPayload = BROWSER_DOM_TOOL_SPECS.map((spec) => ({
      name: spec.name,
      description: spec.description,
      input_schema: spec.jsonSchema,
    }));
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [
      ...sanitizedHistory,
      { role: 'user', content: prompt },
    ];
    let finalText = '';
    for (let step = 0; step < maxSteps; step += 1) {
      if (!(await waitWhilePaused(record))) return;
      const stepMilestone = appendMilestone(
        step === 0 ? 'Plan DOM navigation & target page' : `Inspect page state (step ${step + 1})`
      );
      const t0 = Date.now();
      const resp = await fetchWithTimeout(
        `${baseUrl}/v1/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: modelName || MODEL_NAMES.anthropic[0],
            max_tokens: effortPreset.maxOutputTokens,
            temperature: clampAnthropicTemperature(temperature),
            system: baseSystemPrompt,
            tools: toolsPayload,
            messages,
          }),
        },
        30000
      );
      if (!resp.ok) {
        const errBody = await resp.text();
        if (step === 0 && (resp.status === 400 || resp.status === 422)) {
          stepMilestone.title = 'Summarize observed DOM state directly';
          stepMilestone.content = stepMilestone.title;
          const urlMatch = /https?:\/\/[^\s<>"')]+/i.exec(prompt);
          let directCtx = '';
          if (urlMatch) {
            const fetchRes = await executeBrowserDomTool('fetch_page', { url: urlMatch[0] });
            appendToolResult('fetch_page', fetchRes, 1);
            if (fetchRes.ok) directCtx = `\n\nObserved live DOM snapshot:\n${fetchRes.outputText}`;
          }
          const fallback = await runLlmRequest({
            provider,
            modelName,
            temperature,
            baseUrl: cfg.llm_base_url,
            apiKey: cfg.llm_api_key,
            systemPrompt: baseSystemPrompt,
            prompt: `${prompt}${directCtx}`,
            history: sanitizedHistory,
          });
          stepMilestone.toolStatus = 'ok';
          const fallbackDur = Math.max(1, Math.round(fallback.latencyMs / 1000));
          record.logs.push({
            role: 'assistant',
            kind: 'thought',
            durationSec: fallbackDur,
            content: `Thought for ${fallbackDur}s`,
            timestamp: new Date().toISOString(),
          });
          finalText = fallback.text;
          break;
        }
        throw new Error(`Anthropic HTTP ${resp.status}: ${errBody.slice(0, 300)}`);
      }
      const data = (await resp.json()) as {
        content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
      };
      const blocks = data.content || [];
      const toolUses = blocks.filter((b) => b.type === 'tool_use');
      const textParts = blocks
        .filter((b) => b.type === 'text' && b.text)
        .map((b) => b.text || '')
        .join('\n')
        .trim();
      const thoughtSec = Math.max(1, Math.round((Date.now() - t0) / 1000));
      if (toolUses.length === 0) {
        stepMilestone.toolStatus = 'ok';
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: thoughtSec,
          content: `Thought for ${thoughtSec}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = textParts;
        break;
      }
      const firstNames = toolUses.slice(0, 2).map((u) => u.name || 'tool').join(', ');
      stepMilestone.title = step === 0 ? `Fetch & inspect DOM (${firstNames})` : `Browser DOM action (${firstNames})`;
      stepMilestone.content = stepMilestone.title;
      messages.push({ role: 'assistant', content: blocks });
      const toolResults: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = [];
      for (const use of toolUses) {
        if (!(await waitWhilePaused(record))) return;
        const toolT0 = Date.now();
        const toolRes = await executeBrowserDomTool(use.name || '', use.input);
        const toolDur = Math.max(1, Math.round((Date.now() - toolT0) / 1000));
        appendToolResult(use.name || 'tool', toolRes, toolDur);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: String(use.id || ''),
          content: JSON.stringify(toolRes.modelResult),
        });
      }
      stepMilestone.toolStatus = 'ok';
      messages.push({ role: 'user', content: toolResults });
    }
    if (isTaskStopped(record)) return;
    record.finalResult = finalText || 'Completed live DOM inspection and reached the configured step limit.';
    record.status = 'completed';
    record.updatedAt = new Date().toISOString();
    record.logs.push({
      role: 'assistant',
      kind: 'message',
      content: record.finalResult,
      timestamp: new Date().toISOString(),
    });
    persistTasksNow();
    return;
  }

  const openAiTools = BROWSER_DOM_TOOL_SPECS.map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.jsonSchema,
    },
  }));
  const chatEndpoint = provider === 'ollama' ? `${baseUrl}/v1/chat/completions` : `${baseUrl}/chat/completions`;
  const authHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) authHeaders.Authorization = `Bearer ${apiKey}`;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: baseSystemPrompt },
    ...sanitizedHistory,
    { role: 'user', content: prompt },
  ];
  const omitBrowserOpenAiTemp = isReasoningModelWithoutTemp(provider, modelName);
  let finalText = '';
  for (let step = 0; step < maxSteps; step += 1) {
    if (!(await waitWhilePaused(record))) return;
    const stepMilestone = appendMilestone(
      step === 0 ? 'Plan DOM navigation & target page' : `Inspect page state (step ${step + 1})`
    );
    const t0 = Date.now();
    const resp = await fetchWithTimeout(
      chatEndpoint,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          model: modelName,
          messages,
          tools: openAiTools,
          ...(omitBrowserOpenAiTemp ? {} : { temperature }),
        }),
      },
      30000
    );
    if (!resp.ok) {
      const errBody = await resp.text();
      if (step === 0 && (resp.status === 400 || resp.status === 404 || resp.status === 422)) {
        stepMilestone.title = 'Summarize observed DOM state directly';
        stepMilestone.content = stepMilestone.title;
        const urlMatch = /https?:\/\/[^\s<>"')]+/i.exec(prompt);
        let directCtx = '';
        if (urlMatch) {
          const fetchRes = await executeBrowserDomTool('fetch_page', { url: urlMatch[0] });
          appendToolResult('fetch_page', fetchRes, 1);
          if (fetchRes.ok) directCtx = `\n\nObserved live DOM snapshot:\n${fetchRes.outputText}`;
        }
        const fallback = await runLlmRequest({
          provider,
          modelName,
          temperature,
          baseUrl: cfg.llm_base_url,
          apiKey: cfg.llm_api_key,
          systemPrompt: baseSystemPrompt,
          prompt: `${prompt}${directCtx}`,
          history: sanitizedHistory,
        });
        stepMilestone.toolStatus = 'ok';
        const fallbackDur = Math.max(1, Math.round(fallback.latencyMs / 1000));
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: fallbackDur,
          content: `Thought for ${fallbackDur}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = fallback.text;
        break;
      }
      throw new Error(`${meta.name} HTTP ${resp.status}: ${errBody.slice(0, 300)}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    const toolCalls = msg?.tool_calls || [];
    const thoughtSec = Math.max(1, Math.round((Date.now() - t0) / 1000));
    if (toolCalls.length === 0) {
      stepMilestone.toolStatus = 'ok';
      record.logs.push({
        role: 'assistant',
        kind: 'thought',
        durationSec: thoughtSec,
        content: `Thought for ${thoughtSec}s`,
        timestamp: new Date().toISOString(),
      });
      finalText = String(msg?.content || '').trim();
      break;
    }
    const firstNames = toolCalls.slice(0, 2).map((c) => c.function?.name || 'tool').join(', ');
    stepMilestone.title = step === 0 ? `Fetch & inspect DOM (${firstNames})` : `Browser DOM action (${firstNames})`;
    stepMilestone.content = stepMilestone.title;
    messages.push({ role: 'assistant', content: msg?.content || '', tool_calls: toolCalls });
    for (const call of toolCalls) {
      if (!(await waitWhilePaused(record))) return;
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      const toolT0 = Date.now();
      const toolRes = await executeBrowserDomTool(call.function?.name || '', parsedArgs);
      const toolDur = Math.max(1, Math.round((Date.now() - toolT0) / 1000));
      appendToolResult(call.function?.name || 'tool', toolRes, toolDur);
      messages.push({ role: 'tool', tool_call_id: call.id || '', content: JSON.stringify(toolRes.modelResult) });
    }
    stepMilestone.toolStatus = 'ok';
  }
  if (isTaskStopped(record)) return;
  record.finalResult = finalText || 'Completed live DOM inspection and reached the configured step limit.';
  record.status = 'completed';
  record.updatedAt = new Date().toISOString();
  record.logs.push({
    role: 'assistant',
    kind: 'message',
    content: record.finalResult,
    timestamp: new Date().toISOString(),
  });
  persistTasksNow();
}

async function runAiAgentLoop(params: {
  record: LocalAgentTask;
  prompt: string;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
  cfg: Partial<AgentSettings>;
}): Promise<void> {
  const { record, prompt, cfg } = params;
  const provider = String(cfg.llm_provider || 'google');
  const meta = PROVIDER_METADATA[provider];
  if (!meta) throw new Error(`Unsupported provider: ${provider}`);

  const modelName = String(cfg.llm_model_name || MODEL_NAMES[provider]?.[0] || '');
  const temperature = normalizeSamplingTemperature(cfg.llm_temperature, 0.4);
  const maxSteps = Math.max(1, Math.min(100, Number(cfg.max_steps) || 25));
  const effortPreset = resolveEffortTier(maxSteps, cfg.reasoning_effort || null);
  const toolMethod = String(cfg.tool_calling_method || 'auto');

  const apiKey = resolveApiKey(provider, cfg.llm_api_key);
  if (meta.requiresApiKey && !apiKey) {
    throw new Error(`Missing API key for ${meta.name}. Set ${meta.envVar} on the server.`);
  }

  const autoApplyPatches = cfg.auto_apply_patches !== false;
  const allowRunCommand = cfg.allow_run_command !== false;
  const composioToolkitsConnected: ComposioToolkitSlug[] = [];
  if (isComposioConfigured()) {
    try {
      const [ghAcc, cfAcc] = await Promise.all([
        getActiveConnectedAccount('github'),
        getActiveConnectedAccount('cloudflare'),
      ]);
      if (ghAcc) composioToolkitsConnected.push('github');
      if (cfAcc) composioToolkitsConnected.push('cloudflare');
    } catch {
      // Ignore transient Composio lookup errors
    }
  }
  const hasComposio = composioToolkitsConnected.length > 0;
  const activeToolSpecs = AI_AGENT_TOOL_SPECS.filter((s) => {
    if (s.name === 'apply_patch' && !autoApplyPatches) return false;
    if (s.name === 'run_command' && !allowRunCommand) return false;
    if ((s.name === 'composio_list_tools' || s.name === 'composio_execute_tool') && !hasComposio) return false;
    return true;
  });
  const availableToolNames = activeToolSpecs.map((s) => s.name).join(', ');
  const aiEffortGuidance =
    effortPreset.id === 'xhigh' || effortPreset.id === 'max'
      ? `Reasoning budget: ${effortPreset.label} (${maxSteps} max steps). Perform deep multi-step analysis, verify edge cases thoroughly across files and commands, and confirm every change before finishing.`
      : '';
  const composioGuidance = hasComposio
    ? `Connected Composio integrations: ${composioToolkitsConnected.join(', ')}. Use composio_list_tools and composio_execute_tool to interact with those accounts directly.`
    : '';

  const extendPrompt = cfg.extend_system_prompt?.trim() || '';
  const baseSystemPrompt =
    cfg.override_system_prompt?.trim() ||
    [
      'You are NOVA AI Agent operating inside the NOVA AI Browser workspace.',
      `You have ${autoApplyPatches ? 'autonomous' : 'inspection'} workspace tools (${availableToolNames}).`,
      'Verify facts directly with tools before claiming file contents, runtime state, or test/command results. Never fabricate outputs.',
      allowRunCommand
        ? 'When a user task requires executing scripts, builds, probes, git queries, or custom shell commands inside the workspace, call run_command directly (never start long-lived dev servers), inspect stdout/stderr and exit_code, and base your response strictly on the observed output.'
        : 'Use run_workspace_check for standard verification checks (unittest, py_compile, tsc).',
      autoApplyPatches
        ? 'When the user task requires modifying files, fixing bugs, or applying patches, ALWAYS call apply_patch directly — it automatically validates (path safety, SHA-256, hunk/git apply --check) and writes changes to disk without manual human intervention. Always verify changes afterwards with run_command or run_workspace_check; if verification fails, inspect the error and apply a corrective patch automatically. Only use stage_patch if the user explicitly asks to preview without writing.'
        : 'To propose code edits, use stage_patch so the owner can review and approve them in Apply Patches.',
      ...(composioGuidance ? [composioGuidance] : []),
      ...(aiEffortGuidance ? [aiEffortGuidance] : []),
      ...(extendPrompt ? [extendPrompt] : []),
      'Be concise, accurate, and reply in the same language as the user when possible.',
    ].join('\n');

  const sanitizedHistory = (params.history || [])
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-8)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 12000) }));

  const canUseTools =
    toolMethod !== 'None' &&
    meta.supportsToolCalling &&
    provider !== 'ibm' &&
    provider !== 'azure_openai';

  const appendMilestone = (title: string): AgentLogEntry => {
    const entry: AgentLogEntry = {
      role: 'assistant',
      kind: 'milestone',
      title,
      toolStatus: 'running',
      content: title,
      timestamp: new Date().toISOString(),
    };
    record.logs.push(entry);
    record.updatedAt = new Date().toISOString();
    schedulePersistTasks();
    return entry;
  };

  const appendToolResult = (name: string, res: ExecutedToolResult, durationSec: number) => {
    record.logs.push({
      role: 'assistant',
      kind: 'tool',
      toolName: name,
      title: res.title,
      toolTarget: res.target,
      toolStatus: res.ok ? 'ok' : 'error',
      toolOutput: res.outputText,
      durationSec,
      stagedPatch: res.stagedPatch,
      stagedShaMap: res.stagedShaMap,
      appliedPatch: res.appliedPatch,
      toolCommand: res.toolCommand,
      exitCode: res.exitCode,
      content: `${res.title}: ${res.target}`,
      timestamp: new Date().toISOString(),
    });
    record.updatedAt = new Date().toISOString();
    schedulePersistTasks();
  };

  if (!canUseTools) {
    const milestone = appendMilestone('Generate response directly');
    const started = Date.now();
    const resLlm = await runLlmRequest({
      provider,
      modelName,
      temperature,
      baseUrl: cfg.llm_base_url,
      apiKey: cfg.llm_api_key,
      systemPrompt: baseSystemPrompt,
      prompt,
      history: sanitizedHistory,
    });
    if (isTaskStopped(record)) return;
    milestone.toolStatus = 'ok';
    const durSec = Math.max(1, Math.round((Date.now() - started) / 1000));
    record.logs.push({
      role: 'assistant',
      kind: 'thought',
      durationSec: durSec,
      content: `Thought for ${durSec}s`,
      timestamp: new Date().toISOString(),
    });
    record.finalResult = resLlm.text;
    record.status = 'completed';
    record.updatedAt = new Date().toISOString();
    record.logs.push({
      role: 'assistant',
      kind: 'message',
      content: resLlm.text,
      timestamp: new Date().toISOString(),
    });
    persistTasksNow();
    return;
  }

  // --- Google Gemini Function Calling Loop ---
  if (provider === 'google') {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const functionDeclarations: FunctionDeclaration[] = activeToolSpecs.map((spec) => ({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
    }));
    const contents: Content[] = [
      ...sanitizedHistory.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: prompt }] },
    ];
    const omitTemp = isReasoningModelWithoutTemp(provider, modelName);

    let finalText = '';
    for (let step = 0; step < maxSteps; step += 1) {
      if (isTaskStopped(record)) return;
      const stepMilestone = appendMilestone(
        step === 0 ? 'Inspect workspace context & plan next step' : `Continue execution step ${step + 1}`
      );
      const t0 = Date.now();
      const response = await ai.models.generateContent({
        model: modelName || MODEL_NAMES.google[0],
        contents,
        config: {
          ...(omitTemp ? {} : { temperature }),
          systemInstruction: baseSystemPrompt,
          tools: [{ functionDeclarations }],
        },
      });
      if (isTaskStopped(record)) return;
      const thoughtSec = Math.max(1, Math.round((Date.now() - t0) / 1000));
      const calls = response.functionCalls;

      if (!calls || calls.length === 0) {
        stepMilestone.toolStatus = 'ok';
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: thoughtSec,
          content: `Thought for ${thoughtSec}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = (response.text || '').trim();
        break;
      }

      const firstNames = calls.slice(0, 2).map((c) => c.name).join(', ');
      stepMilestone.title =
        step === 0 ? `Inspect workspace (${firstNames})` : `Execute ${firstNames}`;
      stepMilestone.content = stepMilestone.title;

      const modelContent = response.candidates?.[0]?.content;
      if (modelContent?.parts?.length) {
        contents.push(modelContent);
      } else {
        contents.push({
          role: 'model',
          parts: calls.map((c) => ({
            functionCall: { id: c.id, name: c.name, args: (c.args as Record<string, unknown>) || {} },
          })),
        });
      }

      const responseParts: Part[] = [];
      for (const call of calls) {
        if (isTaskStopped(record)) return;
        const toolT0 = Date.now();
        const toolRes = await executeWorkspaceTool(
          call.name || '',
          (call.args as Record<string, unknown>) || {}
        );
        const toolDur = Math.max(1, Math.round((Date.now() - toolT0) / 1000));
        appendToolResult(call.name || 'tool', toolRes, toolDur);
        responseParts.push({
          functionResponse: {
            id: call.id,
            name: call.name,
            response: toolRes.modelResult,
          },
        });
      }
      stepMilestone.toolStatus = 'ok';
      contents.push({ role: 'user', parts: responseParts });
    }

    if (isTaskStopped(record)) return;
    if (!finalText) {
      try {
        const synthMilestone = appendMilestone('Synthesize verified findings');
        const synthT0 = Date.now();
        const synthResp = await ai.models.generateContent({
          model: modelName || MODEL_NAMES.google[0],
          contents: [
            ...contents,
            {
              role: 'user',
              parts: [
                {
                  text: 'Summarize your verified workspace findings and next steps concisely based on the tool results already collected.',
                },
              ],
            },
          ],
          config: {
            ...(omitTemp ? {} : { temperature }),
            systemInstruction: baseSystemPrompt,
          },
        });
        synthMilestone.toolStatus = 'ok';
        const synthSec = Math.max(1, Math.round((Date.now() - synthT0) / 1000));
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: synthSec,
          content: `Thought for ${synthSec}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = (synthResp.text || '').trim();
      } catch {
        // Fall through to fallback summary
      }
    }
    if (!finalText) {
      finalText = 'Completed workspace inspection and reached the configured step limit.';
    }
    record.finalResult = finalText;
    record.status = 'completed';
    record.updatedAt = new Date().toISOString();
    record.logs.push({
      role: 'assistant',
      kind: 'message',
      content: finalText,
      timestamp: new Date().toISOString(),
    });
    persistTasksNow();
    return;
  }

  // --- Anthropic Tool-Use Loop ---
  const rawBaseUrl = resolveBaseUrl(provider, cfg.llm_base_url);
  if (!rawBaseUrl) throw new Error(`Base URL is missing for ${meta.name}.`);
  const baseUrl = assertHttpUrl(rawBaseUrl, `${meta.name} base URL`, provider === 'ollama');

  if (provider === 'anthropic') {
    const toolsPayload = activeToolSpecs.map((spec) => ({
      name: spec.name,
      description: spec.description,
      input_schema: spec.jsonSchema,
    }));
    const messages: Array<{ role: 'user' | 'assistant'; content: unknown }> = [
      ...sanitizedHistory,
      { role: 'user', content: prompt },
    ];
    let finalText = '';

    for (let step = 0; step < maxSteps; step += 1) {
      if (isTaskStopped(record)) return;
      const stepMilestone = appendMilestone(
        step === 0 ? 'Inspect workspace context & plan next step' : `Continue execution step ${step + 1}`
      );
      const t0 = Date.now();
      const resp = await fetchWithTimeout(
        `${baseUrl}/v1/messages`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: modelName || MODEL_NAMES.anthropic[0],
            max_tokens: effortPreset.maxOutputTokens,
            temperature: clampAnthropicTemperature(temperature),
            system: baseSystemPrompt,
            tools: toolsPayload,
            messages,
          }),
        },
        30000
      );
      if (!resp.ok) {
        const errBody = await resp.text();
        if (step === 0 && (resp.status === 400 || resp.status === 422)) {
          stepMilestone.title = 'Generate response directly';
          stepMilestone.content = stepMilestone.title;
          const fallback = await runLlmRequest({
            provider,
            modelName,
            temperature,
            baseUrl: cfg.llm_base_url,
            apiKey: cfg.llm_api_key,
            systemPrompt: baseSystemPrompt,
            prompt,
            history: sanitizedHistory,
          });
          stepMilestone.toolStatus = 'ok';
          const fallbackDur = Math.max(1, Math.round(fallback.latencyMs / 1000));
          record.logs.push({
            role: 'assistant',
            kind: 'thought',
            durationSec: fallbackDur,
            content: `Thought for ${fallbackDur}s`,
            timestamp: new Date().toISOString(),
          });
          finalText = fallback.text;
          break;
        }
        throw new Error(`Anthropic HTTP ${resp.status}: ${errBody.slice(0, 300)}`);
      }
      const data = (await resp.json()) as {
        content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
      };
      const blocks = data.content || [];
      const toolUses = blocks.filter((b) => b.type === 'tool_use');
      const textParts = blocks
        .filter((b) => b.type === 'text' && b.text)
        .map((b) => b.text || '')
        .join('\n')
        .trim();
      const thoughtSec = Math.max(1, Math.round((Date.now() - t0) / 1000));

      if (toolUses.length === 0) {
        stepMilestone.toolStatus = 'ok';
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: thoughtSec,
          content: `Thought for ${thoughtSec}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = textParts;
        break;
      }

      const firstNames = toolUses.slice(0, 2).map((u) => u.name || 'tool').join(', ');
      stepMilestone.title = step === 0 ? `Inspect workspace (${firstNames})` : `Execute ${firstNames}`;
      stepMilestone.content = stepMilestone.title;
      messages.push({ role: 'assistant', content: blocks });
      const toolResults: Array<{ type: 'tool_result'; tool_use_id: string; content: string }> = [];
      for (const use of toolUses) {
        if (isTaskStopped(record)) return;
        const toolT0 = Date.now();
        const toolRes = await executeWorkspaceTool(use.name || '', use.input);
        const toolDur = Math.max(1, Math.round((Date.now() - toolT0) / 1000));
        appendToolResult(use.name || 'tool', toolRes, toolDur);
        toolResults.push({
          type: 'tool_result',
          tool_use_id: String(use.id || ''),
          content: JSON.stringify(toolRes.modelResult),
        });
      }
      stepMilestone.toolStatus = 'ok';
      messages.push({ role: 'user', content: toolResults });
    }

    if (isTaskStopped(record)) return;
    if (!finalText) {
      try {
        const synthMilestone = appendMilestone('Synthesize verified findings');
        const synthT0 = Date.now();
        const synthResp = await fetchWithTimeout(
          `${baseUrl}/v1/messages`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': apiKey,
              'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
              model: modelName || MODEL_NAMES.anthropic[0],
              max_tokens: effortPreset.maxOutputTokens,
              temperature: clampAnthropicTemperature(temperature),
              system: baseSystemPrompt,
              messages: [
                ...messages,
                {
                  role: 'user',
                  content:
                    'Summarize your verified workspace findings and next steps concisely based on the tool results already collected.',
                },
              ],
            }),
          },
          30000
        );
        if (synthResp.ok) {
          const synthData = (await synthResp.json()) as {
            content?: Array<{ type: string; text?: string }>;
          };
          finalText = (synthData.content || [])
            .filter((b) => b.type === 'text' && b.text)
            .map((b) => b.text || '')
            .join('\n')
            .trim();
        }
        synthMilestone.toolStatus = 'ok';
        const synthSec = Math.max(1, Math.round((Date.now() - synthT0) / 1000));
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: synthSec,
          content: `Thought for ${synthSec}s`,
          timestamp: new Date().toISOString(),
        });
      } catch {
        // Fall through to default summary
      }
    }
    record.finalResult = finalText || 'Completed workspace inspection and reached the configured step limit.';
    record.status = 'completed';
    record.updatedAt = new Date().toISOString();
    record.logs.push({
      role: 'assistant',
      kind: 'message',
      content: record.finalResult,
      timestamp: new Date().toISOString(),
    });
    persistTasksNow();
    return;
  }

  // --- OpenAI-Compatible & Ollama Tool-Calling Loop ---
  const openAiTools = activeToolSpecs.map((spec) => ({
    type: 'function',
    function: {
      name: spec.name,
      description: spec.description,
      parameters: spec.jsonSchema,
    },
  }));
  const chatEndpoint = provider === 'ollama' ? `${baseUrl}/v1/chat/completions` : `${baseUrl}/chat/completions`;
  const authHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) authHeaders.Authorization = `Bearer ${apiKey}`;

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: baseSystemPrompt },
    ...sanitizedHistory,
    { role: 'user', content: prompt },
  ];

  const omitAiOpenAiTemp = isReasoningModelWithoutTemp(provider, modelName);
  let finalText = '';
  for (let step = 0; step < maxSteps; step += 1) {
    if (isTaskStopped(record)) return;
    const stepMilestone = appendMilestone(
      step === 0 ? 'Inspect workspace context & plan next step' : `Continue execution step ${step + 1}`
    );
    const t0 = Date.now();
    const resp = await fetchWithTimeout(
      chatEndpoint,
      {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          model: modelName,
          messages,
          tools: openAiTools,
          ...(omitAiOpenAiTemp ? {} : { temperature }),
        }),
      },
      30000
    );
    if (!resp.ok) {
      const errBody = await resp.text();
      if (step === 0 && (resp.status === 400 || resp.status === 404 || resp.status === 422)) {
        stepMilestone.title = 'Generate response directly';
        stepMilestone.content = stepMilestone.title;
        const fallback = await runLlmRequest({
          provider,
          modelName,
          temperature,
          baseUrl: cfg.llm_base_url,
          apiKey: cfg.llm_api_key,
          systemPrompt: baseSystemPrompt,
          prompt,
          history: sanitizedHistory,
        });
        stepMilestone.toolStatus = 'ok';
        const fallbackDur = Math.max(1, Math.round(fallback.latencyMs / 1000));
        record.logs.push({
          role: 'assistant',
          kind: 'thought',
          durationSec: fallbackDur,
          content: `Thought for ${fallbackDur}s`,
          timestamp: new Date().toISOString(),
        });
        finalText = fallback.text;
        break;
      }
      throw new Error(`${meta.name} HTTP ${resp.status}: ${errBody.slice(0, 300)}`);
    }

    const data = (await resp.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    const msg = data.choices?.[0]?.message;
    const toolCalls = msg?.tool_calls || [];
    const thoughtSec = Math.max(1, Math.round((Date.now() - t0) / 1000));

    if (toolCalls.length === 0) {
      stepMilestone.toolStatus = 'ok';
      record.logs.push({
        role: 'assistant',
        kind: 'thought',
        durationSec: thoughtSec,
        content: `Thought for ${thoughtSec}s`,
        timestamp: new Date().toISOString(),
      });
      finalText = String(msg?.content || '').trim();
      break;
    }

    const firstNames = toolCalls.slice(0, 2).map((c) => c.function?.name || 'tool').join(', ');
    stepMilestone.title = step === 0 ? `Inspect workspace (${firstNames})` : `Execute ${firstNames}`;
    stepMilestone.content = stepMilestone.title;
    messages.push({
      role: 'assistant',
      content: msg?.content || '',
      tool_calls: toolCalls,
    });

    for (const call of toolCalls) {
      if (isTaskStopped(record)) return;
      let parsedArgs: Record<string, unknown> = {};
      try {
        parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
      } catch {
        parsedArgs = {};
      }
      const toolT0 = Date.now();
      const toolRes = await executeWorkspaceTool(call.function?.name || '', parsedArgs);
      const toolDur = Math.max(1, Math.round((Date.now() - toolT0) / 1000));
      appendToolResult(call.function?.name || 'tool', toolRes, toolDur);
      messages.push({
        role: 'tool',
        tool_call_id: call.id || '',
        content: JSON.stringify(toolRes.modelResult),
      });
    }
    stepMilestone.toolStatus = 'ok';
  }

  if (isTaskStopped(record)) return;
  if (!finalText) {
    try {
      const synthMilestone = appendMilestone('Synthesize verified findings');
      const synthT0 = Date.now();
      const synthResp = await fetchWithTimeout(
        chatEndpoint,
        {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            model: modelName,
            messages: [
              ...messages,
              {
                role: 'user',
                content:
                  'Summarize your verified workspace findings and next steps concisely based on the tool results already collected.',
              },
            ],
            ...(omitAiOpenAiTemp ? {} : { temperature }),
          }),
        },
        30000
      );
      if (synthResp.ok) {
        const synthData = (await synthResp.json()) as {
          choices?: Array<{ message?: { content?: string | null } }>;
        };
        finalText = String(synthData.choices?.[0]?.message?.content || '').trim();
      }
      synthMilestone.toolStatus = 'ok';
      const synthSec = Math.max(1, Math.round((Date.now() - synthT0) / 1000));
      record.logs.push({
        role: 'assistant',
        kind: 'thought',
        durationSec: synthSec,
        content: `Thought for ${synthSec}s`,
        timestamp: new Date().toISOString(),
      });
    } catch {
      // Fall through to default summary
    }
  }
  record.finalResult = finalText || 'Completed workspace inspection and reached the configured step limit.';
  record.status = 'completed';
  record.updatedAt = new Date().toISOString();
  record.logs.push({
    role: 'assistant',
    kind: 'message',
    content: record.finalResult,
    timestamp: new Date().toISOString(),
  });
  persistTasksNow();
}

// --- Python Helper Invocation for Local Patch Engine ---
async function execPythonBridge(action: string, payload: Record<string, unknown>): Promise<unknown> {
  const { spawn } = await import('node:child_process');
  const script = `
import json, sys
sys.path.insert(0, 'backend')
from src.patches import patch_manager
req = json.loads(sys.stdin.read())
act = req['action']
root = req['root']
if act == 'list':
    print(json.dumps({'files': patch_manager.list_workspace_files(root)}))
elif act == 'read':
    print(json.dumps(patch_manager.read_workspace_file(root, req['path'])))
elif act == 'diff':
    target = patch_manager.resolve_safe_path(root, req['path'])
    orig = target.read_text(encoding='utf-8', errors='replace') if target.is_file() else ''
    diff = patch_manager.generate_unified_diff(req['path'], orig, req['updated_content'])
    prev = patch_manager.preview_patch(root, diff) if diff.strip() else {'valid': True, 'validation_method': 'empty_diff', 'files': [], 'total_additions': 0, 'total_deletions': 0}
    print(json.dumps({'patch_text': diff, 'preview': prev}))
elif act == 'preview':
    print(json.dumps(patch_manager.preview_patch(root, req['patch_text'], expected_sha256=req.get('expected_sha256'))))
elif act == 'apply':
    res = patch_manager.apply_patch(root, req['patch_text'], approved=bool(req.get('approved')), expected_sha256=req.get('expected_sha256'))
    if req.get('run_check'):
        res['check_result'] = patch_manager.run_workspace_check(root, req['run_check'])
    print(json.dumps(res))
elif act == 'auto_apply':
    print(json.dumps(patch_manager.validate_and_apply_patch(
        root,
        path=req.get('path'),
        updated_content=req.get('updated_content'),
        patch_text=req.get('patch_text'),
        expected_sha256=req.get('expected_sha256'),
        run_check=req.get('run_check'),
    )))
elif act == 'check':
    print(json.dumps(patch_manager.run_workspace_check(root, req['check_name'])))
elif act == 'run_command':
    print(json.dumps(patch_manager.run_workspace_command(
        root,
        req['command'],
        cwd=req.get('cwd'),
        timeout_sec=int(req.get('timeout_sec') or 30),
    )))
`;
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', script], { cwd: WORKSPACE_ROOT });
    let out = '';
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGTERM');
      reject(new Error(`Python patch bridge timed out during '${action}'.`));
    }, 60000);

    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf-8');
    });
    child.on('error', (spawnErr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(spawnErr);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(err.trim() || `Python exited with code ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(out));
      } catch (parseErr) {
        reject(new Error(`Invalid JSON from patch engine: ${String(parseErr)}`));
      }
    });
    child.stdin.write(JSON.stringify({ action, root: WORKSPACE_ROOT, ...payload }));
    child.stdin.end();
  });
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '2mb' }));
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') ||
      (err instanceof SyntaxError && 'body' in err)
    ) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    next(err);
  });

  // --- Health & Gateway Status ---
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: 'nova-ai-browser',
      mode: isProd ? 'production' : 'development',
      uptimeSec: Math.floor(process.uptime()),
      remoteBackendConfigured: Boolean(getRemoteBackendUrl()),
      hasDistBuild: fs.existsSync(path.join(WORKSPACE_ROOT, 'dist', 'index.html')),
    });
  });

  app.get('/api/auth/status', (req: Request, res: Response) => {
    res.json({
      mode: getAuthMode(),
      authenticated: isRequestAuthenticated(req),
      remoteBackendConfigured: Boolean(getRemoteBackendUrl()),
    });
  });

  app.post('/api/auth/claim', (req: Request, res: Response) => {
    if (!isOriginAllowed(req)) {
      res.status(403).json({ error: 'Origin not allowed.' });
      return;
    }
    const clientIp = getClientIp(req);
    const rate = checkAuthRateLimit(clientIp);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec || 60));
      res.status(429).json({ error: 'Too many authentication attempts. Please wait before trying again.' });
      return;
    }
    if (getAuthMode() !== 'setup_required') {
      res.status(409).json({ error: 'Owner token is already configured or claimed.' });
      return;
    }
    const passphrase = String(safeObjectBody<{ token?: string }>(req).token || '').trim();
    if (passphrase.length < 8) {
      recordAuthFailure(clientIp);
      res.status(400).json({ error: 'Owner token must be at least 8 characters.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(passphrase, salt, 64).toString('hex');
    claimedOwnerHash = { salt, hashHex };
    saveRuntimeStateToDisk();
    clearAuthRateLimit(clientIp);
    res.json({ ok: true, sessionToken: signSessionToken('owner') });
  });

  app.post('/api/auth/verify', (req: Request, res: Response) => {
    if (!isOriginAllowed(req)) {
      res.status(403).json({ error: 'Origin not allowed.' });
      return;
    }
    const clientIp = getClientIp(req);
    const rate = checkAuthRateLimit(clientIp);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec || 60));
      res.status(429).json({ error: 'Too many authentication attempts. Please wait before trying again.' });
      return;
    }
    const submitted = String(safeObjectBody<{ token?: string }>(req).token || '').trim();
    const mode = getAuthMode();
    if (mode === 'setup_required') {
      res.status(400).json({ error: 'Owner access is not initialized yet.' });
      return;
    }
    if (mode === 'env_token') {
      const expected = (process.env.NOVA_OWNER_TOKEN || '').trim();
      if (!timingSafeMatch(submitted, expected)) {
        recordAuthFailure(clientIp);
        res.status(403).json({ error: 'Invalid owner token.' });
        return;
      }
      clearAuthRateLimit(clientIp);
      saveRuntimeStateToDisk();
      res.json({ ok: true, sessionToken: signSessionToken('owner') });
      return;
    }
    if (claimedOwnerHash) {
      const derived = crypto.scryptSync(submitted, claimedOwnerHash.salt, 64).toString('hex');
      if (!timingSafeMatch(derived, claimedOwnerHash.hashHex)) {
        recordAuthFailure(clientIp);
        res.status(403).json({ error: 'Invalid owner token.' });
        return;
      }
      clearAuthRateLimit(clientIp);
      res.json({ ok: true, sessionToken: signSessionToken('owner') });
      return;
    }
    res.status(403).json({ error: 'Invalid owner state.' });
  });

  // --- Persisted Non-Secret User Preferences ---
  app.get('/api/settings', requireOwner, (_req: Request, res: Response) => {
    res.json({
      agentSettings: persistedPreferences.agentSettings,
      browserSettings: persistedPreferences.browserSettings,
    });
  });

  app.put('/api/settings', requireOwner, (req: Request, res: Response) => {
    const body = safeObjectBody<Partial<PersistedPreferences>>(req);
    const nextPreferences = sanitizePersistedPreferences({
      agentSettings: {
        ...persistedPreferences.agentSettings,
        ...(body.agentSettings && typeof body.agentSettings === 'object' && !Array.isArray(body.agentSettings)
          ? body.agentSettings
          : {}),
      },
      browserSettings: {
        ...persistedPreferences.browserSettings,
        ...(body.browserSettings && typeof body.browserSettings === 'object' && !Array.isArray(body.browserSettings)
          ? body.browserSettings
          : {}),
      },
    });
    if (nextPreferences.agentSettings.llm_base_url) {
      try {
        nextPreferences.agentSettings.llm_base_url = assertHttpUrl(
          nextPreferences.agentSettings.llm_base_url,
          'API Endpoint Override',
          nextPreferences.agentSettings.llm_provider === 'ollama'
        );
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    persistedPreferences = nextPreferences;
    saveRuntimeStateToDisk();
    res.json({
      ok: true,
      agentSettings: persistedPreferences.agentSettings,
      browserSettings: persistedPreferences.browserSettings,
    });
  });

  // --- Protected Runtime & Diagnostics ---
  app.get('/api/diagnostics', requireOwner, async (_req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/diagnostics', 'GET');
        const ok = proxied.status < 400;
        const errDetail =
          !ok && proxied.data && typeof proxied.data === 'object'
            ? String(
                (proxied.data as { detail?: string; error?: string; raw?: string }).detail ||
                  (proxied.data as { error?: string }).error ||
                  (proxied.data as { raw?: string }).raw ||
                  `Remote runtime returned HTTP ${proxied.status}`
              )
            : undefined;
        res.status(proxied.status).json({
          backendMode: 'remote_android',
          backendOnline: ok,
          remoteBackendConfigured: true,
          error: errDetail,
          diagnostics: ok ? proxied.data : null,
        });
        return;
      } catch (err) {
        res.status(200).json({
          backendMode: 'remote_android',
          backendOnline: false,
          remoteBackendConfigured: true,
          error: `Remote Python runtime unreachable: ${err instanceof Error ? err.message : String(err)}`,
          diagnostics: null,
        });
        return;
      }
    }

    try {
      const { stdout } = await execFileAsync('python3', ['backend/nova_diag.py'], {
        cwd: WORKSPACE_ROOT,
        env: { ...process.env, PYTHONPATH: path.join(WORKSPACE_ROOT, 'backend') },
        timeout: 10000,
      });
      res.json({
        backendMode: 'local_container',
        backendOnline: false,
        remoteBackendConfigured: false,
        diagnostics: JSON.parse(stdout),
      });
    } catch (err) {
      res.status(500).json({
        backendMode: 'local_container',
        backendOnline: false,
        remoteBackendConfigured: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  function getRequestOrigin(req: Request): string | undefined {
    const rawOrigin = String(req.headers.origin || '').trim();
    if (rawOrigin) {
      try {
        const parsed = new URL(rawOrigin);
        if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && isOriginAllowed(req)) {
          return parsed.origin;
        }
      } catch {
        // Fall through to Host header derivation
      }
    }
    const rawHost = ((req.headers['x-forwarded-host'] as string) || req.headers.host || '').split(',')[0].trim();
    if (!rawHost) return undefined;
    const rawProto = ((req.headers['x-forwarded-proto'] as string) || req.protocol || 'http').split(',')[0].trim().toLowerCase();
    const proto = rawProto === 'https' ? 'https' : 'http';
    try {
      return new URL(`${proto}://${rawHost}`).origin;
    } catch {
      return undefined;
    }
  }

  function isHttpsRequest(req: Request): boolean {
    if (req.secure) return true;
    const fwdProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (fwdProto === 'https') return true;
    return /^https:/i.test(String(req.headers.origin || '').trim());
  }

  // --- Integrations, Composio OAuth & Providers Readiness ---
  app.get('/api/integrations/status', requireOwner, async (req: Request, res: Response) => {
    const hasDirectGh = Boolean(
      (process.env.GITHUB_TOKEN || process.env.GITHUB_PERSONAL_ACCESS_TOKEN || '').trim()
    );
    const hasDirectCf = Boolean((process.env.CLOUDFLARE_API_TOKEN || '').trim());
    const composio = await getComposioStatusSnapshot(getRequestOrigin(req));
    res.json({
      composioConfigured: composio.configured,
      githubConnected: composio.github.connected || hasDirectGh,
      githubVia: composio.github.connected ? 'composio' : hasDirectGh ? 'token' : 'none',
      githubAccountId: composio.github.accountId,
      cloudflareConnected: composio.cloudflare.connected || hasDirectCf,
      cloudflareVia: composio.cloudflare.connected ? 'composio' : hasDirectCf ? 'token' : 'none',
      cloudflareAccountId: composio.cloudflare.accountId,
      remoteBackendConfigured: Boolean(getRemoteBackendUrl()),
    });
  });

  app.get('/api/composio/status', requireOwner, async (req: Request, res: Response) => {
    res.json(await getComposioStatusSnapshot(getRequestOrigin(req)));
  });

  app.post('/api/composio/connect', requireOwner, async (req: Request, res: Response) => {
    if (!isComposioConfigured()) {
      res.status(400).json({
        error: 'COMPOSIO_API_KEY is not configured on the server. Add COMPOSIO_API_KEY in Settings > Secrets.',
      });
      return;
    }
    const toolkit = String(safeObjectBody<{ toolkit?: string }>(req).toolkit || '')
      .trim()
      .toLowerCase() as ComposioToolkitSlug;
    if (!ALLOWED_COMPOSIO_TOOLKITS.has(toolkit)) {
      res.status(400).json({ error: 'toolkit must be "github" or "cloudflare".' });
      return;
    }
    try {
      const { state, nonce } = createComposioOAuthState(toolkit);
      const isHttps = isHttpsRequest(req);
      res.cookie(COMPOSIO_STATE_COOKIE, nonce, {
        httpOnly: true,
        secure: isHttps,
        sameSite: isHttps ? 'none' : 'lax',
        path: '/auth/composio/callback',
        maxAge: 10 * 60 * 1000,
      });
      const callbackBase = getComposioCallbackUrl(getRequestOrigin(req));
      const callbackUrl = `${callbackBase}?state=${encodeURIComponent(state)}&toolkit=${encodeURIComponent(toolkit)}`;
      const linked = await createComposioConnectLink(toolkit, callbackUrl);
      res.json({
        ok: true,
        toolkit,
        redirectUrl: linked.redirectUrl,
        connectedAccountId: linked.connectedAccountId,
        callbackUrl,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  const handleComposioCallback = (req: Request, res: Response) => {
    const incomingState = typeof req.query.state === 'string' ? req.query.state : undefined;
    const cookies = parseCookies(req.headers.cookie);
    const cookieNonce = cookies[COMPOSIO_STATE_COOKIE];
    const isHttps = isHttpsRequest(req);

    res.clearCookie(COMPOSIO_STATE_COOKIE, {
      httpOnly: true,
      secure: isHttps,
      sameSite: isHttps ? 'none' : 'lax',
      path: '/auth/composio/callback',
    });

    const verified = consumeComposioOAuthState(incomingState, cookieNonce);
    if (!verified.ok) {
      res.status(400).send(
        renderComposioCallbackHtml({
          success: false,
          errorMessage: 'Invalid or expired authorization session. Please try connecting again.',
        })
      );
      return;
    }

    const upstreamErr =
      typeof req.query.error === 'string' && req.query.error.trim()
        ? req.query.error.trim()
        : typeof req.query.status === 'string' && req.query.status.toLowerCase() === 'failed'
        ? 'Authorization was declined or failed.'
        : '';

    if (upstreamErr) {
      res.status(400).send(
        renderComposioCallbackHtml({
          success: false,
          toolkit: verified.toolkit,
          errorMessage: upstreamErr,
        })
      );
      return;
    }

    res.status(200).send(
      renderComposioCallbackHtml({
        success: true,
        toolkit: verified.toolkit,
      })
    );
  };

  app.get('/auth/composio/callback', handleComposioCallback);
  app.get('/auth/composio/callback/', handleComposioCallback);

  app.post('/api/composio/disconnect', requireOwner, async (req: Request, res: Response) => {
    if (!isComposioConfigured()) {
      res.status(400).json({ error: 'COMPOSIO_API_KEY is not configured on the server.' });
      return;
    }
    const accountId = String(safeObjectBody<{ account_id?: string }>(req).account_id || '').trim();
    if (!accountId) {
      res.status(400).json({ error: 'account_id is required.' });
      return;
    }
    try {
      await disconnectComposioAccount(accountId);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/composio/tools', requireOwner, async (req: Request, res: Response) => {
    if (!isComposioConfigured()) {
      res.json({ ok: false, error: 'COMPOSIO_API_KEY is not configured on the server.', tools: [] });
      return;
    }
    const toolkit = String(req.query.toolkit || '').trim().toLowerCase() as ComposioToolkitSlug;
    if (!ALLOWED_COMPOSIO_TOOLKITS.has(toolkit)) {
      res.status(400).json({ error: 'toolkit query parameter must be "github" or "cloudflare".' });
      return;
    }
    const search = String(req.query.search || '').trim();
    try {
      const tools = await listComposioTools(toolkit, search, 50);
      res.json({ ok: true, toolkit, tools });
    } catch (err) {
      res.json({ ok: false, error: err instanceof Error ? err.message : String(err), tools: [] });
    }
  });

  app.post('/api/composio/execute', requireOwner, async (req: Request, res: Response) => {
    if (!isComposioConfigured()) {
      res.status(400).json({ ok: false, error: 'COMPOSIO_API_KEY is not configured on the server.' });
      return;
    }
    const { tool_slug, arguments: args = {}, connected_account_id } = safeObjectBody<{
      tool_slug?: string;
      arguments?: Record<string, unknown>;
      connected_account_id?: string;
    }>(req);
    const slug = String(tool_slug || '').trim().toUpperCase();
    const toolkit = inferToolkitFromToolSlug(slug);
    if (!toolkit) {
      res.status(400).json({ ok: false, error: 'Only GITHUB_* and CLOUDFLARE_* Composio tools are allowed.' });
      return;
    }
    try {
      let verifiedAccountId: string | undefined;
      if (typeof connected_account_id === 'string' && connected_account_id.trim()) {
        const candidateId = connected_account_id.trim();
        const ownedAccounts = await listConnectedAccounts(toolkit);
        if (!ownedAccounts.some((acc) => acc.id === candidateId)) {
          res.status(403).json({
            ok: false,
            error: `Connected account '${candidateId}' does not belong to the active ${toolkit} session.`,
          });
          return;
        }
        verifiedAccountId = candidateId;
      }
      const result = await executeComposioTool({
        toolSlug: slug,
        arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
        connectedAccountId: verifiedAccountId,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Providers ---
  app.get('/api/providers', requireOwner, (_req: Request, res: Response) => {
    const providers = Object.keys(PROVIDER_METADATA).map((id) => {
      const meta = PROVIDER_METADATA[id];
      const configured = meta.requiresApiKey ? Boolean(resolveApiKey(id)) : true;
      return {
        ...meta,
        models: MODEL_NAMES[id] || [],
        configured,
      };
    });
    res.json({ providers });
  });

  app.post('/api/providers/test', requireOwner, async (req: Request, res: Response) => {
    const body = safeObjectBody<{
      provider?: string;
      model_name?: string;
      base_url?: string;
      api_key?: string;
      temperature?: number;
    }>(req);
    const provider = String(body.provider || 'google');
    const meta = PROVIDER_METADATA[provider];
    if (!meta) {
      res.status(400).json({ ok: false, error: `Unsupported provider: ${provider}` });
      return;
    }
    const modelName = String(body.model_name || MODEL_NAMES[provider]?.[0] || '');
    if (body.base_url && body.base_url.trim()) {
      try {
        assertHttpUrl(body.base_url.trim(), `${meta.name} base URL`, provider === 'ollama');
      } catch (err) {
        res.json({
          ok: false,
          provider,
          model: modelName,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/providers/test', 'POST', body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch {
        // Fall through to gateway direct provider check
      }
    }

    try {
      const result = await runLlmRequest({
        provider,
        modelName,
        temperature: Number(body.temperature) || 0,
        baseUrl: body.base_url,
        apiKey: body.api_key,
        prompt: 'Reply with OK',
        maxTokens: 16,
      });
      res.json({
        ok: true,
        provider,
        model: modelName,
        latency_ms: result.latencyMs,
        reply_preview: result.text.trim().slice(0, 120),
        supports_tool_calling: Boolean(meta.supportsToolCalling),
      });
    } catch (err) {
      res.json({
        ok: false,
        provider,
        model: modelName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // --- AI & Browser Agents ---
  app.get('/api/agent/history', requireOwner, (req: Request, res: Response) => {
    const filterMode = String(req.query.mode || '').trim();
    const items = Array.from(localTasks.values())
      .filter((t) => !filterMode || t.mode === filterMode)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, 40)
      .map((t) => ({
        taskId: t.taskId,
        mode: t.mode,
        status: t.status,
        title: t.title,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        logs: t.logs,
        browserText: t.browserText ?? null,
        finalResult: t.finalResult,
        error: t.error,
      }));
    res.json({ tasks: items });
  });

  app.post('/api/agent/run', requireOwner, async (req: Request, res: Response) => {
    const body = safeObjectBody<{
      task?: string;
      mode?: 'ai' | 'browser';
      history?: Array<{ role: 'user' | 'assistant'; content: string }>;
      agent_settings?: Partial<AgentSettings>;
      browser_settings?: Record<string, unknown>;
    }>(req);
    const taskText = String(body.task || '').trim();
    const mode = body.mode === 'browser' ? 'browser' : 'ai';
    if (!taskText) {
      res.status(400).json({ error: 'Task prompt is required.' });
      return;
    }

    const agentCfgPayload = asPlainObject(body.agent_settings) as Partial<AgentSettings>;
    const browserCfgPayload = asPlainObject(body.browser_settings);

    const remoteUrl = getRemoteBackendUrl();
    if (mode === 'browser') {
      if (remoteUrl) {
        try {
          const proxied = await proxyToPythonBackend(remoteUrl, '/api/agent/run', 'POST', {
            task: taskText,
            mode: 'browser',
            history: Array.isArray(body.history) ? body.history : [],
            agent_settings: { ...agentCfgPayload, use_vision: false },
            browser_settings: { ...browserCfgPayload, headless: browserCfgPayload.headless ?? true },
          });
          res.status(proxied.status).json(proxied.data);
          return;
        } catch (err) {
          res.status(503).json({
            offline: true,
            error: `Browser runtime unreachable: ${err instanceof Error ? err.message : String(err)}`,
          });
          return;
        }
      }

      if (browserCfgPayload.engine === 'android_webview') {
        res.status(400).json({
          error:
            'Android WebView bridge requires a connected remote Android/Python backend (NOVA_BACKEND_URL). Switch engine to Auto or connect NOVA_BACKEND_URL.',
        });
        return;
      }

      pruneLocalTasks();
      const taskId = crypto.randomUUID();
      const nowIso = new Date().toISOString();
      const singleLine = taskText.replace(/\s+/g, ' ').trim();
      const record: LocalAgentTask = {
        taskId,
        mode: 'browser',
        status: 'running',
        paused: false,
        title: singleLine.length > 72 ? `${singleLine.slice(0, 72)}...` : singleLine,
        createdAt: nowIso,
        updatedAt: nowIso,
        logs: [{ role: 'user', kind: 'message', content: taskText, timestamp: nowIso }],
        browserText: null,
        finalResult: '',
      };
      localTasks.set(taskId, record);
      persistTasksNow();

      const cfg = agentCfgPayload;
      void (async () => {
        try {
          await runLiveBrowserDomAgentLoop({
            record,
            prompt: taskText,
            history: Array.isArray(body.history) ? body.history : undefined,
            cfg,
          });
        } catch (err) {
          if (record.status === 'stopped') return;
          for (const entry of record.logs) {
            if (entry.kind === 'milestone' && entry.toolStatus === 'running') {
              entry.toolStatus = 'error';
            }
          }
          record.status = 'error';
          record.error = err instanceof Error ? err.message : String(err);
          record.updatedAt = new Date().toISOString();
          record.logs.push({
            role: 'assistant',
            kind: 'message',
            content: `Error: ${record.error}`,
            timestamp: record.updatedAt,
          });
          persistTasksNow();
        }
      })();

      res.json({ taskId, status: record.status, engine: 'server_http_dom' });
      return;
    }

    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/agent/run', 'POST', {
          task: taskText,
          mode: 'ai',
          history: Array.isArray(body.history) ? body.history : [],
          agent_settings: { ...agentCfgPayload, use_vision: false },
        });
        res.status(proxied.status).json(proxied.data);
        return;
      } catch {
        // Fall through to gateway AI task execution
      }
    }

    pruneLocalTasks();
    const taskId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const singleLine = taskText.replace(/\s+/g, ' ').trim();
    const record: LocalAgentTask = {
      taskId,
      mode: 'ai',
      status: 'running',
      paused: false,
      title: singleLine.length > 72 ? `${singleLine.slice(0, 72)}...` : singleLine,
      createdAt: nowIso,
      updatedAt: nowIso,
      logs: [{ role: 'user', kind: 'message', content: taskText, timestamp: nowIso }],
      browserText: null,
      finalResult: '',
    };
    localTasks.set(taskId, record);
    persistTasksNow();

    const cfg = agentCfgPayload;
    void (async () => {
      try {
        await runAiAgentLoop({
          record,
          prompt: taskText,
          history: Array.isArray(body.history) ? body.history : undefined,
          cfg,
        });
      } catch (err) {
        if (record.status === 'stopped') return;
        for (const entry of record.logs) {
          if (entry.kind === 'milestone' && entry.toolStatus === 'running') {
            entry.toolStatus = 'error';
          }
        }
        record.status = 'error';
        record.error = err instanceof Error ? err.message : String(err);
        record.updatedAt = new Date().toISOString();
        record.logs.push({
          role: 'assistant',
          kind: 'message',
          content: `Error: ${record.error}`,
          timestamp: record.updatedAt,
        });
        persistTasksNow();
      }
    })();

    res.json({ taskId, status: record.status });
  });

  app.get('/api/agent/state/:taskId', requireOwner, async (req: Request, res: Response) => {
    const taskId = String(req.params.taskId);
    const local = localTasks.get(taskId);
    if (local) {
      res.json(local);
      return;
    }
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    try {
      const proxied = await proxyToPythonBackend(remoteUrl, `/api/agent/state/${encodeURIComponent(taskId)}`, 'GET');
      res.status(proxied.status).json(proxied.data);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/stop/:taskId', requireOwner, async (req: Request, res: Response) => {
    const taskId = String(req.params.taskId);
    const local = localTasks.get(taskId);
    if (local) {
      local.paused = false;
      local.status = 'stopped';
      local.updatedAt = new Date().toISOString();
      for (const entry of local.logs) {
        if (entry.kind === 'milestone' && entry.toolStatus === 'running') {
          entry.toolStatus = 'error';
        }
      }
      persistTasksNow();
      res.json({ status: 'stopped' });
      return;
    }
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    try {
      const proxied = await proxyToPythonBackend(remoteUrl, `/api/agent/stop/${encodeURIComponent(taskId)}`, 'POST', {});
      res.status(proxied.status).json(proxied.data);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/pause/:taskId', requireOwner, async (req: Request, res: Response) => {
    const taskId = String(req.params.taskId);
    const local = localTasks.get(taskId);
    if (local) {
      if (local.status === 'completed' || local.status === 'stopped' || local.status === 'error') {
        res.status(400).json({ error: `Cannot pause task in '${local.status}' state.` });
        return;
      }
      local.paused = !local.paused;
      local.status = local.paused ? 'paused' : 'running';
      local.updatedAt = new Date().toISOString();
      persistTasksNow();
      res.json({ paused: local.paused, status: local.status });
      return;
    }
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    try {
      const proxied = await proxyToPythonBackend(
        remoteUrl,
        `/api/agent/pause/${encodeURIComponent(taskId)}`,
        'POST',
        {}
      );
      res.status(proxied.status).json(proxied.data);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/respond/:taskId', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(400).json({ error: 'No active remote browser task.' });
      return;
    }
    const { response: replyText } = safeObjectBody<{ response?: string }>(req);
    const trimmedReply = typeof replyText === 'string' ? replyText.trim() : '';
    if (!trimmedReply) {
      res.status(400).json({ error: 'Response cannot be empty.' });
      return;
    }
    try {
      const proxied = await proxyToPythonBackend(
        remoteUrl,
        `/api/agent/respond/${encodeURIComponent(String(req.params.taskId))}`,
        'POST',
        { response: trimmedReply }
      );
      res.status(proxied.status).json(proxied.data);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/agent/cleanup', requireOwner, async (_req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      let stoppedCount = 0;
      for (const rec of localTasks.values()) {
        if (rec.mode === 'browser' && (rec.status === 'running' || rec.status === 'paused')) {
          rec.paused = false;
          rec.status = 'stopped';
          rec.updatedAt = new Date().toISOString();
          for (const entry of rec.logs) {
            if (entry.kind === 'milestone' && entry.toolStatus === 'running') {
              entry.toolStatus = 'error';
            }
          }
          stoppedCount += 1;
        }
      }
      if (stoppedCount > 0) persistTasksNow();
      res.json({
        closed_sessions: stoppedCount,
        note: stoppedCount > 0 ? `Stopped ${stoppedCount} active DOM session(s).` : 'No active browser DOM sessions running.',
      });
      return;
    }
    try {
      const proxied = await proxyToPythonBackend(remoteUrl, '/api/agent/cleanup', 'POST', {});
      res.status(proxied.status).json(proxied.data);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Official GitHub (Composio OAuth + REST Fallback) Routes ---
  function ghHeaders(req: Request): Record<string, string> {
    const override = String(req.headers['x-github-token'] || '').trim();
    const token = override || (process.env.GITHUB_TOKEN || process.env.GITHUB_PERSONAL_ACCESS_TOKEN || '').trim();
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'NOVA-AI-Browser/1.0',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    return headers;
  }

  function unwrapComposioPayload(payload: unknown): unknown {
    let cur = payload;
    for (let depth = 0; depth < 4; depth += 1) {
      if (!cur || typeof cur !== 'object' || Array.isArray(cur)) break;
      const obj = cur as Record<string, unknown>;
      if (obj.details !== undefined) {
        cur = obj.details;
        continue;
      }
      if (obj.response_data !== undefined) {
        cur = obj.response_data;
        continue;
      }
      if (obj.data !== undefined && (Object.keys(obj).length === 1 || 'successful' in obj || 'successfull' in obj)) {
        cur = obj.data;
        continue;
      }
      break;
    }
    return cur;
  }

  async function resolveComposioGitHub(req: Request) {
    if (String(req.headers['x-github-token'] || '').trim() || !isComposioConfigured()) return null;
    return getActiveConnectedAccount('github');
  }

  app.post('/api/github/test', requireOwner, async (req: Request, res: Response) => {
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_GET_THE_AUTHENTICATED_USER',
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.json({ ok: false, via: 'composio', error: execRes.error || 'Composio GitHub check failed.' });
          return;
        }
        const user = (unwrapComposioPayload(execRes.data) || {}) as { login?: string; name?: string };
        res.json({
          ok: true,
          via: 'composio',
          accountId: composioAcc.id,
          login: user.login || 'composio-github',
          name: user.name,
          scopes: ['composio-oauth'],
          mcp_server_url: 'https://backend.composio.dev/api/v3 (Composio GitHub)',
        });
        return;
      } catch (err) {
        res.json({ ok: false, via: 'composio', error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const headers = ghHeaders(req);
    if (!headers.Authorization) {
      res.json({
        ok: false,
        error: 'GitHub is not connected yet. Connect GitHub via Composio above (or set GITHUB_TOKEN).',
      });
      return;
    }
    try {
      const resp = await fetchWithTimeout(`${GITHUB_API_BASE}/user`, { headers });
      if (!resp.ok) {
        res.json({ ok: false, error: `GitHub API HTTP ${resp.status}: ${(await resp.text()).slice(0, 200)}` });
        return;
      }
      const data = (await resp.json()) as { login?: string; name?: string };
      const scopes = (resp.headers.get('x-oauth-scopes') || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      res.json({
        ok: true,
        via: 'token',
        login: data.login,
        name: data.name,
        scopes,
        mcp_server_url: 'https://api.githubcopilot.com/mcp/',
      });
    } catch (err) {
      res.json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/repos', requireOwner, async (req: Request, res: Response) => {
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_LIST_REPOSITORIES_FOR_THE_AUTHENTICATED_USER',
          arguments: { sort: 'updated', per_page: 30 },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to list GitHub repos via Composio.' });
          return;
        }
        const raw = unwrapComposioPayload(execRes.data);
        const list = Array.isArray(raw)
          ? raw
          : ((raw as { items?: unknown[]; repositories?: unknown[] })?.items ||
              (raw as { repositories?: unknown[] })?.repositories ||
              []) as Array<Record<string, unknown>>;
        res.json({
          via: 'composio',
          repos: list.map((r: Record<string, unknown>) => ({
            full_name: r.full_name,
            private: r.private,
            default_branch: r.default_branch,
            html_url: r.html_url,
            updated_at: r.updated_at,
          })),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const headers = ghHeaders(req);
    if (!headers.Authorization) {
      res.status(400).json({ error: 'Connect GitHub via Composio or configure GITHUB_TOKEN.' });
      return;
    }
    try {
      const resp = await fetchWithTimeout(`${GITHUB_API_BASE}/user/repos?sort=updated&per_page=30`, { headers });
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const data = (await resp.json()) as Array<Record<string, unknown>>;
      res.json({
        via: 'token',
        repos: data.map((r) => ({
          full_name: r.full_name,
          private: r.private,
          default_branch: r.default_branch,
          html_url: r.html_url,
          updated_at: r.updated_at,
        })),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/branches', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    if (!isSafeGitHubSlug(owner) || !isSafeGitHubSlug(repo)) {
      res.status(400).json({ error: 'Valid owner and repo are required.' });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_LIST_BRANCHES',
          arguments: { owner, repo, per_page: 50 },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to list branches via Composio.' });
          return;
        }
        const raw = unwrapComposioPayload(execRes.data);
        const list = (Array.isArray(raw) ? raw : []) as Array<{
          name: string;
          protected: boolean;
          commit?: { sha?: string };
        }>;
        res.json({
          via: 'composio',
          branches: list.map((b) => ({ name: b.name, protected: b.protected, sha: b.commit?.sha })),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`,
        { headers: ghHeaders(req) }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const data = (await resp.json()) as Array<{ name: string; protected: boolean; commit?: { sha?: string } }>;
      res.json({
        branches: data.map((b) => ({ name: b.name, protected: b.protected, sha: b.commit?.sha })),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/tree', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    const ref = String(req.query.ref || 'HEAD').trim();
    if (!isSafeGitHubSlug(owner) || !isSafeGitHubSlug(repo)) {
      res.status(400).json({ error: 'Valid owner and repo are required.' });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_GET_A_TREE',
          arguments: { owner, repo, tree_sha: ref, recursive: '1' },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to read repo tree via Composio.' });
          return;
        }
        const data = (unwrapComposioPayload(execRes.data) || {}) as {
          tree?: Array<{ path: string; type: string; size?: number }>;
        };
        res.json({
          via: 'composio',
          tree: (data.tree || []).filter((i) => i.type === 'blob').slice(0, 400),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
        { headers: ghHeaders(req) }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const data = (await resp.json()) as { tree?: Array<{ path: string; type: string; size?: number }> };
      res.json({
        tree: (data.tree || []).filter((i) => i.type === 'blob').slice(0, 400),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/file', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    const filePath = String(req.query.path || '').replace(/^\/+/, '').trim();
    const ref = String(req.query.ref || '').trim();
    const encodedPath = filePath
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    if (!isSafeGitHubSlug(owner) || !isSafeGitHubSlug(repo) || !encodedPath) {
      res.status(400).json({ error: 'Valid owner, repo, and path are required.' });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_GET_REPOSITORY_CONTENT',
          arguments: { owner, repo, path: filePath, ...(ref ? { ref } : {}) },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to read file via Composio.' });
          return;
        }
        const rawPayload = unwrapComposioPayload(execRes.data);
        if (Array.isArray(rawPayload)) {
          res.status(400).json({ error: `Path '${filePath}' is a directory, not a file.` });
          return;
        }
        const data = (rawPayload || {}) as {
          path?: string;
          sha?: string;
          size?: number;
          content?: string;
          encoding?: string;
          html_url?: string;
        };
        const decoded =
          data.content && data.encoding !== 'utf-8'
            ? Buffer.from(data.content, 'base64').toString('utf-8')
            : data.content || '';
        res.json({
          via: 'composio',
          path: data.path || filePath,
          sha: data.sha || '',
          size: data.size,
          content: decoded,
          html_url: data.html_url,
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const qs = ref ? `?ref=${encodeURIComponent(ref)}` : '';
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}${qs}`,
        { headers: ghHeaders(req) }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const rawData = (await resp.json()) as unknown;
      if (Array.isArray(rawData)) {
        res.status(400).json({ error: `Path '${filePath}' is a directory, not a file.` });
        return;
      }
      const data = rawData as { path?: string; sha?: string; size?: number; content?: string; html_url?: string };
      const decoded = data.content ? Buffer.from(data.content, 'base64').toString('utf-8') : '';
      res.json({ path: data.path, sha: data.sha, size: data.size, content: decoded, html_url: data.html_url });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/search', requireOwner, async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    if (!q) {
      res.status(400).json({ error: 'Query q is required.' });
      return;
    }
    if ((owner || repo) && (!isSafeGitHubSlug(owner) || !isSafeGitHubSlug(repo))) {
      res.status(400).json({ error: 'Valid owner and repo are required when filtering search.' });
      return;
    }
    const query = owner && repo ? `${q} repo:${owner}/${repo}` : q;
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_SEARCH_CODE',
          arguments: { q: query, per_page: 20 },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'GitHub code search via Composio failed.' });
          return;
        }
        const data = (unwrapComposioPayload(execRes.data) || {}) as { items?: Array<Record<string, unknown>> };
        res.json({
          via: 'composio',
          items: (data.items || []).map((item) => ({
            path: item.path,
            repository: (item.repository as { full_name?: string } | undefined)?.full_name,
            html_url: item.html_url,
            sha: item.sha,
          })),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/search/code?q=${encodeURIComponent(query)}&per_page=20`,
        { headers: ghHeaders(req) }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const data = (await resp.json()) as { items?: Array<Record<string, unknown>> };
      res.json({
        items: (data.items || []).map((item) => ({
          path: item.path,
          repository: (item.repository as { full_name?: string } | undefined)?.full_name,
          html_url: item.html_url,
          sha: item.sha,
        })),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/commits', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    const branch = String(req.query.branch || '').trim();
    if (!isSafeGitHubSlug(owner) || !isSafeGitHubSlug(repo)) {
      res.status(400).json({ error: 'Valid owner and repo are required.' });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_LIST_COMMITS',
          arguments: { owner, repo, ...(branch ? { sha: branch } : {}), per_page: 20 },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to list commits via Composio.' });
          return;
        }
        const raw = unwrapComposioPayload(execRes.data);
        const list = (Array.isArray(raw) ? raw : []) as Array<{
          sha?: string;
          commit?: { message?: string; author?: { name?: string; date?: string } };
        }>;
        res.json({
          via: 'composio',
          commits: list.map((c) => ({
            sha: (c.sha || '').slice(0, 10),
            message: (c.commit?.message || '').split('\n')[0],
            author: c.commit?.author?.name,
            date: c.commit?.author?.date,
          })),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const qs = branch ? `?sha=${encodeURIComponent(branch)}&per_page=20` : '?per_page=20';
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits${qs}`,
        { headers: ghHeaders(req) }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const data = (await resp.json()) as Array<{
        sha?: string;
        commit?: { message?: string; author?: { name?: string; date?: string } };
      }>;
      res.json({
        commits: data.map((c) => ({
          sha: (c.sha || '').slice(0, 10),
          message: (c.commit?.message || '').split('\n')[0],
          author: c.commit?.author?.name,
          date: c.commit?.author?.date,
        })),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/github/pulls', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    if (!isSafeGitHubSlug(owner) || !isSafeGitHubSlug(repo)) {
      res.status(400).json({ error: 'Valid owner and repo are required.' });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: 'GITHUB_LIST_PULL_REQUESTS',
          arguments: { owner, repo, state: 'open', per_page: 20 },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to list pull requests via Composio.' });
          return;
        }
        const raw = unwrapComposioPayload(execRes.data);
        const list = (Array.isArray(raw) ? raw : []) as Array<Record<string, unknown>>;
        res.json({
          via: 'composio',
          pulls: list.map((pr) => ({
            number: pr.number,
            title: pr.title,
            state: pr.state,
            head: (pr.head as { ref?: string } | undefined)?.ref,
            base: (pr.base as { ref?: string } | undefined)?.ref,
            user: (pr.user as { login?: string } | undefined)?.login,
            html_url: pr.html_url,
          })),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&per_page=20`,
        { headers: ghHeaders(req) }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const data = (await resp.json()) as Array<Record<string, unknown>>;
      res.json({
        pulls: data.map((pr) => ({
          number: pr.number,
          title: pr.title,
          state: pr.state,
          head: (pr.head as { ref?: string } | undefined)?.ref,
          base: (pr.base as { ref?: string } | undefined)?.ref,
          user: (pr.user as { login?: string } | undefined)?.login,
          html_url: pr.html_url,
        })),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/github/branch', requireOwner, async (req: Request, res: Response) => {
    const { owner, repo, new_branch, from_branch = 'main' } = safeObjectBody<{
      owner?: string;
      repo?: string;
      new_branch?: string;
      from_branch?: string;
    }>(req);
    const ownerSlug = String(owner || '').trim();
    const repoSlug = String(repo || '').trim();
    const branch = String(new_branch || '').trim();
    const baseRef = String(from_branch || 'main').trim() || 'main';
    if (!isSafeGitHubSlug(ownerSlug) || !isSafeGitHubSlug(repoSlug) || !branch) {
      res.status(400).json({ error: 'Valid owner, repo, and new_branch are required.' });
      return;
    }
    const canonicalBranch = branch.toLowerCase().replace(/^refs\/heads\//, '');
    if (PROTECTED_BRANCHES.has(canonicalBranch)) {
      res.status(403).json({ error: `Cannot target protected branch '${branch}'.` });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const refRes = await executeComposioTool({
          toolSlug: 'GITHUB_GET_A_REFERENCE',
          arguments: { owner: ownerSlug, repo: repoSlug, ref: `heads/${baseRef}` },
          connectedAccountId: composioAcc.id,
        });
        if (!refRes.ok) {
          res.status(502).json({ error: refRes.error || 'Failed to read base branch ref via Composio.' });
          return;
        }
        const refData = (unwrapComposioPayload(refRes.data) || {}) as { object?: { sha?: string } };
        const sha = refData.object?.sha;
        if (!sha) {
          res.status(404).json({ error: `Could not resolve SHA for base branch '${baseRef}'.` });
          return;
        }
        const createRes = await executeComposioTool({
          toolSlug: 'GITHUB_CREATE_A_REFERENCE',
          arguments: { owner: ownerSlug, repo: repoSlug, ref: `refs/heads/${branch}`, sha },
          connectedAccountId: composioAcc.id,
        });
        if (!createRes.ok) {
          res.status(502).json({ error: createRes.error || 'Failed to create branch via Composio.' });
          return;
        }
        res.json({ via: 'composio', branch, base_branch: baseRef, sha });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const headers = { ...ghHeaders(req), 'Content-Type': 'application/json' };
      const refResp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(repoSlug)}/git/ref/heads/${encodeURIComponent(baseRef)}`,
        { headers }
      );
      if (!refResp.ok) {
        res.status(refResp.status).json({ error: (await refResp.text()).slice(0, 400) });
        return;
      }
      const refData = (await refResp.json()) as { object?: { sha?: string } };
      const sha = refData.object?.sha;
      if (!sha) {
        res.status(404).json({ error: `Could not resolve SHA for base branch '${baseRef}'.` });
        return;
      }
      const createResp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(repoSlug)}/git/refs`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
        }
      );
      if (!createResp.ok) {
        res.status(createResp.status).json({ error: (await createResp.text()).slice(0, 400) });
        return;
      }
      res.json({ branch, base_branch: baseRef, sha });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/github/pull', requireOwner, async (req: Request, res: Response) => {
    const { owner, repo, title, head, base = 'main', body = '', approved } = safeObjectBody<{
      owner?: string;
      repo?: string;
      title?: string;
      head?: string;
      base?: string;
      body?: string;
      approved?: boolean;
    }>(req);
    if (!approved) {
      res.status(400).json({ error: 'Explicit approval is required before creating a Pull Request.' });
      return;
    }
    const ownerSlug = String(owner || '').trim();
    const repoSlug = String(repo || '').trim();
    const prTitle = String(title || '').trim();
    const headRef = String(head || '').trim();
    if (!isSafeGitHubSlug(ownerSlug) || !isSafeGitHubSlug(repoSlug) || !prTitle || !headRef) {
      res.status(400).json({ error: 'Valid owner, repo, title, and head are required.' });
      return;
    }
    const canonicalHead = headRef.toLowerCase().replace(/^refs\/heads\//, '');
    if (PROTECTED_BRANCHES.has(canonicalHead)) {
      res.status(403).json({ error: 'Head branch cannot be main/master.' });
      return;
    }
    const composioAcc = await resolveComposioGitHub(req);
    if (composioAcc) {
      try {
        const prRes = await executeComposioTool({
          toolSlug: 'GITHUB_CREATE_A_PULL_REQUEST',
          arguments: { owner: ownerSlug, repo: repoSlug, title: prTitle, head: headRef, base, body },
          connectedAccountId: composioAcc.id,
        });
        if (!prRes.ok) {
          res.status(502).json({ error: prRes.error || 'Failed to create Pull Request via Composio.' });
          return;
        }
        const pr = (unwrapComposioPayload(prRes.data) || {}) as {
          number?: number;
          title?: string;
          html_url?: string;
          state?: string;
        };
        res.json({ ...pr, via: 'composio' });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }
    try {
      const resp = await fetchWithTimeout(
        `${GITHUB_API_BASE}/repos/${encodeURIComponent(ownerSlug)}/${encodeURIComponent(repoSlug)}/pulls`,
        {
          method: 'POST',
          headers: { ...ghHeaders(req), 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: prTitle, head: headRef, base, body }),
        }
      );
      if (!resp.ok) {
        res.status(resp.status).json({ error: (await resp.text()).slice(0, 400) });
        return;
      }
      const pr = (await resp.json()) as { number?: number; title?: string; html_url?: string; state?: string };
      res.json(pr);
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Official Cloudflare (Composio + MCP / API v4 Fallback) Routes ---
  function getCfToken(req: Request): string {
    return String(req.headers['x-cloudflare-token'] || '').trim() || (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  }

  async function resolveComposioCloudflare(req: Request) {
    if (String(req.headers['x-cloudflare-token'] || '').trim() || !isComposioConfigured()) return null;
    return getActiveConnectedAccount('cloudflare');
  }

  app.post('/api/cloudflare/test', requireOwner, async (req: Request, res: Response) => {
    const composioAcc = await resolveComposioCloudflare(req);
    if (composioAcc) {
      try {
        const cfTools = await listComposioTools('cloudflare', '', 25);
        res.json({
          ok: true,
          via: 'composio',
          accountId: composioAcc.id,
          toolCount: cfTools.length,
          mcp_endpoint: 'https://backend.composio.dev/api/v3 (Composio Cloudflare)',
        });
        return;
      } catch (err) {
        res.json({ ok: false, via: 'composio', error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const token = getCfToken(req);
    if (!token) {
      res.json({
        ok: false,
        error: 'Cloudflare is not connected yet. Connect Cloudflare via Composio above (or set CLOUDFLARE_API_TOKEN).',
      });
      return;
    }
    try {
      const resp = await fetchWithTimeout(`${CLOUDFLARE_API_BASE}/user/tokens/verify`, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      const data = await safeReadJsonResponse<{ success?: boolean; result?: unknown; errors?: unknown }>(
        resp,
        'Cloudflare verify API'
      );
      if (!resp.ok || !data.success) {
        res.json({ ok: false, error: `Cloudflare verify failed (${resp.status}): ${JSON.stringify(data.errors || data)}` });
        return;
      }
      res.json({ ok: true, via: 'token', result: data.result, mcp_endpoint: CLOUDFLARE_MCP_URL });
    } catch (err) {
      res.json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/cloudflare/tools', requireOwner, async (req: Request, res: Response) => {
    const composioAcc = await resolveComposioCloudflare(req);
    if (composioAcc) {
      try {
        const cfTools = await listComposioTools('cloudflare', '', 60);
        res.json({
          ok: true,
          via: 'composio',
          mcp_endpoint: 'Composio Cloudflare Toolkit',
          tools: cfTools.map((t) => ({ name: t.slug, description: t.description || t.name })),
        });
        return;
      } catch (err) {
        res.json({
          ok: false,
          via: 'composio',
          mcp_endpoint: 'Composio Cloudflare Toolkit',
          error: err instanceof Error ? err.message : String(err),
          tools: [],
        });
        return;
      }
    }

    const token = getCfToken(req);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const resp = await fetchWithTimeout(CLOUDFLARE_MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
      });
      if (!resp.ok) {
        res.json({ ok: false, mcp_endpoint: CLOUDFLARE_MCP_URL, error: `HTTP ${resp.status}: ${(await resp.text()).slice(0, 250)}`, tools: [] });
        return;
      }
      const raw = (await resp.text()).trim();
      let parsed: { result?: { tools?: unknown[] }; error?: unknown } = {};
      if (raw.includes('data:')) {
        const dataLines = raw
          .split('\n')
          .map((l) => l.trim())
          .filter((l) => l.startsWith('data:') && !l.includes('[DONE]'));
        for (let i = dataLines.length - 1; i >= 0; i -= 1) {
          try {
            parsed = JSON.parse(dataLines[i].slice(5).trim());
            break;
          } catch {
            // Try earlier SSE event chunk
          }
        }
      } else {
        try {
          parsed = JSON.parse(raw);
        } catch {
          res.json({
            ok: false,
            mcp_endpoint: CLOUDFLARE_MCP_URL,
            error: `Cloudflare MCP returned invalid JSON: ${raw.slice(0, 220)}`,
            tools: [],
          });
          return;
        }
      }
      if (parsed.error) {
        res.json({ ok: false, mcp_endpoint: CLOUDFLARE_MCP_URL, error: JSON.stringify(parsed.error), tools: [] });
        return;
      }
      res.json({ ok: true, via: 'mcp', mcp_endpoint: CLOUDFLARE_MCP_URL, tools: parsed.result?.tools || [] });
    } catch (err) {
      res.json({
        ok: false,
        mcp_endpoint: CLOUDFLARE_MCP_URL,
        error: err instanceof Error ? err.message : String(err),
        tools: [],
      });
    }
  });

  app.post('/api/cloudflare/call', requireOwner, async (req: Request, res: Response) => {
    const body = safeObjectBody<{ tool_name?: string; arguments?: Record<string, unknown> }>(req);
    const tool_name = typeof body.tool_name === 'string' ? body.tool_name.trim() : '';
    const args = body.arguments === undefined ? {} : body.arguments;
    if (!tool_name) {
      res.status(400).json({ error: 'tool_name is required.' });
      return;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      res.status(400).json({ error: 'arguments must be a JSON object.' });
      return;
    }

    const composioAcc = await resolveComposioCloudflare(req);
    if (composioAcc && tool_name.trim().toUpperCase().startsWith('CLOUDFLARE_')) {
      try {
        const execRes = await executeComposioTool({
          toolSlug: tool_name,
          arguments: args,
          connectedAccountId: composioAcc.id,
        });
        res.json({ ok: execRes.ok, via: 'composio', error: execRes.error, raw: execRes.raw });
        return;
      } catch (err) {
        res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const token = getCfToken(req);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const resp = await fetchWithTimeout(CLOUDFLARE_MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool_name, arguments: args } }),
      });
      const raw = await resp.text();
      res.status(resp.status).json({
        ok: resp.ok,
        error: resp.ok ? undefined : raw.slice(0, 400) || `HTTP ${resp.status}`,
        raw,
      });
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/cloudflare/zones', requireOwner, async (req: Request, res: Response) => {
    const composioAcc = await resolveComposioCloudflare(req);
    if (composioAcc) {
      try {
        const zoneTools = await listComposioTools('cloudflare', 'zones', 25);
        const preferredSlugs = [
          'CLOUDFLARE_LIST_ZONES',
          'CLOUDFLARE_ZONES_GET',
          'CLOUDFLARE_GET_ZONES',
          'CLOUDFLARE_ZONE_LIST_ZONES',
        ];
        const chosen =
          zoneTools.find((t) => preferredSlugs.includes(t.slug.toUpperCase())) ||
          zoneTools.find((t) => /LIST.*ZONE|GET.*ZONES/i.test(t.slug)) ||
          zoneTools[0];
        if (!chosen) {
          res.status(404).json({ error: 'No Cloudflare zone listing tool found in Composio toolkit.' });
          return;
        }
        const execRes = await executeComposioTool({
          toolSlug: chosen.slug,
          arguments: { per_page: 25 },
          connectedAccountId: composioAcc.id,
        });
        if (!execRes.ok) {
          res.status(502).json({ error: execRes.error || 'Failed to fetch Cloudflare zones via Composio.' });
          return;
        }
        const raw = unwrapComposioPayload(execRes.data);
        const list = Array.isArray(raw)
          ? raw
          : ((raw as { result?: unknown[]; zones?: unknown[] })?.result ||
              (raw as { zones?: unknown[] })?.zones ||
              []) as Array<{ id: string; name: string; status: string }>;
        res.json({
          via: 'composio',
          zones: list.map((z) => ({ id: z.id, name: z.name, status: z.status })),
        });
        return;
      } catch (err) {
        res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    const token = getCfToken(req);
    if (!token) {
      res.status(400).json({ error: 'Connect Cloudflare via Composio or configure CLOUDFLARE_API_TOKEN.' });
      return;
    }
    try {
      const resp = await fetchWithTimeout(`${CLOUDFLARE_API_BASE}/zones?per_page=25`, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      const data = await safeReadJsonResponse<{
        success?: boolean;
        result?: Array<{ id: string; name: string; status: string }>;
        errors?: unknown;
      }>(resp, 'Cloudflare zones API');
      if (!resp.ok || !data.success) {
        res.status(resp.status).json({ error: JSON.stringify(data.errors || data) });
        return;
      }
      res.json({ via: 'token', zones: (data.result || []).map((z) => ({ id: z.id, name: z.name, status: z.status })) });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Code Workspace & Apply Patches ---
  app.get('/api/workspace/files', requireOwner, async (_req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/workspace/files', 'GET');
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      res.json(await execPythonBridge('list', {}));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/workspace/file', requireOwner, async (req: Request, res: Response) => {
    const filePath = String(req.query.path || '');
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(
          remoteUrl,
          `/api/workspace/file?path=${encodeURIComponent(filePath)}`,
          'GET'
        );
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      res.json(await execPythonBridge('read', { path: filePath }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/patches/diff', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/patches/diff', 'POST', req.body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      const { path: filePath, updated_content } = safeObjectBody<{ path?: string; updated_content?: string }>(req);
      res.json(await execPythonBridge('diff', { path: String(filePath || ''), updated_content: String(updated_content ?? '') }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/patches/preview', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/patches/preview', 'POST', req.body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      const { patch_text, expected_sha256 } = safeObjectBody<{ patch_text?: string; expected_sha256?: Record<string, string> }>(req);
      res.json(await execPythonBridge('preview', { patch_text: String(patch_text || ''), expected_sha256 }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/patches/apply', requireOwner, async (req: Request, res: Response) => {
    const { patch_text, path: filePath, updated_content, approved, auto_apply, expected_sha256, run_check } = safeObjectBody<{
      patch_text?: string;
      path?: string;
      updated_content?: string;
      approved?: boolean;
      auto_apply?: boolean;
      expected_sha256?: Record<string, string>;
      run_check?: string;
    }>(req);
    if (!approved && !auto_apply) {
      res.status(400).json({ error: 'Explicit approval or auto_apply validation flag is required before applying patches.' });
      return;
    }
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/patches/apply', 'POST', req.body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      res.json(
        await execPythonBridge('auto_apply', {
          patch_text: patch_text ? String(patch_text) : undefined,
          path: filePath ? String(filePath) : undefined,
          updated_content: updated_content !== undefined ? String(updated_content) : undefined,
          expected_sha256,
          run_check,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/workspace/check', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/workspace/check', 'POST', req.body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      const checkName = String(safeObjectBody<{ check_name?: string }>(req).check_name || 'unittest');
      res.json(await execPythonBridge('check', { check_name: checkName }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/workspace/command', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/workspace/command', 'POST', req.body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch (err) {
        res.status(503).json({ error: `Remote Android runtime unreachable: ${err instanceof Error ? err.message : String(err)}` });
        return;
      }
    }
    try {
      const body = safeObjectBody<{ command?: string; cwd?: string; timeout_sec?: number }>(req);
      const command = String(body.command || '').trim();
      if (!command) {
        res.status(400).json({ error: 'Command cannot be empty.' });
        return;
      }
      res.json(
        await execPythonBridge('run_command', {
          command,
          cwd: body.cwd ? String(body.cwd) : undefined,
          timeout_sec: body.timeout_sec ? Number(body.timeout_sec) : 30,
        })
      );
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- JSON 404 for Unknown API Endpoints ---
  app.use('/api/{*path}', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // --- Vite Middleware or Production Static Output ---
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(WORKSPACE_ROOT, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        immutable: true,
        maxAge: '1y',
      })
    );
    app.use(
      express.static(distDir, {
        maxAge: '1h',
      })
    );
    app.get('/{*path}', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.setHeader('Cache-Control', 'no-cache');
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`NOVA AI Browser gateway (${isProd ? 'production' : 'development'}) listening on http://${HOST}:${PORT}`);
  });

  const gracefulShutdown = (signal: string) => {
    console.log(`Received ${signal}, flushing state and shutting down...`);
    if (taskPersistTimer) {
      clearTimeout(taskPersistTimer);
      taskPersistTimer = null;
    }
    persistTasksNow();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT', () => gracefulShutdown('SIGINT'));
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
