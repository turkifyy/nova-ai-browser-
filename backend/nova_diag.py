"""
NOVA AI Browser — Runtime & Android Termux ARM64 Compatibility Diagnostics.
Performs real local environment inspection without fabricating compatibility.
"""

import importlib.util
import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

from src.browser.dom_runner import detect_system_chromium


REQUIRED_PACKAGES = [
    "browser_use",
    "playwright",
    "fastapi",
    "uvicorn",
    "httpx",
    "dotenv",
    "pydantic",
    "langchain_mcp_adapters",
    "mcp",
]


def _read_meminfo_mb() -> Dict[str, int]:
    meminfo_path = Path("/proc/meminfo")
    result: Dict[str, int] = {}
    if not meminfo_path.exists():
        return result
    try:
        for line in meminfo_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if line.startswith("MemTotal:") or line.startswith("MemAvailable:"):
                parts = line.split()
                if len(parts) >= 2 and parts[1].isdigit():
                    key = parts[0].rstrip(":")
                    result[key] = int(parts[1]) // 1024
    except Exception:
        pass
    return result


def _detect_libc() -> str:
    if os.path.exists("/system/bin/linker64") and not os.path.exists("/lib/ld-linux-aarch64.so.1"):
        return "android-bionic"
    try:
        proc = subprocess.run(
            ["ldd", "--version"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
        out = (proc.stdout + proc.stderr).lower()
        if "gnu libc" in out or "glibc" in out:
            return "glibc"
        if "musl" in out:
            return "musl"
    except Exception:
        pass
    if os.path.exists("/lib/ld-linux-aarch64.so.1") or os.path.exists("/lib64/ld-linux-x86-64.so.2"):
        return "glibc"
    return "unknown"


def collect_diagnostics() -> Dict[str, Any]:
    arch = platform.machine().lower()
    is_arm64 = arch in ("aarch64", "arm64")
    prefix = os.getenv("PREFIX", "")
    is_termux = "com.termux" in prefix or os.path.exists("/data/data/com.termux")
    is_android_env = is_termux or bool(os.getenv("ANDROID_ROOT"))
    is_proot = bool(os.getenv("PROOT_TMP_DIR")) or (
        is_android_env and os.path.exists("/etc/os-release")
    )
    libc = _detect_libc()
    is_root = hasattr(os, "geteuid") and os.geteuid() == 0

    packages: Dict[str, bool] = {
        pkg: importlib.util.find_spec(pkg) is not None for pkg in REQUIRED_PACKAGES
    }
    missing_packages = [pkg for pkg, ok in packages.items() if not ok]

    chromium_path = detect_system_chromium()
    git_available = shutil.which("git") is not None
    dev_shm_writable = os.path.isdir("/dev/shm") and os.access("/dev/shm", os.W_OK)
    mem_mb = _read_meminfo_mb()

    blockers: List[str] = []
    warnings: List[str] = []

    if sys.version_info < (3, 11):
        warnings.append(f"Python {platform.python_version()} detected; Python 3.11+ is recommended for browser-use==0.1.48.")

    if missing_packages:
        blockers.append(
            f"Missing Python packages: {', '.join(missing_packages)}. Install via pip install -r requirements-nova.txt."
        )

    if is_android_env and libc == "android-bionic" and not is_proot:
        blockers.append(
            "Running directly under Android Bionic (plain Termux). Standard Playwright glibc binaries and several manylinux Python wheels cannot execute directly; run inside Termux proot-distro Debian ARM64 using: proot-distro login --shared-home debian."
        )

    if not chromium_path:
        blockers.append(
            "No system Chromium binary found in PATH or BROWSER_PATH. Install system chromium (e.g. apt install chromium) and set BROWSER_PATH."
        )

    if not dev_shm_writable:
        warnings.append(
            "/dev/shm is unavailable or read-only (common in Termux/proot). CustomBrowser automatically enables --disable-dev-shm-usage."
        )

    if mem_mb.get("MemAvailable", 9999) < 1200:
        warnings.append(
            f"Low available RAM ({mem_mb.get('MemAvailable')} MB). Keep headless=True, use_vision=False, and keep_browser_open=False."
        )

    can_run_browser_use = len(blockers) == 0

    return {
        "status": "ready" if can_run_browser_use else "blocked",
        "can_run_browser_use": can_run_browser_use,
        "platform": {
            "system": platform.system(),
            "release": platform.release(),
            "machine": arch,
            "is_arm64": is_arm64,
            "python_version": platform.python_version(),
            "libc": libc,
            "is_android_env": is_android_env,
            "is_termux": is_termux,
            "is_proot": is_proot,
            "is_root": is_root,
        },
        "dependencies": {
            "packages": packages,
            "missing_packages": missing_packages,
            "chromium_path": chromium_path,
            "git_available": git_available,
            "dev_shm_writable": dev_shm_writable,
        },
        "memory_mb": mem_mb,
        "screenshots_disabled": True,
        "recordings_disabled": True,
        "blockers": blockers,
        "warnings": warnings,
    }


if __name__ == "__main__":
    print(json.dumps(collect_diagnostics(), indent=2))
