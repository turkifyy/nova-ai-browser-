"""
NOVA AI Browser — Apply Patches & Code Workspace Manager.
Supports targeted file reading, unified diff generation, preview with exact
added/removed lines, `git apply --check` validation (or SHA-256 fallback),
and strict explicit-approval application without direct main-branch pushes.
"""

import difflib
import hashlib
import os
import re
import shutil
import signal
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


SENSITIVE_FILENAMES = {".env", ".env.local", ".env.production", "id_rsa", "id_ed25519"}
IGNORED_DIRS = {".git", ".nova-data", "node_modules", "__pycache__", "dist", ".venv", "venv"}
ALLOWED_CHECK_COMMANDS = {
    "unittest": ["python3", "-m", "unittest", "discover", "-s", "backend/tests", "-p", "test_nova_*.py"],
    "py_compile": ["python3", "-m", "py_compile", "backend/nova_api.py", "backend/nova_diag.py"],
    "tsc": ["npx", "tsc", "--noEmit"],
    "lint": ["npm", "run", "lint"],
    "build": ["npm", "run", "build"],
}


class PatchValidationError(ValueError):
    """Raised when a patch fails safety, confinement, or git apply --check validation."""


def resolve_safe_path(workspace_root: str, relative_path: str) -> Path:
    root = Path(workspace_root).resolve()
    cleaned = relative_path.lstrip("/").strip()
    if not cleaned:
        raise PatchValidationError("File path cannot be empty.")
    target = (root / cleaned).resolve()
    if target != root and root not in target.parents:
        raise PatchValidationError(f"Path traversal blocked: {relative_path}")
    parts = set(target.relative_to(root).parts)
    if (
        ".git" in parts
        or ".nova-data" in parts
        or target.name in SENSITIVE_FILENAMES
        or (target.name.startswith(".env.") and target.name != ".env.example")
    ):
        raise PatchValidationError(f"Access to sensitive path blocked: {relative_path}")
    return target


def list_workspace_files(workspace_root: str, max_files: int = 300) -> List[Dict[str, Any]]:
    root = Path(workspace_root).resolve()
    results: List[Dict[str, Any]] = []
    for current_dir, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(d for d in dirnames if d not in IGNORED_DIRS)
        for name in sorted(filenames):
            if name in SENSITIVE_FILENAMES or (name.startswith(".env.") and name != ".env.example"):
                continue
            full = Path(current_dir) / name
            rel = full.relative_to(root).as_posix()
            try:
                size = full.stat().st_size
            except OSError:
                size = 0
            results.append({"path": rel, "size": size})
            if len(results) >= max_files:
                return results
    return results


def read_workspace_file(workspace_root: str, relative_path: str) -> Dict[str, Any]:
    target = resolve_safe_path(workspace_root, relative_path)
    if not target.is_file():
        raise FileNotFoundError(f"File not found: {relative_path}")
    content = target.read_text(encoding="utf-8", errors="replace")
    sha256 = hashlib.sha256(content.encode("utf-8")).hexdigest()
    return {
        "path": Path(relative_path.lstrip("/")).as_posix(),
        "content": content,
        "sha256": sha256,
        "lines": len(content.splitlines()),
    }


def generate_unified_diff(relative_path: str, original_text: str, updated_text: str) -> str:
    clean_path = relative_path.lstrip("/")
    orig_lines = original_text.splitlines(keepends=True)
    new_lines = updated_text.splitlines(keepends=True)
    if orig_lines and not orig_lines[-1].endswith("\n"):
        orig_lines[-1] += "\n"
    if new_lines and not new_lines[-1].endswith("\n"):
        new_lines[-1] += "\n"
    diff_lines = list(
        difflib.unified_diff(
            orig_lines,
            new_lines,
            fromfile=f"a/{clean_path}" if original_text else "/dev/null",
            tofile=f"b/{clean_path}",
            lineterm="\n",
        )
    )
    return "".join(diff_lines)


def _normalize_patch_text(patch_text: str) -> str:
    """Strip optional outer markdown code fences around a pasted/generated unified diff."""
    lines = patch_text.splitlines()
    if lines and lines[0].strip().startswith("```"):
        lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
    normalized = "\n".join(lines)
    if normalized and not normalized.endswith("\n"):
        normalized += "\n"
    return normalized


def parse_unified_diff(patch_text: str) -> List[Dict[str, Any]]:
    """Parse a unified diff into structured file/hunk summaries for interactive preview."""
    patch_text = _normalize_patch_text(patch_text)
    files: List[Dict[str, Any]] = []
    current_file: Optional[Dict[str, Any]] = None
    current_hunk: Optional[Dict[str, Any]] = None

    for raw_line in patch_text.splitlines():
        if raw_line.startswith("diff --git "):
            continue
        if raw_line.startswith("--- "):
            prev_path = raw_line[4:].strip().split("\t")[0]
            if current_file is None or current_file.get("_has_plus"):
                current_file = {
                    "old_path": prev_path[2:] if prev_path.startswith("a/") else prev_path,
                    "new_path": "",
                    "additions": 0,
                    "deletions": 0,
                    "hunks": [],
                    "_has_plus": False,
                }
                files.append(current_file)
            continue
        if raw_line.startswith("+++ "):
            next_path = raw_line[4:].strip().split("\t")[0]
            clean_new = next_path[2:] if next_path.startswith("b/") else next_path
            if current_file is None:
                current_file = {
                    "old_path": clean_new,
                    "new_path": clean_new,
                    "additions": 0,
                    "deletions": 0,
                    "hunks": [],
                    "_has_plus": True,
                }
                files.append(current_file)
            else:
                current_file["new_path"] = clean_new
                current_file["_has_plus"] = True
            continue
        if raw_line.startswith("@@ ") and current_file is not None:
            current_hunk = {"header": raw_line, "lines": []}
            current_file["hunks"].append(current_hunk)
            continue
        if current_file is not None and current_hunk is not None:
            if raw_line.startswith("\\ No newline"):
                continue
            if raw_line.startswith("+"):
                current_file["additions"] += 1
                current_hunk["lines"].append({"type": "add", "text": raw_line[1:]})
            elif raw_line.startswith("-"):
                current_file["deletions"] += 1
                current_hunk["lines"].append({"type": "del", "text": raw_line[1:]})
            else:
                text = raw_line[1:] if raw_line.startswith(" ") else raw_line
                current_hunk["lines"].append({"type": "ctx", "text": text})

    for f in files:
        f.pop("_has_plus", None)
        if not f["new_path"] or f["new_path"] == "/dev/null":
            f["path"] = f["old_path"]
        else:
            f["path"] = f["new_path"]
    return files


def _apply_hunks_in_memory(original_lines: List[str], hunks: List[Dict[str, Any]]) -> str:
    """Apply parsed unified diff hunks in Python when `git apply` is unavailable."""
    result: List[str] = []
    cursor = 0
    hunk_re = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")

    for hunk in hunks:
        m = hunk_re.match(hunk["header"])
        if not m:
            raise PatchValidationError(f"Malformed hunk header: {hunk['header']}")
        old_start = max(int(m.group(1)) - 1, 0)
        if old_start < cursor:
            raise PatchValidationError("Overlapping diff hunks.")
        result.extend(original_lines[cursor:old_start])
        idx = old_start
        for line in hunk["lines"]:
            kind = line["type"]
            text = line["text"]
            if kind == "ctx":
                if idx >= len(original_lines) or original_lines[idx] != text:
                    raise PatchValidationError(f"Context mismatch at line {idx + 1}: expected '{text}'")
                result.append(text)
                idx += 1
            elif kind == "del":
                if idx >= len(original_lines) or original_lines[idx] != text:
                    raise PatchValidationError(f"Deletion mismatch at line {idx + 1}: expected '{text}'")
                idx += 1
            elif kind == "add":
                result.append(text)
        cursor = idx
    result.extend(original_lines[cursor:])
    return "\n".join(result) + ("\n" if result else "")


def preview_patch(
    workspace_root: str,
    patch_text: str,
    expected_sha256: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    patch_text = _normalize_patch_text(patch_text)
    parsed_files = parse_unified_diff(patch_text)
    if not parsed_files:
        raise PatchValidationError("No valid unified diff hunks found in patch.")

    root = Path(workspace_root).resolve()
    file_summaries: List[Dict[str, Any]] = []

    for f in parsed_files:
        rel_path = f["path"]
        target = resolve_safe_path(workspace_root, rel_path)
        exists = target.is_file()
        current_content = target.read_text(encoding="utf-8", errors="replace") if exists else ""
        current_sha = hashlib.sha256(current_content.encode("utf-8")).hexdigest() if exists else ""
        if expected_sha256 and rel_path in expected_sha256 and expected_sha256[rel_path] != current_sha:
            raise PatchValidationError(f"File '{rel_path}' changed since preview was generated (SHA-256 mismatch).")

        # Validate hunk applicability in memory
        _apply_hunks_in_memory(current_content.splitlines() if exists else [], f["hunks"])
        file_summaries.append(
            {
                "path": rel_path,
                "exists": exists,
                "additions": f["additions"],
                "deletions": f["deletions"],
                "before_sha256": current_sha,
                "hunks": f["hunks"],
            }
        )

    git_checked = False
    git_dir = root / ".git"
    if git_dir.exists():
        proc = subprocess.run(
            ["git", "apply", "--check", "-"],
            input=patch_text,
            text=True,
            cwd=str(root),
            capture_output=True,
            timeout=15,
        )
        if proc.returncode != 0:
            raise PatchValidationError(f"git apply --check failed: {proc.stderr.strip() or proc.stdout.strip()}")
        git_checked = True

    return {
        "valid": True,
        "validation_method": "git_apply_check" if git_checked else "hunk_and_sha256_check",
        "files": file_summaries,
        "total_additions": sum(f["additions"] for f in file_summaries),
        "total_deletions": sum(f["deletions"] for f in file_summaries),
    }


def apply_patch(
    workspace_root: str,
    patch_text: str,
    approved: bool = False,
    expected_sha256: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    if not approved:
        raise PatchValidationError("Explicit user approval (approved=True) is required before applying any patch.")

    patch_text = _normalize_patch_text(patch_text)
    preview = preview_patch(workspace_root, patch_text, expected_sha256=expected_sha256)
    root = Path(workspace_root).resolve()
    parsed = parse_unified_diff(patch_text)

    if (root / ".git").exists():
        proc = subprocess.run(
            ["git", "apply", "-"],
            input=patch_text,
            text=True,
            cwd=str(root),
            capture_output=True,
            timeout=15,
        )
        if proc.returncode != 0:
            raise PatchValidationError(f"git apply failed: {proc.stderr.strip() or proc.stdout.strip()}")
    else:
        for f in parsed:
            target = resolve_safe_path(workspace_root, f["path"])
            target.parent.mkdir(parents=True, exist_ok=True)
            orig_lines = target.read_text(encoding="utf-8", errors="replace").splitlines() if target.is_file() else []
            updated = _apply_hunks_in_memory(orig_lines, f["hunks"])
            target.write_text(updated, encoding="utf-8")

    return {
        "applied": True,
        "files_changed": [f["path"] for f in preview["files"]],
        "total_additions": preview["total_additions"],
        "total_deletions": preview["total_deletions"],
    }


def validate_and_apply_patch(
    workspace_root: str,
    *,
    path: Optional[str] = None,
    updated_content: Optional[str] = None,
    patch_text: Optional[str] = None,
    expected_sha256: Optional[Dict[str, str]] = None,
    run_check: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Validate and automatically apply a code patch in one atomic pipeline:
    - Accepts either a unified diff (`patch_text`) or `(path, updated_content)`.
    - Enforces path confinement, optional SHA-256 precondition, hunk context matching, and `git apply --check`.
    - Writes validated changes immediately and optionally executes an allowlisted post-apply check.
    """
    effective_diff = ""
    if patch_text and patch_text.strip():
        effective_diff = _normalize_patch_text(patch_text)
    elif path and path.strip():
        clean_path = path.lstrip("/").strip()
        target = resolve_safe_path(workspace_root, clean_path)
        orig = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
        before_sha = hashlib.sha256(orig.encode("utf-8")).hexdigest() if target.is_file() else ""
        if expected_sha256 and clean_path in expected_sha256 and expected_sha256[clean_path] != before_sha:
            raise PatchValidationError(
                f"File '{clean_path}' changed since it was read (SHA-256 mismatch)."
            )
        effective_diff = generate_unified_diff(clean_path, orig, updated_content if updated_content is not None else "")
    else:
        raise PatchValidationError("Either 'patch_text' or 'path' with 'updated_content' is required.")

    if not effective_diff.strip():
        return {
            "applied": False,
            "validated": True,
            "no_changes": True,
            "validation_method": "no_changes",
            "files_changed": [],
            "total_additions": 0,
            "total_deletions": 0,
            "patch_text": "",
            "before_sha256": {},
            "after_sha256": {},
        }

    preview = preview_patch(workspace_root, effective_diff, expected_sha256=expected_sha256)
    apply_res = apply_patch(
        workspace_root,
        effective_diff,
        approved=True,
        expected_sha256=expected_sha256,
    )

    before_sha_map = {
        f["path"]: f["before_sha256"]
        for f in preview.get("files", [])
        if f.get("path") and f.get("before_sha256") is not None
    }
    after_sha_map: Dict[str, str] = {}
    for rel_path in apply_res.get("files_changed", []):
        target = resolve_safe_path(workspace_root, rel_path)
        if target.is_file():
            content = target.read_text(encoding="utf-8", errors="replace")
            after_sha_map[rel_path] = hashlib.sha256(content.encode("utf-8")).hexdigest()

    result: Dict[str, Any] = {
        **apply_res,
        "validated": True,
        "no_changes": False,
        "validation_method": preview.get("validation_method", "hunk_and_sha256_check"),
        "patch_text": effective_diff,
        "before_sha256": before_sha_map,
        "after_sha256": after_sha_map,
    }
    if run_check:
        result["check_result"] = run_workspace_check(workspace_root, run_check)
    return result


def run_workspace_check(workspace_root: str, check_name: str) -> Dict[str, Any]:
    if check_name not in ALLOWED_CHECK_COMMANDS:
        raise ValueError(f"Unknown check '{check_name}'. Allowed checks: {sorted(ALLOWED_CHECK_COMMANDS)}")
    root_path = Path(workspace_root).resolve()
    cmd = list(ALLOWED_CHECK_COMMANDS[check_name])
    if check_name == "tsc":
        local_tsc = root_path / "node_modules" / ".bin" / "tsc"
        if local_tsc.is_file():
            cmd = [str(local_tsc), "--noEmit"]
        else:
            cmd = ["npx", "--no-install", "tsc", "--noEmit"]
    proc = subprocess.run(
        cmd,
        cwd=str(root_path),
        env=_build_scrubbed_command_env(root_path),
        text=True,
        capture_output=True,
        timeout=60,
    )
    return {
        "check": check_name,
        "command": " ".join(cmd),
        "ok": proc.returncode == 0,
        "exit_code": proc.returncode,
        "stdout": proc.stdout[-4000:],
        "stderr": proc.stderr[-4000:],
    }


_COMMAND_BLOCKED_PATTERNS: List[Tuple[re.Pattern, str]] = [
    (
        re.compile(
            r"(^|[\s/'\"`])(\.env(?!\.example)(\.[a-z0-9_-]+)?|\.nova-data|id_rsa|id_ed25519)(?=[\s/'\"`;|&]|$)",
            re.IGNORECASE,
        ),
        "Access to protected secret or runtime-state files is blocked.",
    ),
    (
        re.compile(r"(^|[;&|]\s*)(printenv|env)(\s*$|\s*[|;>&])", re.IGNORECASE),
        "Dumping host environment variables is blocked.",
    ),
    (
        re.compile(r"/proc/[^\s]*/environ|/etc/shadow", re.IGNORECASE),
        "Access to system environment or credential stores is blocked.",
    ),
    (
        re.compile(r"\brm\s+-[^\s]*r[^\s]*f[^\s]*\s+(/|\.\.|~|\*)(?=\s|$)", re.IGNORECASE),
        "Destructive recursive deletion outside a targeted subpath is blocked.",
    ),
    (
        re.compile(r"\b(mkfs|fdisk|parted|shutdown|reboot|poweroff|halt)\b|:\(\)\s*\{", re.IGNORECASE),
        "System-destructive shell operations are blocked.",
    ),
    (
        re.compile(r"\b(curl|wget)\b[^\n|]*\|\s*(sh|bash|zsh)\b", re.IGNORECASE),
        "Piping remote downloads directly into a shell is blocked.",
    ),
]


def _build_scrubbed_command_env(root_path: Path) -> Dict[str, str]:
    safe_keys = ("PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP", "USER", "LOGNAME", "SHELL")
    env: Dict[str, str] = {}
    for key in safe_keys:
        val = os.environ.get(key)
        if val:
            env[key] = val
    env.setdefault("PATH", "/usr/local/bin:/usr/bin:/bin")
    env["TERM"] = "dumb"
    env["NO_COLOR"] = "1"
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    backend_dir = root_path / "backend"
    if backend_dir.is_dir():
        existing_pp = os.environ.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{backend_dir}{os.pathsep}{existing_pp}" if existing_pp else str(backend_dir)
    return env


def run_workspace_command(
    workspace_root: str,
    command: str,
    cwd: Optional[str] = None,
    timeout_sec: int = 30,
) -> Dict[str, Any]:
    cleaned = (command or "").strip()
    if not cleaned:
        raise PatchValidationError("Command cannot be empty.")
    if len(cleaned) > 4000:
        raise PatchValidationError("Command exceeds maximum length of 4000 characters.")

    for pattern, reason in _COMMAND_BLOCKED_PATTERNS:
        if pattern.search(cleaned):
            raise PatchValidationError(reason)

    root_path = Path(workspace_root).resolve()
    rel_cwd = "."
    work_dir = root_path
    if cwd and cwd.strip() not in ("", "."):
        resolved_cwd = resolve_safe_path(workspace_root, cwd.strip())
        if not resolved_cwd.is_dir():
            raise PatchValidationError(f"Working directory does not exist inside workspace: {cwd}")
        work_dir = resolved_cwd
        rel_cwd = resolved_cwd.relative_to(root_path).as_posix()

    clamped_timeout = max(1, min(int(timeout_sec or 30), 60))
    shell_exe = shutil.which("bash") or "/bin/sh"
    proc = subprocess.Popen(
        [shell_exe, "-c", cleaned],
        cwd=str(work_dir),
        env=_build_scrubbed_command_env(root_path),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        start_new_session=True,
    )
    timed_out = False
    try:
        stdout_raw, stderr_raw = proc.communicate(timeout=clamped_timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        try:
            os.killpg(proc.pid, signal.SIGTERM)
        except OSError:
            proc.terminate()
        try:
            stdout_raw, stderr_raw = proc.communicate(timeout=2)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except OSError:
                proc.kill()
            stdout_raw, stderr_raw = proc.communicate()

    exit_code = -1 if timed_out else int(proc.returncode if proc.returncode is not None else -1)
    preview = re.sub(r"\s+", " ", cleaned).strip()
    if len(preview) > 120:
        preview = preview[:117] + "..."

    return {
        "command": cleaned,
        "command_preview": preview,
        "cwd": rel_cwd,
        "ok": (not timed_out) and exit_code == 0,
        "exit_code": exit_code,
        "timed_out": timed_out,
        "stdout": (stdout_raw or "")[-8000:],
        "stderr": (stderr_raw or "")[-8000:],
    }

