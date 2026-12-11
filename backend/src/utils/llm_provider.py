import ipaddress
import os
import time
from typing import Any, Dict, Optional
from urllib.parse import quote, urlparse

from src.utils import config


def _validate_endpoint_url(raw_url: str, *, allow_private_local: bool = False) -> str:
    cleaned = raw_url.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Endpoint URL must use http:// or https://.")
    if parsed.username or parsed.password:
        raise ValueError("Endpoint URL cannot embed credentials.")
    host = (parsed.hostname or "").strip().lower().strip("[]")
    if not host:
        raise ValueError("Endpoint URL must include a valid host.")
    if host.startswith("::ffff:"):
        host = host[7:]
    if host in {"metadata.google.internal", "metadata", "169.254.169.254", "fd00:ec2::254"} or host.startswith(
        ("169.254.", "fe80:")
    ):
        raise ValueError("Endpoint URL host is restricted.")
    is_local_name = host in {"localhost", "0.0.0.0"} or host.endswith(".local")
    is_private_ip = False
    try:
        ip_obj = ipaddress.ip_address(host)
        if ip_obj.is_link_local:
            raise ValueError("Endpoint URL host is restricted.")
        is_private_ip = ip_obj.is_loopback or ip_obj.is_private or ip_obj.is_unspecified or ip_obj.is_reserved
    except ValueError as ip_err:
        if "restricted" in str(ip_err):
            raise
    if not allow_private_local and (is_local_name or is_private_ip):
        raise ValueError("Endpoint URL must target a public host.")
    return cleaned


def _resolve_api_key(provider: str, provided_key: Optional[str] = None) -> str:
    if provided_key and provided_key.strip():
        return provided_key.strip()
    if provider == "google":
        return os.getenv("GOOGLE_API_KEY", "") or os.getenv("GEMINI_API_KEY", "")
    if provider == "siliconflow":
        return os.getenv("SiliconFLOW_API_KEY", "") or os.getenv("SILICONFLOW_API_KEY", "")
    env_var = f"{provider.upper()}_API_KEY"
    return os.getenv(env_var, "")


def _resolve_base_url(provider: str, provided_url: Optional[str] = None) -> str:
    if provided_url and provided_url.strip():
        return _validate_endpoint_url(provided_url, allow_private_local=(provider == "ollama"))
    meta = config.PROVIDER_METADATA.get(provider, {})
    env_var = f"{provider.upper()}_ENDPOINT"
    if provider == "siliconflow":
        raw = os.getenv("SiliconFLOW_ENDPOINT", "") or meta.get("default_endpoint", "")
    else:
        raw = os.getenv(env_var, "") or meta.get("default_endpoint", "")
    raw = raw.strip().rstrip("/")
    if not raw:
        return ""
    return _validate_endpoint_url(raw, allow_private_local=(provider == "ollama"))


def _is_reasoning_model_without_temp(provider: str, model_name: str) -> bool:
    name = (model_name or "").strip().lower()
    if not name:
        return False
    if provider == "google":
        return name.startswith("gemini-4-")
    if provider in {"openai", "azure_openai"}:
        return name.startswith(("o1", "o3", "o4", "gpt-5", "gpt-6"))
    if provider == "deepseek":
        return name == "deepseek-reasoner"
    return False


def get_llm_model(provider: str, **kwargs):
    """
    Build a LangChain chat model for BrowserUseAgent with tool calling preserved.
    Imports LangChain provider integrations lazily so helper/diagnostic scripts stay lightweight.
    """
    from langchain_anthropic import ChatAnthropic
    from langchain_google_genai import ChatGoogleGenerativeAI
    from langchain_ibm import ChatWatsonx
    from langchain_mistralai import ChatMistralAI
    from langchain_ollama import ChatOllama
    from langchain_openai import AzureChatOpenAI, ChatOpenAI
    from langchain_core.language_models.base import LanguageModelInput
    from langchain_core.messages import AIMessage, SystemMessage
    from langchain_core.runnables import RunnableConfig
    from openai import OpenAI

    class DeepSeekR1ChatOpenAI(ChatOpenAI):
        def __init__(self, *args: Any, **kw: Any) -> None:
            super().__init__(*args, **kw)
            self.client = OpenAI(base_url=kw.get("base_url"), api_key=kw.get("api_key"))

        async def ainvoke(
            self,
            input: LanguageModelInput,
            config: Optional[RunnableConfig] = None,
            *,
            stop: Optional[list[str]] = None,
            **kw: Any,
        ) -> AIMessage:
            message_history = []
            for input_ in input:
                if isinstance(input_, SystemMessage):
                    message_history.append({"role": "system", "content": input_.content})
                elif isinstance(input_, AIMessage):
                    message_history.append({"role": "assistant", "content": input_.content})
                else:
                    message_history.append({"role": "user", "content": input_.content})
            response = self.client.chat.completions.create(model=self.model_name, messages=message_history)
            msg = response.choices[0].message
            return AIMessage(content=msg.content, reasoning_content=getattr(msg, "reasoning_content", None))

        def invoke(
            self,
            input: LanguageModelInput,
            config: Optional[RunnableConfig] = None,
            *,
            stop: Optional[list[str]] = None,
            **kw: Any,
        ) -> AIMessage:
            message_history = []
            for input_ in input:
                if isinstance(input_, SystemMessage):
                    message_history.append({"role": "system", "content": input_.content})
                elif isinstance(input_, AIMessage):
                    message_history.append({"role": "assistant", "content": input_.content})
                else:
                    message_history.append({"role": "user", "content": input_.content})
            response = self.client.chat.completions.create(model=self.model_name, messages=message_history)
            msg = response.choices[0].message
            return AIMessage(content=msg.content, reasoning_content=getattr(msg, "reasoning_content", None))

    class DeepSeekR1ChatOllama(ChatOllama):
        async def ainvoke(
            self,
            input: LanguageModelInput,
            config: Optional[RunnableConfig] = None,
            *,
            stop: Optional[list[str]] = None,
            **kw: Any,
        ) -> AIMessage:
            org_ai_message = await super().ainvoke(input=input)
            org_content = str(org_ai_message.content)
            parts = org_content.split("</think>")
            reasoning_content = parts[0].replace("<think>", "") if len(parts) > 1 else ""
            content = parts[1] if len(parts) > 1 else org_content
            if "**JSON Response:**" in content:
                content = content.split("**JSON Response:**")[-1]
            return AIMessage(content=content, reasoning_content=reasoning_content)

        def invoke(
            self,
            input: LanguageModelInput,
            config: Optional[RunnableConfig] = None,
            *,
            stop: Optional[list[str]] = None,
            **kw: Any,
        ) -> AIMessage:
            org_ai_message = super().invoke(input=input)
            org_content = str(org_ai_message.content)
            parts = org_content.split("</think>")
            reasoning_content = parts[0].replace("<think>", "") if len(parts) > 1 else ""
            content = parts[1] if len(parts) > 1 else org_content
            if "**JSON Response:**" in content:
                content = content.split("**JSON Response:**")[-1]
            return AIMessage(content=content, reasoning_content=reasoning_content)

    api_key = _resolve_api_key(provider, kwargs.get("api_key"))
    if provider not in ["ollama", "bedrock"] and not api_key:
        provider_display = config.PROVIDER_DISPLAY_NAMES.get(provider, provider.upper())
        env_var = config.PROVIDER_METADATA.get(provider, {}).get("env_var", f"{provider.upper()}_API_KEY")
        raise ValueError(
            f"{provider_display} API key not found. Set {env_var} on the server or provide it for this request."
        )

    base_url = _resolve_base_url(provider, kwargs.get("base_url"))
    temperature = kwargs.get("temperature", 0.0)

    if provider == "anthropic":
        anthropic_temp = min(1.0, max(0.0, float(temperature)))
        return ChatAnthropic(
            model=kwargs.get("model_name", "claude-3-5-sonnet-20241022"),
            temperature=anthropic_temp,
            base_url=base_url or "https://api.anthropic.com",
            api_key=api_key,
        )
    if provider == "mistral":
        return ChatMistralAI(
            model=kwargs.get("model_name", "mistral-large-latest"),
            temperature=temperature,
            base_url=base_url or "https://api.mistral.ai/v1",
            api_key=api_key,
        )
    if provider == "openai":
        openai_model = kwargs.get("model_name", "gpt-4o")
        openai_kw: Dict[str, Any] = {
            "model": openai_model,
            "base_url": base_url or "https://api.openai.com/v1",
            "api_key": api_key,
        }
        if not _is_reasoning_model_without_temp("openai", str(openai_model)):
            openai_kw["temperature"] = temperature
        return ChatOpenAI(**openai_kw)
    if provider == "grok":
        return ChatOpenAI(
            model=kwargs.get("model_name", "grok-3"),
            temperature=temperature,
            base_url=base_url or "https://api.x.ai/v1",
            api_key=api_key,
        )
    if provider == "deepseek":
        ds_url = base_url or "https://api.deepseek.com/v1"
        if kwargs.get("model_name", "deepseek-chat") == "deepseek-reasoner":
            return DeepSeekR1ChatOpenAI(
                model="deepseek-reasoner",
                temperature=temperature,
                base_url=ds_url,
                api_key=api_key,
            )
        return ChatOpenAI(
            model=kwargs.get("model_name", "deepseek-chat"),
            temperature=temperature,
            base_url=ds_url,
            api_key=api_key,
        )
    if provider == "google":
        google_model = kwargs.get("model_name", "gemini-2.5-flash")
        google_kw: Dict[str, Any] = {
            "model": google_model,
            "api_key": api_key,
        }
        if not str(google_model).startswith("gemini-4-"):
            google_kw["temperature"] = temperature
        return ChatGoogleGenerativeAI(**google_kw)
    if provider == "ollama":
        ollama_url = base_url or "http://localhost:11434"
        model_name = kwargs.get("model_name", "qwen2.5:7b")
        if "deepseek-r1" in model_name:
            return DeepSeekR1ChatOllama(
                model=model_name,
                temperature=temperature,
                num_ctx=kwargs.get("num_ctx", 32000),
                base_url=ollama_url,
            )
        return ChatOllama(
            model=model_name,
            temperature=temperature,
            num_ctx=kwargs.get("num_ctx", 32000),
            num_predict=kwargs.get("num_predict", 1024),
            base_url=ollama_url,
        )
    if provider == "azure_openai":
        api_version = kwargs.get("api_version", "") or os.getenv("AZURE_OPENAI_API_VERSION", "2025-01-01-preview")
        azure_model = kwargs.get("model_name", "gpt-4o")
        azure_kw: Dict[str, Any] = {
            "model": azure_model,
            "api_version": api_version,
            "azure_endpoint": base_url,
            "api_key": api_key,
        }
        if not _is_reasoning_model_without_temp("azure_openai", str(azure_model)):
            azure_kw["temperature"] = temperature
        return AzureChatOpenAI(**azure_kw)
    if provider == "alibaba":
        return ChatOpenAI(
            model=kwargs.get("model_name", "qwen-plus"),
            temperature=temperature,
            base_url=base_url or "https://dashscope.aliyuncs.com/compatible-mode/v1",
            api_key=api_key,
        )
    if provider == "ibm":
        return ChatWatsonx(
            model_id=kwargs.get("model_name", "meta-llama/llama-4-maverick-17b-128e-instruct-fp8"),
            url=base_url or "https://us-south.ml.cloud.ibm.com",
            project_id=kwargs.get("project_id") or os.getenv("IBM_PROJECT_ID"),
            apikey=api_key,
            params={"temperature": temperature, "max_tokens": kwargs.get("num_ctx", 32000)},
        )
    if provider == "moonshot":
        return ChatOpenAI(
            model=kwargs.get("model_name", "moonshot-v1-32k"),
            temperature=temperature,
            base_url=base_url or "https://api.moonshot.cn/v1",
            api_key=api_key,
        )
    if provider == "unbound":
        return ChatOpenAI(
            model=kwargs.get("model_name", "gpt-4o-mini"),
            temperature=temperature,
            base_url=base_url or "https://api.getunbound.ai",
            api_key=api_key,
        )
    if provider == "siliconflow":
        return ChatOpenAI(
            api_key=api_key,
            base_url=base_url or "https://api.siliconflow.cn/v1",
            model_name=kwargs.get("model_name", "Qwen/Qwen2.5-72B-Instruct"),
            temperature=temperature,
        )
    if provider == "modelscope":
        return ChatOpenAI(
            api_key=api_key,
            base_url=base_url or "https://api-inference.modelscope.cn/v1",
            model_name=kwargs.get("model_name", "Qwen/Qwen2.5-Coder-32B-Instruct"),
            temperature=temperature,
            extra_body={"enable_thinking": False},
        )
    raise ValueError(f"Unsupported provider: {provider}")


async def test_llm_connection(
    provider: str,
    model_name: str,
    base_url: str = "",
    api_key: str = "",
    temperature: float = 0.0,
) -> Dict[str, Any]:
    """
    Execute an explicit, user-triggered minimal connection test against the configured provider.
    Never called automatically on page load. Never logs or returns API keys.
    """
    import httpx

    meta = config.PROVIDER_METADATA.get(provider)
    if not meta:
        return {"ok": False, "provider": provider, "model": model_name, "error": f"Unsupported provider: {provider}"}

    resolved_key = _resolve_api_key(provider, api_key)
    try:
        resolved_url = _resolve_base_url(provider, base_url)
    except ValueError as exc:
        return {"ok": False, "provider": provider, "model": model_name, "error": str(exc)}

    if meta.get("requires_api_key") and not resolved_key:
        return {
            "ok": False,
            "provider": provider,
            "model": model_name,
            "error": f"Missing API key. Configure {meta.get('env_var')} on the server or supply one for this test.",
        }

    started = time.monotonic()
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            if provider == "google":
                effective_model = model_name or "gemini-2.5-flash"
                encoded_model = quote(effective_model, safe="")
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{encoded_model}:generateContent"
                gen_cfg: Dict[str, Any] = {"maxOutputTokens": 12}
                if not effective_model.startswith("gemini-4-"):
                    gen_cfg["temperature"] = temperature
                resp = await client.post(
                    url,
                    headers={"x-goog-api-key": resolved_key, "Content-Type": "application/json"},
                    json={
                        "contents": [{"role": "user", "parts": [{"text": "Reply with OK"}]}],
                        "generationConfig": gen_cfg,
                    },
                )
            elif provider == "anthropic":
                anthropic_temp = min(1.0, max(0.0, float(temperature)))
                resp = await client.post(
                    f"{resolved_url}/v1/messages",
                    headers={
                        "x-api-key": resolved_key,
                        "anthropic-version": "2023-06-01",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": model_name,
                        "max_tokens": 12,
                        "temperature": anthropic_temp,
                        "messages": [{"role": "user", "content": "Reply with OK"}],
                    },
                )
            elif provider == "ollama":
                resp = await client.post(
                    f"{resolved_url}/api/chat",
                    json={
                        "model": model_name,
                        "messages": [{"role": "user", "content": "Reply with OK"}],
                        "stream": False,
                        "options": {"temperature": temperature},
                    },
                )
            elif provider == "azure_openai":
                if not resolved_url:
                    return {"ok": False, "provider": provider, "model": model_name, "error": "Azure OpenAI endpoint is required."}
                api_version = os.getenv("AZURE_OPENAI_API_VERSION", "2025-01-01-preview")
                encoded_deployment = quote(model_name or "gpt-4o", safe="")
                encoded_version = quote(api_version, safe="")
                omit_temp = _is_reasoning_model_without_temp("azure_openai", model_name)
                azure_payload: Dict[str, Any] = {
                    "messages": [{"role": "user", "content": "Reply with OK"}],
                    "max_completion_tokens" if omit_temp else "max_tokens": 16 if omit_temp else 12,
                }
                if not omit_temp:
                    azure_payload["temperature"] = temperature
                resp = await client.post(
                    f"{resolved_url}/openai/deployments/{encoded_deployment}/chat/completions?api-version={encoded_version}",
                    headers={"api-key": resolved_key, "Content-Type": "application/json"},
                    json=azure_payload,
                )
            elif provider == "ibm":
                project_id = os.getenv("IBM_PROJECT_ID", "").strip()
                if not project_id:
                    return {
                        "ok": False,
                        "provider": provider,
                        "model": model_name,
                        "error": "IBM_PROJECT_ID is required on the server for IBM Watsonx requests.",
                    }
                iam_resp = await client.post(
                    "https://iam.cloud.ibm.com/identity/token",
                    headers={"Content-Type": "application/x-www-form-urlencoded"},
                    data={
                        "grant_type": "urn:ibm:params:oauth:grant-type:apikey",
                        "apikey": resolved_key,
                    },
                )
                if iam_resp.status_code >= 400:
                    return {
                        "ok": False,
                        "provider": provider,
                        "model": model_name,
                        "latency_ms": round((time.monotonic() - started) * 1000),
                        "error": f"IBM IAM HTTP {iam_resp.status_code}: {iam_resp.text[:250]}",
                    }
                iam_token = iam_resp.json().get("access_token", "")
                endpoint_base = resolved_url or "https://us-south.ml.cloud.ibm.com"
                resp = await client.post(
                    f"{endpoint_base}/ml/v1/text/chat?version=2024-05-01",
                    headers={"Authorization": f"Bearer {iam_token}", "Content-Type": "application/json"},
                    json={
                        "model_id": model_name,
                        "project_id": project_id,
                        "messages": [{"role": "user", "content": [{"type": "text", "text": "Reply with OK"}]}],
                        "max_tokens": 12,
                        "temperature": temperature,
                    },
                )
            else:
                if not resolved_url:
                    return {"ok": False, "provider": provider, "model": model_name, "error": f"Base URL is missing for {provider}."}
                omit_temp = _is_reasoning_model_without_temp(provider, model_name)
                chat_payload: Dict[str, Any] = {
                    "model": model_name,
                    "messages": [{"role": "user", "content": "Reply with OK"}],
                    "max_completion_tokens" if (omit_temp and provider == "openai") else "max_tokens": 16 if omit_temp else 12,
                }
                if not omit_temp:
                    chat_payload["temperature"] = temperature
                resp = await client.post(
                    f"{resolved_url}/chat/completions",
                    headers={"Authorization": f"Bearer {resolved_key}", "Content-Type": "application/json"},
                    json=chat_payload,
                )

        latency_ms = round((time.monotonic() - started) * 1000)
        if resp.status_code >= 400:
            return {
                "ok": False,
                "provider": provider,
                "model": model_name,
                "latency_ms": latency_ms,
                "error": f"HTTP {resp.status_code}: {resp.text[:300]}",
            }

        data = resp.json()
        preview = ""
        if provider == "google":
            preview = data.get("candidates", [{}])[0].get("content", {}).get("parts", [{}])[0].get("text", "")
        elif provider == "anthropic":
            preview = "".join(c.get("text", "") for c in data.get("content", []))
        elif provider == "ollama":
            preview = data.get("message", {}).get("content", "")
        else:
            preview = data.get("choices", [{}])[0].get("message", {}).get("content", "")

        return {
            "ok": True,
            "provider": provider,
            "model": model_name,
            "latency_ms": latency_ms,
            "reply_preview": (preview or "OK").strip()[:120],
            "supports_tool_calling": bool(meta.get("supports_tool_calling", True)),
        }
    except Exception as exc:
        return {
            "ok": False,
            "provider": provider,
            "model": model_name,
            "latency_ms": round((time.monotonic() - started) * 1000),
            "error": str(exc),
        }
