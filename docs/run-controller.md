# Transactional run controller

The `recursopus-run@1` controller launches a Prime Agent workflow and its observability stack as one checked transaction. It is intended for repeatable recursive runs where the root, planned topology, phase boundaries, evidence, and saved project must remain consistent through reconnects or process restarts.

## Minimal specification

Create the prompt and run specification outside the Recursopus repository when they belong to a particular project. A neutral specification looks like this:

```json
{
  "schema": "recursopus-run@1",
  "name": "recursive-review",
  "promptFile": "prompt.md",
  "cwd": ".",
  "prime": {
    "provider": "openai-codex",
    "model": "gpt-5.6-luna",
    "reasoning": "max",
    "serviceTier": "default",
    "maxDepth": 4,
    "rootMode": "resume"
  },
  "topology": {
    "roles": [
      {
        "id": "root",
        "runtimeName": "Coordinator",
        "parentRoleId": null,
        "depth": 0,
        "expectedChildCount": 2,
        "assignmentTemplate": "Coordinate the work and acknowledge every child result.",
        "requiredHarnessDigests": []
      },
      {
        "id": "analysis",
        "runtimeName": "Analysis worker",
        "parentRoleId": "root",
        "depth": 1,
        "expectedChildCount": 0,
        "assignmentTemplate": "Analyze the assigned evidence.",
        "requiredHarnessDigests": []
      },
      {
        "id": "verification",
        "runtimeName": "Verification worker",
        "parentRoleId": "root",
        "depth": 1,
        "expectedChildCount": 0,
        "assignmentTemplate": "Independently verify the result.",
        "requiredHarnessDigests": []
      }
    ]
  },
  "phases": [
    {
      "id": "execute",
      "topologyRoleIds": ["root", "analysis", "verification"],
      "requiredArtifacts": []
    }
  ]
}
```

Run it from the Recursopus repository:

```powershell
npm run run -- C:\path\to\run.json
```

The command prints the authenticated provider, masked account hint, model, reasoning level, service tier, depth, and model-probe result before creating work. It then starts or reuses the dashboard, bridge, and Prime daemon, submits the root prompt, and prints the exact authenticated dashboard URL.

## Root modes

- `resume` attaches the one compatible root or creates it when none exists. It rejects ambiguous duplicate roots.
- `replace` stops the one compatible root, waits for lease release, and creates a clean replacement.
- `new` always creates a timestamped root name, preserving existing roots.

Root selection is explicit and restart-safe. The bridge returns a machine-readable `root_not_found` response for stale selectors and updates the browser URL when exactly one authoritative root can be selected.

## Phase and topology barriers

Each phase records its lifecycle, topology gate, harness digests, frozen artifacts, cleanup state, held-out access, and timestamps in one atomic `recursopus-run-state@1` document. The same validated state is embedded in live telemetry and portable project saves.

Cleanup is permitted only after expected logical roles have reached terminal state, their results have been acknowledged, and their attachment leases are gone. Closing child sessions leave tombstones in historical telemetry instead of disappearing or being reattached in a loop. A stalled compaction receives one checkpoint, abort, and resume recovery; repeated stalls are escalated instead of silently wedging the workflow.

## Evidence and retention

Controller state and bridge history live outside the Git repository in the operating system's application-state directory. The bridge keeps a bounded JSONL journal, periodic atomic snapshots, one rotated process-log generation, and a finalized `.recursopus.json` project for closed roots. The defaults cap one journal at 64 MiB, one run at 512 MiB, all retained runs at 4 GiB, and require a 2 GiB free-space floor.

Use the maintenance command to remove finalized runtime directories older than 30 days:

```powershell
npm run runtime:clean
```

Choose a different age with `npm run runtime:clean -- --days 7`. Active runs are never removed by this command.

When a run uses held-out data, place the held-out root outside the agent-visible root, list forbidden label columns, and freeze rubric or prediction artifacts before access. Recursopus records SHA-256 hashes for required artifacts so later phases can prove which exact inputs they consumed.

## Recovery guarantees

The release gate covers duplicate roots, delayed roster recovery, transient disconnects, closing children, unacknowledged results, compaction stalls, persisted replay, save and reload, and stale root selectors. A failed startup rolls back roots and processes created by that attempt. Existing external roots and already-running dashboard processes are not destroyed.
