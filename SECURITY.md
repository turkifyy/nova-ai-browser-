# Security Policy — NOVA AI Browser

## Owner-Only Access Model

- NOVA AI Browser is designed strictly for a single private owner.
- Protect all backend endpoints by setting `NOVA_OWNER_TOKEN` in your server environment (`.env` or hosting secrets). Never commit `.env` or tokens to Git.
- If `NOVA_OWNER_TOKEN` is unset in a fresh preview, the gateway requires claiming a first-run owner passphrase before exposing API routes. Setting `NOVA_OWNER_TOKEN` in environment variables overrides any claimed passphrase.
- Session tokens are kept strictly in React memory (`Authorization: Bearer ...`) and are never written to `localStorage` or `sessionStorage`.

## Credential & Repository Safeguards

- AI provider keys (`GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, etc.), `GITHUB_TOKEN`, and `CLOUDFLARE_API_TOKEN` are handled server-side only.
- GitHub operations enforce `main` / `master` branch write protection and block force-pushing (`ProtectedBranchError`).
- Workspace file inspection and `Apply Patches` block path traversal, `.git/`, and `.env*` secret files, validate with `git apply --check` / SHA-256 preconditions, and require explicit owner approval before writing edits.
