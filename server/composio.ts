import crypto from 'node:crypto';

export type ComposioToolkitSlug = 'github' | 'cloudflare';

export const ALLOWED_COMPOSIO_TOOLKITS = new Set<ComposioToolkitSlug>(['github', 'cloudflare']);

const COMPOSIO_API_BASE = 'https://backend.composio.dev';
const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PENDING_STATES = 500;

export const COMPOSIO_STATE_COOKIE = 'composio_oauth_state_nonce';

interface PendingComposioState {
  nonceHash: string;
  toolkit: ComposioToolkitSlug;
  expiresAt: number;
}

const globalStore = globalThis as typeof globalThis & {
  __novaComposioPendingStates?: Map<string, PendingComposioState>;
};

const pendingStates = (globalStore.__novaComposioPendingStates ??= new Map());

export interface ComposioConnectedAccountSummary {
  id: string;
  toolkit: ComposioToolkitSlug;
  status: string;
  authConfigId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ComposioToolSummary {
  slug: string;
  name: string;
  description: string;
  toolkit: ComposioToolkitSlug;
  parameters?: Record<string, unknown>;
}

export interface ComposioToolkitStatus {
  toolkit: ComposioToolkitSlug;
  connected: boolean;
  status: string;
  accountId?: string;
  authConfigId?: string;
  authConfigConfigured: boolean;
}

export interface ComposioStatusSnapshot {
  configured: boolean;
  userId: string;
  callbackUrl: string;
  github: ComposioToolkitStatus;
  cloudflare: ComposioToolkitStatus;
}

function sanitizeOriginCandidate(raw?: string): string | null {
  const cleaned = (raw || '').trim().replace(/\/+$/, '');
  if (!cleaned || cleaned === 'MY_APP_URL') return null;
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getAppUrl(originOverride?: string): string {
  return (
    sanitizeOriginCandidate(process.env.APP_URL) ||
    sanitizeOriginCandidate(originOverride) ||
    'http://localhost:3000'
  );
}

export function getExpectedAppOrigin(originOverride?: string): string {
  return getAppUrl(originOverride);
}

export function getComposioCallbackUrl(originOverride?: string): string {
  return `${getAppUrl(originOverride)}/auth/composio/callback`;
}

export function getComposioApiKey(): string {
  return (process.env.COMPOSIO_API_KEY || '').trim();
}

export function getComposioUserId(): string {
  return (process.env.COMPOSIO_USER_ID || 'nova-owner').trim() || 'nova-owner';
}

export function isComposioConfigured(): boolean {
  return Boolean(getComposioApiKey());
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function createComposioOAuthState(toolkit: ComposioToolkitSlug): {
  state: string;
  nonce: string;
} {
  const now = Date.now();
  for (const [k, entry] of pendingStates.entries()) {
    if (entry.expiresAt <= now) pendingStates.delete(k);
  }
  while (pendingStates.size >= MAX_PENDING_STATES) {
    const oldest = pendingStates.keys().next().value;
    if (!oldest) break;
    pendingStates.delete(oldest);
  }
  const state = crypto.randomBytes(24).toString('hex');
  const nonce = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, {
    nonceHash: sha256Hex(nonce),
    toolkit,
    expiresAt: now + STATE_TTL_MS,
  });
  return { state, nonce };
}

export function consumeComposioOAuthState(
  incomingState: string | undefined,
  cookieNonce: string | undefined
): { ok: true; toolkit: ComposioToolkitSlug } | { ok: false } {
  if (!incomingState || !cookieNonce) return { ok: false };
  const entry = pendingStates.get(incomingState);
  if (!entry) return { ok: false };
  pendingStates.delete(incomingState);
  if (entry.expiresAt <= Date.now()) return { ok: false };

  const expectedBuf = Buffer.from(entry.nonceHash, 'utf8');
  const actualBuf = Buffer.from(sha256Hex(cookieNonce), 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return { ok: false };
  }
  return { ok: true, toolkit: entry.toolkit };
}

export function renderComposioCallbackHtml(params: {
  success: boolean;
  toolkit?: string;
  errorMessage?: string;
}): string {
  const payload = params.success
    ? {
        type: 'COMPOSIO_AUTH_SUCCESS',
        toolkit: params.toolkit || '',
      }
    : {
        type: 'COMPOSIO_AUTH_ERROR',
        toolkit: params.toolkit || '',
        error: params.errorMessage || 'Composio connection failed',
      };
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
  const statusText = params.success
    ? 'Connected via Composio. This window will close automatically.'
    : params.errorMessage || 'Authentication failed. You can close this window and try again.';

  return `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>Composio Authorization</title>
    <style>
      body { font-family: system-ui, -apple-system, sans-serif; background: #0d0f12; color: #e5e7eb; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 24px; text-align: center; }
      p { max-width: 420px; line-height: 1.5; font-size: 14px; }
    </style>
  </head>
  <body>
    <script>
      (function () {
        var msg = ${safeJson};
        try {
          if (window.opener && !window.opener.closed) {
            window.opener.postMessage(msg, window.location.origin);
            window.close();
            return;
          }
        } catch (e) {}
        if (!msg.error) {
          window.location.href = '/';
        }
      })();
    </script>
    <p>${statusText.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] || c))}</p>
  </body>
</html>`;
}

async function composioFetch<T>(
  apiPath: string,
  init: RequestInit = {},
  timeoutMs = 20000
): Promise<T> {
  const apiKey = getComposioApiKey();
  if (!apiKey) {
    throw new Error('COMPOSIO_API_KEY is not configured on the server.');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(`${COMPOSIO_API_BASE}${apiPath}`, {
      ...init,
      signal: controller.signal,
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
    });
    const raw = await resp.text();
    let parsed: unknown = {};
    if (raw.trim()) {
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = { message: raw.slice(0, 400) };
      }
    }
    if (!resp.ok) {
      const errObj = (parsed && typeof parsed === 'object' ? parsed : {}) as {
        message?: string;
        error?: { message?: string } | string;
        detail?: string;
      };
      const detail =
        errObj.message ||
        (typeof errObj.error === 'string' ? errObj.error : errObj.error?.message) ||
        errObj.detail ||
        raw.slice(0, 300) ||
        `Composio HTTP ${resp.status}`;
      throw new Error(detail);
    }
    return parsed as T;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeToolkit(raw: unknown): ComposioToolkitSlug | null {
  const val = String(raw || '').trim().toLowerCase();
  if (val === 'github') return 'github';
  if (val === 'cloudflare') return 'cloudflare';
  return null;
}

export async function listConnectedAccounts(
  toolkit?: ComposioToolkitSlug
): Promise<ComposioConnectedAccountSummary[]> {
  if (!isComposioConfigured()) return [];
  const userId = getComposioUserId();
  const qs = new URLSearchParams({ user_ids: userId, limit: '50' });
  if (toolkit) {
    qs.set('toolkit_slugs', toolkit);
  }
  const res = await composioFetch<{ items?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(
    `/api/v3/connected_accounts?${qs.toString()}`
  );
  const items = Array.isArray(res) ? res : Array.isArray(res.items) ? res.items : [];
  const out: ComposioConnectedAccountSummary[] = [];
  for (const item of items) {
    const tk =
      normalizeToolkit((item.toolkit as { slug?: string } | undefined)?.slug) ||
      normalizeToolkit(item.toolkit_slug) ||
      normalizeToolkit(item.appName);
    if (!tk) continue;
    if (toolkit && tk !== toolkit) continue;
    const id = String(item.id || '');
    if (!id) continue;
    out.push({
      id,
      toolkit: tk,
      status: String(item.status || 'UNKNOWN').toUpperCase(),
      authConfigId: String(
        (item.auth_config as { id?: string } | undefined)?.id || item.auth_config_id || ''
      ) || undefined,
      createdAt: typeof item.created_at === 'string' ? item.created_at : undefined,
      updatedAt: typeof item.updated_at === 'string' ? item.updated_at : undefined,
    });
  }
  return out;
}

export async function getActiveConnectedAccount(
  toolkit: ComposioToolkitSlug
): Promise<ComposioConnectedAccountSummary | null> {
  const accounts = await listConnectedAccounts(toolkit);
  return accounts.find((a) => a.status === 'ACTIVE') || null;
}

function getExplicitAuthConfigId(toolkit: ComposioToolkitSlug): string {
  if (toolkit === 'github') {
    return (process.env.COMPOSIO_GITHUB_AUTH_CONFIG_ID || '').trim();
  }
  return (process.env.COMPOSIO_CLOUDFLARE_AUTH_CONFIG_ID || '').trim();
}

export async function findExistingAuthConfigId(toolkit: ComposioToolkitSlug): Promise<string | null> {
  const explicit = getExplicitAuthConfigId(toolkit);
  if (explicit) return explicit;
  if (!isComposioConfigured()) return null;

  const qs = new URLSearchParams({ toolkit_slug: toolkit, limit: '20' });
  const tryPaths = [`/api/v3.1/auth_configs?${qs.toString()}`, `/api/v3/auth_configs?${qs.toString()}`];
  for (const p of tryPaths) {
    try {
      const res = await composioFetch<{ items?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(p);
      const items = Array.isArray(res) ? res : Array.isArray(res.items) ? res.items : [];
      const enabled = items.find((cfg) => String(cfg.status || 'ENABLED').toUpperCase() !== 'DISABLED');
      const id = String((enabled || items[0])?.id || '').trim();
      if (id) return id;
    } catch {
      // Try next endpoint variant
    }
  }
  return null;
}

export async function resolveOrCreateAuthConfigId(toolkit: ComposioToolkitSlug): Promise<string> {
  const existing = await findExistingAuthConfigId(toolkit);
  if (existing) return existing;

  const displayName = toolkit === 'github' ? 'NOVA GitHub' : 'NOVA Cloudflare';
  try {
    const created = await composioFetch<{ id?: string; auth_config?: { id?: string } }>(
      '/api/v3.1/auth_configs',
      {
        method: 'POST',
        body: JSON.stringify({
          toolkit: { slug: toolkit },
          auth_config: {
            type: 'use_composio_managed_auth',
            name: displayName,
          },
        }),
      }
    );
    const createdId = String(created.id || created.auth_config?.id || '').trim();
    if (createdId) return createdId;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const envName =
      toolkit === 'github' ? 'COMPOSIO_GITHUB_AUTH_CONFIG_ID' : 'COMPOSIO_CLOUDFLARE_AUTH_CONFIG_ID';
    throw new Error(
      `Could not initialize Composio Auth Config for ${toolkit}: ${msg}. Create a ${toolkit} Auth Config in your Composio dashboard (or set ${envName}).`
    );
  }
  throw new Error(`Composio did not return an auth_config id for ${toolkit}.`);
}

export async function createComposioConnectLink(
  toolkit: ComposioToolkitSlug,
  callbackUrl: string
): Promise<{
  redirectUrl: string;
  connectedAccountId: string;
  authConfigId: string;
}> {
  const userId = getComposioUserId();
  const authConfigId = await resolveOrCreateAuthConfigId(toolkit);
  const res = await composioFetch<{
    id?: string;
    connected_account_id?: string;
    redirect_url?: string;
    redirectUrl?: string;
  }>('/api/v3.1/connected_accounts/link', {
    method: 'POST',
    body: JSON.stringify({
      auth_config_id: authConfigId,
      user_id: userId,
      callback_url: callbackUrl,
      allow_multiple: true,
    }),
  });
  const redirectUrl = String(res.redirect_url || res.redirectUrl || '').trim();
  if (!redirectUrl) {
    throw new Error(`Composio did not return a Connect Link redirect_url for ${toolkit}.`);
  }
  return {
    redirectUrl,
    connectedAccountId: String(res.connected_account_id || res.id || '').trim(),
    authConfigId,
  };
}

export async function disconnectComposioAccount(accountId: string): Promise<void> {
  const cleanId = accountId.trim();
  if (!cleanId) throw new Error('account_id is required.');
  const owned = await listConnectedAccounts();
  if (!owned.some((a) => a.id === cleanId)) {
    throw new Error('Connected account does not belong to the current Composio user.');
  }
  await composioFetch(`/api/v3/connected_accounts/${encodeURIComponent(cleanId)}`, {
    method: 'DELETE',
  });
}

export async function getComposioStatusSnapshot(
  originOverride?: string
): Promise<ComposioStatusSnapshot> {
  const configured = isComposioConfigured();
  const userId = getComposioUserId();
  const callbackUrl = getComposioCallbackUrl(originOverride);
  if (!configured) {
    return {
      configured: false,
      userId,
      callbackUrl,
      github: {
        toolkit: 'github',
        connected: false,
        status: 'UNCONFIGURED',
        authConfigConfigured: Boolean(getExplicitAuthConfigId('github')),
      },
      cloudflare: {
        toolkit: 'cloudflare',
        connected: false,
        status: 'UNCONFIGURED',
        authConfigConfigured: Boolean(getExplicitAuthConfigId('cloudflare')),
      },
    };
  }

  let accounts: ComposioConnectedAccountSummary[] = [];
  let ghAuthConfig: string | null = getExplicitAuthConfigId('github') || null;
  let cfAuthConfig: string | null = getExplicitAuthConfigId('cloudflare') || null;

  try {
    const [accList, ghCfg, cfCfg] = await Promise.all([
      listConnectedAccounts(),
      ghAuthConfig ? Promise.resolve(ghAuthConfig) : findExistingAuthConfigId('github'),
      cfAuthConfig ? Promise.resolve(cfAuthConfig) : findExistingAuthConfigId('cloudflare'),
    ]);
    accounts = accList;
    ghAuthConfig = ghCfg;
    cfAuthConfig = cfCfg;
  } catch {
    // Keep graceful status even if Composio API is temporarily unreachable
  }

  const pickToolkitStatus = (
    toolkit: ComposioToolkitSlug,
    authConfigId: string | null
  ): ComposioToolkitStatus => {
    const matching = accounts.filter((a) => a.toolkit === toolkit);
    const active = matching.find((a) => a.status === 'ACTIVE');
    const latest = active || matching[0];
    return {
      toolkit,
      connected: Boolean(active),
      status: active ? 'ACTIVE' : latest?.status || 'NOT_CONNECTED',
      accountId: latest?.id,
      authConfigId: active?.authConfigId || authConfigId || undefined,
      authConfigConfigured: Boolean(authConfigId),
    };
  };

  return {
    configured: true,
    userId,
    callbackUrl,
    github: pickToolkitStatus('github', ghAuthConfig),
    cloudflare: pickToolkitStatus('cloudflare', cfAuthConfig),
  };
}

export async function listComposioTools(
  toolkit: ComposioToolkitSlug,
  search = '',
  limit = 40
): Promise<ComposioToolSummary[]> {
  if (!isComposioConfigured()) return [];
  const qs = new URLSearchParams({
    toolkit_slug: toolkit,
    limit: String(Math.max(1, Math.min(100, limit))),
  });
  if (search.trim()) qs.set('search', search.trim());

  const res = await composioFetch<{ items?: Array<Record<string, unknown>> } | Array<Record<string, unknown>>>(
    `/api/v3/tools?${qs.toString()}`
  );
  const items = Array.isArray(res) ? res : Array.isArray(res.items) ? res.items : [];
  const tools: ComposioToolSummary[] = [];
  for (const item of items) {
    const slug = String(item.slug || item.name || '').trim();
    if (!slug) continue;
    const entry: ComposioToolSummary = {
      slug,
      name: String(item.display_name || item.name || slug),
      description: String(item.description || ''),
      toolkit,
    };
    if (item.input_parameters && typeof item.input_parameters === 'object') {
      entry.parameters = item.input_parameters as Record<string, unknown>;
    }
    tools.push(entry);
  }
  return tools;
}

export function inferToolkitFromToolSlug(toolSlug: string): ComposioToolkitSlug | null {
  const upper = toolSlug.trim().toUpperCase();
  if (upper.startsWith('GITHUB_')) return 'github';
  if (upper.startsWith('CLOUDFLARE_')) return 'cloudflare';
  return null;
}

export async function executeComposioTool(params: {
  toolSlug: string;
  arguments?: Record<string, unknown>;
  connectedAccountId?: string;
}): Promise<{
  ok: boolean;
  data: unknown;
  error?: string;
  raw: string;
}> {
  const slug = params.toolSlug.trim().toUpperCase();
  const toolkit = inferToolkitFromToolSlug(slug);
  if (!toolkit) {
    throw new Error('Only GITHUB_* and CLOUDFLARE_* Composio tools are allowed.');
  }
  const userId = getComposioUserId();
  let accountId = (params.connectedAccountId || '').trim();
  if (!accountId) {
    const active = await getActiveConnectedAccount(toolkit);
    if (!active) {
      throw new Error(
        `No active Composio connection for ${toolkit}. Click "Connect ${toolkit === 'github' ? 'GitHub' : 'Cloudflare'} via Composio" first.`
      );
    }
    accountId = active.id;
  }

  const res = await composioFetch<{
    successful?: boolean;
    successfull?: boolean;
    data?: unknown;
    error?: unknown;
  }>(`/api/v3/tools/execute/${encodeURIComponent(slug)}`, {
    method: 'POST',
    body: JSON.stringify({
      user_id: userId,
      connected_account_id: accountId,
      arguments: params.arguments || {},
    }),
  });

  const ok = res.successful !== false && res.successfull !== false && !res.error;
  const errStr = res.error
    ? typeof res.error === 'string'
      ? res.error
      : JSON.stringify(res.error)
    : undefined;
  const payload = res.data !== undefined ? res.data : res;
  return {
    ok,
    data: payload,
    error: errStr,
    raw: JSON.stringify(payload, null, 2),
  };
}
