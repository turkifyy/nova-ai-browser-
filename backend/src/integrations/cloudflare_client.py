"""
NOVA AI Browser — Official Cloudflare Integration.
Connects to the official Cloudflare MCP server (https://mcp.cloudflare.com/mcp)
and Cloudflare API v4 using narrowly scoped server-side credentials.
"""

import json
import os
from typing import Any, Dict, List, Optional

CLOUDFLARE_MCP_URL = os.getenv("CLOUDFLARE_MCP_URL", "https://mcp.cloudflare.com/mcp")
CLOUDFLARE_API_BASE = "https://api.cloudflare.com/client/v4"


def _httpx():
    import httpx
    return httpx


def resolve_cloudflare_token(override_token: Optional[str] = None) -> str:
    if override_token and override_token.strip():
        return override_token.strip()
    return os.getenv("CLOUDFLARE_API_TOKEN", "")


def build_cloudflare_mcp_config() -> Dict[str, Any]:
    return {
        "cloudflare": {
            "transport": "streamable_http",
            "url": CLOUDFLARE_MCP_URL,
            "headers": {"Authorization": "Bearer ${CLOUDFLARE_API_TOKEN}"},
        }
    }


def _cf_headers(token: str) -> Dict[str, str]:
    return {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
    }


def _safe_json_response(resp: Any, context: str) -> Dict[str, Any]:
    raw = (resp.text or "").strip()
    if not raw:
        raise RuntimeError(f"{context} returned empty HTTP {resp.status_code} response.")
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"{context} returned non-JSON HTTP {resp.status_code}: {raw[:220]}") from exc
    return parsed if isinstance(parsed, dict) else {"result": parsed}


async def verify_token(token: Optional[str] = None) -> Dict[str, Any]:
    resolved = resolve_cloudflare_token(token)
    if not resolved:
        return {"ok": False, "error": "CLOUDFLARE_API_TOKEN is not configured on the server."}
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(f"{CLOUDFLARE_API_BASE}/user/tokens/verify", headers=_cf_headers(resolved))
        data = _safe_json_response(resp, "Cloudflare verify API")
        if resp.status_code >= 400 or not data.get("success"):
            return {"ok": False, "error": f"Cloudflare verification failed ({resp.status_code}): {json.dumps(data.get('errors', data))[:250]}"}
        return {
            "ok": True,
            "result": data.get("result"),
            "mcp_endpoint": CLOUDFLARE_MCP_URL,
        }


async def _mcp_jsonrpc(method: str, params: Dict[str, Any], token: Optional[str] = None) -> Dict[str, Any]:
    resolved = resolve_cloudflare_token(token)
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if resolved:
        headers["Authorization"] = f"Bearer {resolved}"
    payload = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    async with _httpx().AsyncClient(timeout=20.0) as client:
        resp = await client.post(CLOUDFLARE_MCP_URL, headers=headers, json=payload)
        if resp.status_code >= 400:
            raise RuntimeError(f"Cloudflare MCP HTTP {resp.status_code}: {resp.text[:300]}")
        text = resp.text.strip()
        if text.startswith("data:"):
            # Handle SSE streamable HTTP response lines
            for line in reversed(text.splitlines()):
                if line.startswith("data:"):
                    candidate = line[5:].strip()
                    if candidate and candidate != "[DONE]":
                        try:
                            return json.loads(candidate)
                        except json.JSONDecodeError:
                            continue
        return _safe_json_response(resp, "Cloudflare MCP")


async def list_mcp_tools(token: Optional[str] = None) -> Dict[str, Any]:
    """Query the official Cloudflare MCP server for real supported tools."""
    try:
        res = await _mcp_jsonrpc("tools/list", {}, token=token)
        if "error" in res:
            return {"ok": False, "error": str(res["error"]), "tools": []}
        tools = res.get("result", {}).get("tools", [])
        return {"ok": True, "mcp_endpoint": CLOUDFLARE_MCP_URL, "tools": tools}
    except Exception as exc:
        return {"ok": False, "mcp_endpoint": CLOUDFLARE_MCP_URL, "error": str(exc), "tools": []}


async def call_mcp_tool(tool_name: str, arguments: Dict[str, Any], token: Optional[str] = None) -> Dict[str, Any]:
    res = await _mcp_jsonrpc("tools/call", {"name": tool_name, "arguments": arguments}, token=token)
    if "error" in res:
        return {"ok": False, "error": str(res["error"])}
    return {"ok": True, "result": res.get("result")}


async def list_workers(account_id: Optional[str] = None, token: Optional[str] = None) -> List[Dict[str, Any]]:
    resolved = resolve_cloudflare_token(token)
    acct = (account_id or os.getenv("CLOUDFLARE_ACCOUNT_ID", "")).strip()
    if not resolved or not acct:
        raise ValueError("CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required.")
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{CLOUDFLARE_API_BASE}/accounts/{acct}/workers/scripts",
            headers=_cf_headers(resolved),
        )
        resp.raise_for_status()
        data = resp.json()
        return [
            {"id": s.get("id"), "modified_on": s.get("modified_on"), "etag": s.get("etag")}
            for s in data.get("result", [])
        ]


async def list_zones(token: Optional[str] = None) -> List[Dict[str, Any]]:
    resolved = resolve_cloudflare_token(token)
    if not resolved:
        raise ValueError("CLOUDFLARE_API_TOKEN is required.")
    async with _httpx().AsyncClient(timeout=15.0) as client:
        resp = await client.get(
            f"{CLOUDFLARE_API_BASE}/zones",
            headers=_cf_headers(resolved),
            params={"per_page": 25},
        )
        resp.raise_for_status()
        data = resp.json()
        return [
            {"id": z.get("id"), "name": z.get("name"), "status": z.get("status")}
            for z in data.get("result", [])
        ]
