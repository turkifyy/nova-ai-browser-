"""
NOVA AI Browser — Local Python Runtime API (Android Termux / Linux / Desktop).
Exposes FastAPI routes on 127.0.0.1:7788 with owner-only token auth,
strict origin allowlisting, DOM-only Browser Use execution, AI provider testing,
official GitHub & Cloudflare MCP integrations, and approval-gated patch application.
"""

import asyncio
import json
import hmac
import logging
import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from nova_diag import collect_diagnostics
from src.browser.dom_runner import build_dom_only_options
from src.browser.android_bridge_transport import ANDROID_BRIDGE_TRANSPORT
from src.browser.android_dom_privacy import sanitize_android_inspection_result
from src.integrations import cloudflare_client, github_client
from src.patches import patch_manager
from src.utils import config as llm_config
from src.utils.llm_provider import get_llm_model, test_llm_connection

load_dotenv()
logger = logging.getLogger("nova_api")
logging.basicConfig(level=os.getenv("BROWSER_USE_LOGGING_LEVEL", "INFO").upper())

WORKSPACE_ROOT = os.getenv("NOVA_WORKSPACE_ROOT", os.getcwd())


def _parse_allowed_origins() -> List[str]:
    raw = os.getenv("NOVA_ALLOWED_ORIGINS", "http://127.0.0.1:3000,http://localhost:3000").strip()
    return [origin.strip() for origin in raw.split(",") if origin.strip() and origin.strip() != "*"]


def verify_owner_token(authorization: Optional[str] = Header(default=None)) -> str:
    expected = os.getenv("NOVA_OWNER_TOKEN", "").strip()
    allow_local_unauth = os.getenv("NOVA_ALLOW_LOCALHOST_UNAUTH", "").lower() in {"1", "true", "yes"}
    if not expected:
        if allow_local_unauth:
            return "local-dev"
        raise HTTPException(
            status_code=503,
            detail="NOVA_OWNER_TOKEN is not configured on this runtime. Set NOVA_OWNER_TOKEN before accepting requests.",
        )
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing owner Bearer token.")
    provided = authorization[7:].strip()
    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=403, detail="Invalid owner token.")
    return "owner"



def verify_android_bridge_token(
    authorization: Optional[str] = Header(default=None),
) -> str:
    expected = os.getenv("NOVA_MOBILE_BROWSER_TOKEN", "").strip()
    if not expected:
        raise HTTPException(status_code=503, detail="Android bridge is not paired.")
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Bridge authentication required.")
    provided = authorization[7:].strip()
    if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
        raise HTTPException(status_code=403, detail="Invalid bridge token.")
    return "android-bridge"


@dataclass
class TaskRecord:
    task_id: str
    mode: str  # "browser" | "ai"
    status: str = "running"
    paused: bool = False
    stopped: bool = False
    waiting_for_help: bool = False
    logs: List[Dict[str, Any]] = field(default_factory=list)
    current_url: str = ""
    current_title: str = ""
    dom_excerpt: str = ""
    final_result: str = ""
    error: Optional[str] = None
    agent: Any = None
    browser: Any = None
    browser_context: Any = None
    help_event: Optional[asyncio.Event] = None
    help_response: str = ""


TASKS: Dict[str, TaskRecord] = {}


def _prune_tasks(max_records: int = 50) -> None:
    if len(TASKS) <= max_records:
        return
    terminal = [tid for tid, rec in TASKS.items() if rec.status in {"completed", "stopped", "error"}]
    for tid in terminal[: max(0, len(TASKS) - max_records)]:
        TASKS.pop(tid, None)


def _upstream_http_exception(exc: Exception) -> HTTPException:
    import httpx

    if isinstance(exc, httpx.HTTPStatusError):
        detail = exc.response.text[:300] if exc.response is not None else str(exc)
        status = exc.response.status_code if exc.response is not None else 502
        return HTTPException(status_code=status, detail=detail or str(exc))
    if isinstance(exc, ValueError):
        return HTTPException(status_code=400, detail=str(exc))
    return HTTPException(status_code=502, detail=str(exc))


class AgentRunRequest(BaseModel):
    task: str
    mode: str = "browser"
    history: List[Dict[str, str]] = []
    agent_settings: Dict[str, Any] = {}
    browser_settings: Dict[str, Any] = {}


class HelpResponseRequest(BaseModel):
    response: str


class ProviderTestRequest(BaseModel):
    provider: str
    model_name: str
    base_url: str = ""
    api_key: str = ""
    temperature: float = 0.0


class GitHubRepoRequest(BaseModel):
    owner: str
    repo: str
    ref: Optional[str] = None
    path: Optional[str] = None


class GitHubBranchRequest(BaseModel):
    owner: str
    repo: str
    new_branch: str
    from_branch: str = "main"


class GitHubCommitFileRequest(BaseModel):
    owner: str
    repo: str
    path: str
    content: str
    message: str
    branch: str
    sha: Optional[str] = None
    approved: bool = False


class GitHubPRRequest(BaseModel):
    owner: str
    repo: str
    title: str
    head: str
    base: str = "main"
    body: str = ""
    approved: bool = False


class CloudflareMcpCallRequest(BaseModel):
    tool_name: str
    arguments: Dict[str, Any] = {}


class DiffGenerateRequest(BaseModel):
    path: str
    updated_content: str


class PatchPreviewRequest(BaseModel):
    patch_text: str
    expected_sha256: Optional[Dict[str, str]] = None


class PatchApplyRequest(BaseModel):
    patch_text: str = ""
    path: Optional[str] = None
    updated_content: Optional[str] = None
    approved: bool = False
    auto_apply: bool = False
    expected_sha256: Optional[Dict[str, str]] = None
    run_check: Optional[str] = None


class CheckRunRequest(BaseModel):
    check_name: str = "unittest"


class CommandRunRequest(BaseModel):
    command: str
    cwd: Optional[str] = None
    timeout_sec: int = 30


class AndroidBridgeResultRequest(BaseModel):
    id: str = Field(min_length=1, max_length=64)
    result: Dict[str, Any] = Field(default_factory=dict)


app = FastAPI(title="NOVA AI Browser Local Runtime", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=_parse_allowed_origins(),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.get("/api/health")
async def health():
    return {
        "ok": True,
        "service": "nova-backend",
        "mode": "production" if os.getenv("NOVA_OWNER_TOKEN", "").strip() else "local-dev",
        "screenshots_disabled": True,
        "recordings_disabled": True,
    }



@app.get("/api/android-bridge/next")
async def android_bridge_next(
    wait: float = 20,
    _bridge: str = Depends(verify_android_bridge_token),
):
    command = await ANDROID_BRIDGE_TRANSPORT.next_command(
        timeout_sec=max(0.1, min(wait, 25.0))
    )
    return {"ok": True, "command": command}


@app.post("/api/android-bridge/result")
async def android_bridge_result(
    req: AndroidBridgeResultRequest,
    _bridge: str = Depends(verify_android_bridge_token),
):
    try:
        encoded = json.dumps(req.result, ensure_ascii=False).encode("utf-8")
    except (TypeError, ValueError):
        raise HTTPException(status_code=400, detail="Invalid bridge result.")
    if len(encoded) > 256 * 1024:
        raise HTTPException(status_code=413, detail="Bridge result is too large.")
    accepted = await ANDROID_BRIDGE_TRANSPORT.complete(req.id, req.result)
    if not accepted:
        raise HTTPException(status_code=404, detail="Command expired or unknown.")
    return {"ok": True, "accepted": True}


@app.post("/api/android-bridge/inspect")
async def android_bridge_inspect(_owner: str = Depends(verify_owner_token)):
    connected = await ANDROID_BRIDGE_TRANSPORT.wait_for_client(
        timeout_sec=4.0,
        max_age_sec=35.0,
    )
    if not connected:
        raise HTTPException(
            status_code=503,
            detail="Android WebView bridge is not connected. Open NOVA on the Android device and retry.",
        )

    try:
        result = await ANDROID_BRIDGE_TRANSPORT.submit(
            "inspect_dom",
            {},
            timeout_sec=12.0,
        )

        # Older installed Android companions do not yet know inspect_dom.
        # Fall back only for that explicit allowlist rejection.
        unsupported = (
            isinstance(result, dict)
            and result.get("ok") is False
            and "Unsupported Android bridge action" in str(result.get("error", ""))
        )

        if unsupported:
            observation = await ANDROID_BRIDGE_TRANSPORT.submit(
                "observe",
                {},
                timeout_sec=12.0,
            )
            if not isinstance(observation, dict) or observation.get("ok") is not True:
                result = observation if isinstance(observation, dict) else {
                    "ok": False,
                    "error": "Android observe returned an invalid result.",
                }
            else:
                # Query headings independently so they cannot be lost
                # behind the mixed-selector result limit.
                heading_details = await ANDROID_BRIDGE_TRANSPORT.submit(
                    "find_elements",
                    {"selector": "h1,h2,h3,h4,h5,h6"},
                    timeout_sec=8.0,
                )
                if (
                    not isinstance(heading_details, dict)
                    or heading_details.get("ok") is not True
                ):
                    heading_details = {"ok": False, "elements": [], "count": 0}

                heading_elements = heading_details.get("elements", [])
                if not isinstance(heading_elements, list):
                    heading_elements = []
                heading_elements = [
                    item for item in heading_elements if isinstance(item, dict)
                ]

                details = await ANDROID_BRIDGE_TRANSPORT.submit(
                    "find_elements",
                    {
                        "selector": "a[href],form,input,textarea,select,button"
                    },
                    timeout_sec=8.0,
                )

                if not isinstance(details, dict) or details.get("ok") is not True:
                    details = {"ok": False, "elements": [], "count": 0}

                elements = details.get("elements", [])
                if not isinstance(elements, list):
                    elements = []
                elements = [item for item in elements if isinstance(item, dict)]

                def safe_url(raw: Any) -> str:
                    from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

                    try:
                        parts = urlsplit(str(raw or ""))
                        if parts.scheme not in {"http", "https"} or not parts.netloc:
                            return ""
                        sensitive_markers = (
                            "token", "auth", "password", "secret", "session",
                            "credential", "signature", "csrf", "api_key", "api-key",
                        )
                        query = [
                            (key, "[REDACTED]" if any(
                                marker in key.lower() for marker in sensitive_markers
                            ) else value)
                            for key, value in parse_qsl(parts.query, keep_blank_values=True)
                        ]
                        return urlunsplit((
                            parts.scheme,
                            parts.netloc,
                            parts.path,
                            urlencode(query),
                            "",
                        ))[:1000]
                    except (TypeError, ValueError):
                        return ""

                headings = [
                    {
                        "level": int(str(item.get("tag", ""))[1]),
                        "text": str(item.get("text", ""))[:300],
                    }
                    for item in heading_elements
                    if len(str(item.get("tag", ""))) == 2
                    and str(item.get("tag", "")).lower() in {
                        "h1", "h2", "h3", "h4", "h5", "h6"
                    }
                ]

                links = [
                    {
                        "text": str(item.get("text", ""))[:180],
                        "url": safe_url(item.get("href", "")),
                    }
                    for item in elements
                    if str(item.get("tag", "")).lower() == "a"
                ]

                forms = [
                    {
                        "selector": str(item.get("selector", ""))[:500],
                        "text": str(item.get("text", ""))[:500],
                    }
                    for item in elements
                    if str(item.get("tag", "")).lower() == "form"
                ]

                fields = [
                    {
                        "tag": str(item.get("tag", "")).lower()[:20],
                        "text": str(item.get("text", ""))[:180],
                        "type": str(item.get("type", ""))[:40],
                        "placeholder": str(item.get("placeholder", ""))[:160],
                        "selector": str(item.get("selector", ""))[:500],
                    }
                    for item in elements
                    if str(item.get("tag", "")).lower()
                    in {"input", "textarea", "select", "button"}
                ]

                result = {
                    "ok": True,
                    "inspection_mode": "legacy_android_dom_fallback",
                    "url": safe_url(observation.get("url", "")),
                    "title": str(observation.get("title", ""))[:500],
                    "readyState": str(observation.get("readyState", ""))[:40],
                    "headings_count": len(headings),
                    "headings": headings,
                    "links_count": len(links),
                    "links": links,
                    "forms_count": len(forms),
                    "forms": forms,
                    "fields_count": len(fields),
                    "fields": fields,
                    "body_excerpt": str(observation.get("text", ""))[:12000],
                    "elements_truncated": int(details.get("count", 0) or 0) >= 40,
                }

    except TimeoutError:
        raise HTTPException(
            status_code=504,
            detail="Timed out waiting for the Android WebView DOM inspection result.",
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"Android DOM inspection command was rejected: {str(exc)[:200]}",
        )

    result = sanitize_android_inspection_result(result)

    try:
        encoded = json.dumps(result, ensure_ascii=False).encode("utf-8")
    except (TypeError, ValueError):
        raise HTTPException(
            status_code=502,
            detail="Android WebView returned an invalid inspection result.",
        )

    if len(encoded) > 256 * 1024:
        raise HTTPException(
            status_code=413,
            detail="Android DOM inspection result is too large.",
        )

    # Never expose page content to the NOVA frontend.
    # Keep only bounded inspection metadata and aggregate counts.
    if not isinstance(result, dict):
        raise HTTPException(
            status_code=502,
            detail="Android WebView returned an invalid inspection result.",
        )

    if result.get("ok") is not True:
        return {
            "ok": False,
            "error": "Android DOM inspection failed.",
        }

    def safe_count(count_key: str, items_key: str) -> int:
        count = result.get(count_key)
        if isinstance(count, int) and not isinstance(count, bool) and count >= 0:
            return min(count, 1000000)
        items = result.get(items_key)
        return min(len(items), 1000000) if isinstance(items, list) else 0

    ready_state = result.get("readyState", "")
    if ready_state not in {"loading", "interactive", "complete"}:
        ready_state = "unknown"

    inspection_mode = result.get("inspection_mode", "")
    if not isinstance(inspection_mode, str):
        inspection_mode = ""

    return {
        "ok": True,
        "inspection_mode": inspection_mode[:80],
        "readyState": ready_state,
        "headings_count": safe_count("headings_count", "headings"),
        "links_count": safe_count("links_count", "links"),
        "forms_count": safe_count("forms_count", "forms"),
        "fields_count": safe_count("fields_count", "fields"),
        "elements_truncated": result.get("elements_truncated") is True,
    }


@app.get("/api/diagnostics")
async def diagnostics(_owner: str = Depends(verify_owner_token)):
    return collect_diagnostics()


@app.get("/api/providers")
async def list_providers(_owner: str = Depends(verify_owner_token)):
    providers = []
    for key, label in llm_config.PROVIDER_DISPLAY_NAMES.items():
        meta = llm_config.PROVIDER_METADATA.get(key, {})
        env_var = meta.get("env_var", f"{key.upper()}_API_KEY")
        alt_env = meta.get("alt_env_var")
        configured = bool(os.getenv(env_var) or (alt_env and os.getenv(alt_env))) if meta.get("requires_api_key", True) else True
        providers.append(
            {
                "id": key,
                "name": label,
                "models": llm_config.model_names.get(key, []),
                "default_endpoint": meta.get("default_endpoint", ""),
                "supports_tool_calling": bool(meta.get("supports_tool_calling", True)),
                "requires_api_key": bool(meta.get("requires_api_key", True)),
                "configured": configured,
            }
        )
    return {"providers": providers}


@app.post("/api/providers/test")
async def test_provider(req: ProviderTestRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return await test_llm_connection(
            provider=req.provider,
            model_name=req.model_name,
            base_url=req.base_url,
            api_key=req.api_key,
            temperature=req.temperature,
        )
    except Exception as exc:
        raise _upstream_http_exception(exc)


async def _cleanup_browser(record: TaskRecord, keep_open: bool) -> None:
    if keep_open:
        return
    try:
        if record.browser_context is not None:
            await record.browser_context.close()
            record.browser_context = None
    except Exception:
        pass
    try:
        if record.browser is not None:
            await record.browser.close()
            record.browser = None
    except Exception:
        pass


async def _run_browser_task(
    record: TaskRecord,
    task_text: str,
    agent_cfg: Dict[str, Any],
    browser_cfg: Dict[str, Any],
    history: Optional[List[Dict[str, str]]] = None,
) -> None:
    history_lines: List[str] = []
    for turn in (history or [])[-6:]:
        role = "User" if turn.get("role") == "user" else "Assistant"
        content = str(turn.get("content") or "").strip()[:1000]
        if content:
            history_lines.append(f"{role}: {content}")
    extend_note = str(agent_cfg.get("extend_system_prompt") or "").strip()
    effective_task = task_text
    if history_lines:
        effective_task = "Recent conversation context:\n" + "\n".join(history_lines) + "\n\nCurrent task:\n" + task_text
    if extend_note:
        effective_task += f"\n\nAdditional user instructions:\n{extend_note}"

    # NOVA_ANDROID_WEBVIEW_DISPATCH
    # The Android companion app owns the WebView; no ADB, CDP, or Playwright browser is used.
    if (
        str(browser_cfg.get("engine", "")).lower() == "android_webview"
        or os.getenv("NOVA_BROWSER_ENGINE", "").strip().lower() == "android_webview"
    ):
        from src.browser.android_webview_agent import run_android_webview_task
        await run_android_webview_task(record, effective_task, agent_cfg)
        return

    diag = collect_diagnostics()
    if not diag.get("can_run_browser_use"):
        record.status = "error"
        record.error = "Browser runtime dependencies unavailable: " + "; ".join(diag.get("blockers", []))
        record.logs.append({"role": "assistant", "content": record.error})
        return

    opts = build_dom_only_options(browser_cfg)
    try:
        from browser_use.agent.views import AgentHistoryList
        from browser_use.browser.browser import BrowserConfig
        from browser_use.browser.context import BrowserContextConfig
        from src.agent.browser_use.browser_use_agent import BrowserUseAgent
        from src.browser.custom_browser import CustomBrowser
        from src.controller.custom_controller import CustomController

        llm = get_llm_model(
            provider=agent_cfg.get("llm_provider", "google"),
            model_name=agent_cfg.get("llm_model_name") or "gemini-2.5-flash",
            temperature=float(agent_cfg.get("llm_temperature", 0.4)),
            base_url=agent_cfg.get("llm_base_url", ""),
            api_key=agent_cfg.get("llm_api_key", ""),
        )

        async def ask_callback(query: str, _browser_ctx: Any) -> Dict[str, str]:
            record.waiting_for_help = True
            record.status = "waiting_help"
            record.help_event = asyncio.Event()
            record.logs.append({"role": "assistant", "content": f"Need input: {query}"})
            await record.help_event.wait()
            record.waiting_for_help = False
            record.status = "running"
            return {"response": record.help_response}

        controller = CustomController(ask_assistant_callback=ask_callback)
        browser = CustomBrowser(
            config=BrowserConfig(
                headless=opts.headless,
                disable_security=opts.disable_security,
                cdp_url=opts.cdp_url,
                wss_url=opts.wss_url,
                browser_binary_path=opts.browser_binary_path,
                extra_browser_args=opts.extra_browser_args,
            )
        )
        record.browser = browser
        ctx = await browser.new_context(
            config=BrowserContextConfig(
                trace_path=None,
                save_recording_path=None,
                save_downloads_path=None,
                window_width=opts.window_width,
                window_height=opts.window_height,
            )
        )
        record.browser_context = ctx

        import json as _json
        import time as _time

        step_clock = [_time.monotonic()]
        step_counter = [0]

        async def on_step_end(agent_instance: Any) -> None:
            step_counter[0] += 1
            elapsed = max(1, round(_time.monotonic() - step_clock[0]))
            step_clock[0] = _time.monotonic()
            try:
                page = await ctx.get_current_page()
                if page:
                    record.current_url = page.url or ""
                    record.current_title = await page.title()
                    excerpt = await page.evaluate(
                        "() => (document.body && document.body.innerText ? document.body.innerText : '').trim().slice(0, 4000)"
                    )
                    if isinstance(excerpt, str):
                        record.dom_excerpt = excerpt
            except Exception:
                pass

            next_goal = ""
            actions_summary: List[Dict[str, Any]] = []
            try:
                hist_items = getattr(getattr(getattr(agent_instance, "state", None), "history", None), "history", None) or []
                if hist_items:
                    last_step = hist_items[-1]
                    mo = getattr(last_step, "model_output", None)
                    cs = getattr(mo, "current_state", None) if mo else None
                    next_goal = str(getattr(cs, "next_goal", "") or getattr(cs, "memory", "") or "").strip()
                    raw_actions = getattr(mo, "action", None) or []
                    raw_results = getattr(last_step, "result", None) or []
                    for idx, act in enumerate(raw_actions):
                        dumped = act.model_dump(exclude_none=True) if hasattr(act, "model_dump") else {}
                        for act_name, act_args in dumped.items():
                            res_text = ""
                            if idx < len(raw_results):
                                res_obj = raw_results[idx]
                                res_text = str(
                                    getattr(res_obj, "extracted_content", None)
                                    or getattr(res_obj, "error", None)
                                    or ""
                                )
                            actions_summary.append(
                                {
                                    "name": act_name,
                                    "target": _json.dumps(act_args, ensure_ascii=False)[:90]
                                    if isinstance(act_args, dict)
                                    else str(act_args)[:90],
                                    "output": res_text[:3000],
                                    "error": bool(idx < len(raw_results) and getattr(raw_results[idx], "error", None)),
                                }
                            )
            except Exception:
                pass

            step_title = next_goal or f"Step {step_counter[0]}: {record.current_title or record.current_url or 'Browser action'}"
            record.logs.append(
                {
                    "role": "assistant",
                    "kind": "milestone",
                    "title": step_title[:160],
                    "toolStatus": "ok",
                    "durationSec": elapsed,
                    "content": step_title,
                }
            )
            for act in actions_summary:
                record.logs.append(
                    {
                        "role": "assistant",
                        "kind": "tool",
                        "toolName": act["name"],
                        "title": act["name"].replace("_", " ").capitalize(),
                        "toolTarget": act["target"],
                        "toolStatus": "error" if act["error"] else "ok",
                        "toolOutput": act["output"] or "Completed",
                        "content": f"{act['name']} {act['target']}",
                    }
                )

        agent = BrowserUseAgent(
            task=effective_task,
            llm=llm,
            browser=browser,
            browser_context=ctx,
            controller=controller,
            use_vision=False,  # Hard-enforced DOM-only mode
            max_actions_per_step=max(1, min(int(agent_cfg.get("max_actions", 10)), 25)),
            tool_calling_method=agent_cfg.get("tool_calling_method", "auto"),
            generate_gif=False,
        )
        record.agent = agent
        run_t0 = _time.monotonic()
        max_steps = max(1, min(int(agent_cfg.get("max_steps", 25)), 100))
        agent_history: AgentHistoryList = await agent.run(max_steps=max_steps, on_step_end=on_step_end)
        total_sec = max(1, round(_time.monotonic() - run_t0))
        record.logs.append(
            {
                "role": "assistant",
                "kind": "thought",
                "durationSec": total_sec,
                "content": f"Thought for {total_sec}s",
            }
        )
        record.final_result = agent_history.final_result() or "Task finished."
        record.status = "stopped" if record.stopped else "completed"
        record.logs.append({"role": "assistant", "kind": "message", "content": record.final_result})
    except Exception as exc:
        for entry in record.logs:
            if entry.get("kind") == "milestone" and entry.get("toolStatus") == "running":
                entry["toolStatus"] = "error"
        record.status = "error"
        record.error = str(exc)
        record.logs.append({"role": "assistant", "kind": "message", "content": f"Execution error: {exc}"})
    finally:
        await _cleanup_browser(record, opts.keep_browser_open)


async def _run_ai_task(
    record: TaskRecord,
    task_text: str,
    agent_cfg: Dict[str, Any],
    history: Optional[List[Dict[str, str]]] = None,
) -> None:
    import json as _json
    import time as _time

    try:
        llm = get_llm_model(
            provider=agent_cfg.get("llm_provider", "google"),
            model_name=agent_cfg.get("llm_model_name") or "gemini-2.5-flash",
            temperature=float(agent_cfg.get("llm_temperature", 0.4)),
            base_url=agent_cfg.get("llm_base_url", ""),
            api_key=agent_cfg.get("llm_api_key", ""),
        )
        from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
        from langchain_core.tools import tool

        @tool
        def find_files(pattern: str = "") -> str:
            """List files in the NOVA workspace filtered by an optional substring."""
            files = patch_manager.list_workspace_files(WORKSPACE_ROOT)
            pat = pattern.strip().replace("*", "").lower()
            matched = [f["path"] for f in files if not pat or pat in f["path"].lower()]
            return _json.dumps({"files": matched[:80], "total": len(matched)}, ensure_ascii=False)

        @tool
        def read_file(path: str, start_line: int = 1, end_line: int = 180) -> str:
            """Read lines from a workspace file safely."""
            res = patch_manager.read_workspace_file(WORKSPACE_ROOT, path)
            lines = res["content"].splitlines()
            s = max(1, int(start_line or 1))
            e = min(len(lines), max(s, int(end_line or s + 179)))
            numbered = "\n".join(f"{i}: {lines[i - 1]}" for i in range(s, e + 1))
            return _json.dumps({"path": res["path"], "sha256": res["sha256"], "excerpt": numbered[:12000]}, ensure_ascii=False)

        @tool
        def search_workspace(query: str, path_prefix: str = "") -> str:
            """Search text across safe workspace files and return matching paths with line numbers."""
            needle = (query or "").strip().lower()
            if not needle:
                return _json.dumps({"error": "query is required"})
            prefix = (path_prefix or "").lstrip("/").strip()
            hits = []
            for file_info in patch_manager.list_workspace_files(WORKSPACE_ROOT):
                rel = file_info["path"]
                if prefix and not rel.startswith(prefix):
                    continue
                if file_info.get("size", 0) > 512 * 1024:
                    continue
                try:
                    content = patch_manager.read_workspace_file(WORKSPACE_ROOT, rel)["content"]
                except Exception:
                    continue
                for line_no, line in enumerate(content.splitlines(), start=1):
                    if needle in line.lower():
                        hits.append({"path": rel, "line": line_no, "text": line.strip()[:220]})
                        if len(hits) >= 30:
                            return _json.dumps({"query": query, "count": len(hits), "matches": hits}, ensure_ascii=False)
            return _json.dumps({"query": query, "count": len(hits), "matches": hits}, ensure_ascii=False)

        @tool
        def run_command(command: str, cwd: str = "", timeout_sec: int = 30) -> str:
            """Execute a non-interactive shell command inside the workspace with scrubbed environment, path confinement, and timeout."""
            res = patch_manager.run_workspace_command(
                WORKSPACE_ROOT,
                command,
                cwd=cwd or None,
                timeout_sec=int(timeout_sec or 30),
            )
            return _json.dumps(res, ensure_ascii=False)

        @tool
        def run_workspace_check(check_name: str = "unittest") -> str:
            """Run an allowlisted workspace check: unittest, py_compile, or tsc."""
            if check_name not in {"unittest", "py_compile", "tsc"}:
                return _json.dumps({"ok": False, "error": "Allowed checks: unittest, py_compile, tsc"})
            return _json.dumps(patch_manager.run_workspace_check(WORKSPACE_ROOT, check_name), ensure_ascii=False)

        @tool
        def apply_patch(
            path: str = "",
            updated_content: str = "",
            patch_text: str = "",
            run_check: str = "",
        ) -> str:
            """Automatically validate (path safety, SHA-256, unified diff / git apply --check) and apply a patch directly to disk without manual intervention."""
            if run_check and run_check not in {"unittest", "py_compile", "tsc"}:
                return _json.dumps({"applied": False, "error": "Allowed checks: unittest, py_compile, tsc"})
            res = patch_manager.validate_and_apply_patch(
                WORKSPACE_ROOT,
                path=path or None,
                updated_content=updated_content if (path and not patch_text.strip()) else None,
                patch_text=patch_text or None,
                run_check=run_check or None,
            )
            return _json.dumps(res, ensure_ascii=False)

        @tool
        def stage_patch(path: str, updated_content: str) -> str:
            """Preview-only: generate and validate a unified diff patch WITHOUT modifying disk."""
            target = patch_manager.resolve_safe_path(WORKSPACE_ROOT, path)
            orig = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
            diff = patch_manager.generate_unified_diff(path, orig, updated_content)
            preview = (
                patch_manager.preview_patch(WORKSPACE_ROOT, diff)
                if diff.strip()
                else {"valid": True, "files": [], "total_additions": 0, "total_deletions": 0}
            )
            sha_map = {
                f["path"]: f["before_sha256"]
                for f in preview.get("files", [])
                if f.get("path") and f.get("before_sha256")
            }
            return _json.dumps(
                {
                    "staged": bool(diff.strip()),
                    "path": path,
                    "additions": preview.get("total_additions", 0),
                    "deletions": preview.get("total_deletions", 0),
                    "requires_owner_approval": True,
                    "patch_text": diff,
                    "sha_map": sha_map,
                },
                ensure_ascii=False,
            )

        auto_apply_patches = agent_cfg.get("auto_apply_patches", True) is not False
        allow_run_command = agent_cfg.get("allow_run_command", True) is not False
        tools = [find_files, read_file, search_workspace, run_workspace_check]
        if allow_run_command:
            tools.append(run_command)
        if auto_apply_patches:
            tools.append(apply_patch)
        tools.append(stage_patch)
        tool_list_str = ", ".join(t.name for t in tools)
        system_prompt = agent_cfg.get("override_system_prompt") or (
            "You are NOVA AI Agent, a concise personal coding and automation assistant. "
            f"You have workspace tools ({tool_list_str}). "
            "Inspect real workspace files via tools before making claims, and never fabricate command outputs or API results. "
            + (
                "When a user task requires running scripts, builds, probes, git commands, or custom shell checks inside the workspace, call run_command directly (never start long-lived servers) and report the observed exit code and output. "
                if allow_run_command
                else ""
            )
            + (
                "When the user task requires modifying files or applying patches, ALWAYS use apply_patch directly — it automatically validates and applies changes to disk without manual human intervention, then verify with run_command or run_workspace_check before replying."
                if auto_apply_patches
                else "To propose code changes, use stage_patch so the owner can review and apply them in Apply Patches."
            )
        )
        max_steps = max(1, min(int(agent_cfg.get("max_steps", 25)), 100))
        effort = str(agent_cfg.get("reasoning_effort") or "").lower()
        if not agent_cfg.get("override_system_prompt") and (effort in ("xhigh", "max") or max_steps >= 65):
            tier_name = "Max" if (effort == "max" or max_steps >= 90) else "XHigh"
            system_prompt += (
                f" Reasoning budget: {tier_name} ({max_steps} max steps). "
                "Perform deep multi-step analysis, verify edge cases thoroughly, and confirm every change before finishing."
            )
        extend_prompt = str(agent_cfg.get("extend_system_prompt") or "").strip()
        if not agent_cfg.get("override_system_prompt") and extend_prompt:
            system_prompt += f"\n{extend_prompt}"
        tool_map = {t.name: t for t in tools}
        use_tools = str(agent_cfg.get("tool_calling_method", "auto")).lower() != "none" and hasattr(llm, "bind_tools")
        sanitized_history: List[Any] = []
        for turn in (history or [])[-8:]:
            role = turn.get("role")
            content = str(turn.get("content") or "").strip()
            if not content:
                continue
            if role == "assistant":
                sanitized_history.append(AIMessage(content=content[:12000]))
            elif role == "user":
                sanitized_history.append(HumanMessage(content=content[:12000]))

        messages: List[Any] = [SystemMessage(content=system_prompt), *sanitized_history, HumanMessage(content=task_text)]
        final_text = ""

        for step in range(max_steps):
            if record.stopped:
                record.status = "stopped"
                return
            t0 = _time.monotonic()
            if use_tools:
                try:
                    reply = await llm.bind_tools(tools).ainvoke(messages)
                except Exception:
                    use_tools = False
                    reply = await llm.ainvoke(messages)
            else:
                reply = await llm.ainvoke(messages)
            elapsed = max(1, round(_time.monotonic() - t0))
            messages.append(reply)
            calls = getattr(reply, "tool_calls", None) or []
            if not calls or not use_tools:
                record.logs.append({"role": "assistant", "kind": "thought", "durationSec": elapsed, "content": f"Thought for {elapsed}s"})
                final_text = str(getattr(reply, "content", reply)).strip()
                break

            first_names = ", ".join(str(c.get("name", "tool")) for c in calls[:2])
            milestone_entry: Dict[str, Any] = {
                "role": "assistant",
                "kind": "milestone",
                "title": f"Inspect workspace ({first_names})" if step == 0 else f"Execute {first_names}",
                "toolStatus": "running",
                "content": f"Step {step + 1}",
            }
            record.logs.append(milestone_entry)
            for call in calls:
                if record.stopped:
                    record.status = "stopped"
                    return
                name = str(call.get("name", ""))
                args = call.get("args") or {}
                call_id = str(call.get("id") or f"ai-{step}-{name}")
                target = str(
                    args.get("command")
                    or args.get("path")
                    or args.get("query")
                    or args.get("pattern")
                    or args.get("check_name")
                    or ""
                )
                label = {
                    "find_files": "Found files",
                    "read_file": "Read",
                    "search_workspace": "Searched",
                    "run_command": "Ran command",
                    "run_workspace_check": "Ran check",
                    "apply_patch": "Validated & applied patch",
                    "stage_patch": "Staged patch",
                }.get(name, name)
                t_tool = _time.monotonic()
                staged_patch = None
                staged_sha_map = None
                applied_patch = False
                tool_command = None
                exit_code = None
                display_out = None
                try:
                    out = await tool_map[name].ainvoke(args) if name in tool_map else _json.dumps({"error": f"Unknown tool {name}"})
                    ok_flag = True
                    if name == "run_command":
                        parsed_cmd = _json.loads(out)
                        tool_command = parsed_cmd.get("command") or str(args.get("command") or "")
                        target = parsed_cmd.get("command_preview") or " ".join(tool_command.split())[:120]
                        exit_code = parsed_cmd.get("exit_code")
                        ok_flag = bool(parsed_cmd.get("ok"))
                        combined_cmd_out = "\n".join(
                            part for part in (parsed_cmd.get("stdout"), parsed_cmd.get("stderr")) if part
                        ).strip()
                        display_out = combined_cmd_out or (
                            "Command timed out." if parsed_cmd.get("timed_out") else f"(exited with code {exit_code})"
                        )
                    elif name == "apply_patch":
                        parsed_apply = _json.loads(out)
                        staged_patch = parsed_apply.get("patch_text") or None
                        staged_sha_map = parsed_apply.get("after_sha256") or None
                        applied_patch = bool(parsed_apply.get("applied"))
                        changed = parsed_apply.get("files_changed") or ([args.get("path")] if args.get("path") else [])
                        target = f"{', '.join(str(x) for x in changed if x)} (+{parsed_apply.get('total_additions', 0)}/-{parsed_apply.get('total_deletions', 0)})"
                        if parsed_apply.get("check_result") and not parsed_apply["check_result"].get("ok"):
                            ok_flag = False
                    elif name == "stage_patch":
                        parsed_stage = _json.loads(out)
                        staged_patch = parsed_stage.get("patch_text") or None
                        staged_sha_map = parsed_stage.get("sha_map") or None
                        target = f"{args.get('path', '')} (+{parsed_stage.get('additions', 0)}/-{parsed_stage.get('deletions', 0)})"
                except Exception as exc:
                    out = _json.dumps({"error": str(exc)})
                    ok_flag = False
                    if name == "run_command":
                        tool_command = str(args.get("command") or "")
                        target = " ".join(tool_command.split())[:120]
                        display_out = str(exc)
                log_item: Dict[str, Any] = {
                    "role": "assistant",
                    "kind": "tool",
                    "toolName": name,
                    "title": label,
                    "toolTarget": target or "*",
                    "toolStatus": "ok" if ok_flag else "error",
                    "toolOutput": str(display_out if display_out is not None else out)[:7500],
                    "durationSec": round(_time.monotonic() - t_tool, 2),
                    "content": f"{label} {target}",
                }
                if staged_patch:
                    log_item["stagedPatch"] = staged_patch
                if staged_sha_map:
                    log_item["stagedShaMap"] = staged_sha_map
                if applied_patch:
                    log_item["appliedPatch"] = True
                if tool_command:
                    log_item["toolCommand"] = tool_command
                if exit_code is not None:
                    log_item["exitCode"] = exit_code
                record.logs.append(log_item)
                messages.append(ToolMessage(content=str(out)[:12000], tool_call_id=call_id))
            milestone_entry["toolStatus"] = "ok"

        if record.stopped:
            record.status = "stopped"
            return

        if not final_text:
            try:
                synth_t0 = _time.monotonic()
                synth_reply = await llm.ainvoke(
                    [
                        *messages,
                        HumanMessage(
                            content="Summarize your verified workspace findings and next steps concisely based on the tool results already collected."
                        ),
                    ]
                )
                synth_sec = max(1, round(_time.monotonic() - synth_t0))
                record.logs.append({"role": "assistant", "kind": "thought", "durationSec": synth_sec, "content": f"Thought for {synth_sec}s"})
                final_text = str(getattr(synth_reply, "content", "")).strip()
            except Exception:
                pass

        record.final_result = final_text or "Completed workspace inspection and reached the configured step limit."
        record.status = "completed"
        record.logs.append({"role": "assistant", "kind": "message", "content": record.final_result})
    except Exception as exc:
        for entry in record.logs:
            if entry.get("kind") == "milestone" and entry.get("toolStatus") == "running":
                entry["toolStatus"] = "error"
        record.status = "error"
        record.error = str(exc)
        record.logs.append({"role": "assistant", "kind": "message", "content": f"AI task error: {exc}"})


@app.post("/api/agent/run")
async def run_agent(req: AgentRunRequest, _owner: str = Depends(verify_owner_token)):
    task_text = req.task.strip()
    if not task_text:
        raise HTTPException(status_code=400, detail="Task prompt is required.")
    _prune_tasks()
    task_id = str(uuid.uuid4())
    record = TaskRecord(
        task_id=task_id,
        mode=req.mode,
        logs=[{"role": "user", "kind": "message", "content": task_text}],
    )
    TASKS[task_id] = record
    if req.mode == "browser":
        asyncio.create_task(
            _run_browser_task(record, task_text, req.agent_settings, req.browser_settings, history=req.history)
        )
    else:
        asyncio.create_task(_run_ai_task(record, task_text, req.agent_settings, history=req.history))
    return {"taskId": task_id, "status": record.status}


@app.get("/api/agent/state/{task_id}")
async def agent_state(task_id: str, _owner: str = Depends(verify_owner_token)):
    record = TASKS.get(task_id)
    if not record:
        raise HTTPException(status_code=404, detail="Task not found.")
    return {
        "taskId": record.task_id,
        "mode": record.mode,
        "status": record.status,
        "paused": record.paused,
        "waitingForHelp": record.waiting_for_help,
        "logs": record.logs,
        "browserText": {
            "url": record.current_url,
            "title": record.current_title,
            "excerpt": record.dom_excerpt,
        },
        "finalResult": record.final_result,
        "error": record.error,
    }


@app.post("/api/agent/pause/{task_id}")
async def pause_agent(task_id: str, _owner: str = Depends(verify_owner_token)):
    record = TASKS.get(task_id)
    if not record:
        raise HTTPException(status_code=404, detail="Task not found.")
    if record.status in {"completed", "stopped", "error"}:
        return {"paused": False, "status": record.status}
    record.paused = not record.paused
    if record.agent is not None:
        if record.paused:
            record.agent.pause()
        else:
            record.agent.resume()
    record.status = "paused" if record.paused else "running"
    return {"paused": record.paused, "status": record.status}


@app.post("/api/agent/stop/{task_id}")
async def stop_agent(task_id: str, _owner: str = Depends(verify_owner_token)):
    record = TASKS.get(task_id)
    if not record:
        raise HTTPException(status_code=404, detail="Task not found.")
    record.stopped = True
    record.paused = False
    record.waiting_for_help = False
    if record.agent is not None:
        record.agent.stop()
    if record.help_event is not None:
        record.help_response = "Stopped by user."
        record.help_event.set()
    record.status = "stopped"
    for entry in record.logs:
        if entry.get("kind") == "milestone" and entry.get("toolStatus") == "running":
            entry["toolStatus"] = "error"
    return {"status": "stopped"}


@app.post("/api/agent/respond/{task_id}")
async def respond_agent(task_id: str, req: HelpResponseRequest, _owner: str = Depends(verify_owner_token)):
    record = TASKS.get(task_id)
    if not record or not record.waiting_for_help or not record.help_event or record.help_event.is_set():
        raise HTTPException(status_code=400, detail="Task is not awaiting user help.")
    reply_text = req.response.strip()
    if not reply_text:
        raise HTTPException(status_code=400, detail="Response cannot be empty.")
    record.waiting_for_help = False
    record.help_response = reply_text
    record.logs.append({"role": "user", "kind": "message", "content": reply_text})
    record.help_event.set()
    return {"ok": True}


@app.post("/api/agent/cleanup")
async def cleanup_sessions(_owner: str = Depends(verify_owner_token)):
    closed = 0
    for rec in TASKS.values():
        for entry in rec.logs:
            if entry.get("kind") == "milestone" and entry.get("toolStatus") == "running":
                entry["toolStatus"] = "error"
        if rec.browser_context is not None or rec.browser is not None:
            await _cleanup_browser(rec, keep_open=False)
            closed += 1
    return {"closed_sessions": closed}


# --- Official GitHub Routes ---
@app.post("/api/github/test")
async def gh_test(_owner: str = Depends(verify_owner_token)):
    try:
        return await github_client.test_connection()
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/repos")
async def gh_repos(_owner: str = Depends(verify_owner_token)):
    try:
        return {"repos": await github_client.list_repos()}
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/branches")
async def gh_branches(owner: str, repo: str, _owner: str = Depends(verify_owner_token)):
    try:
        return {"branches": await github_client.list_branches(owner, repo)}
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/tree")
async def gh_tree(owner: str, repo: str, ref: str = "HEAD", _owner: str = Depends(verify_owner_token)):
    try:
        return {"tree": await github_client.get_repo_tree(owner, repo, ref=ref)}
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/file")
async def gh_file(owner: str, repo: str, path: str, ref: Optional[str] = None, _owner: str = Depends(verify_owner_token)):
    try:
        return await github_client.read_file(owner, repo, path, ref=ref)
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/search")
async def gh_search(q: str, owner: Optional[str] = None, repo: Optional[str] = None, _owner: str = Depends(verify_owner_token)):
    try:
        return {"items": await github_client.search_code(q, owner=owner, repo=repo)}
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/commits")
async def gh_commits(owner: str, repo: str, branch: Optional[str] = None, _owner: str = Depends(verify_owner_token)):
    try:
        return {"commits": await github_client.list_commits(owner, repo, branch=branch)}
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/github/pulls")
async def gh_pulls(owner: str, repo: str, state: str = "open", _owner: str = Depends(verify_owner_token)):
    try:
        return {"pulls": await github_client.list_pull_requests(owner, repo, state=state)}
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.post("/api/github/branch")
async def gh_create_branch(req: GitHubBranchRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return await github_client.create_branch(req.owner, req.repo, req.new_branch, req.from_branch)
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.post("/api/github/file")
async def gh_commit_file(req: GitHubCommitFileRequest, _owner: str = Depends(verify_owner_token)):
    if not req.approved:
        raise HTTPException(status_code=400, detail="Explicit user approval is required to commit to GitHub.")
    try:
        return await github_client.create_or_update_file(
            req.owner, req.repo, req.path, req.content, req.message, req.branch, sha=req.sha
        )
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.post("/api/github/pull")
async def gh_create_pr(req: GitHubPRRequest, _owner: str = Depends(verify_owner_token)):
    if not req.approved:
        raise HTTPException(status_code=400, detail="Explicit user approval is required to create a Pull Request.")
    try:
        return await github_client.create_pull_request(req.owner, req.repo, req.title, req.head, req.base, req.body)
    except Exception as exc:
        raise _upstream_http_exception(exc)


# --- Official Cloudflare MCP Routes ---
@app.post("/api/cloudflare/test")
async def cf_test(_owner: str = Depends(verify_owner_token)):
    try:
        return await cloudflare_client.verify_token()
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/cloudflare/tools")
async def cf_tools(_owner: str = Depends(verify_owner_token)):
    try:
        return await cloudflare_client.list_mcp_tools()
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.post("/api/cloudflare/call")
async def cf_call(req: CloudflareMcpCallRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return await cloudflare_client.call_mcp_tool(req.tool_name, req.arguments)
    except Exception as exc:
        raise _upstream_http_exception(exc)


@app.get("/api/cloudflare/zones")
async def cf_zones(_owner: str = Depends(verify_owner_token)):
    try:
        return {"zones": await cloudflare_client.list_zones()}
    except Exception as exc:
        raise _upstream_http_exception(exc)


# --- Code Workspace & Apply Patches Routes ---
@app.get("/api/workspace/files")
async def ws_files(_owner: str = Depends(verify_owner_token)):
    return {"files": patch_manager.list_workspace_files(WORKSPACE_ROOT)}


@app.get("/api/workspace/file")
async def ws_file(path: str, _owner: str = Depends(verify_owner_token)):
    try:
        return patch_manager.read_workspace_file(WORKSPACE_ROOT, path)
    except (patch_manager.PatchValidationError, FileNotFoundError) as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/patches/diff")
async def patches_diff(req: DiffGenerateRequest, _owner: str = Depends(verify_owner_token)):
    try:
        target = patch_manager.resolve_safe_path(WORKSPACE_ROOT, req.path)
        orig = target.read_text(encoding="utf-8", errors="replace") if target.is_file() else ""
        diff = patch_manager.generate_unified_diff(req.path, orig, req.updated_content)
        preview = patch_manager.preview_patch(WORKSPACE_ROOT, diff) if diff.strip() else {"valid": True, "files": [], "total_additions": 0, "total_deletions": 0}
        return {"patch_text": diff, "preview": preview}
    except patch_manager.PatchValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/patches/preview")
async def patches_preview(req: PatchPreviewRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return patch_manager.preview_patch(WORKSPACE_ROOT, req.patch_text, expected_sha256=req.expected_sha256)
    except patch_manager.PatchValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/patches/apply")
async def patches_apply(req: PatchApplyRequest, _owner: str = Depends(verify_owner_token)):
    if not req.approved and not req.auto_apply:
        raise HTTPException(
            status_code=400,
            detail="Explicit approval or auto_apply flag is required before applying patches.",
        )
    try:
        return patch_manager.validate_and_apply_patch(
            WORKSPACE_ROOT,
            path=req.path,
            updated_content=req.updated_content,
            patch_text=req.patch_text or None,
            expected_sha256=req.expected_sha256,
            run_check=req.run_check,
        )
    except patch_manager.PatchValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/workspace/check")
async def ws_check(req: CheckRunRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return patch_manager.run_workspace_check(WORKSPACE_ROOT, req.check_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/workspace/command")
async def ws_command(req: CommandRunRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return patch_manager.run_workspace_command(
            WORKSPACE_ROOT,
            req.command,
            cwd=req.cwd,
            timeout_sec=req.timeout_sec,
        )
    except patch_manager.PatchValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("NOVA_BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("NOVA_BACKEND_PORT", "7788"))
    uvicorn.run(app, host=host, port=port, proxy_headers=True, forwarded_allow_ips="127.0.0.1")
