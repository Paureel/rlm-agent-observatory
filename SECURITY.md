# Security policy

## Supported version

The latest `1.x` release and the current `main` branch are supported.

## Report a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/Paureel/rlm-agent-observatory/security/advisories/new). Do not disclose bridge tokens, credentials, private prompts, tool payloads, saved project files, local paths, or daemon identifiers in a public issue.

Include a minimal synthetic reproduction, affected revision, impact, and suggested mitigation if known. You should receive an acknowledgement within seven days.

## Trust boundary

- The browser bridge binds only to `127.0.0.1`.
- `/events` requires a random per-launch token and permits only `http://localhost:3000` as a browser origin.
- Prime sessions are attached through public read-only observer APIs.
- Prompt and tool records are sensitive even after credential filtering. Treat dashboard URLs and saved project exports as secrets.
- Project snapshots remain in browser IndexedDB unless explicitly exported; the application server has no project write endpoint.
- Raw hidden chain-of-thought is not requested or emitted; only a protected marker may be displayed.
- The Prime Agent checkout is pinned, ignored, and kept outside this repository’s tracked files.

See [docs/security-and-privacy.md](docs/security-and-privacy.md) for the complete operator model.
