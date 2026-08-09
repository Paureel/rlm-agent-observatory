# Critic Wave 3 — fresh running-output review

**Inspected:** 2026-08-09, in the Codex in-app browser at an explicit 1680×944 viewport  
**Build under review:** the actual local bridge dashboard streaming an active Prime Agent Luna/max run  
**Reference:** the supplied dashboard PNG  
**External bar:** current first-party Datadog dashboard, Service Map, Trace View, and Agent Observability material

I did not read a builder summary or either earlier critic report. I consumed the secret-bearing local URL directly from the bridge log and did not print or record its query token.

## Live-state verification

This was the daemon-backed product, not a simulated fallback.

- The header reached and retained **DAEMON LIVE**; the separate **STREAM** state was active.
- The provenance strip said **LIVE / SOURCE daemon** and continuously advanced its cursor, event identity, and observed timestamp.
- Live values changed during inspection: the headline usage counter advanced from roughly **1.59M** to **1.99M** tokens while new activity timestamps appeared.
- Missing telemetry was handled honestly: elapsed time, run health, latency, and rate were shown as `unknown`, `N/A`, or `not emitted by daemon`, not replaced with invented healthy values.
- The screen consistently showed the emitted seven-agent run: one executing root, six completed direct subagents, one layer, and zero emitted signals.

That provenance treatment is unusually good. It makes the screen feel like an instrument rather than a demo.

## Blind A/B verdict

For the first-pass comparison I treated the two screens as anonymous:

- **A** is the darker, denser command-center composition with a provenance rail, circular topology, execution tracks, event stream, and a tabbed inspector.
- **B** is the more spacious blue/teal concept with a large radial-to-tree graph, a conventional sidebar, timeline, messages, goals, and inspector.

**Blind screen-only winner: B, narrowly, 54/46.** It has larger labels, more breathing room, and the most immediately cinematic fan-out. **Blind operator-product winner after interaction: A, decisively, 78/22.** A behaves like a real debugging surface; B communicates a beautiful story but supplies no evidence that the story is true.

### Reveal

- **A = our live daemon dashboard.**
- **B = the supplied reference image.**

**Does ours now beat the supplied reference? Yes, overall as a product.** The reference still wins the first five seconds of pure visual seduction, but ours wins the serious comparison because live provenance, honest unknowns, synchronized selection, real usage accounting, keyboard-operable topology, and a functioning history mode matter more than decorative depth.

**Am I utterly wowed? No.** I am very close: the live-to-historical transition, idle-state projection, and selection choreography now feel unusually finished. One remaining evidence-depth problem prevents the unqualified statement.

**Is it credible at Datadog's best standard? Not yet.** It is visually credible beside Datadog and in several places more distinctive. Its time semantics are now credible; its deepest trace evidence is not yet at Datadog's best investigation standard.

## Criterion judgment

| Criterion | Ours | Supplied reference | Judgment |
|---|---:|---:|---|
| Legibility at 1680×944 | 8.3/10 | 9.1/10 | Ours is dense but readable; state colors, labels, and selection remain distinguishable under load. The reference is calmer and larger. |
| Operational hierarchy | 9.0/10 | 8.2/10 | Ours has a convincing order: run truth → provenance → topology → time/activity → selected-agent evidence. |
| Real-load trust and provenance | 9.6/10 | 3.0/10 | `DAEMON LIVE`, observed-time provenance, advancing counters, stable runtime identities, and explicit non-emission are excellent. |
| Circular fan-out | 8.8/10 | 9.4/10 | The reference has more spectacular multi-depth composition. Ours correctly reflects the actual one-layer, six-child run and makes the selected causal edge unmistakable. |
| Causal investigation | 8.7/10 | N/A | The cursor now bounds exact-time activity, evidence, topology state, and inspector mode correctly; the remaining limitation is evidence depth after drilldown. |
| Coherent interactions | 9.5/10 | N/A | Topology, timeline rows, activity items, and inspector identity remain linked; activity drilldown can select the agent and open Trace; all three inspector tabs work. |
| Visual polish | 9.0/10 | 9.4/10 | The restrained phosphor palette, grid, animated root, lime selection edge, and compact status grammar feel authored rather than templated. |

## Interaction evidence

- Selecting **Subagent 3** in the topology lit the exact parent edge, selected its execution row, and changed the inspector to `Completed · L1`, including its runtime identity, archived lifecycle, token/context/cost accounting, and zero descendants.
- Selecting the root's **Mode: Executing** activity row reselected the root across the timeline/topology and moved the inspector into its Trace evidence.
- The execution ruler accepted keyboard scrubbing, changed from **LIVE** to **HISTORICAL**, exposed a high-visibility global **INVESTIGATION MODE** rail with `−10s`, `+10s`, and **RETURN LIVE**, and returned cleanly to the live edge.
- I repeated the deep-history test after reloading the final running build. At a **20:44:37** cursor, Activity showed **0 events**, every topology and timeline row projected to **idle**, the inspector said **MODE AT CURSOR / No activity at cursor**, evidence count was zero, tasks were explicitly labeled non-replayable, and cumulative usage was honestly labeled **latest reported · not replayed**. At a populated **20:58:58** cursor, the latest visible exact-time event was **20:50:55.701** and the inspector projected the matching `ipython` mode; no future exact-time records leaked through.
- **Overview** exposed current mode, usage, runtime, descendants, and tasks. **Trace** exposed declared evidence and parent references. **Context** broke usage into input, output, cache-read, and cache-write tokens.
- `LIVE MAP` and `DEPENDENCIES` switched coherently. With this emitted run, both correctly represented only the available root-to-child relationships rather than manufacturing extra dependency depth.

## Comparison with Datadog's current bar

Datadog's own dashboard guidance treats dashboards as shared operational interfaces that should answer “Is the service healthy?”, “What is degraded?”, and “Where should I look next?” with predictable hierarchy and naming. Ours now credibly answers the first two and offers a strong route into the selected agent. [Datadog: Manage dashboards and monitors at scale](https://www.datadoghq.com/blog/dashboards-monitors-at-scale/)

Datadog's Service Map is explicitly time-scoped and uses selection to isolate a node, show inbound/outbound dependencies, and pivot into related telemetry. Ours is competitive in selection clarity and materially more cinematic for agent fan-out. [Datadog Service Map](https://docs.datadoghq.com/tracing/services/services_map/)

Datadog's Trace View supports flame graph, span list, waterfall, and map views, with each selected span carrying concrete metadata. Its 2026 Agent Observability case study goes further: traces retain prompt/completion context, tool invocation inputs and outputs, errors, latency, tokens, and cost; the illustrated investigation surfaces the exact failing HTTP 401 and authentication context. That is the functional benchmark the current Trace tab must meet. [Datadog Trace View](https://docs.datadoghq.com/tracing/trace_explorer/trace_view/) · [Datadog's 2026 Agent Observability case study](https://www.datadoghq.com/blog/llm-observability-at-datadog-dashboards/)

Datadog also defines troubleshooting dashboards as being able to represent a fixed point in the past across the dashboard, not just display a cursor on one widget. The re-tested build now meets that semantic bar for replayable daemon state and explicitly distinguishes non-replayed cumulative usage and tasks. [Datadog Dashboards](https://docs.datadoghq.com/dashboards/)

## The one biggest remaining gap

**Turn Trace from a state projection into a concrete, navigable agent call graph.**

The time-cutoff defect is fixed in the re-tested running build. The remaining shortfall appears after a valid populated cutoff: the root Trace tab contained only two `declared_evidence` strings (`streaming/compacting/bash/activeTools` and the public daemon projection), while Activity still said `No tool call linked`. This proves state provenance, but it does not let an operator answer *which prompt, model completion, tool invocation, response, or error produced this transition?* Datadog's current Agent Observability example answers that question directly by exposing the exact failing tool call, HTTP 401, authentication context, input, output, timing, and call-tree position.

Concrete acceptance test: selecting any timeline span or exact-time Activity event opens the corresponding trace node and shows its stable trace/span/event identifiers, parent/child path, prompt or message fragment, tool name, invocation input, result/output, error/status, start/end/duration, model, tokens, and cost when the daemon emitted them. If a field or link was not emitted, say that explicitly instead of presenting `No tool call linked` as the end of the investigation.

Fix that single drilldown contract and I would be comfortable calling this both reference-beating and Datadog-best credible without qualification. Today it is reference-beating as a real product, visually exceptional, historically trustworthy, and one evidence-depth fix short of “utterly wowed.”
