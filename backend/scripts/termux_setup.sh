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
  echo "[NOVA] Next step: enter Debian with Termux \$HOME mounted at /root (--shared-home) and run Stage 2:"
  if [[ "${SCRIPT_PATH}" == "${HOME}/"* ]]; then
    REL_SCRIPT="${SCRIPT_PATH#"${HOME}/"}"
    echo "  proot-distro login --shared-home debian -- bash -lc 'bash \"\$HOME/${REL_SCRIPT}\"'"
  else
    echo "  proot-distro login --shared-home --bind \"${REPO_DIR}:${REPO_DIR}\" debian -- bash -lc 'bash \"${SCRIPT_PATH}\"'"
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
if ! python3 -m pip --version >/dev/null 2>&1; then
  need_apt=1
fi

if [ "${need_apt}" -eq 1 ]; then
  echo "[NOVA] Installing missing Debian packages (python3, python3-pip, python3-venv, git, curl, chromium)..."
  apt-get update
  if apt-cache show chromium >/dev/null 2>&1; then
    apt-get install -y python3 python3-pip python3-venv git curl chromium
  elif apt-cache show chromium-browser >/dev/null 2>&1; then
    apt-get install -y python3 python3-pip python3-venv git curl chromium-browser
  else
    echo "[NOVA] ERROR: Neither chromium nor chromium-browser package was found in apt repositories." >&2
    exit 1
  fi
else
  echo "[NOVA] Required system packages (python3, pip, venv, git, curl, chromium) are already installed."
fi

CHROMIUM_BIN=""
if command -v chromium >/dev/null 2>&1; then
  CHROMIUM_BIN="$(command -v chromium)"
elif command -v chromium-browser >/dev/null 2>&1; then
  CHROMIUM_BIN="$(command -v chromium-browser)"
else
  echo "[NOVA] ERROR: System Chromium binary was not found after installation." >&2
  exit 1
fi
echo "[NOVA] Found system Chromium: ${CHROMIUM_BIN}"

cd "${BACKEND_DIR}"
VENV_DIR="${BACKEND_DIR}/.venv-nova"
if [ ! -x "${VENV_DIR}/bin/python3" ] || [ ! -f "${VENV_DIR}/bin/activate" ]; then
  echo "[NOVA] Creating Python virtual environment at ${VENV_DIR}..."
  python3 -m venv "${VENV_DIR}"
else
  echo "[NOVA] Reusing existing virtual environment at ${VENV_DIR}."
fi

# shellcheck disable=SC1091
source "${VENV_DIR}/bin/activate"

# Skip downloading desktop Playwright Chromium binaries; use system Chromium instead
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

REQ_FILE="${BACKEND_DIR}/requirements-nova.txt"
REQ_STAMP="${VENV_DIR}/.nova-requirements.sha256"
REQ_HASH="$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "${REQ_FILE}")"

deps_ok=0
if [ -f "${REQ_STAMP}" ] && [ "$(cat "${REQ_STAMP}")" = "${REQ_HASH}" ]; then
  if python3 -c "import browser_use, playwright, fastapi, uvicorn, httpx, dotenv, pydantic, langchain_mcp_adapters, mcp" >/dev/null 2>&1; then
    deps_ok=1
  fi
fi

if [ "${deps_ok}" -eq 1 ]; then
  echo "[NOVA] Python dependencies already match requirements-nova.txt (skipping pip install)."
else
  echo "[NOVA] Installing Python dependencies from requirements-nova.txt..."
  pip install --upgrade pip
  pip install -r "${REQ_FILE}"
  printf '%s\n' "${REQ_HASH}" > "${REQ_STAMP}"
fi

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
echo "  proot-distro login --shared-home debian"
echo "  cd \"${DISPLAY_BACKEND_DIR}\""
echo "  source .venv-nova/bin/activate"
echo "  export NOVA_OWNER_TOKEN='<strong-secret>'"
echo "  export BROWSER_PATH='${CHROMIUM_BIN}'"
echo "  export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1"
echo "  PYTHONPATH=. uvicorn nova_api:app --host 127.0.0.1 --port 7788"
