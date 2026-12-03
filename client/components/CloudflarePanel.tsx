import React, { useState } from 'react';
import { CheckCircle2, Cloud, Play, Wrench, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';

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
  const [zones, setZones] = useState<Array<{ id: string; name: string; status: string }>>([]);
  const [selectedTool, setSelectedTool] = useState('');
  const [toolArgsJson, setToolArgsJson] = useState('{}');
  const [callOutput, setCallOutput] = useState('');

  const verifyToken = async () => {
    try {
      const res = await apiFetch<{ ok: boolean; mcp_endpoint?: string; error?: string }>(
        '/api/cloudflare/test',
        authToken,
        { method: 'POST', body: '{}' }
      );
      setStatusMsg(
        res.ok
          ? { ok: true, text: `Cloudflare token verified · Official MCP: ${res.mcp_endpoint || 'https://mcp.cloudflare.com/mcp'}` }
          : { ok: false, text: res.error || 'Token verification failed' }
      );
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const loadMcpTools = async () => {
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
    }
  };

  const loadZones = async () => {
    try {
      const res = await apiFetch<{ zones: Array<{ id: string; name: string; status: string }> }>(
        '/api/cloudflare/zones',
        authToken
      );
      setZones(res.zones || []);
      setStatusMsg({ ok: true, text: `Loaded ${res.zones?.length || 0} Cloudflare DNS zones.` });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const invokeTool = async () => {
    if (!selectedTool) return;
    try {
      const parsedArgs = JSON.parse(toolArgsJson || '{}') as Record<string, unknown>;
      const res = await apiFetch<{ ok: boolean; raw?: string; error?: string }>(
        '/api/cloudflare/call',
        authToken,
        {
          method: 'POST',
          body: JSON.stringify({ tool_name: selectedTool, arguments: parsedArgs }),
        }
      );
      setCallOutput(res.raw || res.error || JSON.stringify(res, null, 2));
    } catch (err) {
      setCallOutput(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">Cloudflare MCP</h2>
          <p className="text-xs text-slate-400 mt-1">
            Connects to the official Cloudflare MCP server (<span className="font-mono">https://mcp.cloudflare.com/mcp</span>) and Cloudflare API v4 using <span className="font-mono">CLOUDFLARE_API_TOKEN</span>.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={verifyToken}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            Verify Token
          </button>
          <button
            type="button"
            onClick={loadMcpTools}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            List MCP Tools
          </button>
          <button
            type="button"
            onClick={loadZones}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
          >
            List Zones
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            statusMsg.ok
              ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/30 border-red-800/60 text-red-200'
          }`}
        >
          {statusMsg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
          <span className="break-words">{statusMsg.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="nova-surface p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
            <Wrench className="w-4 h-4 text-sky-400" />
            <span>Discovered MCP Tools</span>
          </h3>
          {tools.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              Click &ldquo;List MCP Tools&rdquo; to inspect real tools exposed by the official Cloudflare MCP endpoint.
            </p>
          ) : (
            <div className="space-y-1.5 max-h-80 overflow-y-auto">
              {tools.map((tool) => (
                <button
                  key={tool.name}
                  type="button"
                  onClick={() => setSelectedTool(tool.name)}
                  className={`w-full text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                    selectedTool === tool.name
                      ? 'bg-sky-950/50 border-sky-700 text-sky-200'
                      : 'bg-slate-950/60 border-slate-800 text-slate-300 hover:bg-slate-800/60'
                  }`}
                >
                  <div className="font-mono text-xs font-medium">{tool.name}</div>
                  {tool.description && <div className="text-xs text-slate-400 mt-0.5 line-clamp-2">{tool.description}</div>}
                </button>
              ))}
            </div>
          )}

          {zones.length > 0 && (
            <div className="pt-3 border-t border-slate-800 space-y-1.5">
              <p className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                <Cloud className="w-3.5 h-3.5 text-sky-400" />
                <span>DNS Zones</span>
              </p>
              {zones.map((z) => (
                <div key={z.id} className="text-xs font-mono text-slate-300 flex items-center justify-between gap-2">
                  <span>{z.name}</span>
                  <span className="text-slate-500">{z.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="nova-surface p-4 space-y-3">
          <h3 className="text-sm font-semibold text-slate-200">Execute MCP Tool</h3>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Tool Name</label>
            <input
              type="text"
              value={selectedTool}
              onChange={(e) => setSelectedTool(e.target.value)}
              placeholder="Select from list or enter tool name"
              className="nova-input font-mono text-xs"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Arguments (JSON)</label>
            <textarea
              rows={4}
              value={toolArgsJson}
              onChange={(e) => setToolArgsJson(e.target.value)}
              className="nova-input font-mono text-xs"
            />
          </div>
          <button
            type="button"
            onClick={invokeTool}
            disabled={!selectedTool.trim()}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Play className="w-4 h-4" />
            <span>Invoke Tool</span>
          </button>

          {callOutput && (
            <pre className="text-xs font-mono bg-slate-950 p-3 rounded-lg border border-slate-800 max-h-60 overflow-auto text-slate-200">
              {callOutput}
            </pre>
          )}
        </div>
      </div>
    </div>
  );
};
