"""
NOVA AI Browser — Local Python Runtime API (Android Termux / Linux / Desktop).
Exposes FastAPI routes on 127.0.0.1:7788 with owner-only token auth,
strict origin allowlisting, DOM-only Browser Use execution, AI provider testing,
official GitHub & Cloudflare MCP integrations, and approval-gated patch application.
"""

import asyncio
import hmac
import logging
import os
import uuid
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from nova_diag import collect_diagnostics
from src.browser.dom_runner import build_dom_only_options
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


class AgentRunRequest(BaseModel):
    task: str
    mode: str = "browser"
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
    patch_text: str
    approved: bool = False
    expected_sha256: Optional[Dict[str, str]] = None
    run_check: Optional[str] = None


class CheckRunRequest(BaseModel):
    check_name: str = "unittest"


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
    return {"ok": True, "service": "nova-backend", "screenshots_disabled": True, "recordings_disabled": True}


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
    return await test_llm_connection(
        provider=req.provider,
        model_name=req.model_name,
        base_url=req.base_url,
        api_key=req.api_key,
        temperature=req.temperature,
    )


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


async def _run_browser_task(record: TaskRecord, task_text: str, agent_cfg: Dict[str, Any], browser_cfg: Dict[str, Any]) -> None:

    # NOVA_ANDROID_WEBVIEW_DISPATCH
    # The Android companion app owns the WebView; no ADB, CDP, or Playwright browser is used.
    if (
        str(browser_cfg.get("engine", "")).lower() == "android_webview"
        or os.getenv("NOVA_BROWSER_ENGINE", "").strip().lower() == "android_webview"
    ):
        from src.browser.android_webview_agent import run_android_webview_task
        await run_android_webview_task(record, task_text, agent_cfg)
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
            model_name=agent_cfg.get("llm_model_name", "gemini-3.5-flash-lite"),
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

        async def on_step_end(agent_instance: Any) -> None:
            try:
                page = await ctx.get_current_page()
                if page:
                    record.current_url = page.url or ""
                    record.current_title = await page.title()
            except Exception:
                pass
            record.logs.append({"role": "assistant", "content": f"Completed step {len(record.logs)}"})

        agent = BrowserUseAgent(
            task=task_text,
            llm=llm,
            browser=browser,
            browser_context=ctx,
            controller=controller,
            use_vision=False,  # Hard-enforced DOM-only mode
            max_actions_per_step=int(agent_cfg.get("max_actions", 10)),
            tool_calling_method=agent_cfg.get("tool_calling_method", "auto"),
            generate_gif=False,
        )
        record.agent = agent
        history: AgentHistoryList = await agent.run(max_steps=int(agent_cfg.get("max_steps", 25)), on_step_end=on_step_end)
        record.final_result = history.final_result() or "Task finished."
        record.status = "stopped" if record.stopped else "completed"
        record.logs.append({"role": "assistant", "content": record.final_result})
    except Exception as exc:
        record.status = "error"
        record.error = str(exc)
        record.logs.append({"role": "assistant", "content": f"Execution error: {exc}"})
    finally:
        await _cleanup_browser(record, opts.keep_browser_open)


async def _run_ai_task(record: TaskRecord, task_text: str, agent_cfg: Dict[str, Any]) -> None:
    try:
        llm = get_llm_model(
            provider=agent_cfg.get("llm_provider", "google"),
            model_name=agent_cfg.get("llm_model_name", "gemini-3.5-flash-lite"),
            temperature=float(agent_cfg.get("llm_temperature", 0.4)),
            base_url=agent_cfg.get("llm_base_url", ""),
            api_key=agent_cfg.get("llm_api_key", ""),
        )
        from langchain_core.messages import HumanMessage, SystemMessage

        system_prompt = agent_cfg.get("override_system_prompt") or (
            "You are NOVA AI Agent, a concise personal coding and automation assistant. "
            "Never fabricate command outputs or API results."
        )
        reply = await llm.ainvoke([SystemMessage(content=system_prompt), HumanMessage(content=task_text)])
        record.final_result = str(getattr(reply, "content", reply))
        record.status = "completed"
        record.logs.append({"role": "assistant", "content": record.final_result})
    except Exception as exc:
        record.status = "error"
        record.error = str(exc)
        record.logs.append({"role": "assistant", "content": f"AI task error: {exc}"})


@app.post("/api/agent/run")
async def run_agent(req: AgentRunRequest, _owner: str = Depends(verify_owner_token)):
    task_text = req.task.strip()
    if not task_text:
        raise HTTPException(status_code=400, detail="Task prompt is required.")
    task_id = str(uuid.uuid4())
    record = TaskRecord(
        task_id=task_id,
        mode=req.mode,
        logs=[{"role": "user", "content": task_text}],
    )
    TASKS[task_id] = record
    if req.mode == "browser":
        asyncio.create_task(_run_browser_task(record, task_text, req.agent_settings, req.browser_settings))
    else:
        asyncio.create_task(_run_ai_task(record, task_text, req.agent_settings))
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
    if record.agent is not None:
        record.agent.stop()
    if record.help_event is not None:
        record.help_response = "Stopped by user."
        record.help_event.set()
    record.status = "stopped"
    return {"status": "stopped"}


@app.post("/api/agent/respond/{task_id}")
async def respond_agent(task_id: str, req: HelpResponseRequest, _owner: str = Depends(verify_owner_token)):
    record = TASKS.get(task_id)
    if not record or not record.help_event:
        raise HTTPException(status_code=400, detail="Task is not awaiting user help.")
    record.help_response = req.response
    record.logs.append({"role": "user", "content": req.response})
    record.help_event.set()
    return {"ok": True}


@app.post("/api/agent/cleanup")
async def cleanup_sessions(_owner: str = Depends(verify_owner_token)):
    closed = 0
    for rec in TASKS.values():
        if rec.browser_context is not None or rec.browser is not None:
            await _cleanup_browser(rec, keep_open=False)
            closed += 1
    return {"closed_sessions": closed}


# --- Official GitHub Routes ---
@app.post("/api/github/test")
async def gh_test(_owner: str = Depends(verify_owner_token)):
    return await github_client.test_connection()


@app.get("/api/github/repos")
async def gh_repos(_owner: str = Depends(verify_owner_token)):
    return {"repos": await github_client.list_repos()}


@app.get("/api/github/branches")
async def gh_branches(owner: str, repo: str, _owner: str = Depends(verify_owner_token)):
    return {"branches": await github_client.list_branches(owner, repo)}


@app.get("/api/github/tree")
async def gh_tree(owner: str, repo: str, ref: str = "HEAD", _owner: str = Depends(verify_owner_token)):
    return {"tree": await github_client.get_repo_tree(owner, repo, ref=ref)}


@app.get("/api/github/file")
async def gh_file(owner: str, repo: str, path: str, ref: Optional[str] = None, _owner: str = Depends(verify_owner_token)):
    return await github_client.read_file(owner, repo, path, ref=ref)


@app.get("/api/github/search")
async def gh_search(q: str, owner: Optional[str] = None, repo: Optional[str] = None, _owner: str = Depends(verify_owner_token)):
    return {"items": await github_client.search_code(q, owner=owner, repo=repo)}


@app.get("/api/github/commits")
async def gh_commits(owner: str, repo: str, branch: Optional[str] = None, _owner: str = Depends(verify_owner_token)):
    return {"commits": await github_client.list_commits(owner, repo, branch=branch)}


@app.get("/api/github/pulls")
async def gh_pulls(owner: str, repo: str, state: str = "open", _owner: str = Depends(verify_owner_token)):
    return {"pulls": await github_client.list_pull_requests(owner, repo, state=state)}


@app.post("/api/github/branch")
async def gh_create_branch(req: GitHubBranchRequest, _owner: str = Depends(verify_owner_token)):
    return await github_client.create_branch(req.owner, req.repo, req.new_branch, req.from_branch)


@app.post("/api/github/file")
async def gh_commit_file(req: GitHubCommitFileRequest, _owner: str = Depends(verify_owner_token)):
    if not req.approved:
        raise HTTPException(status_code=400, detail="Explicit user approval is required to commit to GitHub.")
    return await github_client.create_or_update_file(
        req.owner, req.repo, req.path, req.content, req.message, req.branch, sha=req.sha
    )


@app.post("/api/github/pull")
async def gh_create_pr(req: GitHubPRRequest, _owner: str = Depends(verify_owner_token)):
    if not req.approved:
        raise HTTPException(status_code=400, detail="Explicit user approval is required to create a Pull Request.")
    return await github_client.create_pull_request(req.owner, req.repo, req.title, req.head, req.base, req.body)


# --- Official Cloudflare MCP Routes ---
@app.post("/api/cloudflare/test")
async def cf_test(_owner: str = Depends(verify_owner_token)):
    return await cloudflare_client.verify_token()


@app.get("/api/cloudflare/tools")
async def cf_tools(_owner: str = Depends(verify_owner_token)):
    return await cloudflare_client.list_mcp_tools()


@app.post("/api/cloudflare/call")
async def cf_call(req: CloudflareMcpCallRequest, _owner: str = Depends(verify_owner_token)):
    return await cloudflare_client.call_mcp_tool(req.tool_name, req.arguments)


@app.get("/api/cloudflare/zones")
async def cf_zones(_owner: str = Depends(verify_owner_token)):
    return {"zones": await cloudflare_client.list_zones()}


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
    try:
        res = patch_manager.apply_patch(
            WORKSPACE_ROOT,
            req.patch_text,
            approved=req.approved,
            expected_sha256=req.expected_sha256,
        )
        if req.run_check:
            res["check_result"] = patch_manager.run_workspace_check(WORKSPACE_ROOT, req.run_check)
        return res
    except patch_manager.PatchValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/workspace/check")
async def ws_check(req: CheckRunRequest, _owner: str = Depends(verify_owner_token)):
    try:
        return patch_manager.run_workspace_check(WORKSPACE_ROOT, req.check_name)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


if __name__ == "__main__":
    import uvicorn

    host = os.getenv("NOVA_BACKEND_HOST", "127.0.0.1")
    port = int(os.getenv("NOVA_BACKEND_PORT", "7788"))
    uvicorn.run(app, host=host, port=port)
