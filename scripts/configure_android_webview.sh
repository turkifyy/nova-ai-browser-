#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

REPO_ROOT="${1:-$PWD}"
ENV_FILE="$REPO_ROOT/backend/.env"
if [[ ! -f "$REPO_ROOT/backend/nova_api.py" ]]; then
  echo "ERROR: NOVA repository root not found."
  exit 1
fi

python3 - "$ENV_FILE" <<'PY'
from pathlib import Path
from getpass import getpass
import os
import re
import sys

path = Path(sys.argv[1])
if not path.exists():
    raise SystemExit(f"Missing file: {path}. Do not create a new .env without restoring your existing backend settings first.")

token = getpass("Paste the 64-character bridge token copied from the NOVA Android app: ").strip()
if not re.fullmatch(r"[0-9a-fA-F]{64}", token):
    raise SystemExit("Token format is invalid. Copy the full token from the app and run this again.")

lines = path.read_text(encoding="utf-8").splitlines()
values = {
    "NOVA_BROWSER_ENGINE": "android_webview",
    "NOVA_MOBILE_BROWSER_URL": "http://127.0.0.1:17878",
    "NOVA_MOBILE_BROWSER_TOKEN": token,
}
seen = set()
output = []
for line in lines:
    stripped = line.strip()
    key = stripped.split("=", 1)[0] if "=" in stripped and not stripped.startswith("#") else None
    if key in values:
        if key not in seen:
            output.append(f"{key}={values[key]}")
            seen.add(key)
    else:
        output.append(line)
for key, value in values.items():
    if key not in seen:
        output.append(f"{key}={value}")
path.write_text("\n".join(output).rstrip() + "\n", encoding="utf-8")
os.chmod(path, 0o600)
print("Configured Android WebView engine in backend/.env. Existing settings and API keys were preserved.")
PY
