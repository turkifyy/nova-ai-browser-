# NOVA AI Browser

A lightweight, single-owner personal AI browser and coding agent built on top of `browser-use`, Playwright (DOM-only, zero screenshots), official GitHub & Cloudflare MCP integrations, and an approval-gated unified diff patch system.

## Architecture

- **Web Frontend (`/client`)**: Responsive mobile-first React console with 8 sections: `AI Agent`, `Browser Agent`, `AI Providers`, `GitHub`, `Cloudflare`, `Code Workspace`, `Apply Patches`, and `Settings`.
- **Gateway (`/server.ts`)**: Express + Vite server enforcing owner-only token authentication (`NOVA_OWNER_TOKEN`), strict origin checks, server-side LLM/GitHub/Cloudflare API calls, workspace diff/patch validation, and transparent proxying to `NOVA_BACKEND_URL`.
- **Android / Local Python Runtime (`/backend`)**:
  - `backend/nova_api.py`: FastAPI runtime serving DOM-only `BrowserUseAgent` (`use_vision=False`, zero screenshots/videos/traces), diagnostics, providers, GitHub, Cloudflare MCP, and patch engine.
  - `backend/nova_diag.py`: Honest environment/dependency checker (ARM64, Termux, `proot-distro`, libc, Python packages, system Chromium).
  - `backend/scripts/termux_setup.sh`: Non-root Android Termux (`proot-distro` Debian ARM64 + native Debian `.deb` `chromium`) installer.

## Zero Screenshots & Zero Recording Policy

- `CustomBrowserContext.take_screenshot()` returns `None` and `get_state()` clears any screenshot buffers.
- `use_vision=False` is enforced across agent execution and `build_dom_only_options()`.
- Playwright trace archives, video recording paths, GIF generation, and `0.1s` screenshot streaming loops have been removed.

## Running on Android Termux (Non-Root, Debian ARM64)

1. Install Termux (from F-Droid or GitHub Releases), grant storage access, and clone the repository into Termux `$HOME`:
   ```bash
   termux-setup-storage
   pkg update -y && pkg install -y git curl proot-distro
   cd ~
   git clone https://github.com/turkifyy/nova-ai-browser-.git
   cd ~/nova-ai-browser-
   ```
2. Run Stage 1 on the Termux host to install `proot-distro` Debian ARM64:
   ```bash
   bash backend/scripts/termux_setup.sh
   ```
3. Enter Debian ARM64 with Termux `$HOME` mounted at `/root` (`--shared-home`) and run Stage 2 (single quotes ensure `$HOME` expands inside Debian, not on the Termux host):
   ```bash
   proot-distro login --shared-home debian -- bash -lc 'bash "$HOME/nova-ai-browser-/backend/scripts/termux_setup.sh"'
   ```
4. Inside Debian ARM64 (`proot-distro login --shared-home debian`), start the FastAPI backend:
   ```bash
   proot-distro login --shared-home debian
   cd "$HOME/nova-ai-browser-/backend"
   source .venv-nova/bin/activate
   export NOVA_OWNER_TOKEN="<strong-secret>"
   export BROWSER_PATH="$(command -v chromium || command -v chromium-browser)"
   export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
   PYTHONPATH=. uvicorn nova_api:app --host 127.0.0.1 --port 7788
   ```
5. Run runtime diagnostics and the non-destructive DOM-only browser verification check inside Debian:
   ```bash
   cd "$HOME/nova-ai-browser-"
   source "$HOME/nova-ai-browser-/backend/.venv-nova/bin/activate"
   PYTHONPATH="$HOME/nova-ai-browser-/backend" python3 "$HOME/nova-ai-browser-/backend/nova_diag.py"
   PYTHONPATH="$HOME/nova-ai-browser-/backend" BROWSER_PATH="$(command -v chromium || command -v chromium-browser)" python3 "$HOME/nova-ai-browser-/backend/tests/test_browser_use_dom.py"
   ```

## Running the Web UI Gateway

```bash
npm install
npm run dev
```

Configure `NOVA_BACKEND_URL` in `.env` (for example via Cloudflare Quick Tunnel `cloudflared tunnel --url http://127.0.0.1:7788`) to connect the web interface to your Android runtime.
