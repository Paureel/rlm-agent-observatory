# Wave 4 independent final critic

Date: 2026-08-09  
Viewport: 1680 × 944  
Method: direct interaction with the running dashboard at the authenticated local URL from `.bridge-test.out.log`; the access token is intentionally omitted.

## Verdict

| Question | Answer |
|---|---|
| Which blind product wins? | **Prime’s live dashboard wins.** The supplied reference is the airier, more cinematic still image; Prime is the stronger product. |
| Is ours more useful than the supplied reference? | **Yes, decisively.** It supports real incident investigation, not merely status consumption. |
| Is it credible at Datadog-best standards within Prime’s emitted/redacted data boundary? | **Yes.** It follows the important trace-exploration patterns and is unusually disciplined about provenance, redaction, and unknown data. This is a statement about the available Prime daemon projection, not a claim of full Datadog platform breadth. |
| Am I now “utterly wowed”? | **Yes—genuinely.** The visual quality is high, but the reason is that the polish survives contact with real interaction and honest telemetry constraints. |

## What I verified in the actual product

- **DAEMON LIVE is real, not a decorative badge.** The page showed live daemon provenance with source, cursor, event identity, and observation time. While I remained in investigation mode, the observed timestamp advanced from `21:10:36.870Z` to `21:10:46.885Z`. The stream continued behind the historical cursor.
- **Activity rows are investigative entry points.** Clicking the live `ipython · running` row moved the page into investigation mode and selected its exact trace evidence. Clicking a historical tool-message row moved to an earlier timestamp and correctly produced a no-exact-span state rather than fabricating a match. Clicking completed-mode rows selected the corresponding subagent and status span.
- **The historical cursor handles both populated and empty time correctly.** At the empty point (`20:50:15.790`), the topology became idle, the inspector said `NO ACTIVITY AT CURSOR`, the trace said `NO SPAN`, and absent timing/evidence were explicitly marked as not emitted or unknown. Advancing to the populated point around `20:50:55.790` restored the active/completed topology and selected the `tool:ipython` span emitted at `20:50:55.701Z`. The `−10s`, `+10s`, cursor badge, and `RETURN LIVE` controls all worked.
- **The execution timeline is functional telemetry, not a chart-shaped ornament.** I changed the window from 15 minutes to 5 minutes and verified the pressed state. Disabling `Completed` removed all six completed span bars; restoring it brought them back. Clicking a span exposed state, agent, start/open duration, source key, source ID, and evidence-record count.
- **Topology and inspector selection stay synchronized.** Selecting Subagent 3 in the topology updated the highlighted node/edge and the inspector to that agent’s completed span. Selecting Subagent 5 from the timeline did the same. Zoom moved from 100% to 115%, and `FIT` returned it to 100%.
- **The Trace tab is a navigable causal investigation surface.** The selected chain is explicit: `RUN → AGENT → SPAN → OUTCOME`. For the tool span it showed redacted input, redacted output phase, error state, open timing, and both causal/source identifiers. The two related spans were clickable; following `status:executing` changed the selected span, input/output semantics, identifiers, and exact declared evidence. Completed subagent spans similarly exposed `mode=completed` and exact `rlm child status=done` evidence.
- **Redaction and missing-data behavior are excellent.** Tool arguments and outputs appeared as `[other arguments redacted]` and `output redacted`; message bodies were redacted separately. Error, timing, latency, health, rate, and task history never received invented values. The UI explains the bridge boundary while retaining correlatable type, phase, timestamps, error state, and opaque IDs.
- **Runtime quality was clean.** After the interaction pass, the browser reported no console warnings or errors.

## Blind comparison with the supplied reference

The reference wins the first three seconds: it is more spacious, has a larger fictional hierarchy, and gives Messages and Goals generous visual real estate. Prime’s typography is denser and its real seven-agent run is naturally less spectacular than a staged 326-agent scene.

Prime wins the product decision. Its selected-edge treatment, time-aware topology, linked Activity/timeline/inspector behavior, explicit provenance strip, exact historical cursor, redaction disclosure, source identifiers, and causal evidence turn the screen into an operator’s instrument. The reference communicates “many agents are doing things.” Prime lets an operator answer **which agent, which event, which span, what was known at that time, what evidence supports it, and what the daemon did not emit**.

That is materially more useful than the supplied reference.

## Datadog-best benchmark

Current official Datadog patterns set a high bar:

- [Trace View](https://docs.datadoghq.com/tracing/trace_explorer/trace_view/) supports span-focused Waterfall, Flame Graph, Span List, and Map views; selected-span metadata; error and timing inspection; and span links for causally related spans outside a normal parent-child relationship.
- [Trace Explorer](https://docs.datadoghq.com/tracing/trace_explorer/) treats live data as an investigation stream and pauses it when a span is selected so details can be inspected.
- [Agent Observability](https://docs.datadoghq.com/llm_observability/) models agent requests as traces whose spans represent workflow decisions and steps, with operational concerns including inputs/outputs, latency, errors, tokens, cost, privacy, and safety. Its [terms and concepts](https://docs.datadoghq.com/llm_observability/terms/) explicitly distinguish agent, workflow, LLM, tool, task, embedding, and retrieval spans.
- Datadog’s [data-security guidance](https://docs.datadoghq.com/llm_observability/data_security_and_rbac/) recommends redacting or modifying sensitive span inputs/outputs before emission and supports additional sensitive-data scanning.

Prime credibly matches the core interaction grammar: live-to-historical transition, a time-aligned multi-agent span view, span selection, causal links, detailed evidence, identifiers, error/timing fields, and explicit redaction. More importantly, it follows observability’s cardinal rule: **unknown is displayed as unknown**. Datadog can correlate into platform-wide logs, infrastructure, profiles, queries, monitors, and evaluations; those signals are outside the daemon projection reviewed here. Prime does not counterfeit them, so the boundary increases rather than reduces its credibility.

## Final judgment

I would choose Prime blind for operating a real agent run. The reference remains excellent concept art; Prime is a convincing observability product. It is more useful, it is credible at a Datadog-best bar within the emitted/redacted boundary, and the completed Trace workflow is the feature that moves my verdict from “beautiful” to **utterly wowed**.
