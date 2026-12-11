import React, { useState } from 'react';
import {
  FileCode2,
  GitBranch,
  GitCommit,
  GitPullRequest,
  Loader2,
  Play,
  Search,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import {
  type ComposioToolItem,
  executeComposioToolClient,
  listComposioToolsClient,
} from '../lib/composio.ts';
import { ComposioConnectBar } from './ComposioConnectBar.tsx';
import {
  AlertBanner,
  Button,
  CheckboxRow,
  EmptyState,
  FormField,
  SectionHeader,
  Surface,
} from './ui/Primitives.tsx';

interface GitHubPanelProps {
  authToken: string | null;
  onLoadFileToWorkspace?: (path: string, content: string) => void;
}

export const GitHubPanel: React.FC<GitHubPanelProps> = ({ authToken, onLoadFileToWorkspace }) => {
  const [owner, setOwner] = useState('');
  const [repo, setRepo] = useState('');
  const [branch, setBranch] = useState('main');
  const [baseBranch, setBaseBranch] = useState('main');
  const [filePath, setFilePath] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');
  const [prApproved, setPrApproved] = useState(false);
  const [busyActions, setBusyActions] = useState<Record<string, boolean>>({});
  const setBusy = (key: string, val: boolean) =>
    setBusyActions((prev) => ({ ...prev, [key]: val }));
  const isBusy = (key: string) => Boolean(busyActions[key]);

  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [repos, setRepos] = useState<Array<{ full_name: string; default_branch: string; private: boolean }>>([]);
  const [branches, setBranches] = useState<Array<{ name: string; protected: boolean }>>([]);
  const [commits, setCommits] = useState<Array<{ sha: string; message: string; author: string; date: string }>>([]);
  const [pulls, setPulls] = useState<Array<{ number: number; title: string; head: string; base: string; html_url: string }>>([]);
  const [searchHits, setSearchHits] = useState<Array<{ path: string; repository: string; html_url: string }>>([]);
  const [fileContent, setFileContent] = useState<{ path: string; content: string; sha: string } | null>(null);
  const [composioTools, setComposioTools] = useState<ComposioToolItem[]>([]);
  const [composioFilter, setComposioFilter] = useState('');
  const [selectedComposioTool, setSelectedComposioTool] = useState('');
  const [composioArgsJson, setComposioArgsJson] = useState('{}');
  const [composioOutput, setComposioOutput] = useState('');
  const inspectedRepoRef = React.useRef<string>('');

  const testGitHub = async () => {
    setBusy('verify', true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{
        ok: boolean;
        via?: string;
        login?: string;
        scopes?: string[];
        mcp_server_url?: string;
        error?: string;
      }>('/api/github/test', authToken, { method: 'POST', body: '{}' });
      if (res.ok) {
        const viaTag = res.via === 'composio' ? 'Composio OAuth' : 'Token';
        setStatusMsg({
          ok: true,
          text: `Connected (${viaTag}) as ${res.login || 'authenticated user'} · Endpoint: ${res.mcp_server_url || 'GitHub'} · Scopes: ${(res.scopes || []).join(', ') || 'fine-grained'}`,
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
    } finally {
      setBusy('verify', false);
    }
  };

  const loadComposioGitHubTools = async () => {
    setBusy('composio_tools', true);
    setStatusMsg(null);
    try {
      const res = await listComposioToolsClient(authToken, 'github', composioFilter);
      setComposioTools(res.tools || []);
      if (!res.ok && res.error) {
        setStatusMsg({ ok: false, text: res.error });
      } else {
        setStatusMsg({ ok: true, text: `Loaded ${res.tools?.length || 0} Composio GitHub tools.` });
      }
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('composio_tools', false);
    }
  };

  const runComposioGitHubTool = async () => {
    const slug = selectedComposioTool.trim().toUpperCase();
    if (!slug) return;
    let parsedArgs: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(composioArgsJson.trim() || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setStatusMsg({ ok: false, text: 'Arguments must be a JSON object.' });
        return;
      }
      parsedArgs = parsed as Record<string, unknown>;
    } catch {
      setStatusMsg({ ok: false, text: 'Invalid JSON in Composio tool arguments.' });
      return;
    }
    setBusy('composio_exec', true);
    setStatusMsg(null);
    try {
      const res = await executeComposioToolClient(authToken, slug, parsedArgs);
      setComposioOutput(res.raw || res.error || JSON.stringify(res, null, 2));
      if (!res.ok && res.error) {
        setStatusMsg({ ok: false, text: res.error });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setStatusMsg({ ok: false, text: msg });
      setComposioOutput(msg);
    } finally {
      setBusy('composio_exec', false);
    }
  };

  const inspectRepo = async (targetOwner = owner, targetRepo = repo) => {
    const cleanOwner = targetOwner.trim();
    const cleanRepo = targetRepo.trim();
    if (!cleanOwner || !cleanRepo) return;
    const repoKey = `${cleanOwner}/${cleanRepo}`;
    if (inspectedRepoRef.current && inspectedRepoRef.current !== repoKey) {
      setFileContent(null);
      setSearchHits([]);
      setBranches([]);
      setCommits([]);
      setPulls([]);
    }
    setBusy('inspect', true);
    setStatusMsg(null);
    try {
      const [bRes, cRes, pRes] = await Promise.all([
        apiFetch<{ branches: Array<{ name: string; protected: boolean }> }>(
          `/api/github/branches?owner=${encodeURIComponent(cleanOwner)}&repo=${encodeURIComponent(cleanRepo)}`,
          authToken
        ),
        apiFetch<{ commits: Array<{ sha: string; message: string; author: string; date: string }> }>(
          `/api/github/commits?owner=${encodeURIComponent(cleanOwner)}&repo=${encodeURIComponent(cleanRepo)}`,
          authToken
        ),
        apiFetch<{ pulls: Array<{ number: number; title: string; head: string; base: string; html_url: string }> }>(
          `/api/github/pulls?owner=${encodeURIComponent(cleanOwner)}&repo=${encodeURIComponent(cleanRepo)}`,
          authToken
        ),
      ]);
      inspectedRepoRef.current = repoKey;
      setBranches(bRes.branches || []);
      setCommits(cRes.commits || []);
      setPulls(pRes.pulls || []);
      setStatusMsg({ ok: true, text: `Loaded ${cleanOwner}/${cleanRepo}` });
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('inspect', false);
    }
  };

  const readFile = async () => {
    const cleanOwner = owner.trim();
    const cleanRepo = repo.trim();
    const cleanPath = filePath.trim();
    if (!cleanOwner || !cleanRepo || !cleanPath) return;
    setBusy('read', true);
    setStatusMsg(null);
    try {
      const res = await apiFetch<{ path: string; content: string; sha: string }>(
        `/api/github/file?owner=${encodeURIComponent(cleanOwner)}&repo=${encodeURIComponent(cleanRepo)}&path=${encodeURIComponent(cleanPath)}&ref=${encodeURIComponent(branch.trim() || 'main')}`,
        authToken
      );
      setFileContent(res);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('read', false);
    }
  };

  const runSearch = async () => {
    if (!searchQuery.trim()) return;
    setBusy('search', true);
    setStatusMsg(null);
    try {
      const qs = new URLSearchParams({ q: searchQuery.trim() });
      const cleanOwner = owner.trim();
      const cleanRepo = repo.trim();
      if (cleanOwner && cleanRepo) {
        qs.set('owner', cleanOwner);
        qs.set('repo', cleanRepo);
      }
      const res = await apiFetch<{ items: Array<{ path: string; repository: string; html_url: string }> }>(
        `/api/github/search?${qs.toString()}`,
        authToken
      );
      setSearchHits(res.items || []);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('search', false);
    }
  };

  const createBranch = async () => {
    const cleanOwner = owner.trim();
    const cleanRepo = repo.trim();
    if (!cleanOwner || !cleanRepo || !newBranchName.trim()) return;
    setStatusMsg(null);
    setBusy('branch', true);
    try {
      const res = await apiFetch<{ branch: string }>('/api/github/branch', authToken, {
        method: 'POST',
        body: JSON.stringify({
          owner: cleanOwner,
          repo: cleanRepo,
          new_branch: newBranchName.trim(),
          from_branch: branch.trim() || baseBranch.trim() || 'main',
        }),
      });
      setBranch(res.branch);
      setNewBranchName('');
      setStatusMsg({ ok: true, text: `Created branch '${res.branch}'` });
      void inspectRepo(cleanOwner, cleanRepo);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('branch', false);
    }
  };

  const createPr = async () => {
    const cleanOwner = owner.trim();
    const cleanRepo = repo.trim();
    const cleanHead = branch.trim();
    const cleanBase = baseBranch.trim() || 'main';
    if (!cleanOwner || !cleanRepo || !prTitle.trim() || !cleanHead) {
      setStatusMsg({ ok: false, text: 'Owner, repository, branch, and Pull Request title are required.' });
      return;
    }
    if (!prApproved) {
      setStatusMsg({ ok: false, text: 'Check the PR approval box first.' });
      return;
    }
    setStatusMsg(null);
    setBusy('pr', true);
    try {
      const res = await apiFetch<{ number: number; html_url: string }>('/api/github/pull', authToken, {
        method: 'POST',
        body: JSON.stringify({
          owner: cleanOwner,
          repo: cleanRepo,
          title: prTitle.trim(),
          head: cleanHead,
          base: cleanBase,
          body: prBody,
          approved: true,
        }),
      });
      setStatusMsg({ ok: true, text: `Created Pull Request #${res.number}` });
      setPrTitle('');
      setPrBody('');
      setPrApproved(false);
      void inspectRepo(cleanOwner, cleanRepo);
    } catch (err) {
      setStatusMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy('pr', false);
    }
  };

  return (
    <div className="space-y-6">
      <SectionHeader
        title="GitHub Integration"
        description={
          <span>
            Connect GitHub via <span className="font-medium text-[var(--nova-text)]">Composio OAuth</span> (or server <span className="font-mono text-[var(--nova-text)]">GITHUB_TOKEN</span> fallback). Direct pushes to protected branches (<span className="font-mono">main</span>/<span className="font-mono">master</span>) are blocked.
          </span>
        }
        actions={
          <Button
            type="button"
            variant="primary"
            onClick={testGitHub}
            disabled={isBusy('verify')}
          >
            {isBusy('verify') ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4" />}
            <span>Verify GitHub Connection</span>
          </Button>
        }
      />

      <ComposioConnectBar
        toolkit="github"
        authToken={authToken}
        onConnectionChange={(connected) => {
          if (connected) {
            void testGitHub();
          }
        }}
      />

      {statusMsg && (
        <AlertBanner tone={statusMsg.ok ? 'success' : 'error'}>{statusMsg.text}</AlertBanner>
      )}

      {/* Repository Selection */}
      <Surface className="p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <FormField label="Owner">
            <input
              type="text"
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              placeholder="turkifyy"
              className="nova-input font-mono text-xs"
            />
          </FormField>
          <FormField label="Repository">
            <input
              type="text"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              placeholder="nova-ai-browser-"
              className="nova-input font-mono text-xs"
            />
          </FormField>
          <FormField label="Branch">
            <input
              type="text"
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              className="nova-input font-mono text-xs"
            />
          </FormField>
          <Button
            type="button"
            variant="secondary"
            onClick={() => inspectRepo()}
            disabled={!owner || !repo || isBusy('inspect')}
            className="w-full"
          >
            {isBusy('inspect') && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Inspect Repository</span>
          </Button>
        </div>

        {repos.length > 0 && (
          <div className="pt-3 border-t border-[var(--nova-border)] space-y-2">
            <div className="text-xs font-medium text-[var(--nova-text-muted)]">Accessible Repositories</div>
            <div className="flex flex-wrap gap-2">
              {repos.slice(0, 8).map((r) => (
                <button
                  key={r.full_name}
                  type="button"
                  onClick={() => {
                    const [o, n] = r.full_name.split('/');
                    const defBranch = r.default_branch || 'main';
                    setOwner(o);
                    setRepo(n);
                    setBranch(defBranch);
                    setBaseBranch(defBranch);
                    void inspectRepo(o, n);
                  }}
                  className={`min-h-[40px] px-3 py-1.5 rounded-lg border text-xs font-mono transition-colors cursor-pointer ${
                    `${owner}/${repo}` === r.full_name
                      ? 'bg-[var(--nova-surface-muted)] border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                      : 'bg-[var(--nova-bg-subtle)] hover:bg-[var(--nova-surface-muted)] border-[var(--nova-border)] text-[var(--nova-text-secondary)]'
                  }`}
                >
                  {r.full_name}
                </button>
              ))}
            </div>
          </div>
        )}
      </Surface>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Read File & Search Code */}
        <Surface className="p-4 sm:p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[var(--nova-text)] flex items-center gap-2">
            <FileCode2 className="w-4 h-4 text-[var(--nova-accent)]" />
            <span>Targeted File Reader &amp; Code Search</span>
          </h3>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
              placeholder="README.md"
              className="nova-input font-mono text-xs flex-1"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={readFile}
              disabled={!owner || !repo || !filePath || isBusy('read')}
            >
              Read File
            </Button>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search code in repository..."
              className="nova-input text-xs flex-1"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={runSearch}
              disabled={!searchQuery.trim() || isBusy('search')}
            >
              <Search className="w-3.5 h-3.5" />
              <span>Search</span>
            </Button>
          </div>

          {fileContent ? (
            <div className="space-y-2 pt-3 border-t border-[var(--nova-border)]">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[var(--nova-text-secondary)]">
                <span className="truncate">{fileContent.path}</span>
                {onLoadFileToWorkspace && (
                  <button
                    type="button"
                    onClick={() => onLoadFileToWorkspace(fileContent.path, fileContent.content)}
                    className="text-[var(--nova-accent-text)] hover:underline cursor-pointer font-sans font-medium"
                  >
                    Open in Workspace
                  </button>
                )}
              </div>
              <pre className="nova-code-block text-xs font-mono p-3 max-h-64 overflow-auto leading-relaxed">
                {fileContent.content}
              </pre>
            </div>
          ) : (
            searchHits.length === 0 && (
              <EmptyState
                title="No file loaded yet"
                description="Enter a repository file path or search term above to inspect files directly from GitHub."
              />
            )
          )}

          {searchHits.length > 0 && (
            <div className="space-y-1 pt-3 border-t border-[var(--nova-border)] max-h-48 overflow-y-auto">
              <div className="text-xs font-medium text-[var(--nova-text-muted)] pb-1">
                Search Results ({searchHits.length})
              </div>
              {searchHits.map((hit, i) => (
                <button
                  key={`${hit.path}-${i}`}
                  type="button"
                  onClick={() => setFilePath(hit.path)}
                  className="w-full min-h-[40px] text-left px-2.5 py-1.5 rounded-md hover:bg-[var(--nova-surface-muted)] text-xs font-mono text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)] block truncate cursor-pointer"
                >
                  {hit.repository}: {hit.path}
                </button>
              ))}
            </div>
          )}
        </Surface>

        {/* Branches, Commits & Pull Requests */}
        <Surface className="p-4 sm:p-5 space-y-4">
          <h3 className="text-sm font-semibold text-[var(--nova-text)] flex items-center gap-2">
            <GitBranch className="w-4 h-4 text-[var(--nova-accent)]" />
            <span>Branches, Commits &amp; Pull Requests</span>
          </h3>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              placeholder="feature/nova-patch"
              className="nova-input font-mono text-xs flex-1"
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={createBranch}
              disabled={!owner || !repo || !newBranchName.trim() || isBusy('branch')}
            >
              Create Branch
            </Button>
          </div>

          {branches.length > 0 && (
            <div className="text-xs flex flex-wrap gap-x-3 gap-y-1.5 pt-1">
              {branches.slice(0, 6).map((b) => (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => setBranch(b.name)}
                  className={`font-mono py-1 cursor-pointer transition-colors ${
                    branch === b.name
                      ? 'text-[var(--nova-accent-text)] font-semibold underline underline-offset-4'
                      : 'text-[var(--nova-text-secondary)] hover:text-[var(--nova-text)]'
                  }`}
                >
                  {b.name}
                </button>
              ))}
            </div>
          )}

          {commits.length > 0 && (
            <div className="space-y-1.5 pt-3 border-t border-[var(--nova-border)] max-h-40 overflow-y-auto">
              <p className="text-xs font-medium text-[var(--nova-text-muted)] flex items-center gap-1.5">
                <GitCommit className="w-3.5 h-3.5" />
                <span>Recent Commits</span>
              </p>
              {commits.slice(0, 6).map((c) => (
                <div
                  key={c.sha}
                  className="text-xs flex items-center justify-between gap-2 text-[var(--nova-text-secondary)] py-0.5"
                >
                  <span className="truncate">{c.message}</span>
                  <span className="font-mono text-[var(--nova-text-muted)] shrink-0 tabular-nums">{c.sha}</span>
                </div>
              ))}
            </div>
          )}

          <div className="pt-3 border-t border-[var(--nova-border)] space-y-3">
            <p className="text-xs font-medium text-[var(--nova-text-muted)] flex items-center gap-1.5">
              <GitPullRequest className="w-3.5 h-3.5" />
              <span>Open Pull Requests ({pulls.length})</span>
            </p>
            {pulls.slice(0, 4).map((pr) => (
              <div
                key={pr.number}
                className="text-xs text-[var(--nova-text-secondary)] flex items-center justify-between gap-2"
              >
                <span className="truncate">
                  #{pr.number} {pr.title}
                </span>
                <span className="font-mono text-[var(--nova-text-muted)] shrink-0">
                  {pr.head} → {pr.base}
                </span>
              </div>
            ))}

            <div className="grid grid-cols-1 gap-2.5 pt-1">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={prTitle}
                  onChange={(e) => setPrTitle(e.target.value)}
                  placeholder="Pull Request title"
                  className="nova-input text-xs sm:col-span-2"
                />
                <input
                  type="text"
                  value={baseBranch}
                  onChange={(e) => setBaseBranch(e.target.value)}
                  placeholder="Base branch (main)"
                  aria-label="Pull Request base branch"
                  className="nova-input font-mono text-xs"
                />
              </div>
              <textarea
                rows={2}
                value={prBody}
                onChange={(e) => setPrBody(e.target.value)}
                placeholder="Summary of approved changes..."
                className="nova-input text-xs"
              />
              <CheckboxRow
                checked={prApproved}
                onChange={setPrApproved}
                label={`Approve creating PR from '${branch}' to '${baseBranch.trim() || 'main'}'`}
              />
              <Button
                type="button"
                variant="primary"
                onClick={createPr}
                disabled={isBusy('pr') || !owner.trim() || !repo.trim() || !prTitle.trim() || !prApproved}
              >
                Create Pull Request
              </Button>
            </div>
          </div>
        </Surface>
      </div>

      {/* Composio GitHub Toolkit Runner */}
      <Surface className="p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--nova-text)] flex items-center gap-2">
            <Wrench className="w-4 h-4 text-[var(--nova-accent)]" />
            <span>Composio GitHub Toolkit Actions</span>
          </h3>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={loadComposioGitHubTools}
            disabled={isBusy('composio_tools')}
          >
            {isBusy('composio_tools') && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Load Composio Tools</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2.5">
            <input
              type="text"
              value={composioFilter}
              onChange={(e) => setComposioFilter(e.target.value)}
              placeholder="Search GitHub tools (e.g. issues, pull, workflow)..."
              className="nova-input text-xs"
            />
            {composioTools.length === 0 ? (
              <EmptyState
                title="No Composio GitHub tools loaded"
                description="Click 'Load Composio Tools' to inspect available GITHUB_* toolkit actions."
              />
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
                {composioTools
                  .filter(
                    (t) =>
                      !composioFilter.trim() ||
                      t.slug.toLowerCase().includes(composioFilter.trim().toLowerCase()) ||
                      t.description.toLowerCase().includes(composioFilter.trim().toLowerCase())
                  )
                  .slice(0, 30)
                  .map((tool) => (
                    <button
                      key={tool.slug}
                      type="button"
                      onClick={() => setSelectedComposioTool(tool.slug)}
                      className={`w-full text-left p-2.5 rounded-lg border transition-colors cursor-pointer ${
                        selectedComposioTool === tool.slug
                          ? 'bg-[var(--nova-surface-muted)] border-[var(--nova-border-strong)] text-[var(--nova-text)]'
                          : 'bg-[var(--nova-bg-subtle)] border-[var(--nova-border)] text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]/60'
                      }`}
                    >
                      <div className="font-mono text-xs font-medium text-[var(--nova-text)]">{tool.slug}</div>
                      {tool.description && (
                        <div className="text-[11px] text-[var(--nova-text-muted)] mt-0.5 line-clamp-2">
                          {tool.description}
                        </div>
                      )}
                    </button>
                  ))}
              </div>
            )}
          </div>

          <div className="space-y-3">
            <FormField label="Composio Tool Slug">
              <input
                type="text"
                value={selectedComposioTool}
                onChange={(e) => setSelectedComposioTool(e.target.value)}
                placeholder="GITHUB_LIST_ISSUES_ASSIGNED_TO_AUTHENTICATED_USER"
                className="nova-input font-mono text-xs"
              />
            </FormField>
            <FormField label="Arguments (JSON)">
              <textarea
                rows={4}
                value={composioArgsJson}
                onChange={(e) => setComposioArgsJson(e.target.value)}
                className="nova-input font-mono text-xs"
              />
            </FormField>
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={runComposioGitHubTool}
              disabled={!selectedComposioTool.trim() || isBusy('composio_exec')}
            >
              {isBusy('composio_exec') ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              <span>Execute GitHub Action</span>
            </Button>
            {composioOutput && (
              <pre className="nova-code-block text-xs font-mono p-3 max-h-56 overflow-auto leading-relaxed">
                {composioOutput}
              </pre>
            )}
          </div>
        </div>
      </Surface>
    </div>
  );
};
