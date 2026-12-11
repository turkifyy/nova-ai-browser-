import React, { useState } from 'react';
import { Cloud, Loader2, Play, Search, ShieldCheck, Wrench } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { ComposioConnectBar } from './ComposioConnectBar.tsx';
import {
  AlertBanner,
  Button,
  EmptyState,
  FormField,
  SectionHeader,
  Surface,
} from './ui/Primitives.tsx';

interface CloudflareTool {
  name: string;
  description?: string;
}

interface CloudflarePanelProps {
  authToken: string | null;
}

export const CloudflarePanel: React.FC<CloudflarePanelProps> = ({ authToken }) => {
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [tools, setTools] = useState<CloudflareTool[]>([]);
  const [toolFilter, setToolFilter] = useState('');
  const [zones, setZones] = useState<Array<{ id: string; name: string; status: string }>>([]);
  const [selectedTool, setSelectedTool] = useState('');
  const [toolArgsJson, setToolArgsJson] = useState('{}');
  const [callOutput, setCallOutput] = useState('');
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});
  const setBusy = (key: string, val: boolean) =>
    setBusyActions((prev) => ({ ...prev, [key]: val }));
  const isBusy = (key: string) => Boolean(busyActions[key]);

  const verifyToken = async () => {
    setBusy('verify', true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; via?: string; mcp_endpoint?: string; error?: string }>(
        '/api/cloudflare/test',
        authToken,
        { method: 'POST', body: '{}' }
      );
      setStatusMsg(
        res.ok
          ? {
              ok: true,
              text:
                res.via === 'composio'
                  ? `Cloudflare connected via Composio · ${res.mcp_endpoint || 'https://backend.composio.dev/api/v3'}`
                  : `Cloudflare token verified · Official MCP: ${res.mcp_endpoint || 'https://mcp.cloudflare.com/mcp'}`,
            }
          : { ok: false, text: res.error || 'Connection verification failed' }
      );
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('verify', false);
    }
  };

  const loadMcpTools = async () => {
    setBusy('tools', true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ ok: boolean; tools: CloudflareTool[]; error?: string }>(
        '/api/cloudflare/tools',
        authToken
      );
      setTools(res.tools || []);
      if (res.ok) {
        setStatusMsg({ ok: true, text: `Discovered ${res.tools.length} official Cloudflare MCP tools.` });
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Failed to query Cloudflare MCP tools.' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('tools', false);
    }
  };

  const loadZones = async () => {
    setBusy('zones', true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ zones: Array<{ id: string; name: string; status: string }> }>(
        '/api/cloudflare/zones',
        authToken
      );
      setZones(res.zones || []);
      setStatusMsg({ ok: true, text: `Loaded ${res.zones?.length || 0} Cloudflare DNS zones.` });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('zones', false);
    }
  };

  const invokeTool = async () => {
    const cleanTool = selectedTool.trim();
    if (!cleanTool) return;
    let parsedArgs: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(toolArgsJson.trim() || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setStatusMsg({ ok: false, text: 'Arguments must be a JSON object (for example {"account_id": "..."}).' });
        return;
      }
      parsedArgs = parsed as Record<string, unknown>;
    } catch {
      setStatusMsg({ ok: false, text: 'Invalid JSON in MCP tool arguments. Fix syntax before invoking.' });
      return;
    }
    setStatusMsg(null);
    setBusy('call', true);
    try {
      const res = await apiFetch<{ ok: boolean; raw?: string; error?: string }>(
        '/api/cloudflare/call',
        authToken,
        {
          method: 'POST',
          body: JSON.stringify({ tool_name: cleanTool, arguments: parsedArgs }),
        }
      );
      setCallOutput(res.raw || res.error || JSON.stringify(res, null, 2));
      if (!res.ok) {
        setStatusMsg({ ok: false, text: res.error || 'MCP tool call returned an error.' });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMsg({ ok: false, text: msg });
      setCallOutput(msg);
    } finally {
      setBusy('call', false);
    }
  };

  const filteredTools = tools.filter(
    (t) =>
      t.name.toLowerCase().includes(toolFilter.trim().toLowerCase()) ||
      (t.description || '').toLowerCase().includes(toolFilter.trim().toLowerCase())
  );

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Cloudflare Integration"
        description={
          <span>
            Connect Cloudflare via <span className="font-medium text-[var(--nova-text)]">Composio</span> or official Cloudflare MCP (<span className="font-mono text-[var(--nova-text)]">https://mcp.cloudflare.com/mcp</span>) with <span className="font-mono text-[var(--nova-text)]">CLOUDFLARE_API_TOKEN</span> fallback.
          </span>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={verifyToken}
              disabled={isBusy('verify')}
            >
              {isBusy('verify') ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
              <span>Verify Connection</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={loadMcpTools}
              disabled={isBusy('tools')}
            >
              {isBusy('tools') && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>List Tools</span>
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={loadZones}
              disabled={isBusy('zones')}
            >
              {isBusy('zones') && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>List Zones</span>
            </Button>
          </div>
        }
      />

      <ComposioConnectBar
        toolkit="cloudflare"
        authToken={authToken}
        onConnectionChange={(connected) => {
          if (connected) {
            void (async () => {
              await verifyToken();
              await loadMcpTools();
            })();
          }
        }}
      />

      {statusMsg && (
        <AlertBanner tone={statusMsg.ok ? 'success' : 'error'}>{statusMsg.text}</AlertBanner>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Surface className="p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--nova-text)] flex items-center gap-2">
              <Wrench className="w-4 h-4 text-[var(--nova-accent)]" />
              <span>Discovered Cloudflare Tools</span>
            </h3>
            {tools.length > 0 && (
              <span className="text-xs font-mono text-[var(--nova-text-muted)] tabular-nums">
                {tools.length} available
              </span>
            )}
          </div>

          {tools.length > 0 && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--nova-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={toolFilter}
                onChange={(e) => setToolFilter(e.target.value)}
                placeholder="Filter Cloudflare tools..."
                className="nova-input pl-9 text-xs"
              />
            </div>
          )}

          {tools.length === 0 ? (
            <EmptyState
              icon={<Wrench className="w-5 h-5" />}
              title="No Cloudflare tools loaded"
              description="Click 'List Tools' to inspect live capabilities from Composio or the official Cloudflare MCP endpoint."
            />
          ) : (
            <div className="space-y-1.5 max-h-80 overflow-y-auto pr-0.5">
              {filteredTools.map((tool) => {
                const active = selectedTool === tool.name;
                return (
                  <button
                    key={tool.name}
                    type="button"
                    onClick={() => setSelectedTool(tool.name)}
                    className={`w-full text-left p-3 rounded-lg border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--nova-surface-muted)] border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                        : 'bg-[var(--nova-bg-subtle)] border-[var(--nova-border)] text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]/60'
                    }`}
                  >
                    <div className="font-mono text-xs font-medium text-[var(--nova-text)]">{tool.name}</div>
                    {tool.description && (
                      <div className="text-xs text-[var(--nova-text-muted)] mt-1 line-clamp-2">
                        {tool.description}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {zones.length > 0 && (
            <div className="pt-3 border-t border-[var(--nova-border)] space-y-2">
              <p className="text-xs font-medium text-[var(--nova-text-secondary)] flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-[var(--nova-accent)]" />
                <span>DNS Zones ({zones.length})</span>
              </p>
              <div className="space-y-1">
                {zones.map((z) => (
                  <div
                    key={z.id}
                    className="text-xs font-mono text-[var(--nova-text)] flex items-center justify-between gap-2 py-1 border-b border-[var(--nova-border)]/50 last:border-b-0"
                  >
                    <span>{z.name}</span>
                    <span className="text-[var(--nova-text-muted)]">{z.status}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Surface>

        <Surface className="p-4 sm:p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[var(--nova-text)]">Execute Cloudflare Tool</h3>

          <FormField label="Tool Name">
            <input
              type="text"
              value={selectedTool}
              onChange={(e) => setSelectedTool(e.target.value)}
              placeholder="Select from list or enter tool name"
              className="nova-input font-mono text-xs"
            />
          </FormField>

          <FormField label="Arguments (JSON)">
            <textarea
              rows={5}
              value={toolArgsJson}
              onChange={(e) => setToolArgsJson(e.target.value)}
              className="nova-input font-mono text-xs"
            />
          </FormField>

          <Button
            type="button"
            variant="primary"
            onClick={invokeTool}
            disabled={!selectedTool.trim() || isBusy('call')}
          >
            {isBusy('call') ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            <span>Invoke Tool</span>
          </Button>

          {callOutput && (
            <pre className="nova-code-block text-xs font-mono p-3 max-h-64 overflow-auto leading-relaxed">
              {callOutput}
            </pre>
          )}
        </Surface>
      </div>
    </div>
  );
};
