#!/usr/bin/env bash
set -euo pipefail

# NOVA AI Browser — Non-Root Android Termux ARM64 Setup Helper
# Runs Playwright + browser-use inside Termux proot-distro (Debian ARM64)
# using Debian's native chromium .deb package (no Snap, no root required).
# Safe to execute on both the Termux host and inside Debian PRoot-Distro.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename "${BASH_SOURCE[0]}")"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_DIR="$(cd "${BACKEND_DIR}/.." && pwd)"
ARCH="$(uname -m)"

echo "[NOVA] Detected architecture: ${ARCH}"
echo "[NOVA] Repository directory: ${REPO_DIR}"
echo "[NOVA] Backend directory: ${BACKEND_DIR}"

# Stage 1: Termux Host (Android Bionic libc)
if [[ "${PREFIX:-}" == *"com.termux"* ]] && [ ! -f "/etc/os-release" ]; then
  echo "[NOVA] Detected Termux host environment (Android Bionic libc)."

  missing_pkgs=()
  for pkg_name in proot-distro git curl; do
    if ! command -v "${pkg_name}" >/dev/null 2>&1; then
      missing_pkgs+=("${pkg_name}")
    fi
  done

  if [ "${#missing_pkgs[@]}" -gt 0 ]; then
    echo "[NOVA] Installing missing Termux packages: ${missing_pkgs[*]}"
    pkg update -y
    pkg install -y "${missing_pkgs[@]}"
  else
    echo "[NOVA] Termux base packages already installed (proot-distro, git, curl)."
  fi

  DEBIAN_ROOTFS="${PREFIX}/var/lib/proot-distro/installed-rootfs/debian"
  if [ ! -d "${DEBIAN_ROOTFS}" ]; then
    echo "[NOVA] Installing Debian ARM64 via proot-distro (no root required)..."
    proot-distro install debian
  else
    echo "[NOVA] proot-distro Debian is already installed."
  fi

  echo ""
  echo "[NOVA] Next step: enter Debian with Termux \$HOME shared (--termux-home) and run Stage 2:"
  if [[ "${SCRIPT_PATH}" == "${HOME}/"* ]]; then
    REL_SCRIPT="${SCRIPT_PATH#"${HOME}/"}"
    echo "  proot-distro login --termux-home debian -- bash \"\$HOME/${REL_SCRIPT}\""
  else
    echo "  proot-distro login --termux-home --bind \"${REPO_DIR}:${REPO_DIR}\" debian -- bash \"${SCRIPT_PATH}\""
  fi
  exit 0
fi

# Stage 2: Inside Debian ARM64 (or standard Debian/Linux environment)
echo "[NOVA] Running Stage 2 inside Linux/Debian environment..."
if [ -f "/etc/os-release" ]; then
  # shellcheck disable=SC1091
  . /etc/os-release
  echo "[NOVA] Detected OS: ${PRETTY_NAME:-Debian/Linux}"
fi

export DEBIAN_FRONTEND=noninteractive
need_apt=0
for cmd_name in python3 git curl; do
  if ! command -v "${cmd_name}" >/dev/null 2>&1; then
    need_apt=1
  fi
done
if ! command -v chromium >/dev/null 2>&1 && ! command -v chromium-browser >/dev/null 2>&1; then
  need_apt=1
fi
if ! python3 -m venv --help >/dev/null 2>&1; then
  need_apt=1
fi

if [ "${need_apt}" -eq 1 ]; then
  echo "[NOVA] Installing missing Debian packages (python3, python3-pip, python3-venv, git, curl, chromium)..."
  apt-get update
  apt-get install -y python3 python3-pip python3-venv git curl chromium || \
    apt-get install -y python3 python3-pip python3-venv git curl chromium-browser
else
  echo "[NOVA] Required system packages (python3, venv, git, curl, chromium) are already installed."
fi

CHROMIUM_BIN="$(command -v chromium || command -v chromium-browser || true)"
if [ -z "${CHROMIUM_BIN}" ]; then
  echo "[NOVA] WARNING: System Chromium not found automatically. Set BROWSER_PATH manually."
else
  echo "[NOVA] Found system Chromium: ${CHROMIUM_BIN}"
fi

cd "${BACKEND_DIR}"
if [ ! -d "${BACKEND_DIR}/.venv-nova" ]; then
  echo "[NOVA] Creating Python virtual environment at ${BACKEND_DIR}/.venv-nova..."
  python3 -m venv "${BACKEND_DIR}/.venv-nova"
else
  echo "[NOVA] Reusing existing virtual environment at ${BACKEND_DIR}/.venv-nova."
fi

# shellcheck disable=SC1091
source "${BACKEND_DIR}/.venv-nova/bin/activate"

# Skip downloading desktop Playwright Chromium binaries; use system Chromium instead
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
pip install --upgrade pip
pip install -r "${BACKEND_DIR}/requirements-nova.txt"

echo "[NOVA] Running compatibility diagnostics..."
PYTHONPATH="${BACKEND_DIR}" BROWSER_PATH="${CHROMIUM_BIN}" python3 "${BACKEND_DIR}/nova_diag.py"

if [[ "${BACKEND_DIR}" == "${HOME}/"* ]]; then
  REL_BACKEND="${BACKEND_DIR#"${HOME}/"}"
  DISPLAY_BACKEND_DIR="\$HOME/${REL_BACKEND}"
else
  DISPLAY_BACKEND_DIR="${BACKEND_DIR}"
fi

echo ""
echo "[NOVA] Setup complete. Next time you open Termux, enter Debian and start the backend with:"
echo "  proot-distro login --termux-home debian"
echo "  cd \"${DISPLAY_BACKEND_DIR}\""
echo "  source .venv-nova/bin/activate"
echo "  export NOVA_OWNER_TOKEN='<strong-secret>'"
echo "  export BROWSER_PATH='${CHROMIUM_BIN}'"
echo "  export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
echo "  PYTHONPATH=. uvicorn nova_api:app --host 127.0.0.1 --port 7788"
