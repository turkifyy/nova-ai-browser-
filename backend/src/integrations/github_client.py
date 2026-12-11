"""
NOVA AI Browser — Official GitHub Integration.
Supports the official GitHub MCP Server (https://github.com/github/github-mcp-server)
and direct GitHub REST API v3 calls with strict main-branch & no-force-push guards.
"""

import base64
import os
import re
from typing import Any, Dict, List, Optional
from urllib.parse import quote

GITHUB_API_BASE = "https://api.github.com"
GITHUB_OFFICIAL_MCP_URL = os.getenv("GITHUB_MCP_URL", "https://api.githubcopilot.com/mcp/")
PROTECTED_BRANCHES = {"main", "master"}
_SLUG_RE = re.compile(r"^[A-Za-z0-9._-]+$")


def _validate_slug(val: str, label: str = "identifier") -> str:
    cleaned = (val or "").strip()
    if not cleaned or cleaned in {".", ".."} or len(cleaned) > 100 or not _SLUG_RE.match(cleaned):
        raise ValueError(f"Invalid GitHub {label}: {val!r}")
    return cleaned


def _q(val: str) -> str:
    return quote((val or "").strip(), safe="")


def _q_repo(owner: str, repo: str) -> str:
    return f"{quote(_validate_slug(owner, 'owner'), safe='')}/{quote(_validate_slug(repo, 'repo'), safe='')}"


def _q_path(file_path: str) -> str:
    return "/".join(quote(seg, safe="") for seg in (file_path or "").lstrip("/").split("/") if seg)


def _httpx():
    import httpx
    return httpx


class ProtectedBranchError(ValueError):
    """Raised when an operation attempts an unsafe automatic write/force-push to main/master."""


def resolve_github_token(override_token: Optional[str] = None) -> str:
    if override_token and override_token.strip():
        return override_token.strip()
    return os.getenv("GITHUB_TOKEN", "") or os.getenv("GITHUB_PERSONAL_ACCESS_TOKEN", "")


def build_github_mcp_config(use_remote: bool = True) -> Dict[str, Any]:
    """
    Return an MCP server config compatible with MultiServerMCPClient and
    https://github.com/github/github-mcp-server without hardcoding tokens.
    """
    if use_remote:
        return {
            "github": {
                "transport": "streamable_http",
                "url": GITHUB_OFFICIAL_MCP_URL,
                "headers": {"Authorization": "Bearer ${GITHUB_TOKEN}"},
            }
        }
    return {
        "github": {
            "transport": "stdio",
            "command": "github-mcp-server",
            "args": ["stdio"],
            "env": {"GITHUB_PERSONAL_ACCESS_TOKEN": "${GITHUB_TOKEN}"},
        }
    }


def _headers(token: str) -> Dict[str, str]:
    headers = {
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "NOVA-AI-Browser/1.0",
    }
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return headers


def _ensure_safe_branch(branch: str, force: bool = False) -> None:
    if force:
        raise ProtectedBranchError("Force-pushing is disabled in NOVA AI Browser for repository safety.")
    normalized = (branch or "").strip()
    if not normalized:
        raise ValueError("Branch name is required.")
    canonical = normalized.lower()
    if canonical.startswith("refs/heads/"):
        canonical = canonical[len("refs/heads/"):]
    if canonical in PROTECTED_BRANCHES:
        raise ProtectedBranchError(
            f"Direct automated writes to protected branch '{normalized}' are blocked. Create a feature branch and open a PR."
        )


async def test_connection(token: Optional[str] = None) -> Dict[str, Any]:
    resolved = resolve_github_token(token)
    if not resolved:
        return {"ok": False, "error": "GITHUB_TOKEN is not configured on the server."}
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(f"{GITHUB_API_BASE}/user", headers=_headers(resolved))
        if resp.status_code >= 400:
            return {"ok": False, "error": f"GitHub API HTTP {resp.status_code}: {resp.text[:250]}"}
        data = resp.json()
        scopes = resp.headers.get("x-oauth-scopes", "")
        return {
            "ok": True,
            "login": data.get("login"),
            "name": data.get("name"),
            "scopes": [s.strip() for s in scopes.split(",") if s.strip()],
            "mcp_server_url": GITHUB_OFFICIAL_MCP_URL,
        }


async def list_repos(token: Optional[str] = None, per_page: int = 25) -> List[Dict[str, Any]]:
    resolved = resolve_github_token(token)
    if not resolved:
        raise ValueError("GITHUB_TOKEN is not configured.")
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/user/repos",
            headers=_headers(resolved),
            params={"sort": "updated", "per_page": min(max(per_page, 1), 100)},
        )
        resp.raise_for_status()
        return [
            {
                "full_name": r.get("full_name"),
                "private": r.get("private"),
                "default_branch": r.get("default_branch"),
                "html_url": r.get("html_url"),
                "updated_at": r.get("updated_at"),
            }
            for r in resp.json()
        ]


async def list_branches(owner: str, repo: str, token: Optional[str] = None) -> List[Dict[str, Any]]:
    resolved = resolve_github_token(token)
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/branches",
            headers=_headers(resolved),
            params={"per_page": 50},
        )
        resp.raise_for_status()
        return [
            {"name": b.get("name"), "protected": b.get("protected"), "sha": b.get("commit", {}).get("sha")}
            for b in resp.json()
        ]


async def get_repo_tree(owner: str, repo: str, ref: str = "HEAD", token: Optional[str] = None) -> List[Dict[str, Any]]:
    """Lightweight targeted tree listing without cloning the repository."""
    resolved = resolve_github_token(token)
    async with _httpx().AsyncClient(timeout=20.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/git/trees/{_q(ref)}",
            headers=_headers(resolved),
            params={"recursive": "1"},
        )
        resp.raise_for_status()
        data = resp.json()
        return [
            {"path": item.get("path"), "type": item.get("type"), "size": item.get("size", 0)}
            for item in data.get("tree", [])[:500]
            if item.get("type") == "blob"
        ]


async def read_file(owner: str, repo: str, file_path: str, ref: Optional[str] = None, token: Optional[str] = None) -> Dict[str, Any]:
    resolved = resolve_github_token(token)
    params = {"ref": ref} if ref else {}
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/contents/{_q_path(file_path)}",
            headers=_headers(resolved),
            params=params,
        )
        resp.raise_for_status()
        data = resp.json()
        if isinstance(data, list):
            raise ValueError(f"Path '{file_path}' is a directory, not a file.")
        content_b64 = data.get("content", "")
        decoded = base64.b64decode(content_b64).decode("utf-8", errors="replace") if content_b64 else ""
        return {
            "path": data.get("path"),
            "sha": data.get("sha"),
            "size": data.get("size"),
            "content": decoded,
            "html_url": data.get("html_url"),
        }


async def search_code(query: str, owner: Optional[str] = None, repo: Optional[str] = None, token: Optional[str] = None) -> List[Dict[str, Any]]:
    resolved = resolve_github_token(token)
    if not resolved:
        raise ValueError("GITHUB_TOKEN is required for GitHub code search.")
    q = f"{query} repo:{owner}/{repo}" if owner and repo else query
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/search/code",
            headers=_headers(resolved),
            params={"q": q, "per_page": 20},
        )
        resp.raise_for_status()
        return [
            {
                "path": item.get("path"),
                "repository": item.get("repository", {}).get("full_name"),
                "html_url": item.get("html_url"),
                "sha": item.get("sha"),
            }
            for item in resp.json().get("items", [])
        ]


async def list_commits(owner: str, repo: str, branch: Optional[str] = None, token: Optional[str] = None) -> List[Dict[str, Any]]:
    resolved = resolve_github_token(token)
    params: Dict[str, Any] = {"per_page": 20}
    if branch:
        params["sha"] = branch
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/commits",
            headers=_headers(resolved),
            params=params,
        )
        resp.raise_for_status()
        return [
            {
                "sha": c.get("sha", "")[:10],
                "message": (c.get("commit", {}).get("message") or "").splitlines()[0],
                "author": c.get("commit", {}).get("author", {}).get("name"),
                "date": c.get("commit", {}).get("author", {}).get("date"),
            }
            for c in resp.json()
        ]


async def create_branch(owner: str, repo: str, new_branch: str, from_branch: str = "main", token: Optional[str] = None) -> Dict[str, Any]:
    _ensure_safe_branch(new_branch, force=False)
    resolved = resolve_github_token(token)
    if not resolved:
        raise ValueError("GITHUB_TOKEN is required to create branches.")
    async with _httpx().AsyncClient(timeout=15.0) as client:
        ref_resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/git/ref/heads/{quote(from_branch, safe='/')}",
            headers=_headers(resolved),
        )
        ref_resp.raise_for_status()
        base_sha = ref_resp.json()["object"]["sha"]
        create_resp = await client.post(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/git/refs",
            headers=_headers(resolved),
            json={"ref": f"refs/heads/{new_branch}", "sha": base_sha},
        )
        create_resp.raise_for_status()
        return {"branch": new_branch, "base_branch": from_branch, "sha": base_sha}


async def create_or_update_file(
    owner: str,
    repo: str,
    file_path: str,
    content: str,
    message: str,
    branch: str,
    sha: Optional[str] = None,
    force: bool = False,
    token: Optional[str] = None,
) -> Dict[str, Any]:
    _ensure_safe_branch(branch, force=force)
    resolved = resolve_github_token(token)
    if not resolved:
        raise ValueError("GITHUB_TOKEN is required to commit file updates.")
    payload: Dict[str, Any] = {
        "message": message,
        "content": base64.b64encode(content.encode("utf-8")).decode("ascii"),
        "branch": branch,
    }
    if sha:
        payload["sha"] = sha
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.put(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/contents/{_q_path(file_path)}",
            headers=_headers(resolved),
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()
        return {
            "path": data.get("content", {}).get("path"),
            "commit_sha": data.get("commit", {}).get("sha"),
            "html_url": data.get("content", {}).get("html_url"),
        }


async def list_pull_requests(owner: str, repo: str, state: str = "open", token: Optional[str] = None) -> List[Dict[str, Any]]:
    resolved = resolve_github_token(token)
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/pulls",
            headers=_headers(resolved),
            params={"state": state, "per_page": 20},
        )
        resp.raise_for_status()
        return [
            {
                "number": pr.get("number"),
                "title": pr.get("title"),
                "state": pr.get("state"),
                "head": pr.get("head", {}).get("ref"),
                "base": pr.get("base", {}).get("ref"),
                "user": pr.get("user", {}).get("login"),
                "html_url": pr.get("html_url"),
            }
            for pr in resp.json()
        ]


async def create_pull_request(
    owner: str,
    repo: str,
    title: str,
    head: str,
    base: str = "main",
    body: str = "",
    token: Optional[str] = None,
) -> Dict[str, Any]:
    _ensure_safe_branch(head, force=False)
    resolved = resolve_github_token(token)
    if not resolved:
        raise ValueError("GITHUB_TOKEN is required to create pull requests.")
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.post(
            f"{GITHUB_API_BASE}/repos/{_q_repo(owner, repo)}/pulls",
            headers=_headers(resolved),
            json={"title": title, "head": head, "base": base, "body": body},
        )
        resp.raise_for_status()
        pr = resp.json()
        return {
            "number": pr.get("number"),
            "title": pr.get("title"),
            "html_url": pr.get("html_url"),
            "state": pr.get("state"),
        }
