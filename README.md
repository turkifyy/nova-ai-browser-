# NOVA AI Browser

A lightweight, single-owner personal AI browser and coding agent built on top of `browser-use`, Playwright (DOM-only, zero screenshots), official GitHub & Cloudflare MCP integrations, and an approval-gated unified diff patch system.

## Architecture

- **Web Frontend (`/client`)**: Responsive mobile-first React console with 8 sections: `AI Agent`, `Browser Agent`, `AI Providers`, `GitHub`, `Cloudflare`, `Code Workspace`, `Apply Patches`, and `Settings`.
- **Gateway (`/server.ts`)**: Express + Vite server enforcing owner-only token authentication (`NOVA_OWNER_TOKEN`), strict origin checks, server-side LLM/GitHub/Cloudflare API calls, workspace diff/patch validation, and transparent proxying to `NOVA_BACKEND_URL`.
- **Android / Local Python Runtime (`/backend`)**:
  - `backend/nova_api.py`: FastAPI runtime serving DOM-only `BrowserUseAgent` (`use_vision=False`, zero screenshots/videos/traces), diagnostics, providers, GitHub, Cloudflare MCP, and patch engine.
  - `backend/nova_diag.py`: Honest environment/dependency checker (ARM64, Termux, `proot-distro`, libc, Python packages, system Chromium).
  - `backend/scripts/termux_setup.sh`: Non-root Android Termux (`proot-distro` Ubuntu ARM64 + system `chromium`) installer.

## Zero Screenshots & Zero Recording Policy

- `CustomBrowserContext.take_screenshot()` returns `None` and `get_state()` clears any screenshot buffers.
- `use_vision=False` is enforced across agent execution and `build_dom_only_options()`.
- Playwright trace archives, video recording paths, GIF generation, and `0.1s` screenshot streaming loops have been removed.

## Running on Android Termux (Non-Root)

1. In Termux on ARM64 Android:
   ```bash
   bash backend/scripts/termux_setup.sh
   ```
2. Inside the `proot-distro` Ubuntu environment, set `.env` (`NOVA_OWNER_TOKEN`, `GOOGLE_API_KEY`, etc.) and start the Python backend:
   ```bash
   cd backend
   PYTHONPATH=. python3 nova_api.py
   ```
3. Run diagnostics directly at any time:
   ```bash
   PYTHONPATH=backend python3 backend/nova_diag.py
   ```

## Running the Web UI Gateway

```bash
npm install
npm run dev
```

Configure `NOVA_BACKEND_URL` in `.env` (for example via a private Tailscale/Cloudflare Tunnel URL to your Android runtime) to run live browser tasks from the web interface.
