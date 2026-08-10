# Tutorial: observe a live run

This tutorial assumes `npm run doctor` passes and Prime Agent has been authenticated.

## 1. Start the dashboard

```bash
npm run dev
```

Keep that terminal open.

## 2. Start the loopback bridge

In a second terminal:

```bash
npm run telemetry:bridge
```

The bridge prints a health endpoint and a complete dashboard URL. Open the complete URL, not bare `http://localhost:3000`; the query string contains the random token used to authenticate the browser’s local SSE connection.

Expected source badge: `DAEMON LIVE`. `CONNECTING` is normal briefly. `NO LIVE DATA` means the browser does not have an active telemetry URL or project.

## 3. Start or resume a Prime run

Use Prime Agent normally in the project you want it to operate on. The bridge polls the public supervisor roster and attaches automatically to depth-zero roots. It then observes child sessions through Prime’s public agent connection.

For the repository’s fixed Luna/max harness, put the full root prompt in a file and run:

```bash
npm run telemetry:run -- prompts/my-run.md my-run-name
```

This harness uses the pinned Prime source contract, `gpt-5.6-luna`, maximum thinking, and the `openai-codex` provider. It does not replace the normal Prime UI or its login flow.

## 4. Read the live view

- Select any topology node to bind the timeline row, activity filter, transcript, and inspector to that agent.
- The topology status is the most recent coherent run state, not an unclosed stale tool call.
- Use timeline filters to isolate coding, reading, testing, reviewing, waiting, blocked, or completed spans.
- Agent Output classifies records visibly. Prompts and credential-filtered tool payloads are sensitive local data. Hidden chain-of-thought is represented only as protected/unavailable.
- The UI coalesces rendering during event bursts; the reducer still processes every valid envelope in order.

## 5. Select a particular root

`GET http://127.0.0.1:4319/health` lists opaque root IDs. Add `root=<opaque-root-id>` to the inner `/events` URL, then URL-encode that complete inner URL as the dashboard’s `telemetry` parameter. The bridge-generated URL selects the first root when no root is specified.

## 6. Stop safely

Stop the bridge with Ctrl+C. This closes observer connections but does not stop the Prime run. Use Prime’s own session commands to stop or resume the agent.
