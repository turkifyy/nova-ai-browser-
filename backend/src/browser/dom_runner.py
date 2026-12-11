"""
NOVA AI Browser — DOM-only browser configuration builder.
Pure Python helpers that enforce zero screenshots, zero video recordings,
zero Playwright traces, and lightweight headless defaults.
"""

import os
import shutil
from dataclasses import dataclass, field
from typing import List, Optional


def detect_system_chromium() -> Optional[str]:
    """Find an existing Chromium/Chrome binary without downloading desktop binaries."""
    env_path = os.getenv("BROWSER_PATH", "").strip()
    if env_path and os.path.exists(env_path):
        return env_path

    candidates = [
        "chromium",
        "chromium-browser",
        "google-chrome",
        "/data/data/com.termux/files/usr/bin/chromium-browser",
        "/data/data/com.termux/files/usr/bin/chromium",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
    ]
    for candidate in candidates:
        if os.path.isabs(candidate):
            if os.path.exists(candidate) and os.access(candidate, os.X_OK):
                return candidate
        else:
            found = shutil.which(candidate)
            if found:
                return found
    return None


@dataclass
class NovaBrowserOptions:
    headless: bool = True
    disable_security: bool = False
    keep_browser_open: bool = False
    window_width: int = 1280
    window_height: int = 900
    browser_binary_path: Optional[str] = None
    cdp_url: Optional[str] = None
    wss_url: Optional[str] = None
    extra_browser_args: List[str] = field(default_factory=list)
    # Hard-enforced DOM-only flags (cannot be re-enabled in NOVA lightweight mode)
    use_vision: bool = False
    trace_path: Optional[str] = None
    save_recording_path: Optional[str] = None
    save_downloads_path: Optional[str] = None
    generate_gif: bool = False


def build_dom_only_options(raw: Optional[dict] = None) -> NovaBrowserOptions:
    """Build sanitized browser options with visual capture and recording strictly disabled."""
    raw = raw or {}
    binary_path = raw.get("browser_binary_path") or detect_system_chromium()
    return NovaBrowserOptions(
        headless=bool(raw.get("headless", True)),
        disable_security=bool(raw.get("disable_security", False)),
        keep_browser_open=bool(raw.get("keep_browser_open", False)),
        window_width=int(raw.get("window_width", raw.get("window_w", 1280)) or 1280),
        window_height=int(raw.get("window_height", raw.get("window_h", 900)) or 900),
        browser_binary_path=binary_path or None,
        cdp_url=(raw.get("cdp_url") or os.getenv("BROWSER_CDP") or None),
        wss_url=(raw.get("wss_url") or None),
        extra_browser_args=list(raw.get("extra_browser_args") or []),
        use_vision=False,
        trace_path=None,
        save_recording_path=None,
        save_downloads_path=None,
        generate_gif=False,
    )
