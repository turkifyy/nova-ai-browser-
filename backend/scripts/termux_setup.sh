#!/usr/bin/env bash
set -euo pipefail

# NOVA AI Browser — Non-Root Android Termux ARM64 Setup Helper
# Runs Playwright + browser-use inside Termux proot-distro (Debian ARM64)
# using the native Debian chromium .deb package (no Snap, no root required).

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
ARCH="$(uname -m)"
echo "[NOVA] Detected architecture: ${ARCH}"
echo "[NOVA] Backend directory: ${BACKEND_DIR}"

if [[ "${PREFIX:-}" == *"com.termux"* ]] && [ ! -f "/etc/os-release" ]; then
  echo "[NOVA] Detected plain Termux environment (Android Bionic libc)."
  echo "[NOVA] Installing proot-distro Debian ARM64 (avoids Ubuntu Snap Chromium failure inside proot)..."
  pkg update -y
  pkg install -y proot-distro git curl
  proot-distro install debian || true
  echo ""
  echo "[NOVA] Next step: enter Debian proot and re-run this script:"
  echo "  proot-distro login debian -- bash ${SCRIPT_DIR}/termux_setup.sh"
  exit 0
fi

echo "[NOVA] Installing Python, Git, and Chromium inside Linux/proot environment..."
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y python3 python3-pip python3-venv git curl chromium || \
  apt-get install -y python3 python3-pip python3-venv git curl chromium-browser

CHROMIUM_BIN="$(command -v chromium || command -v chromium-browser || true)"
if [ -z "${CHROMIUM_BIN}" ]; then
  echo "[NOVA] WARNING: System Chromium not found automatically. Set BROWSER_PATH manually."
else
  echo "[NOVA] Found system Chromium: ${CHROMIUM_BIN}"
fi

cd "${BACKEND_DIR}"
python3 -m venv .venv-nova
# shellcheck disable=SC1091
source .venv-nova/bin/activate
pip install --upgrade pip

# Skip downloading desktop Playwright Chromium binaries; use system Chromium instead
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
pip install -r "${BACKEND_DIR}/requirements-nova.txt"

echo "[NOVA] Running compatibility diagnostics..."
PYTHONPATH="${BACKEND_DIR}" BROWSER_PATH="${CHROMIUM_BIN}" python3 "${BACKEND_DIR}/nova_diag.py"

echo ""
echo "[NOVA] Setup complete. Start backend with:"
echo "  cd ${BACKEND_DIR}"
echo "  source .venv-nova/bin/activate"
echo "  export NOVA_OWNER_TOKEN='<strong-secret>'"
echo "  export BROWSER_PATH='${CHROMIUM_BIN}'"
echo "  PYTHONPATH=. uvicorn nova_api:app --host 127.0.0.1 --port 7788"
