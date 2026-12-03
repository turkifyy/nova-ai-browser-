import React, { useState } from 'react';
import { CheckCircle2, FileCode2, GitBranch, GitCommit, GitPullRequest, Search, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';

interface GitHubPanelProps {
  authToken: string | null;
  onLoadFileToWorkspace?: (path: string, content: string) => void;
}

export const GitHubPanel: React.FC<GitHubPanelProps> = ({ authToken, onLoadFileToWorkspace }) => {
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [filePath, setFilePath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prApproved, setPrApproved] = useState(false);

  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [repos, setRepos] = useState<Array<{ full_name: string; default_branch: string; private: boolean }>>([]);
  const [branches, setBranches] = useState<Array<{ name: string; protected: boolean }>>([]);
  const [commits, setCommits] = useState<Array<{ sha: string; message: string; author: string; date: string }>>([]);
  const [pulls, setPulls] = useState<Array<{ number: number; title: string; head: string; base: string; html_url: string }>>([]);
  const [searchHits, setSearchHits] = useState<Array<{ path: string; repository: string; html_url: string }>>([]);
  const [fileContent, setFileContent] = useState<{ path: string; content: string; sha: string } | null>(null);

  const testGitHub = async () => {
    try {
      const res = await apiFetch<{ ok: boolean; login?: string; scopes?: string[]; mcp_server_url?: string; error?: string }>(
        '/api/github/test',
        authToken,
        { method: 'POST', body: '{}' }
      );
      if (res.ok) {
        setStatusMsg({
          ok: true,
          text: `Connected as ${res.login || 'authenticated user'} · MCP: ${res.mcp_server_url || 'api.githubcopilot.com/mcp/'} · Scopes: ${(res.scopes || []).join(', ') || 'fine-grained'}`,
        });
        const list = await apiFetch<{ repos: Array<{ full_name: string; default_branch: string; private: boolean }> }>(
          '/api/github/repos',
          authToken
        );
        setRepos(list.repos || []);
      } else {
        setStatusMsg({ ok: false, text: res.error || 'Connection failed' });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const inspectRepo = async (targetOwner = owner, targetRepo = repo) => {
    if (!targetOwner || !targetRepo) return;
    try {
      const [bRes, cRes, pRes] = await Promise.all([
        apiFetch<{ branches: Array<{ name: string; protected: boolean }> }>(
          `/api/github/branches?owner=${encodeURIComponent(targetOwner)}&repo=${encodeURIComponent(targetRepo)}`,
          authToken
        ),
        apiFetch<{ commits: Array<{ sha: string; message: string; author: string; date: string }> }>(
          `/api/github/commits?owner=${encodeURIComponent(targetOwner)}&repo=${encodeURIComponent(targetRepo)}`,
          authToken
        ),
        apiFetch<{ pulls: Array<{ number: number; title: string; head: string; base: string; html_url: string }> }>(
          `/api/github/pulls?owner=${encodeURIComponent(targetOwner)}&repo=${encodeURIComponent(targetRepo)}`,
          authToken
        ),
      ]);
      setBranches(bRes.branches || []);
      setCommits(cRes.commits || []);
      setPulls(pRes.pulls || []);
      setStatusMsg({ ok: true, text: `Loaded ${targetOwner}/${targetRepo}` });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const readFile = async () => {
    if (!owner || !repo || !filePath) return;
    try {
      const res = await apiFetch<{ path: string; content: string; sha: string }>(
        `/api/github/file?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(filePath)}&ref=${encodeURIComponent(branch)}`,
        authToken
      );
      setFileContent(res);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const runSearch = async () => {
    if (!searchQuery.trim()) return;
    try {
      const qs = new URLSearchParams({ q: searchQuery.trim() });
      if (owner && repo) {
        qs.set('owner', owner);
        qs.set('repo', repo);
      }
      const res = await apiFetch<{ items: Array<{ path: string; repository: string; html_url: string }> }>(
        `/api/github/search?${qs.toString()}`,
        authToken
      );
      setSearchHits(res.items || []);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const createBranch = async () => {
    if (!owner || !repo || !newBranchName.trim()) return;
    try {
      const res = await apiFetch<{ branch: string }>('/api/github/branch', authToken, {
        method: 'POST',
        body: JSON.stringify({ owner, repo, new_branch: newBranchName.trim(), from_branch: branch }),
      });
      setBranch(res.branch);
      setNewBranchName('');
      setStatusMsg({ ok: true, text: `Created branch '${res.branch}'` });
      void inspectRepo();
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const createPr = async () => {
    if (!prApproved) {
      setStatusMsg({ ok: false, text: 'Check the PR approval box first.' });
      return;
    }
    try {
      const res = await apiFetch<{ number: number; html_url: string }>('/api/github/pull', authToken, {
        method: 'POST',
        body: JSON.stringify({
          owner,
          repo,
          title: prTitle.trim(),
          head: branch,
          base: 'main',
          body: prBody,
          approved: true,
        }),
      });
      setStatusMsg({ ok: true, text: `Created Pull Request #${res.number}` });
      setPrTitle('');
      setPrBody('');
      setPrApproved(false);
      void inspectRepo();
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-800">
        <div>
          <h2 className="text-xl font-semibold text-slate-100">GitHub Integration</h2>
          <p className="text-xs text-slate-400 mt-1">
            Official GitHub MCP & REST API integration using server-side <span className="font-mono">GITHUB_TOKEN</span>. Direct pushes to main/master are blocked.
          </p>
        </div>
        <button
          type="button"
          onClick={testGitHub}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
        >
          Verify GitHub Connection
        </button>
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

      {/* Repository Selection */}
      <div className="nova-surface p-4 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Owner</label>
            <input type="text" value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="turkifyy" className="nova-input font-mono text-xs" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Repository</label>
            <input type="text" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="nova-osama-ai-browser" className="nova-input font-mono text-xs" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Branch</label>
            <input type="text" value={branch} onChange={(e) => setBranch(e.target.value)} className="nova-input font-mono text-xs" />
          </div>
          <div className="flex items-end">
            <button
              type="button"
              onClick={() => inspectRepo()}
              className="w-full min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              Inspect Repository
            </button>
          </div>
        </div>

        {repos.length > 0 && (
          <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-800">
            {repos.slice(0, 8).map((r) => (
              <button
                key={r.full_name}
                type="button"
                onClick={() => {
                  const [o, n] = r.full_name.split('/');
                  setOwner(o);
                  setRepo(n);
                  setBranch(r.default_branch || 'main');
                  void inspectRepo(o, n);
                }}
                className="min-h-[40px] px-3 py-1.5 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-mono text-slate-200 cursor-pointer"
              >
                {r.full_name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Read File & Search Code */}
        <div className="nova-surface p-4 space-y-4">
          <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-sky-400" />
            <span>Targeted File Reader & Code Search</span>
          </h3>
          <div className="flex gap-2">
            <input
              type="text"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="README.md"
              className="nova-input font-mono text-xs"
            />
            <button
              type="button"
              onClick={readFile}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              Read File
            </button>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search code in repository..."
              className="nova-input text-xs"
            />
            <button
              type="button"
              onClick={runSearch}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Search className="w-3.5 h-3.5" />
              <span>Search</span>
            </button>
          </div>

          {fileContent && (
            <div className="space-y-2 pt-2 border-t border-slate-800">
              <div className="flex items-center justify-between gap-2 text-xs font-mono text-slate-400">
                <span>{fileContent.path}</span>
                {onLoadFileToWorkspace && (
                  <button
                    type="button"
                    onClick={() => onLoadFileToWorkspace(fileContent.path, fileContent.content)}
                    className="text-sky-400 hover:underline cursor-pointer"
                  >
                    Open in Workspace
                  </button>
                )}
              </div>
              <pre className="text-xs font-mono bg-slate-950 p-3 rounded-lg border border-slate-800 max-h-60 overflow-auto text-slate-200">
                {fileContent.content}
              </pre>
            </div>
          )}

          {searchHits.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-slate-800 max-h-48 overflow-y-auto">
              {searchHits.map((hit, i) => (
                <button
                  key={`${hit.path}-${i}`}
                  type="button"
                  onClick={() => setFilePath(hit.path)}
                  className="w-full text-left px-2 py-1.5 rounded hover:bg-slate-800/70 text-xs font-mono text-slate-300 block truncate cursor-pointer"
                >
                  {hit.repository}: {hit.path}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Branches, Commits & Pull Requests */}
        <div className="nova-surface p-4 space-y-4">
          <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-sky-400" />
            <span>Branches, Commits & Pull Requests</span>
          </h3>

          <div className="flex gap-2">
            <input
              type="text"
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              placeholder="feature/nova-patch"
              className="nova-input font-mono text-xs"
            />
            <button
              type="button"
              onClick={createBranch}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              Create Branch
            </button>
          </div>

          {branches.length > 0 && (
            <div className="text-xs text-slate-400 flex flex-wrap gap-3">
              {branches.slice(0, 6).map((b) => (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => setBranch(b.name)}
                  className={`font-mono cursor-pointer ${branch === b.name ? 'text-sky-400 underline' : 'text-slate-300 hover:text-white'}`}
                >
                  {b.name}
                </button>
              ))}
            </div>
          )}

          {commits.length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-slate-800 max-h-40 overflow-y-auto">
              <p className="text-xs text-slate-400 flex items-center gap-1.5">
                <GitCommit className="w-3.5 h-3.5" />
                <span>Recent Commits</span>
              </p>
              {commits.slice(0, 6).map((c) => (
                <div key={c.sha} className="text-xs flex items-center justify-between gap-2 text-slate-300">
                  <span className="truncate">{c.message}</span>
                  <span className="font-mono text-slate-500 shrink-0">{c.sha}</span>
                </div>
              ))}
            </div>
          )}

          <div className="pt-2 border-t border-slate-800 space-y-2">
            <p className="text-xs text-slate-400 flex items-center gap-1.5">
              <GitPullRequest className="w-3.5 h-3.5" />
              <span>Open Pull Requests ({pulls.length})</span>
            </p>
            {pulls.slice(0, 4).map((pr) => (
              <div key={pr.number} className="text-xs text-slate-300 flex items-center justify-between gap-2">
                <span className="truncate">#{pr.number} {pr.title}</span>
                <span className="font-mono text-slate-500 shrink-0">{pr.head} → {pr.base}</span>
              </div>
            ))}
            <div className="grid grid-cols-1 gap-2 pt-2">
              <input
                type="text"
                value={prTitle}
                onChange={(e) => setPrTitle(e.target.value)}
                placeholder="Pull Request title"
                className="nova-input text-xs"
              />
              <textarea
                rows={2}
                value={prBody}
                onChange={(e) => setPrBody(e.target.value)}
                placeholder="Summary of approved changes..."
                className="nova-input text-xs"
              />
              <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer min-h-[36px]">
                <input
                  type="checkbox"
                  checked={prApproved}
                  onChange={(e) => setPrApproved(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
                />
                <span>Approve creating PR from branch &apos;{branch}&apos; to &apos;main&apos;</span>
              </label>
              <button
                type="button"
                onClick={createPr}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                Create Pull Request
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
