# Contributing

Thank you for improving RLM Agent Observatory. Changes are judged on data integrity, operator legibility under load, accessibility, and a strict separation from the Prime Agent dependency checkout.

## Set up

```bash
git clone https://github.com/Paureel/rlm-agent-observatory.git
cd rlm-agent-observatory
npm install
npm run doctor
npm run dev
```

`npm install` creates `upstream/prime-agent` as an ignored, pinned dependency. Never force-add anything under `upstream/` and never make an observatory change in that checkout. If upstream behavior must change, open a separate contribution in the Prime Agent repository.

## Make a change

1. Create a focused branch from `main`.
2. Keep UI state derived from one telemetry/project source of truth.
3. Preserve explicit distinctions between emitted, inferred, protected, unavailable, and replayed data.
4. Add or update tests for contract, reducer, persistence, or rendered output changes.
5. For visual changes, test the running output at 1680×944 and at least one narrow viewport. Check selected, hover, empty, live, historical, disconnected, and loaded-project states.
6. Update the relevant tutorial or reference page.

## Required checks

```bash
npm run check:boundary
npm run verify
```

Do not commit local bridge logs, authentication logs, `.prime-runtime`, exported saved projects, telemetry URLs, or screenshots containing sensitive content.

## Pull requests

Explain the user-facing defect, the chosen behavior, and how the running output was verified. Avoid unrelated cleanup. A pull request that weakens telemetry honesty, cursor coherence, loopback security, or the repository boundary will not be accepted.
