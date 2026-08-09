# Luna Max Review

**Verdict:** Wave 3 is a visually convincing, unusually coherent command-center prototype, but it is not yet trustworthy as live observability.

**Strongest quality:** The topology is excellent at the stated load: 20 nodes and five recursive layers remain legible, while selection, lineage emphasis, timeline rows, activity, and the persistent inspector feel like one system rather than separate widgets.

**Remaining highest-risk product issue:** Historical causality is still a simulated facade. `Dashboard.tsx` manufactures the agents, spans, and activity feed; activity clicks derive a cursor from row index, the activity and timeline clocks do not share a timestamp basis, and the inspector’s four-span causal tree, leaf output, and correlation are hard-coded (its tree buttons are inert). Prime’s real daemon exposes live `session_event` data with generation/sequence cursors and resync snapshots, not durable historical replay. The UI can therefore look synchronized while attributing the wrong event, tool, or error. The `SIMULATED FEED` badge is honest, but it disqualifies this from being a live product claim.

**Release recommendation:** **NO-GO for production/live release.** Go only as an explicitly labeled demo; before release, connect a read-only adapter to the public daemon, preserve source/provenance and stable session/tool IDs, and make cursor replay and leaf evidence truthful (or remove the historical-causality promise).
