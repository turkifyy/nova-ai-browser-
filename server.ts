import 'dotenv/config';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import {
  MODEL_NAMES,
  PROVIDER_DISPLAY_NAMES,
  PROVIDER_METADATA,
} from './shared/config.ts';
import type { AgentLogEntry, AgentSettings } from './shared/config.ts';

const execFileAsync = promisify(execFile);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const isProd = process.env.NODE_ENV === 'production';
const WORKSPACE_ROOT = path.resolve(process.cwd());
const GITHUB_API_BASE = 'https://api.github.com';
const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4';
const CLOUDFLARE_MCP_URL = process.env.CLOUDFLARE_MCP_URL || 'https://mcp.cloudflare.com/mcp';
const PROTECTED_BRANCHES = new Set(['main', 'master']);

// In-memory session signing secret (never persisted to disk)
const SESSION_SIGNING_KEY = process.env.NOVA_SESSION_SECRET || crypto.randomBytes(32).toString('hex');

// First-run in-memory owner passphrase hash if NOVA_OWNER_TOKEN env var is not configured yet
let claimedOwnerHash: { salt: string; hashHex: string } | null = null;

interface LocalAiTask {
  taskId: string;
  mode: 'ai';
  status: 'running' | 'completed' | 'stopped' | 'error';
  logs: AgentLogEntry[];
  finalResult: string;
  error?: string;
}

const localAiTasks = new Map<string, LocalAiTask>();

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
    const forwardedHost = (req.headers['x-forwarded-host'] as string) || req.headers.host || '';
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

async function runLlmRequest(params: {
  provider: string;
  modelName: string;
  temperature: number;
  baseUrl?: string;
  apiKey?: string;
  systemPrompt?: string;
  prompt: string;
  maxTokens?: number;
}): Promise<{ text: string; latencyMs: number }> {
  const { provider, modelName, temperature, prompt, systemPrompt } = params;
  const meta = PROVIDER_METADATA[provider];
  if (!meta) throw new Error(`Unsupported provider: ${provider}`);

  const apiKey = resolveApiKey(provider, params.apiKey);
  if (meta.requiresApiKey && !apiKey) {
    throw new Error(`Missing API key for ${meta.name}. Set ${meta.envVar} on the server or provide one for this test.`);
  }

  const started = Date.now();
  if (provider === 'google') {
    const ai = new GoogleGenAI({ apiKey });
    const response = await ai.models.generateContent({
      model: modelName || MODEL_NAMES.google[0],
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        temperature,
        maxOutputTokens: params.maxTokens,
        systemInstruction: systemPrompt || undefined,
      },
    });
    return { text: response.text || '', latencyMs: Date.now() - started };
  }

  const baseUrl = resolveBaseUrl(provider, params.baseUrl);
  if (provider === 'anthropic') {
    const resp = await fetch(`${baseUrl}/v1/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: modelName || MODEL_NAMES.anthropic[0],
        max_tokens: params.maxTokens || 2048,
        temperature,
        system: systemPrompt || undefined,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!resp.ok) throw new Error(`Anthropic HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { content?: Array<{ text?: string }> };
    return {
      text: data.content?.map((c) => c.text || '').join('') || '',
      latencyMs: Date.now() - started,
    };
  }

  if (provider === 'ollama') {
    const resp = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelName || MODEL_NAMES.ollama[0],
        messages: [
          ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
          { role: 'user', content: prompt },
        ],
        stream: false,
        options: { temperature },
      }),
    });
    if (!resp.ok) throw new Error(`Ollama HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { message?: { content?: string } };
    return { text: data.message?.content || '', latencyMs: Date.now() - started };
  }

  if (provider === 'azure_openai') {
    if (!baseUrl) throw new Error('Azure OpenAI endpoint is required.');
    const apiVersion = process.env.AZURE_OPENAI_API_VERSION || '2025-01-01-preview';
    const resp = await fetch(
      `${baseUrl}/openai/deployments/${encodeURIComponent(modelName || 'gpt-4o')}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'api-key': apiKey },
        body: JSON.stringify({
          messages: [
            ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
            { role: 'user', content: prompt },
          ],
          temperature,
          max_tokens: params.maxTokens,
        }),
      }
    );
    if (!resp.ok) throw new Error(`Azure OpenAI HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return { text: data.choices?.[0]?.message?.content || '', latencyMs: Date.now() - started };
  }

  if (!baseUrl) throw new Error(`Base URL is missing for ${meta.name}.`);
  const resp = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelName,
      messages: [
        ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
        { role: 'user', content: prompt },
      ],
      temperature,
      max_tokens: params.maxTokens,
    }),
  });
  if (!resp.ok) throw new Error(`${meta.name} HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return { text: data.choices?.[0]?.message?.content || '', latencyMs: Date.now() - started };
}

// --- Python Helper Invocation for Local Diagnostics & Patch Engine ---
async function runPythonPatchAction(action: string, payload: Record<string, unknown>): Promise<unknown> {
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
elif act == 'check':
    print(json.dumps(patch_manager.run_workspace_check(root, req['check_name'])))
`;
  const { stdout } = await execFileAsync('python3', ['-c', script], {
    cwd: WORKSPACE_ROOT,
    timeout: 60000,
    maxBuffer: 4 * 1024 * 1024,
  });
  void payload;
  return JSON.parse(stdout);
}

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
elif act == 'check':
    print(json.dumps(patch_manager.run_workspace_check(root, req['check_name'])))
`;
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-c', script], { cwd: WORKSPACE_ROOT });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf-8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf-8');
    });
    child.on('close', (code) => {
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
void runPythonPatchAction;

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '2mb' }));

  // --- Auth & Gateway Status ---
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
    if (getAuthMode() !== 'setup_required') {
      res.status(409).json({ error: 'Owner token is already configured or claimed.' });
      return;
    }
    const passphrase = String((req.body as { token?: string })?.token || '').trim();
    if (passphrase.length < 8) {
      res.status(400).json({ error: 'Owner token must be at least 8 characters.' });
      return;
    }
    const salt = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.scryptSync(passphrase, salt, 64).toString('hex');
    claimedOwnerHash = { salt, hashHex };
    res.json({ ok: true, sessionToken: signSessionToken('owner') });
  });

  app.post('/api/auth/verify', (req: Request, res: Response) => {
    if (!isOriginAllowed(req)) {
      res.status(403).json({ error: 'Origin not allowed.' });
      return;
    }
    const submitted = String((req.body as { token?: string })?.token || '').trim();
    const mode = getAuthMode();
    if (mode === 'setup_required') {
      res.status(400).json({ error: 'Owner access is not initialized yet.' });
      return;
    }
    if (mode === 'env_token') {
      const expected = (process.env.NOVA_OWNER_TOKEN || '').trim();
      if (!timingSafeMatch(submitted, expected)) {
        res.status(403).json({ error: 'Invalid owner token.' });
        return;
      }
      res.json({ ok: true, sessionToken: signSessionToken('owner') });
      return;
    }
    if (claimedOwnerHash) {
      const derived = crypto.scryptSync(submitted, claimedOwnerHash.salt, 64).toString('hex');
      if (!timingSafeMatch(derived, claimedOwnerHash.hashHex)) {
        res.status(403).json({ error: 'Invalid owner token.' });
        return;
      }
      res.json({ ok: true, sessionToken: signSessionToken('owner') });
      return;
    }
    res.status(403).json({ error: 'Invalid owner state.' });
  });

  // --- Protected Runtime & Diagnostics ---
  app.get('/api/diagnostics', requireOwner, async (_req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/diagnostics', 'GET');
        res.status(proxied.status).json({
          backendMode: 'remote_android',
          backendOnline: proxied.status < 400,
          remoteBackendConfigured: true,
          diagnostics: proxied.data,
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
    const body = req.body as {
      provider?: string;
      model_name?: string;
      base_url?: string;
      api_key?: string;
      temperature?: number;
    };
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

    const provider = String(body.provider || 'google');
    const modelName = String(body.model_name || MODEL_NAMES[provider]?.[0] || '');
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
        supports_tool_calling: Boolean(PROVIDER_METADATA[provider]?.supportsToolCalling),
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
  app.post('/api/agent/run', requireOwner, async (req: Request, res: Response) => {
    const body = req.body as {
      task?: string;
      mode?: 'ai' | 'browser';
      agent_settings?: Partial<AgentSettings>;
      browser_settings?: Record<string, unknown>;
    };
    const taskText = String(body.task || '').trim();
    const mode = body.mode === 'browser' ? 'browser' : 'ai';
    if (!taskText) {
      res.status(400).json({ error: 'Task prompt is required.' });
      return;
    }

    const remoteUrl = getRemoteBackendUrl();
    if (mode === 'browser') {
      if (!remoteUrl) {
        res.status(503).json({
          offline: true,
          error:
            'Browser execution requires an active Android/Python runtime (NOVA_BACKEND_URL is not configured in this preview environment).',
        });
        return;
      }
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/agent/run', 'POST', {
          task: taskText,
          mode: 'browser',
          agent_settings: { ...(body.agent_settings || {}), use_vision: false },
          browser_settings: { ...(body.browser_settings || {}), headless: body.browser_settings?.headless ?? true },
        });
        res.status(proxied.status).json(proxied.data);
      } catch (err) {
        res.status(503).json({
          offline: true,
          error: `Browser runtime unreachable: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
      return;
    }

    if (remoteUrl) {
      try {
        const proxied = await proxyToPythonBackend(remoteUrl, '/api/agent/run', 'POST', body);
        res.status(proxied.status).json(proxied.data);
        return;
      } catch {
        // Fall through to gateway AI task execution
      }
    }

    const taskId = crypto.randomUUID();
    const record: LocalAiTask = {
      taskId,
      mode: 'ai',
      status: 'running',
      logs: [{ role: 'user', content: taskText, timestamp: new Date().toISOString() }],
      finalResult: '',
    };
    localAiTasks.set(taskId, record);

    const cfg = body.agent_settings || {};
    void (async () => {
      try {
        const resLlm = await runLlmRequest({
          provider: String(cfg.llm_provider || 'google'),
          modelName: String(cfg.llm_model_name || MODEL_NAMES[String(cfg.llm_provider || 'google')]?.[0] || ''),
          temperature: Number(cfg.llm_temperature ?? 0.4),
          baseUrl: cfg.llm_base_url,
          apiKey: cfg.llm_api_key,
          systemPrompt:
            cfg.override_system_prompt?.trim() ||
            'You are NOVA AI Agent, a concise personal assistant. Never fabricate API, command, or browser execution results.',
          prompt: taskText,
        });
        if (record.status === 'stopped') return;
        record.finalResult = resLlm.text;
        record.status = 'completed';
        record.logs.push({ role: 'assistant', content: resLlm.text, timestamp: new Date().toISOString() });
      } catch (err) {
        record.status = 'error';
        record.error = err instanceof Error ? err.message : String(err);
        record.logs.push({ role: 'assistant', content: `Error: ${record.error}`, timestamp: new Date().toISOString() });
      }
    })();

    res.json({ taskId, status: record.status });
  });

  app.get('/api/agent/state/:taskId', requireOwner, async (req: Request, res: Response) => {
    const taskId = String(req.params.taskId);
    const local = localAiTasks.get(taskId);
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
    const local = localAiTasks.get(taskId);
    if (local) {
      local.status = 'stopped';
      res.json({ status: 'stopped' });
      return;
    }
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(404).json({ error: 'Task not found.' });
      return;
    }
    const proxied = await proxyToPythonBackend(remoteUrl, `/api/agent/stop/${encodeURIComponent(taskId)}`, 'POST', {});
    res.status(proxied.status).json(proxied.data);
  });

  app.post('/api/agent/pause/:taskId', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(400).json({ error: 'Pause is supported for active remote browser tasks.' });
      return;
    }
    const proxied = await proxyToPythonBackend(
      remoteUrl,
      `/api/agent/pause/${encodeURIComponent(String(req.params.taskId))}`,
      'POST',
      {}
    );
    res.status(proxied.status).json(proxied.data);
  });

  app.post('/api/agent/respond/:taskId', requireOwner, async (req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.status(400).json({ error: 'No active remote browser task.' });
      return;
    }
    const proxied = await proxyToPythonBackend(
      remoteUrl,
      `/api/agent/respond/${encodeURIComponent(String(req.params.taskId))}`,
      'POST',
      req.body
    );
    res.status(proxied.status).json(proxied.data);
  });

  app.post('/api/agent/cleanup', requireOwner, async (_req: Request, res: Response) => {
    const remoteUrl = getRemoteBackendUrl();
    if (!remoteUrl) {
      res.json({ closed_sessions: 0, note: 'No remote browser runtime connected.' });
      return;
    }
    try {
      const proxied = await proxyToPythonBackend(remoteUrl, '/api/agent/cleanup', 'POST', {});
      res.status(proxied.status).json(proxied.data);
    } catch (err) {
      res.status(503).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // --- Official GitHub API / MCP Routes ---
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

  app.post('/api/github/test', requireOwner, async (req: Request, res: Response) => {
    const headers = ghHeaders(req);
    if (!headers.Authorization) {
      res.json({ ok: false, error: 'GITHUB_TOKEN is not configured on the server.' });
      return;
    }
    const resp = await fetch(`${GITHUB_API_BASE}/user`, { headers });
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
      login: data.login,
      name: data.name,
      scopes,
      mcp_server_url: 'https://api.githubcopilot.com/mcp/',
    });
  });

  app.get('/api/github/repos', requireOwner, async (req: Request, res: Response) => {
    const headers = ghHeaders(req);
    if (!headers.Authorization) {
      res.status(400).json({ error: 'GITHUB_TOKEN is required.' });
      return;
    }
    const resp = await fetch(`${GITHUB_API_BASE}/user/repos?sort=updated&per_page=30`, { headers });
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
      return;
    }
    const data = (await resp.json()) as Array<Record<string, unknown>>;
    res.json({
      repos: data.map((r) => ({
        full_name: r.full_name,
        private: r.private,
        default_branch: r.default_branch,
        html_url: r.html_url,
        updated_at: r.updated_at,
      })),
    });
  });

  app.get('/api/github/branches', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    if (!owner || !repo) {
      res.status(400).json({ error: 'owner and repo are required.' });
      return;
    }
    const resp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/branches?per_page=50`,
      { headers: ghHeaders(req) }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
      return;
    }
    const data = (await resp.json()) as Array<{ name: string; protected: boolean; commit?: { sha?: string } }>;
    res.json({
      branches: data.map((b) => ({ name: b.name, protected: b.protected, sha: b.commit?.sha })),
    });
  });

  app.get('/api/github/tree', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    const ref = String(req.query.ref || 'HEAD').trim();
    if (!owner || !repo) {
      res.status(400).json({ error: 'owner and repo are required.' });
      return;
    }
    const resp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
      { headers: ghHeaders(req) }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
      return;
    }
    const data = (await resp.json()) as { tree?: Array<{ path: string; type: string; size?: number }> };
    res.json({
      tree: (data.tree || []).filter((i) => i.type === 'blob').slice(0, 400),
    });
  });

  app.get('/api/github/file', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    const filePath = String(req.query.path || '').replace(/^\/+/, '');
    const ref = String(req.query.ref || '').trim();
    if (!owner || !repo || !filePath) {
      res.status(400).json({ error: 'owner, repo, and path are required.' });
      return;
    }
    const qs = ref ? `?ref=${encodeURIComponent(ref)}` : '';
    const resp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${filePath}${qs}`,
      { headers: ghHeaders(req) }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
      return;
    }
    const data = (await resp.json()) as { path?: string; sha?: string; size?: number; content?: string; html_url?: string };
    const decoded = data.content ? Buffer.from(data.content, 'base64').toString('utf-8') : '';
    res.json({ path: data.path, sha: data.sha, size: data.size, content: decoded, html_url: data.html_url });
  });

  app.get('/api/github/search', requireOwner, async (req: Request, res: Response) => {
    const q = String(req.query.q || '').trim();
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    if (!q) {
      res.status(400).json({ error: 'Query q is required.' });
      return;
    }
    const query = owner && repo ? `${q} repo:${owner}/${repo}` : q;
    const resp = await fetch(
      `${GITHUB_API_BASE}/search/code?q=${encodeURIComponent(query)}&per_page=20`,
      { headers: ghHeaders(req) }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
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
  });

  app.get('/api/github/commits', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    const branch = String(req.query.branch || '').trim();
    if (!owner || !repo) {
      res.status(400).json({ error: 'owner and repo are required.' });
      return;
    }
    const qs = branch ? `?sha=${encodeURIComponent(branch)}&per_page=20` : '?per_page=20';
    const resp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits${qs}`,
      { headers: ghHeaders(req) }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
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
  });

  app.get('/api/github/pulls', requireOwner, async (req: Request, res: Response) => {
    const owner = String(req.query.owner || '').trim();
    const repo = String(req.query.repo || '').trim();
    if (!owner || !repo) {
      res.status(400).json({ error: 'owner and repo are required.' });
      return;
    }
    const resp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=open&per_page=20`,
      { headers: ghHeaders(req) }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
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
  });

  app.post('/api/github/branch', requireOwner, async (req: Request, res: Response) => {
    const { owner, repo, new_branch, from_branch = 'main' } = req.body as {
      owner?: string;
      repo?: string;
      new_branch?: string;
      from_branch?: string;
    };
    const branch = (new_branch || '').trim();
    if (!owner || !repo || !branch) {
      res.status(400).json({ error: 'owner, repo, and new_branch are required.' });
      return;
    }
    if (PROTECTED_BRANCHES.has(branch)) {
      res.status(403).json({ error: `Cannot target protected branch '${branch}'.` });
      return;
    }
    const headers = { ...ghHeaders(req), 'Content-Type': 'application/json' };
    const refResp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/ref/heads/${encodeURIComponent(from_branch)}`,
      { headers }
    );
    if (!refResp.ok) {
      res.status(refResp.status).json({ error: await refResp.text() });
      return;
    }
    const refData = (await refResp.json()) as { object?: { sha?: string } };
    const sha = refData.object?.sha;
    const createResp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/refs`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }),
      }
    );
    if (!createResp.ok) {
      res.status(createResp.status).json({ error: await createResp.text() });
      return;
    }
    res.json({ branch, base_branch: from_branch, sha });
  });

  app.post('/api/github/pull', requireOwner, async (req: Request, res: Response) => {
    const { owner, repo, title, head, base = 'main', body = '', approved } = req.body as {
      owner?: string;
      repo?: string;
      title?: string;
      head?: string;
      base?: string;
      body?: string;
      approved?: boolean;
    };
    if (!approved) {
      res.status(400).json({ error: 'Explicit approval is required before creating a Pull Request.' });
      return;
    }
    if (!owner || !repo || !title || !head) {
      res.status(400).json({ error: 'owner, repo, title, and head are required.' });
      return;
    }
    if (PROTECTED_BRANCHES.has(head)) {
      res.status(403).json({ error: 'Head branch cannot be main/master.' });
      return;
    }
    const resp = await fetch(
      `${GITHUB_API_BASE}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls`,
      {
        method: 'POST',
        headers: { ...ghHeaders(req), 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, head, base, body }),
      }
    );
    if (!resp.ok) {
      res.status(resp.status).json({ error: await resp.text() });
      return;
    }
    const pr = (await resp.json()) as { number?: number; title?: string; html_url?: string; state?: string };
    res.json(pr);
  });

  // --- Official Cloudflare MCP & API v4 Routes ---
  function getCfToken(req: Request): string {
    return String(req.headers['x-cloudflare-token'] || '').trim() || (process.env.CLOUDFLARE_API_TOKEN || '').trim();
  }

  app.post('/api/cloudflare/test', requireOwner, async (req: Request, res: Response) => {
    const token = getCfToken(req);
    if (!token) {
      res.json({ ok: false, error: 'CLOUDFLARE_API_TOKEN is not configured on the server.' });
      return;
    }
    const resp = await fetch(`${CLOUDFLARE_API_BASE}/user/tokens/verify`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    const data = (await resp.json()) as { success?: boolean; result?: unknown; errors?: unknown };
    if (!resp.ok || !data.success) {
      res.json({ ok: false, error: `Cloudflare verify failed (${resp.status}): ${JSON.stringify(data.errors || data)}` });
      return;
    }
    res.json({ ok: true, result: data.result, mcp_endpoint: CLOUDFLARE_MCP_URL });
  });

  app.get('/api/cloudflare/tools', requireOwner, async (req: Request, res: Response) => {
    const token = getCfToken(req);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const resp = await fetch(CLOUDFLARE_MCP_URL, {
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
      if (raw.startsWith('data:')) {
        const line = raw.split('\n').find((l) => l.startsWith('data:') && !l.includes('[DONE]'));
        if (line) parsed = JSON.parse(line.slice(5).trim());
      } else {
        parsed = JSON.parse(raw);
      }
      if (parsed.error) {
        res.json({ ok: false, mcp_endpoint: CLOUDFLARE_MCP_URL, error: JSON.stringify(parsed.error), tools: [] });
        return;
      }
      res.json({ ok: true, mcp_endpoint: CLOUDFLARE_MCP_URL, tools: parsed.result?.tools || [] });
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
    const token = getCfToken(req);
    const { tool_name, arguments: args = {} } = req.body as { tool_name?: string; arguments?: Record<string, unknown> };
    if (!tool_name) {
      res.status(400).json({ error: 'tool_name is required.' });
      return;
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const resp = await fetch(CLOUDFLARE_MCP_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool_name, arguments: args } }),
      });
      const raw = await resp.text();
      res.status(resp.status).json({ ok: resp.ok, raw });
    } catch (err) {
      res.status(502).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/cloudflare/zones', requireOwner, async (req: Request, res: Response) => {
    const token = getCfToken(req);
    if (!token) {
      res.status(400).json({ error: 'CLOUDFLARE_API_TOKEN is required.' });
      return;
    }
    const resp = await fetch(`${CLOUDFLARE_API_BASE}/zones?per_page=25`, {
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    const data = (await resp.json()) as { success?: boolean; result?: Array<{ id: string; name: string; status: string }>; errors?: unknown };
    if (!resp.ok || !data.success) {
      res.status(resp.status).json({ error: JSON.stringify(data.errors || data) });
      return;
    }
    res.json({ zones: (data.result || []).map((z) => ({ id: z.id, name: z.name, status: z.status })) });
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
      const { path: filePath, updated_content } = req.body as { path?: string; updated_content?: string };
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
      const { patch_text, expected_sha256 } = req.body as { patch_text?: string; expected_sha256?: Record<string, string> };
      res.json(await execPythonBridge('preview', { patch_text: String(patch_text || ''), expected_sha256 }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/patches/apply', requireOwner, async (req: Request, res: Response) => {
    const { patch_text, approved, expected_sha256, run_check } = req.body as {
      patch_text?: string;
      approved?: boolean;
      expected_sha256?: Record<string, string>;
      run_check?: string;
    };
    if (!approved) {
      res.status(400).json({ error: 'Explicit approval is required before applying patches.' });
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
        await execPythonBridge('apply', {
          patch_text: String(patch_text || ''),
          approved: true,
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
      const checkName = String((req.body as { check_name?: string })?.check_name || 'unittest');
      res.json(await execPythonBridge('check', { check_name: checkName }));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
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
    app.use(express.static(distDir));
    app.get('/{*path}', (_req: Request, res: Response) => {
      const indexPath = path.join(distDir, 'index.html');
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`NOVA AI Browser gateway listening on http://${HOST}:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
