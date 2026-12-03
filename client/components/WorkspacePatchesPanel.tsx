import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileDiff, FolderOpen, Play, ShieldCheck, XCircle } from 'lucide-react';
import type { PatchPreview } from '../../shared/config.ts';
import { apiFetch } from '../lib/api.ts';

interface WorkspacePatchesPanelProps {
  authToken: string | null;
  section: 'code_workspace' | 'apply_patches';
  stagedPatch: string;
  onStagedPatchChange: (patch: string) => void;
  stagedShaMap: Record<string, string>;
  onStagedShaMapChange: (map: Record<string, string>) => void;
  onJumpToPatches: () => void;
  externalFileRequest?: { path: string; content: string } | null;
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

  useEffect(() => {
    apiFetch<{ files: Array<{ path: string; size: number }> }>('/api/workspace/files', authToken)
      .then((res) => setFiles(res.files || []))
      .catch(() => {});
  }, [authToken]);

  useEffect(() => {
    if (externalFileRequest) {
      setSelectedPath(externalFileRequest.path);
      setEditorText(externalFileRequest.content);
      setFileSha('');
    }
  }, [externalFileRequest]);

  const openWorkspaceFile = async (relPath: string) => {
    try {
      const res = await apiFetch<{ path: string; content: string; sha256: string }>(
        `/api/workspace/file?path=${encodeURIComponent(relPath)}`,
        authToken
      );
      setSelectedPath(res.path);
      setEditorText(res.content);
      setFileSha(res.sha256);
      setResultBanner(null);
    } catch (err) {
      setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const generateDiff = async () => {
    if (!selectedPath) return;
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
    }
  };

  const validateAndPreview = async () => {
    setResultBanner(null);
    setPreview(null);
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
    }
  };

  const applyApprovedPatch = async () => {
    if (!approved) {
      setResultBanner({ ok: false, text: 'Explicit approval checkbox must be checked before applying.' });
      return;
    }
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
      setResultBanner({
        ok: true,
        text: `Applied patch to: ${res.files_changed.join(', ')}`,
      });
      if (res.check_result) {
        setCheckOutput({
          ok: res.check_result.ok,
          command: res.check_result.command,
          output: res.check_result.stdout || res.check_result.stderr,
        });
      }
    } catch (err) {
      setResultBanner({ ok: false, text: err instanceof Error ? err.message : String(err) });
    }
  };

  const runCheck = async (checkName: string) => {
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
    }
  };

  const filteredFiles = files.filter((f) => f.path.toLowerCase().includes(filterText.toLowerCase()));

  if (section === 'code_workspace') {
    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-4 border-b border-slate-800">
          <div>
            <h2 className="text-xl font-semibold text-slate-100">Code Workspace</h2>
            <p className="text-xs text-slate-400 mt-1">
              Inspect repository files, propose edits, generate unified diffs, and run workspace checks.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {(['unittest', 'py_compile', 'tsc'] as const).map((chk) => (
              <button
                key={chk}
                type="button"
                onClick={() => runCheck(chk)}
                className="min-h-[40px] px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-mono text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 text-sky-400" />
                <span>Run {chk}</span>
              </button>
            ))}
          </div>
        </div>

        {resultBanner && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
              resultBanner.ok
                ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
                : 'bg-red-950/30 border-red-800/60 text-red-200'
            }`}
          >
            {resultBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
            <span>{resultBanner.text}</span>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="nova-surface p-3 space-y-2 max-h-[540px] flex flex-col">
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter workspace files..."
              className="nova-input text-xs"
            />
            <div className="overflow-y-auto space-y-1 flex-1">
              {filteredFiles.map((f) => (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => openWorkspaceFile(f.path)}
                  className={`w-full text-left px-2.5 py-2 rounded text-xs font-mono flex items-center justify-between gap-2 cursor-pointer ${
                    selectedPath === f.path ? 'bg-sky-950/60 text-sky-300' : 'text-slate-300 hover:bg-slate-800/60'
                  }`}
                >
                  <span className="truncate">{f.path}</span>
                  <span className="text-slate-500 shrink-0 tabular-nums">{f.size}B</span>
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-2 nova-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-mono text-slate-300 flex items-center gap-1.5">
                <FolderOpen className="w-4 h-4 text-sky-400" />
                <span>{selectedPath || 'Select a file from the workspace tree'}</span>
              </span>
              {fileSha && <span className="text-xs font-mono text-slate-500">sha256: {fileSha.slice(0, 12)}</span>}
            </div>
            <textarea
              rows={16}
              value={editorText}
              onChange={(e) => setEditorText(e.target.value)}
              disabled={!selectedPath}
              className="nova-input font-mono text-xs leading-relaxed"
            />
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={generateDiff}
                disabled={!selectedPath}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
              >
                <FileDiff className="w-4 h-4" />
                <span>Generate Unified Diff</span>
              </button>
            </div>
          </div>
        </div>

        {checkOutput && (
          <div className="nova-surface p-4 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-mono text-slate-300">{checkOutput.command}</span>
              <span className={checkOutput.ok ? 'text-emerald-400' : 'text-red-400'}>
                {checkOutput.ok ? 'Passed' : 'Failed'}
              </span>
            </div>
            <pre className="text-xs font-mono bg-slate-950 p-3 rounded-lg border border-slate-800 max-h-56 overflow-auto text-slate-200">
              {checkOutput.output || '(no output)'}
            </pre>
          </div>
        )}
      </div>
    );
  }

  // Apply Patches Section
  return (
    <div className="space-y-6">
      <div className="pb-4 border-b border-slate-800">
        <h2 className="text-xl font-semibold text-slate-100">Apply Patches</h2>
        <p className="text-xs text-slate-400 mt-1">
          Preview unified diffs line by line, validate against workspace files or <span className="font-mono">git apply --check</span>, and approve explicitly before writing changes.
        </p>
      </div>

      {resultBanner && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            resultBanner.ok
              ? 'bg-emerald-950/30 border-emerald-800/60 text-emerald-200'
              : 'bg-red-950/30 border-red-800/60 text-red-200'
          }`}
        >
          {resultBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <XCircle className="w-4 h-4 shrink-0" />}
          <span>{resultBanner.text}</span>
        </div>
      )}

      <div className="nova-surface p-4 space-y-4">
        <label className="block text-xs text-slate-400">Unified Diff Patch</label>
        <textarea
          rows={10}
          value={stagedPatch}
          onChange={(e) => {
            onStagedPatchChange(e.target.value);
            setApproved(false);
          }}
          placeholder="--- a/path/to/file&#10;+++ b/path/to/file&#10;@@ -1,3 +1,3 @@..."
          className="nova-input font-mono text-xs"
        />

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={validateAndPreview}
            disabled={!stagedPatch.trim()}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100 text-sm font-medium inline-flex items-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4 text-sky-400" />
            <span>Validate &amp; Preview Diff</span>
          </button>

          <select
            value={runCheckAfter}
            onChange={(e) => setRunCheckAfter(e.target.value)}
            className="nova-input w-auto text-xs"
          >
            <option value="">No post-apply check</option>
            <option value="unittest">Run unittest after apply</option>
            <option value="py_compile">Run py_compile after apply</option>
            <option value="tsc">Run tsc --noEmit after apply</option>
          </select>
        </div>
      </div>

      {preview && preview.files.length > 0 && (
        <div className="space-y-4">
          {preview.files.map((file) => (
            <div key={file.path} className="nova-surface overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-900/90 border-b border-slate-800 flex items-center justify-between text-xs font-mono">
                <span className="text-slate-200">{file.path}</span>
                <span className="tabular-nums">
                  <span className="text-emerald-400">+{file.additions}</span>
                  <span className="text-slate-600 mx-1.5">/</span>
                  <span className="text-red-400">-{file.deletions}</span>
                </span>
              </div>
              <div className="p-3 bg-slate-950 font-mono text-xs overflow-x-auto space-y-2">
                {file.hunks.map((hunk, hIdx) => (
                  <div key={hIdx}>
                    <div className="text-sky-400 py-1">{hunk.header}</div>
                    {hunk.lines.map((line, lIdx) => (
                      <div
                        key={lIdx}
                        className={`px-2 whitespace-pre ${
                          line.type === 'add'
                            ? 'bg-emerald-950/40 text-emerald-300'
                            : line.type === 'del'
                              ? 'bg-red-950/40 text-red-300'
                              : 'text-slate-400'
                        }`}
                      >
                        {line.type === 'add' ? '+ ' : line.type === 'del' ? '- ' : '  '}
                        {line.text}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>
          ))}

          <div className="nova-surface p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <label className="flex items-center gap-3 text-sm text-slate-200 cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={approved}
                onChange={(e) => setApproved(e.target.checked)}
                className="h-4 w-4 rounded border-slate-600 bg-slate-900 text-sky-500"
              />
              <span>I reviewed this diff and approve applying changes to the workspace.</span>
            </label>
            <button
              type="button"
              onClick={applyApprovedPatch}
              disabled={!approved}
              className="min-h-[44px] px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-sm font-medium whitespace-nowrap shrink-0 cursor-pointer"
            >
              Approve &amp; Apply Patch
            </button>
          </div>
        </div>
      )}

      {checkOutput && (
        <div className="nova-surface p-4 space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono text-slate-300">{checkOutput.command}</span>
            <span className={checkOutput.ok ? 'text-emerald-400' : 'text-red-400'}>
              {checkOutput.ok ? 'Passed' : 'Failed'}
            </span>
          </div>
          <pre className="text-xs font-mono bg-slate-950 p-3 rounded-lg border border-slate-800 max-h-56 overflow-auto text-slate-200">
            {checkOutput.output || '(no output)'}
          </pre>
        </div>
      )}
    </div>
  );
};
