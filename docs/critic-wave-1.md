# Critic wave 1 - independent product/design review

**Reviewed:** 2026-08-09  
**Decision:** Product B wins the blind comparison, but it does not beat current Datadog as an investigation tool yet.

## Evidence and screenshot viewport

- Product A was the supplied reference screenshot, `codex-clipboard-f4d2426c-8708-4954-82aa-5107479c4f12.png`, inspected at its native **1672 x 941 px**.
- Product B was the actual running dashboard at `http://localhost:3000`, inspected and exercised in the in-app browser at an explicit **1680 x 944 px viewport**. The first visual capture was taken with the Runtime protocol agent selected and the inspector open.
- The two products were judged under neutral labels before ownership was revealed.
- Current comparison material came from Datadog's official [Real-time Interactive Dashboards](https://www.datadoghq.com/product/platform/dashboards/), [Service Map](https://docs.datadoghq.com/tracing/services/services_map/), [Trace View](https://docs.datadoghq.com/tracing/trace_explorer/trace_view/), [Search Spans](https://docs.datadoghq.com/tracing/trace_explorer/search/), and January 2026 [Agent Observability case study](https://www.datadoghq.com/blog/llm-observability-at-datadog-dashboards/) pages. I visually inspected the official dashboard, service-map, and agent-trace screenshots, not only their prose.

## Blind verdict

**Product B wins, narrowly.** Product A is the more immediately cinematic image: larger type, more breathing room, and a topology that feels like the hero. Product B is the more credible operating surface.

The deciding evidence is density honesty. Product A claims 326 total agents and 128 active while visualizing a curated minority and reducing its timeline to five rows plus an ellipsis. Product B says **20 nodes / 5 layers**, shows all 20 nodes, exposes all 20 timeline rows through a compact scroll area, and keeps state, selection, lineage, activity, and inspection mutually consistent. A is a strong concept render. B feels usable during a run.

The hierarchy in B is also more operationally disciplined: run health and controls first; topology as the main situational view; execution timeline and event stream as supporting evidence; persistent inspector as the drill-in surface. The typography is compact, but the five status colors, node rings, layer labels, selected path, timeline row state, and inspector state remain decipherable at the requested 20-agent/five-layer load.

**Reveal:** Product B is ours. Product A is the supplied reference.

## Interactions actually tested

| Area | Action performed | Observed feedback |
|---|---|---|
| Agent selection | Selected Runtime protocol (L1) and Compatibility gate (L5) directly in the topology; also selected Compatibility gate from the "Revision mismatch" activity event. Tested keyboard `Enter` on a topology node as well. | Topology selection halo/pressed state, matching timeline row, inspector heading, status, activity, and goals all moved to the same agent. Cross-surface selection is real, not decorative. |
| Topology zoom and fit | Used zoom in twice, Fit, and zoom out. | Visible zoom status moved **100% -> 115% -> 130% -> Fit 100% -> 90%**. Selected-agent state survived the transforms. |
| Timeline windows | Switched 15m -> 5m -> 1h, then restored 15m. | The observed summary changed from a live 15-minute sample to **17 spans / 17 open** at 5m and **80 spans / 17 open** at 1h. Pressed states changed immediately. |
| Timeline activity filters | Disabled Coding and Blocked independently, then restored both. | Disabling Coding removed all 13 then-visible coding spans and changed the summary from **80 to 67 spans**, with open spans dropping **17 to 8**. Disabling Blocked removed the two blocked spans and dropped the sample from **67 to 65**, with open spans **8 to 6**. |
| Span inspection | Hovered the selected Runtime protocol's active timeline span. | The detail area populated with activity type, agent, start time, running duration, task, 76% progress, and 53% context. |
| Inspector tabs | Opened Overview, Trace, and Context, checking the selected state and content of each. | Overview showed current activity and operational metrics; Trace showed a seven-span waterfall; Context showed the 53%/128k allocation broken into system prompt, messages, tool results, and cached content. |
| Activity search | Searched `revision`, then a guaranteed non-match, then cleared the query. | The event count became **1**, then **0** with "No events match this filter," then returned to all seven events. |
| Pause/live | Switched LIVE to PAUSED, compared the entire header snapshot over 1.6 seconds, then resumed LIVE and compared again. | PAUSED froze elapsed time and token count at **19:14 / 494.4K**. After resuming, they advanced to **19:15 / 494.5K**. The state label changed clearly in both directions. |

## What is already excellent

- **Legibility under the stated load:** all 20 agents and all five layers fit in one topology without collapsing into an unreadable knot. Root, direct children, deep descendants, blocked nodes, and completed nodes can be found in seconds.
- **Information hierarchy:** the page has an unusually good overview-to-evidence-to-inspection flow. Nothing competes with topology for primacy, yet the timeline and activity stream remain available without navigation.
- **Interaction feedback:** selection is synchronized across surfaces; filters change both the drawing and quantitative summary; zoom exposes a numerical state; pause is a true data-state change. These are the details that make a dark control-room aesthetic feel trustworthy.
- **Visual density:** Product B carries substantially more explicit state than Product A without becoming a wall of interchangeable cards. Hairline framing, restrained glow, small caps, and consistent status color do real organizational work.
- **Coherence:** topology, timeline, activity, and inspector use the same agent names, layer vocabulary, statuses, and task language. The experience behaves like one model rendered four ways.
- **Useful specialization:** compared with Datadog's general-purpose dashboard grid, this is a much stronger purpose-built overview for a live multi-agent run. The selected path and five-layer lineage are faster to parse than a generic service map.

## The one biggest gap preventing ours from winning

### Missing synchronized causal trace replay

The dashboard can tell an operator **where attention is needed now**, but it cannot yet reconstruct **the exact causal chain that produced that state at a chosen moment**.

This is one deficit across the temporal surfaces, not a collection of unrelated polish issues. The tested Trace tab reduced seven operations to flat names, bars, and durations (`model.stream`, `tool.read`, `tool.edit`, `tool.test`, `agent.message`, `registry.update`, `model.stream`). Timeline hover added status, timing, progress, and context, and Pause froze the present, but there was no shared historical cursor or pinned span that replayed topology state and exposed a nested parent/child call chain. There was also no selected leaf view with the concrete input, output, error, stack trace, log correlation, or handoff payload needed to prove root cause.

That is exactly where current Datadog wins. Its official Agent Observability example shows a searchable nested trace tree beside a selected failing tool span, the HTTP 401 error and traceback, the tool input and output, duration, model, cost, and token context. Datadog's current Trace View also offers flame graph, span list, waterfall, map, zoom/minimap navigation, while Trace Explorer combines time range with tag/full-text queries and aggregation. The Service Map then pivots an unhealthy node into service health, incidents, monitors, latency, errors, and adjacent telemetry.

Closing this one gap means making any span or event a replay anchor: pin its timestamp; synchronize the topology, timeline, activity, and inspector to that historical state; show the nested agent/tool/message chain; and let a leaf reveal its attributes, inputs, outputs, errors, logs, cost, and token data. Until that exists, ours is the better command-center overview and Datadog remains the better place to establish causality.
