# Tutorial: durable knowledge

Knowledge is part of the active run/project—not a separate demo page. Switch between `OV` and `KN` without changing the attached or restored source.

## What appears

Only durable records present in Prime’s structured continual-harness state are registered:

- **Memories** — retained run or workspace facts.
- **Skills** — reusable procedures encoded by the harness.
- **Prompt Notes** — durable prompting guidance emitted by Prime.
- **Refinements** — structured changes to existing durable knowledge.

Subagents are topology entities, not durable knowledge, and therefore are not a Knowledge category.

The observatory does not parse a final answer, headings such as “Memories,” transcript prose, tool output, or the run prompt into knowledge. This prevents gauntlet-specific text from being misrepresented as native harness state.

## Explore the registry

1. Open `KN` from the shared application rail.
2. Select a category in the circular map or filter row.
3. Search title, source agent, trigger, outcome, content, or tags.
4. Drag the Type, Title, and Source Agent column dividers to allocate space. The table scrolls horizontally when necessary.
5. Select a row to inspect source agent, source run, trigger, outcome, content, tags, version, and knowledge ID.
6. Use the knowledge timeline to move between recent durable changes.

If Prime sends an atomic resnapshot, previously observed historical records are merged without allowing a thinner current projection to erase them. Unloading the project clears both run and knowledge together.

## Export

Choose `EXPORT .XLSX` or `DOWNLOAD .XLSX`. The workbook includes every current knowledge record and relevant metadata, not only the visible filter. Saved projects may contain sensitive prompts and tool data even though the workbook is knowledge-focused; store both carefully.
