import React, { useEffect, useRef, useState } from 'react';
import {
  FileDiff,
  FolderOpen,
  Loader2,
  Play,
  Search,
  ShieldCheck,
  Terminal,
} from 'lucide-react';
import type { PatchPreview } from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';
import {
  AlertBanner,
  Button,
  CheckboxRow,
  EmptyState,
  FormField,
  SectionHeader,
  Surface,
} from './ui/Primitives.tsx';

interface WorkspacePatchesPanelProps {
  authToken: string | null;
  section: 'code_workspace' | 'apply_patches';
  stagedPatch: string;
  onStagedPatchChange: (patch: string) => void;
  stagedShaMap: Record<string, string>;
  onStagedShaMapChange: (map: Record<string, string>) => void;
  onJumpToPatches: () => void;
  externalFileRequest?: { path: string; content: string; sha256?: string } | null;
}

export const WorkspacePatchesPanel: React.FC<WorkspacePatchesPanelProps> = ({
  authToken,
  section,
  stagedPatch,
  onStagedPatchChange,
  stagedShaMap,
  onStagedShaMapChange,
  onJumpToPatches,
  externalFileRequest,
}) => {
  const [files, setFiles] = useState<Array<{ path: string; size: number }>>([]);
  const [filterText, setFilterText] = useState('');
  const [selectedPath, setSelectedPath] = useState('');
  const [editorText, setEditorText] = useState('');
  const [fileSha, setFileSha] = useState('');
  const [preview, setPreview] = useState<PatchPreview | null>(null);
  const [approved, setApproved] = useState(false);
  const [runCheckAfter, setRunCheckAfter] = useState('');
  const [resultBanner, setResultBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [checkOutput, setCheckOutput] = useState<{ ok: boolean; command: string; output: string } | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [commandInput, setCommandInput] = useState('');
  const lastAutoPreviewRef = useRef<string>('');

  const refreshWorkspaceFiles = async () => {
    try {
      const res = await apiFetch<{ files: Array<{ path: string; size: number }> }>(
        '/api/workspace/files',
        authToken
      );
      setFiles(res.files || []);
    } catch {
      // Ignore refresh failure
    }
  };

  useEffect(() => {
    void refreshWorkspaceFiles();
  }, [authToken]);

  useEffect(() => {
    if (externalFileRequest) {
      setSelectedPath(externalFileRequest.path);
      setEditorText(externalFileRequest.content);
      setFileSha(externalFileRequest.sha256 || '');
      setResultBanner(null);
      setPreview(null);
      setApproved(false);
    }
  }, [externalFileRequest]);

  const openWorkspaceFile = async (relPath: string, preserveBanner = false) => {
    try {
      const res = await apiFetch<{ path: string; content: string; sha256: string }>(
        `/api/workspace/file?path=${encodeURIComponent(relPath)}`,
        authToken
      );
      setSelectedPath(res.path);
      setEditorText(res.content);
      setFileSha(res.sha256);
      if (!preserveBanner) setResultBanner(null);
    } catch (err) {
      if (!preserveBanner) {
        setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
      }
    }
  };

  const generateDiff = async () => {
    if (!selectedPath) return;
    setBusyAction('diff');
    try {
      const res = await apiFetch<{ patch_text: string; preview: PatchPreview }>(
        '/api/patches/diff',
        authToken,
        {
          method: 'POST',
          body: JSON.stringify({ path: selectedPath, updated_content: editorText }),
        }
      );
      onStagedPatchChange(res.patch_text);
      if (fileSha) {
        onStagedShaMapChange({ ...stagedShaMap, [selectedPath]: fileSha });
      }
      setPreview(res.preview);
      setApproved(false);
      if (!res.patch_text.trim()) {
        setResultBanner({ ok: true, text: 'No differences detected against workspace file.' });
      } else {
        setResultBanner({
          ok: true,
          text: `Generated unified diff (+${res.preview.total_additions} / -${res.preview.total_deletions}). Review in Apply Patches.`,
        });
        onJumpToPatches();
      }
    } catch (err) {
      setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const validateAndPreview = async () => {
    if (!stagedPatch.trim()) return;
    lastAutoPreviewRef.current = stagedPatch;
    setResultBanner(null);
    setPreview(null);
    setBusyAction('preview');
    try {
      const res = await apiFetch<PatchPreview>('/api/patches/preview', authToken, {
        method: 'POST',
        body: JSON.stringify({
          patch_text: stagedPatch,
          expected_sha256: Object.keys(stagedShaMap).length > 0 ? stagedShaMap : undefined,
        }),
      });
      setPreview(res);
      setResultBanner({
        ok: true,
        text: `Validated (${res.validation_method}): ${res.files.length} file(s), +${res.total_additions} / -${res.total_deletions} lines.`,
      });
    } catch (err) {
      setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  useEffect(() => {
    if (section !== 'apply_patches' || !authToken || !stagedPatch.trim()) return;
    if (lastAutoPreviewRef.current === stagedPatch) return;
    void validateAndPreview();
  }, [section, authToken, stagedPatch]);

  const applyApprovedPatch = async () => {
    if (!approved) {
      setResultBanner({ ok: false, text: 'Explicit approval checkbox must be checked before applying.' });
      return;
    }
    setBusyAction('apply');
    try {
      const res = await apiFetch<{
        applied: boolean;
        files_changed: string[];
        check_result?: { ok: boolean; command: string; stdout: string; stderr: string };
      }>('/api/patches/apply', authToken, {
        method: 'POST',
        body: JSON.stringify({
          patch_text: stagedPatch,
          approved: true,
          expected_sha256: Object.keys(stagedShaMap).length > 0 ? stagedShaMap : undefined,
          run_check: runCheckAfter || undefined,
        }),
      });
      setApproved(false);
      lastAutoPreviewRef.current = '';
      onStagedPatchChange('');
      onStagedShaMapChange({});
      setPreview(null);
      setResultBanner({
        ok: true,
        text: `Applied patch to: ${res.files_changed.join(', ')}`,
      });
      if (res.check_result) {
        setCheckOutput({
          ok: res.check_result.ok,
          command: res.check_result.command,
          output: [res.check_result.stdout, res.check_result.stderr].filter(Boolean).join('\n'),
        });
      }
      await refreshWorkspaceFiles();
      if (selectedPath && res.files_changed.includes(selectedPath)) {
        await openWorkspaceFile(selectedPath, true);
      }
    } catch (err) {
      setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const autoApplyPatchNow = async (opts: { fromEditor?: boolean } = {}) => {
    const isFromEditor = Boolean(opts.fromEditor);
    if (isFromEditor && !selectedPath) return;
    if (!isFromEditor && !stagedPatch.trim()) return;

    setBusyAction('auto_apply');
    setResultBanner(null);
    try {
      const payload = isFromEditor
        ? {
            auto_apply: true,
            path: selectedPath,
            updated_content: editorText,
            expected_sha256: fileSha ? { [selectedPath]: fileSha } : undefined,
          }
        : {
            auto_apply: true,
            patch_text: stagedPatch,
            expected_sha256: Object.keys(stagedShaMap).length > 0 ? stagedShaMap : undefined,
            run_check: runCheckAfter || undefined,
          };

      const res = await apiFetch<{
        applied: boolean;
        validated?: boolean;
        no_changes?: boolean;
        validation_method?: string;
        files_changed: string[];
        total_additions?: number;
        total_deletions?: number;
        after_sha256?: Record<string, string>;
        check_result?: { ok: boolean; command: string; stdout: string; stderr: string };
      }>('/api/patches/apply', authToken, {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (res.no_changes) {
        setResultBanner({ ok: true, text: 'Validated successfully: no differences detected against disk.' });
      } else {
        setApproved(false);
        if (!isFromEditor) {
          lastAutoPreviewRef.current = '';
          onStagedPatchChange('');
        }
        onStagedShaMapChange({});
        setPreview(null);
        const diffStats =
          res.total_additions !== undefined && res.total_deletions !== undefined
            ? ` (+${res.total_additions} / -${res.total_deletions})`
            : '';
        setResultBanner({
          ok: true,
          text: `Validated (${res.validation_method || 'verified'}) & applied patch to: ${res.files_changed.join(', ')}${diffStats}`,
        });
      }

      if (res.check_result) {
        setCheckOutput({
          ok: res.check_result.ok,
          command: res.check_result.command,
          output: [res.check_result.stdout, res.check_result.stderr].filter(Boolean).join('\n'),
        });
      }
      await refreshWorkspaceFiles();
      if (selectedPath && (isFromEditor || res.files_changed.includes(selectedPath))) {
        await openWorkspaceFile(selectedPath, true);
      }
    } catch (err) {
      setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const runCheck = async (checkName: string) => {
    setBusyAction(checkName);
    try {
      const res = await apiFetch<{ ok: boolean; command: string; stdout: string; stderr: string }>(
        '/api/workspace/check',
        authToken,
        { method: 'POST', body: JSON.stringify({ check_name: checkName }) }
      );
      setCheckOutput({
        ok: res.ok,
        command: res.command,
        output: [res.stdout, res.stderr].filter(Boolean).join('\n'),
      });
    } catch (err) {
      setCheckOutput({
        ok: false,
        command: checkName,
        output: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const runWorkspaceCommand = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cmd = commandInput.trim();
    if (!cmd) return;
    setBusyAction('command');
    try {
      const res = await apiFetch<{
        ok: boolean;
        command: string;
        exit_code: number;
        timed_out?: boolean;
        stdout: string;
        stderr: string;
      }>('/api/workspace/command', authToken, {
        method: 'POST',
        body: JSON.stringify({ command: cmd }),
      });
      const combined = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
      setCheckOutput({
        ok: res.ok,
        command: `${res.command} (exit ${res.exit_code})`,
        output: combined || (res.timed_out ? 'Command timed out.' : `(exited with code ${res.exit_code})`),
      });
    } catch (err) {
      setCheckOutput({
        ok: false,
        command: cmd,
        output: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  };

  const filteredFiles = files.filter((f) => f.path.toLowerCase().includes(filterText.toLowerCase()));

  if (section === 'code_workspace') {
    return (
      <div className="space-y-6">
        <SectionHeader
          title="Code Workspace"
          description="Inspect repository files, draft edits, generate SHA-256-guarded unified diffs, and run verification checks."
          actions={
            <div className="flex flex-wrap gap-2">
              {(['unittest', 'py_compile', 'tsc'] as const).map((chk) => (
                <Button
                  key={chk}
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => runCheck(chk)}
                  disabled={busyAction === chk}
                >
                  {busyAction === chk ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--nova-accent)]" />
                  ) : (
                    <Play className="w-3.5 h-3.5 text-[var(--nova-accent)]" />
                  )}
                  <span className="font-mono">{chk}</span>
                </Button>
              ))}
            </div>
          }
        />

        {resultBanner && (
          <AlertBanner tone={resultBanner.ok ? 'success' : 'error'}>{resultBanner.text}</AlertBanner>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <Surface className="p-3 space-y-2.5 max-h-[560px] flex flex-col">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--nova-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="Filter workspace files..."
                className="nova-input pl-9 text-xs"
              />
            </div>

            <div className="overflow-y-auto space-y-0.5 flex-1 pr-0.5">
              {filteredFiles.map((f) => {
                const active = selectedPath === f.path;
                return (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => openWorkspaceFile(f.path)}
                    className={`w-full min-h-[40px] text-left px-2.5 py-1.5 rounded-md text-xs font-mono flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                      active
                        ? 'bg-[var(--nova-surface-muted)] text-[var(--nova-text)] border border-[var(--nova-border-strong)]'
                        : 'text-[var(--nova-text-secondary)] hover:bg-[var(--nova-surface-muted)]/60 border border-transparent'
                    }`}
                  >
                    <span className="truncate">{f.path}</span>
                    <span className="text-[var(--nova-text-muted)] shrink-0 tabular-nums">{f.size}B</span>
                  </button>
                );
              })}
            </div>
          </Surface>

          <Surface className="lg:col-span-2 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--nova-border)]">
              <span className="text-xs font-mono text-[var(--nova-text)] flex items-center gap-2 min-w-0">
                <FolderOpen className="w-4 h-4 text-[var(--nova-accent)] shrink-0" />
                <span className="truncate">{selectedPath || 'Select a file from the workspace tree'}</span>
              </span>
              {fileSha && (
                <span className="text-xs font-mono text-[var(--nova-text-muted)] tabular-nums">
                  sha256: {fileSha.slice(0, 12)}
                </span>
              )}
            </div>

            <textarea
              rows={16}
              value={editorText}
              onChange={(e) => setEditorText(e.target.value)}
              disabled={!selectedPath}
              className="nova-input font-mono text-xs leading-relaxed"
            />

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <Button
                  type="button"
                  variant="primary"
                  onClick={() => autoApplyPatchNow({ fromEditor: true })}
                  disabled={!selectedPath || busyAction !== null}
                >
                  {busyAction === 'auto_apply' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4" />
                  )}
                  <span>Validate &amp; Apply to Disk</span>
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={generateDiff}
                  disabled={!selectedPath || busyAction !== null}
                >
                  {busyAction === 'diff' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileDiff className="w-4 h-4" />}
                  <span>Generate Unified Diff</span>
                </Button>
              </div>
              <span className="text-xs text-[var(--nova-text-muted)]">
                Validate against SHA-256 &amp; apply directly, or generate a diff for manual inspection.
              </span>
            </div>
          </Surface>
        </div>

        <Surface className="p-4 space-y-2.5">
          <form onSubmit={runWorkspaceCommand} className="flex flex-col sm:flex-row sm:items-center gap-2.5">
            <div className="relative flex-1">
              <Terminal className="w-3.5 h-3.5 text-[var(--nova-text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder="Run command in workspace (e.g. node -v, python3 --version, git status)..."
                className="nova-input pl-9 font-mono text-xs"
              />
            </div>
            <Button
              type="submit"
              variant="secondary"
              disabled={!commandInput.trim() || busyAction === 'command'}
            >
              {busyAction === 'command' ? (
                <Loader2 className="w-4 h-4 animate-spin text-[var(--nova-accent)]" />
              ) : (
                <Terminal className="w-4 h-4 text-[var(--nova-accent)]" />
              )}
              <span>Ran command</span>
            </Button>
          </form>
        </Surface>

        {checkOutput && (
          <Surface className="p-4 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono text-[var(--nova-text)]">{checkOutput.command}</span>
              <span className={checkOutput.ok ? 'text-[var(--nova-success-fg)] font-medium' : 'text-[var(--nova-error-fg)] font-medium'}>
                {checkOutput.ok ? 'Passed' : 'Failed'}
              </span>
            </div>
            <pre className="nova-code-block text-xs font-mono p-3 max-h-56 overflow-auto leading-relaxed">
              {checkOutput.output || '(no output)'}
            </pre>
          </Surface>
        )}
      </div>
    );
  }

  // Apply Patches Section
  return (
    <div className="space-y-6">
      <SectionHeader
        title="Apply Patches"
        description={
          <span>
            Preview unified diffs line by line, validate against workspace files or <span className="font-mono text-[var(--nova-text)]">git apply --check</span>, and approve explicitly before writing changes.
          </span>
        }
      />

      {resultBanner && (
        <AlertBanner tone={resultBanner.ok ? 'success' : 'error'}>{resultBanner.text}</AlertBanner>
      )}

      <Surface className="p-4 sm:p-5 space-y-4">
        <FormField label="Unified Diff Patch">
          <textarea
            rows={10}
            value={stagedPatch}
            onChange={(e) => {
              onStagedPatchChange(e.target.value);
              lastAutoPreviewRef.current = e.target.value;
              setPreview(null);
              setApproved(false);
              setResultBanner(null);
            }}
            placeholder={'--- a/path/to/file\n+++ b/path/to/file\n@@ -1,3 +1,3 @@...'}
            className="nova-input font-mono text-xs leading-relaxed"
          />
        </FormField>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <Button
            type="button"
            variant="primary"
            onClick={() => autoApplyPatchNow()}
            disabled={!stagedPatch.trim() || busyAction !== null}
          >
            {busyAction === 'auto_apply' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <ShieldCheck className="w-4 h-4" />
            )}
            <span>Validate &amp; Apply Now</span>
          </Button>

          <Button
            type="button"
            variant="secondary"
            onClick={validateAndPreview}
            disabled={!stagedPatch.trim() || busyAction !== null}
          >
            {busyAction === 'preview' ? (
              <Loader2 className="w-4 h-4 animate-spin text-[var(--nova-accent)]" />
            ) : (
              <FileDiff className="w-4 h-4 text-[var(--nova-accent)]" />
            )}
            <span>Validate &amp; Preview Diff</span>
          </Button>

          <select
            value={runCheckAfter}
            onChange={(e) => setRunCheckAfter(e.target.value)}
            aria-label="Post-apply check"
            className="nova-input sm:w-auto text-xs"
          >
            <option value="">No post-apply check</option>
            <option value="unittest">Run unittest after apply</option>
            <option value="py_compile">Run py_compile after apply</option>
            <option value="tsc">Run tsc --noEmit after apply</option>
          </select>
        </div>
      </Surface>

      {preview && preview.files.length > 0 ? (
        <div className="space-y-4">
          {preview.files.map((file) => (
            <Surface key={file.path} className="overflow-hidden">
              <div className="px-4 py-2.5 bg-[var(--nova-surface-muted)] border-b border-[var(--nova-border)] flex items-center justify-between gap-3 text-xs font-mono">
                <span className="text-[var(--nova-text)] truncate">{file.path}</span>
                <span className="tabular-nums shrink-0">
                  <span className="text-[var(--nova-success-fg)]">+{file.additions}</span>
                  <span className="text-[var(--nova-text-muted)] mx-1.5">/</span>
                  <span className="text-[var(--nova-error-fg)]">-{file.deletions}</span>
                </span>
              </div>
              <div className="p-3 bg-[var(--nova-code-bg)] font-mono text-xs overflow-x-auto space-y-2">
                {file.hunks.map((hunk, hIdx) => (
                  <div key={hIdx}>
                    <div className="text-[var(--nova-accent-text)] py-1">{hunk.header}</div>
                    {hunk.lines.map((line, lIdx) => (
                      <div
                        key={lIdx}
                        className={`px-2 py-0.5 whitespace-pre rounded-xs ${
                          line.type === 'add'
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : line.type === 'del'
                              ? 'bg-red-500/12 text-red-700 dark:text-red-300'
                              : 'text-[var(--nova-text-secondary)]'
                        }`}
                      >
                        {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
                        {line.text}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </Surface>
          ))}

          <Surface className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <CheckboxRow
              checked={approved}
              onChange={setApproved}
              label="I reviewed this diff and approve applying changes to the workspace."
            />
            <Button
              type="button"
              variant="success"
              onClick={applyApprovedPatch}
              disabled={!approved || busyAction !== null}
            >
              {busyAction === 'apply' && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>Approve &amp; Apply Patch</span>
            </Button>
          </Surface>
        </div>
      ) : (
        !preview && (
          <Surface className="p-4">
            <EmptyState
              icon={<FileDiff className="w-5 h-5" />}
              title="No patch preview loaded"
              description="Paste a unified diff above or generate one from Code Workspace, then validate before applying."
            />
          </Surface>
        )
      )}

      {checkOutput && (
        <Surface className="p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono text-[var(--nova-text)]">{checkOutput.command}</span>
            <span className={checkOutput.ok ? 'text-[var(--nova-success-fg)] font-medium' : 'text-[var(--nova-error-fg)] font-medium'}>
              {checkOutput.ok ? 'Passed' : 'Failed'}
            </span>
          </div>
          <pre className="nova-code-block text-xs font-mono p-3 max-h-56 overflow-auto leading-relaxed">
            {checkOutput.output || '(no output)'}
          </pre>
        </Surface>
      )}
    </div>
  );
};
