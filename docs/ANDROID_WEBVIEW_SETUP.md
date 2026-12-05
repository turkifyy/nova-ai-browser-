# NOVA Android WebView companion

This add-on replaces the Browser Agent's external Chrome + ADB/CDP transport with a dedicated Android WebView owned by the NOVA companion app.

## What changes

- Android app contains two views: the existing NOVA dashboard (`http://127.0.0.1:3000`) and a separate internal WebView for target sites.
- The app runs a small HTTP bridge bound only to `127.0.0.1:17878`.
- The bridge requires a 256-bit random token for every command request.
- Python sends bounded DOM/text commands to the app. It does not use Playwright, CDP, ADB, screenshots, video, traces, or GIFs for this engine.
- The existing Playwright browser path remains available when `NOVA_BROWSER_ENGINE` is not set to `android_webview`.

## Important limitations

- This is a separate WebView profile. Chrome cookies, saved passwords, and open tabs are not imported. Sign in to a website inside the NOVA Browser tab when needed.
- Android WebView is not identical to Chrome. Some websites with DRM, browser-integrity checks, extensions, or unsupported WebView features may not work.
- The bridge runs while the NOVA Android app process is alive. Keep the app open in the foreground while an agent task is running. Android can still terminate apps under severe memory pressure.
- Termux still hosts the Node and Python services in this first iteration. ADB/CDP is removed, but this add-on does not yet move those services out of Termux.
- WebView uses DOM/text observation only. No screenshot or recording endpoint exists in this bridge.

## Install/build flow on Android (no local Android SDK required)

1. Apply the package to the existing NOVA checkout with `scripts/apply_android_webview.sh`. It creates a timestamped backup of `backend/nova_api.py` and does not rewrite `.env` files.
2. Review `git status --short`, then commit and push the new source files and the patched `backend/nova_api.py` to the repository's `main` branch.
3. GitHub Actions runs **Build NOVA Android WebView APK**. Open the successful run and download the `nova-android-webview-debug` artifact. Extract the APK and install it on the phone.
4. Open **NOVA AI Browser**. Tap **Copy** beside the Bridge token.
5. In the Debian shell, run `bash scripts/configure_android_webview.sh "$HOME/nova-ai-browser-"` and paste the token at the hidden prompt. The script updates only these three keys in `backend/.env`:
   - `NOVA_BROWSER_ENGINE=android_webview`
   - `NOVA_MOBILE_BROWSER_URL=http://127.0.0.1:17878`
   - `NOVA_MOBILE_BROWSER_TOKEN=<app token>`
6. Restart only the Python backend so it reloads `.env`. Leave the Node gateway running.
7. Open the NOVA Android app and confirm its status says the bridge is listening. The Console tab loads the existing dashboard; log in there. Use the Browser tab to view the page the agent is controlling.
8. From Termux/Debian, test `curl -fsS http://127.0.0.1:17878/health`. It should return `service: nova-android-webview`. This test confirms that Termux can reach the Android app through loopback without ADB.
9. Only after that bridge check passes, run a small Browser Agent task from the Console tab.

## Safe rollback

To return to the old browser engine:

1. Remove or comment out `NOVA_BROWSER_ENGINE=android_webview` in `backend/.env`.
2. Restart Python. The old Playwright path will be selected again.
3. The original `backend/nova_api.py` is preserved in a file named `nova_api.py.bak.android-webview.<timestamp>`.

## Bridge contract

- `GET /health` — returns bridge readiness and the no-screenshot/no-recording policy.
- `POST /v1/command` — authenticated JSON command endpoint.
- Supported commands: `navigate`, `observe`, `get_page_info`, `get_text`, `find_elements`, `click`, `type`, `press`, `scroll`, `go_back`, `go_forward`, and `reload`.
- Listener binds to `127.0.0.1` only; it is not exposed on the Wi-Fi interface.
