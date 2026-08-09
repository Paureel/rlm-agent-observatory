# Wave 2 independent product verdict

Reviewed on 2026-08-09 at a 1680×944 viewport. I inspected the supplied image directly and exercised the running product at `http://localhost:3000/` and `/progress`; no builder summary was used as evidence.

## Blind verdict

Before revealing identity, I labeled the two artifacts as follows:

- **Product A** has the stronger first-glance composition. Its typography is calmer, the central agent is unmistakable, the radial-to-tree hierarchy reads immediately, and its bottom cards and inspector are balanced rather than squeezed. It looks like a polished launch concept.
- **Product B** is visually harsher and materially denser. Some labels are too small, deep-node labels bunch together, and Dependency mode produces visible collisions. But it is a coherent investigative instrument: graph, time, event, and inspector state actually synchronize.

**Blind winner: Product B.** Product A wins the beauty shot; Product B wins the product test.

## Reveal

- **Product A:** the supplied reference image, `codex-clipboard-f4d2426c-8708-4954-82aa-5107479c4f12.png`.
- **Product B:** our running Prime Agent dashboard.

## Short scorecard

Scores are out of 10 and are based only on visible or directly exercised behavior. Product A's interaction score is necessarily unverified because the supplied artifact is an image.

| Criterion | Product A | Product B |
|---|---:|---:|
| Visual hierarchy and density | 9.2 | 7.6 |
| Circular/deep-layer legibility | 8.7 | 7.1 |
| Causal investigation | 5.5 | 9.4 |
| Interaction quality | Unverified | 9.0 |
| Truthful source/provenance | 3.5 | 7.0 |
| Real-load readiness | 3.5 | 5.6 |
| **Overall product judgment** | **6.5** | **7.9** |

## Direct interaction evidence

- **Live/pause is real UI state.** Pausing changed the global control to `PAUSED`, exposed Investigation Mode, and froze `ELAPSED 13:27` and `TOKENS 483.3K` across a further 2.2 seconds. `−10s` moved the cursor from `19:13:27.000` to `19:13:17.000`; `RETURN LIVE` restored `LIVE` and the counters advanced to `13:28` and `483.4K`.
- **The topology contains the claimed depth.** The accessible graph exposed 20 agents across root plus L1–L5. Selecting the L5 Compatibility gate updated the inspector to `Blocked · L5 / Protocol safety / Schema revision mismatch`. The marker itself clicks correctly and keyboard selection works; the long SVG label is not a reliable pointer target. Zoom stepped `100% → 115% → 130% → 115%`, and `FIT` returned exactly to `100%`.
- **Topology mode is functional but exposes the main visual weakness.** `DEPENDENCIES` added cross-links and highlighted the selected lineage, but the L3–L5 cluster became visibly tangled: agent labels, badges, and crossing edges compete in the same small area. `LIVE MAP` restored the cleaner state.
- **Timeline filters change the data shown.** Disabling `Coding` removed all 13 visible Coding spans from the rendered accessibility tree; disabling `Blocked` removed the Blocked spans. Both restored correctly. Window changes also changed the ruler: 5m rendered approximately `19:10:49–19:15:49`, while 1h rendered `18:17–19:17`; 15m restored correctly.
- **The timeline cursor is an investigation control, not decoration.** Clicking the middle of the ruler produced `Historical cursor, 19:08:59`, paused the stream, and exposed the global investigation strip. `ArrowLeft` refined it to `19:08:52`; `End` returned to the live edge.
- **The exact requested event produces a strong causal pivot.** Clicking `Revision mismatch` anchored the whole run at `19:07:47.000 UTC`, selected Compatibility gate, and opened Trace. The inspector showed four linked items—`run.root`, `agent.compat`, `protocol.validate`, and the activity event—plus input `client r17 / daemon r16`, the failed output, model, `7.9k / $0.11`, source `activity:a4 → compat-current`, and correlation `compat:trace:7b3e`.
- **All inspector tabs carry distinct, synchronized information.** Overview showed historical activity and runtime facts; Trace exposed the nested causal chain and selectable span; Context showed a 26% allocation with system prompt, messages, tool results, and cache breakdown.
- **`/progress` renders cleanly but is self-assertion, not proof.** It showed 92%, five work tracks, and `Final blind review queued`. At 1680×944 the oversized hero forces a 502px scroll before all tracks and the Next Gate can be read. Its claim that a “source-accurate Prime daemon telemetry path” is online does not override the dashboard's explicit `SIMULATED FEED` badge.

## Product judgment

**Am I utterly wowed relative to the supplied concept? No.** I am impressed: the cross-panel causal pivot is unusually coherent and much more valuable than the concept's decorative messages/goals area. But “utterly wowed” requires the deep graph to remain effortlessly readable and the evidence to feel production-authentic. Tiny secondary type, collision-prone Dependency mode, and a simulated 20-node feed stop short of that bar.

**Does ours beat the supplied concept? Yes.** It loses the first-glance visual comparison, but wins decisively as a product because live/pause, replay, filters, exact event-to-trace causality, deep-agent selection, zoom/FIT, and inspector tabs all work together. The supplied concept remains the better art-direction target; ours is the better investigative tool.

**Does current Datadog still beat ours? Yes.** This is a product-maturity judgment, not a claim that Datadog's screenshots are prettier. Datadog's current Service Map is built from observed APM/RUM dependencies and supports facet/fuzzy filtering, team/application grouping, environment and time scoping, incident filtering, upstream/downstream isolation, and explicit missing-span availability semantics ([official Service Map documentation](https://docs.datadoghq.com/tracing/services/services_map/)). Its March 2026 Host Map shows the current visual bar for hierarchical infrastructure at scale: nested resource types, metric/log-driven color, metric-driven size, multi-level grouping, Boolean/wildcard filters, suggested queries, and saved scopes ([official product article with screenshots](https://www.datadoghq.com/blog/datadog-host-map/), [Host Map documentation](https://docs.datadoghq.com/infrastructure/hostmap/)). Datadog also documents fixed/sliding/growing time semantics and shareable live state ([custom time frames](https://docs.datadoghq.com/dashboards/guide/custom_time_frames/)), and defines event `source` as the originating integration or technology ([event attributes](https://docs.datadoghq.com/events/explorer/attributes/)). Those are the reduction, semantics, and evidence contracts that make dense observability credible under real load.

## The single biggest remaining gap

**Production evidence integrity at scale.** The UI is honest enough to say `SIMULATED FEED`, but it has only demonstrated a fixed 20-node/80-span scenario. To surpass Datadog, the same causal experience must be proven against real instrumented runs while preserving stable run/span/source identities, explicit sampling or completeness state, and usable reduction as cardinality rises. This is one blocking gap; no second gap is nominated.
