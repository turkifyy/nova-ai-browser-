#!/usr/bin/env python3
"""Non-destructive loopback health/DOM smoke test for the NOVA Android app."""
import json
import os
import sys
import urllib.request
from pathlib import Path

env_path = Path(__file__).resolve().parents[1] / "backend" / ".env"
if env_path.exists():
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        os.environ.setdefault(key, value)

base = os.getenv("NOVA_MOBILE_BROWSER_URL", "http://127.0.0.1:17878").rstrip("/")
token = os.getenv("NOVA_MOBILE_BROWSER_TOKEN", "").strip()


def request(path, method="GET", payload=None):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Accept": "application/json"}
    if data is not None:
        headers["Content-Type"] = "application/json"
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=10) as response:
        return json.loads(response.read().decode("utf-8"))

try:
    health = request("/health")
    if health.get("service") != "nova-android-webview" or not health.get("ok"):
        raise RuntimeError(f"Unexpected bridge health: {health}")
    if not token:
        raise RuntimeError("NOVA_MOBILE_BROWSER_TOKEN is missing from backend/.env")
    page = request("/v1/command", "POST", {"action": "get_page_info"})
    if not page.get("ok"):
        raise RuntimeError(f"DOM smoke test failed: {page}")
    print("ANDROID_WEBVIEW_BRIDGE: PASS")
    print("Service:", health.get("service"))
    print("Page title:", page.get("title", ""))
    print("Page URL:", page.get("url", ""))
except Exception as exc:
    print(f"ANDROID_WEBVIEW_BRIDGE: FAIL: {exc}", file=sys.stderr)
    sys.exit(1)
