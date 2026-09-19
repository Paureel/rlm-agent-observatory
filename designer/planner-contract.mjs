const MAX_EXPANDED_NODES = 250_000;

function clampInteger(value, minimum, maximum, fallback) {
  const numeric = Number(value);
  return Math.min(maximum, Math.max(minimum, Math.round(Number.isFinite(numeric) ? numeric : fallback)));
}

function normalizedConstraints(constraints = {}) {
  return {
    maxDepth: clampInteger(constraints.maxDepth, 1, 2_000, 4),
    maxAgents: clampInteger(constraints.maxAgents, 1, MAX_EXPANDED_NODES, 64),
    maxConcurrency: clampInteger(constraints.maxConcurrency, 1, 1_024, 8),
    tokenBudget: constraints.tokenBudget === null ? null : clampInteger(constraints.tokenBudget, 1_000, 10_000_000, 400_000),
    timeBudgetMinutes: clampInteger(constraints.timeBudgetMinutes, 1, 1_440, 45),
    defaultModel: String(constraints.defaultModel || "inherit"),
    defaultReasoningEffort: constraints.defaultReasoningEffort || "inherit",
  };
}

function safeText(value, fallback, maximum) {
  const text = String(value ?? "").trim() || fallback;
  return text.slice(0, maximum);
}

function safeSegment(value) {
  return String(value ?? "item")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "item";
}

function shortHash(value) {
  let hash = 2166136261;
  for (const character of String(value)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(0, 6);
}

function uniqueNodeId(raw, existing) {
  const normalized = safeSegment(raw);
  const prefixed = /^[a-z]/.test(normalized) ? normalized : `agent-${normalized}`;
  let candidate = prefixed.slice(0, 64).replace(/-$/g, "") || "agent";
  if (!existing.has(candidate)) {
    existing.add(candidate);
    return candidate;
  }
  const hash = shortHash(raw);
  candidate = `${prefixed.slice(0, 57).replace(/-$/g, "")}-${hash}`;
  let suffix = 2;
  while (existing.has(candidate)) {
    candidate = `${prefixed.slice(0, 54).replace(/-$/g, "")}-${hash}-${suffix++}`;
  }
  existing.add(candidate);
  return candidate;
}

function render(template, context, fallback, maximum) {
  const rendered = String(template ?? "").replace(
    /\{\{\s*(item|parent)\.(key|label|index)\s*\}\}/g,
    (_match, source, field) => String(context[source]?.[field] ?? ""),
  );
  return safeText(rendered, fallback, maximum);
}

function normalizeIntentIds(intent) {
  if (!intent || intent.schema !== "rlm-topology-intent@1" || !Array.isArray(intent.families)) return intent;
  const normalized = structuredClone(intent);
  const mapping = new Map();
  const used = new Set();
  for (const family of normalized.families) {
    const raw = String(family.familyId ?? "");
    if (!raw) throw new Error("Every topology family needs an ID.");
    if (mapping.has(raw)) throw new Error(`Duplicate topology family ID '${raw}'.`);
    let familyId = safeSegment(raw).slice(0, 64).replace(/-$/g, "") || "family";
    if (!/^[a-z]/.test(familyId)) familyId = `family-${familyId}`.slice(0, 64);
    if (used.has(familyId)) familyId = `${familyId.slice(0, 57).replace(/-$/g, "")}-${shortHash(raw)}`;
    used.add(familyId);
    mapping.set(raw, familyId);
  }
  for (const family of normalized.families) {
    family.familyId = mapping.get(String(family.familyId));
    if (family.parentFamilyId !== null) family.parentFamilyId = mapping.get(String(family.parentFamilyId)) ?? safeSegment(family.parentFamilyId);
    family.dependsOnFamilies = (family.dependsOnFamilies ?? []).map((familyId) => mapping.get(String(familyId)) ?? safeSegment(familyId));
  }
  normalized.rootFamilyId = mapping.get(String(normalized.rootFamilyId)) ?? safeSegment(normalized.rootFamilyId);
  return normalized;
}

function familyOrder(intent) {
  if (!intent || intent.schema !== "rlm-topology-intent@1" || !Array.isArray(intent.families)) {
    throw new Error("Codex returned an unsupported topology intent contract.");
  }
  if (!intent.families.length) throw new Error("Topology intent must contain at least one family.");

  const byId = new Map();
  for (const family of intent.families) {
    const familyId = String(family.familyId ?? "");
    if (!/^[a-z][a-z0-9-]{0,63}$/.test(familyId)) throw new Error(`Topology family ID '${familyId}' is not launch-safe.`);
    if (byId.has(familyId)) throw new Error(`Duplicate topology family ID '${familyId}'.`);
    byId.set(familyId, family);
  }

  const root = byId.get(intent.rootFamilyId);
  if (!root) throw new Error("The topology root family does not exist.");
  if (root.parentFamilyId !== null || root.expansion?.mode !== "singleton") {
    throw new Error("The topology root must be a singleton family with no parent.");
  }
  for (const family of intent.families) {
    if (family.familyId !== intent.rootFamilyId && family.parentFamilyId === null) {
      throw new Error(`Family '${family.familyId}' is an additional root.`);
    }
    if (family.parentFamilyId !== null && !byId.has(family.parentFamilyId)) {
      throw new Error(`Family '${family.familyId}' references missing parent family '${family.parentFamilyId}'.`);
    }
  }

  const ordered = [];
  const remaining = new Set(byId.keys());
  while (remaining.size) {
    let progressed = false;
    for (const family of intent.families) {
      if (!remaining.has(family.familyId)) continue;
      if (family.parentFamilyId === null || ordered.some((candidate) => candidate.familyId === family.parentFamilyId)) {
        ordered.push(family);
        remaining.delete(family.familyId);
        progressed = true;
      }
    }
    if (!progressed) throw new Error("The topology family graph contains a cycle.");
  }
  return ordered;
}

function normalizedItems(expansion) {
  const seen = new Set();
  return (Array.isArray(expansion.items) ? expansion.items : []).map((item, index) => {
    const key = safeText(item.key, String(index + 1), 120);
    if (seen.has(key)) throw new Error(`Expansion item key '${key}' is duplicated in one family.`);
    seen.add(key);
    return { key, label: safeText(item.label, key, 240), index: index + 1 };
  });
}

function rangeItems(expansion) {
  const start = clampInteger(expansion.rangeStart, -MAX_EXPANDED_NODES, MAX_EXPANDED_NODES, 1);
  const end = clampInteger(expansion.rangeEnd, -MAX_EXPANDED_NODES, MAX_EXPANDED_NODES, start);
  const step = start <= end ? 1 : -1;
  const count = Math.abs(end - start) + 1;
  if (count > MAX_EXPANDED_NODES) throw new Error(`Numeric expansion exceeds ${MAX_EXPANDED_NODES.toLocaleString()} nodes.`);
  const items = [];
  for (let offset = 0; offset < count; offset += 1) {
    const value = start + offset * step;
    const context = { item: { key: value, label: value, index: offset + 1 }, parent: null };
    items.push({
      key: String(value),
      label: render(expansion.labelTemplate, context, String(value), 240),
      index: offset + 1,
    });
  }
  return items;
}

function contextsForFamily(family, parents) {
  const mode = family.expansion?.mode;
  const itemValues = mode.includes("range") || mode === "chain" ? rangeItems(family.expansion) : normalizedItems(family.expansion);
  const own = (item, parent = null) => ({ item, parent });
  const inherited = (parent) => own({ ...parent.item }, parent);
  const requireSingleParent = () => {
    if (parents.length !== 1) {
      throw new Error(`Family '${family.familyId}' uses '${mode}' below ${parents.length} parents; use a per-parent expansion mode.`);
    }
    return parents[0];
  };

  if (mode === "singleton") {
    if (family.parentFamilyId === null) return [own({ key: family.familyId, label: family.familyId, index: 1 })];
    return [own({ key: family.familyId, label: family.familyId, index: 1 }, requireSingleParent())];
  }
  if (mode === "items" || mode === "numeric-range") {
    const parent = requireSingleParent();
    if (!itemValues.length) throw new Error(`Family '${family.familyId}' has no expansion items.`);
    return itemValues.map((item) => own(item, parent));
  }
  if (mode === "per-parent") {
    if (!parents.length) throw new Error(`Family '${family.familyId}' has no parents to expand across.`);
    return parents.map(inherited);
  }
  if (mode === "items-per-parent" || mode === "numeric-range-per-parent") {
    if (!parents.length || !itemValues.length) throw new Error(`Family '${family.familyId}' needs parents and expansion items.`);
    return parents.flatMap((parent) => itemValues.map((item) => own({ ...item, key: `${parent.item.key}/${item.key}` }, parent)));
  }
  if (mode === "chain") {
    const parent = requireSingleParent();
    if (!itemValues.length) throw new Error(`Family '${family.familyId}' has no chain items.`);
    return itemValues.map((item, index) => own(item, index === 0 ? parent : null));
  }
  throw new Error(`Family '${family.familyId}' uses unsupported expansion mode '${mode}'.`);
}

function nodeIdSource(family, context, mode) {
  if (family.parentFamilyId === null || mode === "singleton") return family.familyId;
  if (mode === "per-parent") return `${context.parent.node.id}-${family.familyId}`;
  if (mode.endsWith("-per-parent")) return `${context.parent.node.id}-${family.familyId}-${context.item.key.split("/").at(-1)}`;
  return `${family.familyId}-${context.item.key}`;
}

function allocationFor(family, isRoot) {
  if (isRoot) return { mode: "fixed", minInstances: 1, maxInstances: 1, spawnWhen: "Always", stopWhen: safeText(family.allocation?.stopWhen, "The mission is complete.", 600) };
  const mode = family.allocation?.mode === "dynamic" ? "dynamic" : "fixed";
  const maximum = clampInteger(family.allocation?.maxInstances, 1, 10_000, 1);
  const minimum = mode === "fixed"
    ? maximum
    : clampInteger(family.allocation?.minInstances, 0, maximum, 0);
  return {
    mode,
    minInstances: minimum,
    maxInstances: maximum,
    spawnWhen: safeText(family.allocation?.spawnWhen, mode === "fixed" ? "At mission start." : "When the parent identifies bounded work for this role.", 600),
    stopWhen: safeText(family.allocation?.stopWhen, "The required output is complete and returned to the parent.", 600),
  };
}

/**
 * Expands a compact, domain-agnostic topology intent into the launch blueprint.
 * Repetition is represented only by generic item/range/parent rules; this module
 * intentionally contains no catalogs or vocabulary for any application domain.
 */
export function expandTopologyIntent(intent, requestedConstraints = {}, fallbackProblem = "") {
  intent = normalizeIntentIds(intent);
  const orderedFamilies = familyOrder(intent);
  const constraints = normalizedConstraints(requestedConstraints);
  const instancesByFamily = new Map();
  const existingIds = new Set();
  const nodes = [];

  for (const family of orderedFamilies) {
    const parents = family.parentFamilyId === null ? [] : instancesByFamily.get(family.parentFamilyId) ?? [];
    const contexts = contextsForFamily(family, parents);
    if (nodes.length + contexts.length > MAX_EXPANDED_NODES) {
      throw new Error(`Topology expands beyond the ${MAX_EXPANDED_NODES.toLocaleString()}-node safety limit.`);
    }
    const familyInstances = [];
    for (let index = 0; index < contexts.length; index += 1) {
      const context = contexts[index];
      const mode = family.expansion.mode;
      const previous = mode === "chain" && index > 0 ? familyInstances[index - 1] : null;
      const parentNode = previous?.node ?? context.parent?.node ?? null;
      const renderContext = {
        item: context.item,
        parent: context.parent?.item ?? { key: "", label: "", index: 0 },
      };
      const node = {
        id: uniqueNodeId(nodeIdSource(family, { ...context, parent: context.parent }, mode), existingIds),
        parentId: parentNode?.id ?? null,
        name: render(family.nameTemplate, renderContext, `Agent ${nodes.length + 1}`, 64),
        role: render(family.roleTemplate, renderContext, "Bounded specialist agent", 120),
        objective: render(family.objectiveTemplate, renderContext, "Complete the assigned objective with traceable evidence.", 1_200),
        instructions: render(family.instructionsTemplate, renderContext, "Work within scope, record assumptions, and return verified outputs to the parent.", 4_000),
        allocation: allocationFor(family, family.familyId === intent.rootFamilyId),
        model: {
          name: safeText(family.model?.name, constraints.defaultModel, 80),
          reasoningEffort: family.model?.reasoningEffort || constraints.defaultReasoningEffort,
        },
        constraints: {
          maxChildren: 0,
          maxTokens: family.resources?.maxTokens === null ? null : clampInteger(family.resources?.maxTokens, 100, 1_000_000, 12_000),
          timeoutMinutes: clampInteger(family.resources?.timeoutMinutes, 1, 1_440, Math.min(15, constraints.timeBudgetMinutes)),
          allowedTools: (family.resources?.allowedTools ?? []).map((tool) => safeText(tool, "files", 80)).slice(0, 32),
          requiredOutputs: (family.resources?.requiredOutputs ?? []).map((output) => render(output, renderContext, "Verified findings", 160)).slice(0, 16),
        },
        dependsOn: [],
      };
      if (!node.constraints.requiredOutputs.length) node.constraints.requiredOutputs = ["Verified findings"];
      const instance = { familyId: family.familyId, key: context.item.key, item: context.item, parent: context.parent, node };
      familyInstances.push(instance);
      nodes.push(node);
    }
    instancesByFamily.set(family.familyId, familyInstances);
  }

  const childCounts = new Map();
  for (const node of nodes) {
    if (node.parentId) childCounts.set(node.parentId, (childCounts.get(node.parentId) ?? 0) + 1);
  }
  for (const node of nodes) node.constraints.maxChildren = childCounts.get(node.id) ?? 0;

  for (const family of orderedFamilies) {
    const dependencies = Array.isArray(family.dependsOnFamilies) ? family.dependsOnFamilies : [];
    for (const instance of instancesByFamily.get(family.familyId) ?? []) {
      const resolved = [];
      for (const dependencyFamilyId of dependencies) {
        const candidates = instancesByFamily.get(dependencyFamilyId);
        if (!candidates) throw new Error(`Family '${family.familyId}' depends on missing family '${dependencyFamilyId}'.`);
        const matching = candidates.filter((candidate) => candidate.key === instance.key);
        const chosen = candidates.length === 1 ? candidates : matching.length ? matching : candidates;
        for (const candidate of chosen) {
          if (candidate.node.id !== instance.node.id && !resolved.includes(candidate.node.id)) resolved.push(candidate.node.id);
        }
      }
      if (resolved.length > 10_000) throw new Error(`Node '${instance.node.id}' expands to more than 10,000 dependencies.`);
      instance.node.dependsOn = resolved;
    }
  }

  const rootInstance = instancesByFamily.get(intent.rootFamilyId)?.[0];
  if (!rootInstance) throw new Error("Topology expansion did not create a root node.");
  return {
    schema: "rlm-agent-blueprint@1",
    name: safeText(intent.name, "Untitled agent blueprint", 80),
    problem: safeText(intent.problem, fallbackProblem, 8_000),
    strategy: safeText(intent.strategy, "Coordinate bounded agent families and synthesize their verified outputs at the root.", 1_200),
    constraints,
    nodes,
    handoff: {
      synthesisNodeId: rootInstance.node.id,
      completionPolicy: ["all-required", "quorum", "root-decides"].includes(intent.completionPolicy) ? intent.completionPolicy : "all-required",
      artifactFormat: safeText(intent.artifactFormat, "Markdown report with evidence and explicit conclusions", 160),
    },
  };
}

export { MAX_EXPANDED_NODES };
