# Dynamic native workflows

Recursopus installs a versioned workflow extension into its pinned, ignored Prime checkout during `npm run setup:prime`. The source lives in `scripts/prime-workflow`; it is reproducible from this repository. Unrecognized changes to managed native files are preserved by refusing installation. This extends native IPython host calls; it adds no daemon wire commands or schema changes. Clients discover optional features through `workflow.status()["features"]`. Ordinary sessions and the existing phase runner remain usable.

## Role ownership and readiness

A parent creates a **role admission request**, not an immediately executing child. In a claimed native task it calls:

```python
await workflow.admit(role, tasks, trigger)
```

- `role` defines unique `id`, runtime `name`, caller's role as `parent`, and exactly `parent.depth + 1`.
- `tasks` defines that child's outputs, frozen baseline inputs and explicit dependencies. Each child task must depend on the trigger producer.
- `trigger` names `taskId`, `logicalPath`, JSON `pointer` and scalar `equals`. The producer must have completed and its actual artifact must be among the caller's immutable inputs.
- The host checks identity, content hashes, a true condition, acyclic dependencies, unique output ownership, role/depth bounds and any terminal stop.
- The runner asks the actual native parent to create its admitted child using `rlm.run` only when required work is ready. It validates real session identity, model, reasoning, depth and parent linkage before scientific dispatch. No diagram-only nodes are invented.
- Duplicate identical requests are idempotent; conflicting requests fail. Dynamic revisions survive restart with the original manifest. Admission retries inspect existing children to avoid duplication and are bounded.

Use `admissionPolicy: {maxRoles, maxDepth}` to enable dynamic admission. Without it, runtime graph expansion is rejected. This is explicit, evidence-triggered delegation within policy bounds; it is not unrestricted self-modification.

## Capabilities and conditional work

A read-only probe declares `capability: {key, maxAttempts, retryDelayMs}`, `replaySafe: true` and one JSON output containing `available`, `retryable`, and `reason`. A transient failure preserves an immutable attempt receipt, releases the task slot and schedules another bounded attempt. Consumers declare `requiresCapabilities` and the probe in `dependsOn`. They cannot run until a valid available version exists.

After exhausted or stale capability results, the root can call `workflow.recover(task_id, reason)`. Recovery rejects active affected tasks or non-replay-safe work. It archives receipts and invalidates/reset all affected consumers, including descendant joins. Recovered roles revalidate their admission condition against the new trigger version. Old source facts remain archived but are excluded from current evidence queries. Complete calls carry the claimed `attemptId`, preventing old attempts from committing into new ones.

Task `when` predicates evaluate completed, hashed JSON evidence before admission. False predicates produce explicit `skipped` outcomes. Missing fields are errors, never implicit false. `onCapabilityUnavailable: "skip"` enables a documented optional fallback; the default remains blocked.

`workflow.stop(role_id, reason)` stops pending `kind: "discovery"` tasks in the caller-owned scope and rejects further role admission there. Active saves finish. Skips propagate through unnecessary consumers; `allowSkippedDependencies: true` permits explicit review/final work to read a list of skipped dependencies without pretending their outputs exist. `joinDescendants: true` binds all completed descendant outputs and waits for their admitted tasks to settle. Joins are validated against cycles.

## Field-level evidence

`workflow.record_evidence(task_id, records)` accepts records only from an active owner with matching frozen artifact provenance. Every record carries entity, field, typed value/unit, source identity/type, retrieval time, artifact digest and producer. Policies select appropriate source types per field, allowing mutation, expression and QC facts to coexist.

`workflow.evidence(entity)` returns supported, unknown or conflicting fields with evidence IDs. Different values or units remain conflicts; null remains missing evidence. A timestamp alone cannot decide which laboratory or source is correct. Explicit supersession requires the same source, entity and field and a later timestamp. Hashes establish versions, not biological truth; task prompts, domain validation and review remain necessary. Shared filesystem access is not a security sandbox.

## Live status

Start the telemetry bridge with `--workflow-state /absolute/run/.prime-workflow/state.json`. The bridge overlays native task truth on session activity, preserves explicit role names and matches Prime's anonymized public session IDs. The dashboard shows delivered/skipped task counts, admitted depth and unavailable/retrying capabilities. Bootstrap completion cannot mark pending workflow work complete. Skipped work is distinct from delivered research, and neither count establishes result quality.

Starting the bridge before the state file exists is expected: the dashboard shows **Workflow: waiting to start**, without a file-not-found error. The bridge validates each state before adopting it. If a previously readable file disappears, becomes invalid, or moves backwards in revision, the dashboard marks workflow status unavailable and identifies the last confirmed status and time. Repeated failures do not flood the log. A valid state automatically clears this diagnostic without hiding unrelated bridge errors. Ordinary daemon attachment continues throughout. Existing observers without this option retain their session-level view.

For native workflows, the default timeline shows task dispatch/claim intervals and individual tool calls. Failed capability attempts remain visible alongside their retries. Completion uses native task receipt times, including descendant gates, rather than bootstrap completion or later idle telemetry. Terminal status milestones close immediately, and a completed workflow's time window stays anchored to its final state instead of drifting into an empty window.

The **Summary / Detailed** control exposes the underlying session observations for investigation. Ordinary runs summarize consecutive identical statuses while preserving actual tool transitions, failures and gaps. These display changes do not rewrite the source journal or native receipts; old idle observations after native completion remain available as activity/causal evidence even though they no longer extend the task timeline.

## Running and testing

```sh
npm run setup:prime
npm run test:workflow
# Terminal 1; existing Prime authentication is used.
npm run telemetry:bridge -- --socket /tmp/recursopus-example.sock --port 4328 \
  --workflow-state /absolute/run-directory/.prime-workflow/state.json
# Terminal 2
npm run workflow -- /absolute/run-directory/manifest.json /tmp/recursopus-example.sock
```

The bridge prints its local dashboard URL. Use a new directory/name for an independent experiment; rerunning the original manifest in the original directory resumes its existing state. Never delete state to work around a blocked dependency.

Author a `prime-workflow@1` manifest for your domain using the fields below and the fixtures in `scripts/native-workflow.test.ts`. Automated tests cover lifecycle failure modes without invoking paid models. Local projects, experiments, datasets and reports are ignored; regression tests use temporary directories and small synthetic fixtures.

## Runtime preflight and bounded execution

Logical role IDs remain unchanged. New workflows persist a random run namespace and apply it to all initial and dynamically admitted session names, avoiding collisions with earlier projects on the same daemon. Names are trimmed and, when longer than Prime's 64 UTF-16-unit limit, shortened with a deterministic SHA-256 suffix. Initial and dynamic admissions use the same normalization; collisions and invalid control characters fail before model work. Resume uses the saved namespace and original manifest digest. Existing persisted workflows without a namespace keep their original names and identities.

The native runner counts admission parents, child boots, streaming/compacting sessions and assigned tasks toward its active capacity. By default it adjusts new work to OS memory pressure (macOS `memory_pressure -Q`, rather than raw free cache pages). A failed pressure probe reduces admissions conservatively; an existing save is not interrupted just to lower concurrency.

An optional manifest policy sets resident/boot limits and an explicit elapsed-time envelope:

```json
"runtimePolicy": {
  "maxResident": 32,
  "maxBoots": 4,
  "adaptiveConcurrency": true,
  "maxWorkMs": 1800000,
  "drainMs": 180000
}
```

Time is measured from persisted workflow creation, so restarting the controller cannot reset the budget. After the work deadline, model dispatch, retries and admissions stop while existing saves and explicit delivery receipts drain. At the hard deadline (or SIGINT/SIGTERM), the runner stops only this workflow's identified sessions, deepest children first. A raced close is accepted only after the live roster confirms the session is gone. Persisted log paths allow archival after retirement; partial state and logs remain in the ignored `.prime-workflow/archive` directory. Shutdown attempts all owned sessions even if one fails, then reports failures. A controller that has crashed cannot execute its timer: unattended deployments should supervise/restart it or use an independent deadline guard. The stock runner does not implement wave retirement; use an appropriate resident cap for the design or a wave controller. Limits bound resource use; they do not guarantee a 30-minute result.

### Delivery during the save window

A model task remains blocked after the work deadline, including a task named `final`. To finish bookkeeping without starting more inference, explicitly declare a receipt-only task:

```json
{
  "id": "delivery", "role": "root", "kind": "final",
  "dependsOn": ["review"], "inputs": [],
  "outputs": ["results/delivery.json"], "prompt": "",
  "delivery": {"summary": "Required review artifacts are ready for delivery"}
}
```

The native runner executes `finalizeWorkflowDeliveries` before checking completion. It verifies all dependency hashes and conditions, then writes only a summary, dependency states and source-version references. It creates no model session and computes no scientific scores. Pending/failed dependencies block it; no delivery can start or commit after the hard cutoff. Existing differing outputs are preserved and rejected rather than overwritten. A valid receipt is a real completion of this bookkeeping task, not a claim that pending scientific tasks finished. Custom controllers should call the same function; the old drain bug is not repaired by relabelling a model task as delivered.

Claim packets expose `cwd` and `outputPaths: [{logicalPath, path}]` with absolute output paths. The original `outputs` list remains workspace-relative for compatibility; adapters must resolve it against `cwd`, never the controller's process directory.

## Declarative result contracts

A task can declare a `resultContract` containing named checks against its exact immutable input/output JSON versions. `eq`/`ne` compare typed values (including null); `lt`/`lte`/`gt`/`gte` compare finite numbers without coercing strings, booleans or null. `all`/`any`/`not` combine rules. `truth` requires a saved boolean to equal a rule's actual result, so a legitimate failed invariant is accepted. Missing fields, ambiguous artifacts, invalid JSON and mismatches reject completion. Do not turn missingness into a substring search over model prose.

```json
"resultContract": {
  "maxAttempts": 2,
  "checks": [{
    "id": "reported-availability",
    "rule": {
      "op": "truth",
      "value": {"source": "output", "path": "result.json", "pointer": "/available"},
      "rule": {
        "op": "eq",
        "left": {"source": "input", "path": "probe.json", "pointer": "/status"},
        "right": {"value": "available"}
      }
    }
  }],
  "summary": {"path": "result.json", "pointer": "/summary"}
}
```

Contracts reference declared baseline inputs, direct dependency outputs, and this task's outputs. Optional `summary` requires the submitted completion summary to match the saved JSON field exactly. This checks consistency, not arbitrary natural-language truth. `maxAttempts` is 1 by default and at most 3; values above 1 require `replaySafe: true`. Failed outputs are snapshotted in history, downstream consumers remain blocked, and a fresh attempt receives `validationFailures`. Exhaustion marks the task failed. Old attempts cannot commit into a correction. Capability recovery clears the correction budget for the new input revision while retaining history.

Contracts are authored by the workflow designer for the task's domain; the framework cannot infer scientific correctness. Files without a contract retain ordinary delivery semantics. Numeric predicates should reference named cutpoints in frozen inputs, with explicit units and comparison operators: e.g. an output `low_quartile` must equal `input.value <= input.training_q25`, not an undefined prose label such as "low". Correct raw-cell provenance alone cannot validate this interpretation. Unknown values must follow an explicit missingness policy; numeric comparisons reject null rather than substituting zero.

## Runtime and dashboard corrections

The installed Prime agent loop preserves `isError` returned by tools, including IPython exceptions. The bridge additionally recognizes structured IPython errors from older event logs; quoted exception text alone is not a failure. Native-workflow prompts use artifact receipts for communication and omit the messaging skill's reply instructions while messaging is paused.

The dashboard derives lifecycle from the authoritative full daemon roster. A finished child **turn** does not archive its resident **session** or detach its observer. Actual closure/removal archives the session while retaining history. Result-contract rejection closes the task's timeline span as failed; a queued correction remains distinct from delivered work.

## Restricted task adapters and complete evidence reads

A workflow may opt into `taskTransport: {kind: "adapter", instructions: "..."}`. Task prompts then use that interface instead of contradictory raw `workflow.claim`, `workflow.complete`, and `workflow.admit` instructions. The adapter still calls the native APIs, and native dependencies, immutable versions, result contracts, retries, and parent ownership remain enforced. Existing workflows retain the default Python interface.

For adapters that emit JSON evidence through size-limited tools, `scripts/prime-workflow/evidence_transport.py` provides `paginate_evidence(header, inputs, page=0)`. It emits at most 60,000 ASCII characters per response, keeps schema/identity in the header, preserves every supplied value, and fragments individual oversized documents without summarizing them. Consumers must collect all numbered pages and all fragments; an adapter should record that coverage per native attempt and source version before accepting a judgment. This handles the 65,536-character IPython stdout limit without changing token budgets or dropping evidence.

Sequential campaigns may add `follow=1` to the inner telemetry URL. The dashboard then reconnects after a closed root and continues through daemon startup gaps using capped backoff. Validation failures still exhaust the retry budget. Ordinary single-run views remain historical when their root closes.

### Adapter schemas, evidence errors and review routing

`scripts/prime-workflow/evidence_contract.py` provides reusable helpers for restricted adapters:

- `CommandContract` produces help and validates arguments from one definition, including required fields, example envelopes, item limits and types. Invalid examples fail before workers start. Domain validation and handler authorization remain the adapter's responsibility.
- `cell_citation_errors` returns all row/field/null mismatches in one pass. It identifies the sample and raw value and does not alter the worker's answer. Exact sample coverage is checked as well.
- `predicate_values` and `predicate_claim_errors` require named numeric predicates, cutoffs, units and source fact IDs. Missing observations remain unknown. Bind the predicate definition as an immutable task input and reject an answer with incorrect predicate claims before native completion.
- `review_reasons` separates between-agent score spread, source contradiction, critical missing evidence and ordinary mixed heuristic directions. Broad legacy conflict flags do not automatically cause escalation. Directional conflicts remain reported and can be opted into review explicitly. Callers must derive source/missingness triggers from verified evidence, freeze the policy before inference, and bind it to the normal conditional-admission gate.

These helpers do not change policies in existing runs or certify free-form prose. Adapters must call them and enforce their results; the framework cannot infer a domain's meaningful thresholds. Use `scripts/prime-workflow/test_evidence_contract.py` for runnable, domain-neutral examples.

### Bounded live history

Consecutive unchanged per-agent statuses retain their first/last timestamps and all intervening real transitions and tool identities before retention. The live status window is capped at5,000 observations /2MiB estimated heap (with the newest observation of each agent retained), instead of50,000 /16MiB. Full journals remain the replay source. This reduces a demonstrated large-payload risk; it does not establish the cause of a previously observed renderer crash or guarantee that a browser can never crash.
