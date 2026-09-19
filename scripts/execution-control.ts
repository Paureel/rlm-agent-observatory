import { createHash, randomBytes, randomUUID } from "node:crypto";
import { basename, join } from "node:path";

export const RECURSOPUS_EXECUTION_SCHEMA = "recursopus-execution-control@1" as const;
export const RECURSOPUS_RESULT_SCHEMA = "recursopus-result@1" as const;

export type VerifiedWorkLifecycle =
  | "created"
  | "assigned"
  | "working"
  | "result_submitted"
  | "result_verified"
  | "complete";

export interface ExecutionPolicy {
  maxConcurrent: number;
  maxDispatchPerParent: number;
  queueHighWatermark: number;
  attemptTimeoutMs: number;
  maxDispatchAttempts: number;
}

export const DEFAULT_EXECUTION_POLICY: Readonly<ExecutionPolicy> = {
  maxConcurrent: 12,
  maxDispatchPerParent: 4,
  queueHighWatermark: 16,
  attemptTimeoutMs: 15 * 60_000,
  maxDispatchAttempts: 3,
};

export interface ExecutionRoleDefinition {
  id: string;
  runtimeName: string;
  parentRoleId: string | null;
  depth: number;
  assignmentTemplate: string;
  requiredHarnessDigests: string[];
  outputArtifacts?: string[];
}

export interface ExecutionArtifactDigest {
  logicalPath: string;
  sha256: string;
  bytes: number;
}

export type ExecutionKnowledgeType = "Memory" | "Skill" | "Prompt Note" | "Refinement";

export interface ExecutionKnowledgeVersion {
  key: string;
  id: string;
  type: ExecutionKnowledgeType;
  title: string;
  content: string;
  contentDigest: string;
  version: string;
  scope: "local" | "global";
  nativePath: string;
  sourceRoleId: string;
  sourceSessionId: string;
  sourceAssignmentId: string | null;
  sourceAttemptId: string | null;
  learnedAt: string;
  reusedByAssignmentIds: string[];
}

export interface ExecutionAttempt {
  id: string;
  ordinal: number;
  nonce: string;
  agentSessionId: string;
  activeSessionId: string | null;
  receiptPath: string;
  dispatchCount: number;
  dispatchedAt: string;
  lastDispatchedAt: string;
  submittedAt: string | null;
  verifiedAt: string | null;
}

export interface ExecutionResult {
  assignmentId: string;
  attemptId: string;
  agentSessionId: string;
  summary: string;
  artifacts: ExecutionArtifactDigest[];
  consumedKnowledgeDigests: string[];
  outputDigest: string;
  submittedAt: string;
  verifiedAt: string | null;
}

export interface ExecutionAssignment {
  id: string;
  phaseId: string;
  roleId: string;
  runtimeName: string;
  parentRoleId: string | null;
  depth: number;
  task: string;
  state: VerifiedWorkLifecycle;
  dependencyAssignmentIds: string[];
  expectedArtifacts: string[];
  requiredKnowledgeDigests: string[];
  knowledgeInputKeys: string[];
  agentSessionId: string | null;
  activeSessionId: string | null;
  attempts: ExecutionAttempt[];
  result: ExecutionResult | null;
  createdAt: string;
  assignedAt: string | null;
  completedAt: string | null;
}

export interface ExecutionEvent {
  id: string;
  at: string;
  assignmentId: string;
  from: VerifiedWorkLifecycle | null;
  to: VerifiedWorkLifecycle;
  detail: string;
}

export interface ExecutionControlState {
  schema: typeof RECURSOPUS_EXECUTION_SCHEMA;
  policy: ExecutionPolicy;
  assignments: ExecutionAssignment[];
  knowledge: ExecutionKnowledgeVersion[];
  events: ExecutionEvent[];
  revision: number;
}

export interface ResultReceiptKnowledgeUse {
  digest: string;
}

export interface ResultReceipt {
  schema: typeof RECURSOPUS_RESULT_SCHEMA;
  assignmentId: string;
  attemptId: string;
  nonce: string;
  agentSessionId: string;
  summary: string;
  artifacts: Array<{ logicalPath: string; sha256: string; bytes: number }>;
  consumedKnowledge: ResultReceiptKnowledgeUse[];
}

export interface ResultMarker {
  assignmentId: string;
  attemptId: string;
  nonce: string;
}

export interface DispatchPlan {
  assignments: ExecutionAssignment[];
  blockedReason: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function string(value: unknown, field: string, maximum = 64 * 1024): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum) {
    throw new Error(`${field} must be a non-empty string no longer than ${maximum} characters.`);
  }
  return value;
}

function integer(value: unknown, field: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || Number(value) < minimum || Number(value) > maximum) {
    throw new Error(`${field} must be an integer from ${minimum} to ${maximum}.`);
  }
  return Number(value);
}

function stringList(value: unknown, field: string, maximum = 100_000): string[] {
  if (!Array.isArray(value) || value.length > maximum) throw new Error(`${field} must be an array.`);
  return value.map((item, index) => string(item, `${field}[${index}]`, 4_096));
}

function safeSegment(value: string): string {
  const stem = value.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72) || "assignment";
  return `${stem}-${createHash("sha256").update(value).digest("hex").slice(0, 10)}`;
}

function assignmentId(runId: string, phaseId: string, roleId: string): string {
  return `assignment:${createHash("sha256").update(`${runId}\0${phaseId}\0${roleId}`).digest("hex").slice(0, 24)}`;
}

function event(
  control: ExecutionControlState,
  assignment: ExecutionAssignment,
  from: VerifiedWorkLifecycle | null,
  to: VerifiedWorkLifecycle,
  detail: string,
  at: string,
): void {
  control.events.push({ id: `execution-event:${randomUUID()}`, at, assignmentId: assignment.id, from, to, detail });
  if (control.events.length > 20_000) control.events.splice(0, control.events.length - 20_000);
  control.revision += 1;
}

const NEXT_STATE: Readonly<Record<VerifiedWorkLifecycle, VerifiedWorkLifecycle | null>> = {
  created: "assigned",
  assigned: "working",
  working: "result_submitted",
  result_submitted: "result_verified",
  result_verified: "complete",
  complete: null,
};

function transition(
  control: ExecutionControlState,
  assignment: ExecutionAssignment,
  next: VerifiedWorkLifecycle,
  detail: string,
  at: string,
): void {
  const previous = assignment.state;
  if (NEXT_STATE[previous] !== next) {
    throw new Error(`Illegal verified-work transition: ${assignment.id} ${previous} -> ${next}.`);
  }
  assignment.state = next;
  if (next === "assigned") assignment.assignedAt = at;
  if (next === "complete") assignment.completedAt = at;
  event(control, assignment, previous, next, detail, at);
}

export function validateExecutionPolicy(input: unknown): ExecutionPolicy {
  if (input === undefined) return { ...DEFAULT_EXECUTION_POLICY };
  if (!isRecord(input)) throw new Error("scheduler must be an object.");
  const value = { ...DEFAULT_EXECUTION_POLICY, ...input };
  return {
    maxConcurrent: integer(value.maxConcurrent, "scheduler.maxConcurrent", 1, 10_000),
    maxDispatchPerParent: integer(value.maxDispatchPerParent, "scheduler.maxDispatchPerParent", 1, 1_000),
    queueHighWatermark: integer(value.queueHighWatermark, "scheduler.queueHighWatermark", 1, 100_000),
    attemptTimeoutMs: integer(value.attemptTimeoutMs, "scheduler.attemptTimeoutMs", 10_000, 24 * 60 * 60_000),
    maxDispatchAttempts: integer(value.maxDispatchAttempts, "scheduler.maxDispatchAttempts", 1, 20),
  };
}

export function createExecutionControlState(policy: ExecutionPolicy): ExecutionControlState {
  return {
    schema: RECURSOPUS_EXECUTION_SCHEMA,
    policy: { ...policy },
    assignments: [],
    knowledge: [],
    events: [],
    revision: 0,
  };
}

export function ensurePhaseAssignments(
  control: ExecutionControlState,
  runId: string,
  phaseId: string,
  roles: readonly ExecutionRoleDefinition[],
  resultDirectory: string,
  now: string,
): ExecutionAssignment[] {
  const existing = control.assignments.filter((assignment) => assignment.phaseId === phaseId);
  if (existing.length > 0) return existing;
  const idByRole = new Map(roles.map((role) => [role.id, assignmentId(runId, phaseId, role.id)]));
  const assignments = roles.map((role): ExecutionAssignment => ({
    id: idByRole.get(role.id)!,
    phaseId,
    roleId: role.id,
    runtimeName: role.runtimeName,
    parentRoleId: role.parentRoleId,
    depth: role.depth,
    task: role.assignmentTemplate,
    state: "created",
    dependencyAssignmentIds: roles
      .filter((candidate) => candidate.parentRoleId === role.id)
      .map((candidate) => idByRole.get(candidate.id)!)
      .sort(),
    expectedArtifacts: [...(role.outputArtifacts ?? [])].sort(),
    requiredKnowledgeDigests: [...role.requiredHarnessDigests].sort(),
    knowledgeInputKeys: [],
    agentSessionId: null,
    activeSessionId: null,
    attempts: [],
    result: null,
    createdAt: now,
    assignedAt: null,
    completedAt: null,
  }));
  control.assignments.push(...assignments);
  for (const assignment of assignments) {
    event(control, assignment, null, "created", `Receipt directory: ${join(resultDirectory, safeSegment(assignment.id))}`, now);
  }
  return assignments;
}

export function bindAssignmentSession(
  control: ExecutionControlState,
  roleId: string,
  session: { sessionId: string; activeSessionId?: string | null },
  now: string,
  phaseId?: string,
): ExecutionAssignment | undefined {
  const assignment = [...control.assignments]
    .reverse()
    .find((candidate) => candidate.roleId === roleId && (!phaseId || candidate.phaseId === phaseId));
  if (!assignment) return undefined;
  if (assignment.agentSessionId && assignment.agentSessionId !== session.sessionId) {
    throw new Error(
      `Role ${roleId} is already bound to session ${assignment.agentSessionId}; refusing replacement session ${session.sessionId}.`,
    );
  }
  const previousActiveSessionId = assignment.activeSessionId;
  assignment.agentSessionId = session.sessionId;
  assignment.activeSessionId = session.activeSessionId ?? assignment.activeSessionId;
  if (assignment.state === "created") transition(control, assignment, "assigned", `Bound to session ${session.sessionId}.`, now);
  else if (assignment.activeSessionId !== previousActiveSessionId) control.revision += 1;
  return assignment;
}

function completeDependencies(control: ExecutionControlState, assignment: ExecutionAssignment): boolean {
  const byId = new Map(control.assignments.map((candidate) => [candidate.id, candidate]));
  return assignment.dependencyAssignmentIds.every((id) => byId.get(id)?.state === "complete");
}

export function planDispatchWave(
  control: ExecutionControlState,
  queueDepth: number,
): DispatchPlan {
  if (queueDepth >= control.policy.queueHighWatermark) {
    return { assignments: [], blockedReason: `Message queue is at ${queueDepth}/${control.policy.queueHighWatermark}.` };
  }
  const active = control.assignments.filter((assignment) => (
    assignment.state === "working" || assignment.state === "result_submitted" || assignment.state === "result_verified"
  )).length;
  let capacity = Math.max(0, control.policy.maxConcurrent - active);
  if (capacity === 0) return { assignments: [], blockedReason: "The configured execution capacity is full." };
  const perParent = new Map<string, number>();
  const ready = control.assignments
    .filter((assignment) => assignment.state === "assigned" && completeDependencies(control, assignment))
    .sort((left, right) => right.depth - left.depth || left.id.localeCompare(right.id));
  const selected: ExecutionAssignment[] = [];
  for (const assignment of ready) {
    if (capacity === 0) break;
    const parent = assignment.parentRoleId ?? "root-controller";
    const count = perParent.get(parent) ?? 0;
    if (count >= control.policy.maxDispatchPerParent) continue;
    perParent.set(parent, count + 1);
    selected.push(assignment);
    capacity -= 1;
  }
  return { assignments: selected, blockedReason: selected.length === 0 ? "Waiting for dependent child results." : null };
}

export function beginAssignmentAttempt(
  control: ExecutionControlState,
  assignmentIdValue: string,
  resultDirectory: string,
  now: string,
): ExecutionAttempt {
  const assignment = control.assignments.find((candidate) => candidate.id === assignmentIdValue);
  if (!assignment) throw new Error(`Unknown assignment: ${assignmentIdValue}.`);
  if (assignment.state !== "assigned" || !assignment.agentSessionId) {
    throw new Error(`Assignment ${assignment.id} cannot dispatch from ${assignment.state} without a bound session.`);
  }
  const ordinal = assignment.attempts.length + 1;
  const id = `attempt:${randomUUID()}`;
  const attempt: ExecutionAttempt = {
    id,
    ordinal,
    nonce: randomBytes(18).toString("base64url"),
    agentSessionId: assignment.agentSessionId,
    activeSessionId: assignment.activeSessionId,
    receiptPath: join(resultDirectory, `${safeSegment(assignment.id)}-${ordinal}.json`),
    dispatchCount: 1,
    dispatchedAt: now,
    lastDispatchedAt: now,
    submittedAt: null,
    verifiedAt: null,
  };
  assignment.attempts.push(attempt);
  transition(control, assignment, "working", `Dispatched idempotent attempt ${id}.`, now);
  return attempt;
}

export function currentAttempt(assignment: ExecutionAssignment): ExecutionAttempt | undefined {
  return assignment.attempts.at(-1);
}

export function planTimedOutRedispatches(
  control: ExecutionControlState,
  observedWorkingSessionIds: ReadonlySet<string>,
  now = Date.now(),
): ExecutionAssignment[] {
  return control.assignments.filter((assignment) => {
    if (assignment.state !== "working") return false;
    const attempt = currentAttempt(assignment);
    if (!attempt || observedWorkingSessionIds.has(attempt.agentSessionId)) return false;
    if (attempt.dispatchCount >= control.policy.maxDispatchAttempts) return false;
    return now - Date.parse(attempt.lastDispatchedAt) >= control.policy.attemptTimeoutMs;
  });
}

export function recordRedispatch(control: ExecutionControlState, assignmentIdValue: string, at: string): ExecutionAttempt {
  const assignment = control.assignments.find((candidate) => candidate.id === assignmentIdValue);
  const attempt = assignment && currentAttempt(assignment);
  if (!assignment || !attempt || assignment.state !== "working") throw new Error("Only a working attempt can be redispatched.");
  if (attempt.dispatchCount >= control.policy.maxDispatchAttempts) throw new Error("The bounded dispatch budget is exhausted.");
  attempt.dispatchCount += 1;
  attempt.lastDispatchedAt = at;
  event(control, assignment, "working", "working", `Redispatched the same idempotency token (${attempt.dispatchCount}).`, at);
  return attempt;
}

export function parseResultMarker(text: string | undefined): ResultMarker | null {
  if (!text) return null;
  const match = text.match(/(?:^|\n)RECUSOPUS_RESULT\s+([^\s]+)\s+([^\s]+)\s+([^\s]+)/);
  return match ? { assignmentId: match[1], attemptId: match[2], nonce: match[3] } : null;
}

export function parseResultReceipt(input: unknown): ResultReceipt {
  if (!isRecord(input) || input.schema !== RECURSOPUS_RESULT_SCHEMA) {
    throw new Error(`Result receipt must use schema ${RECURSOPUS_RESULT_SCHEMA}.`);
  }
  if (!Array.isArray(input.artifacts) || !Array.isArray(input.consumedKnowledge)) {
    throw new Error("Result receipt artifacts and consumedKnowledge must be arrays.");
  }
  const artifacts = input.artifacts.map((artifact, index) => {
    if (!isRecord(artifact)) throw new Error(`artifacts[${index}] must be an object.`);
    const sha256 = string(artifact.sha256, `artifacts[${index}].sha256`, 64);
    if (!/^[a-f0-9]{64}$/i.test(sha256)) throw new Error(`artifacts[${index}].sha256 is not SHA-256.`);
    return {
      logicalPath: string(artifact.logicalPath, `artifacts[${index}].logicalPath`, 4_096),
      sha256: sha256.toLowerCase(),
      bytes: integer(artifact.bytes, `artifacts[${index}].bytes`, 0, Number.MAX_SAFE_INTEGER),
    };
  });
  const consumedKnowledge = input.consumedKnowledge.map((item, index) => {
    if (!isRecord(item)) throw new Error(`consumedKnowledge[${index}] must be an object.`);
    return { digest: string(item.digest, `consumedKnowledge[${index}].digest`, 256) };
  });
  return {
    schema: RECURSOPUS_RESULT_SCHEMA,
    assignmentId: string(input.assignmentId, "assignmentId", 256),
    attemptId: string(input.attemptId, "attemptId", 256),
    nonce: string(input.nonce, "nonce", 256),
    agentSessionId: string(input.agentSessionId, "agentSessionId", 1_024),
    summary: string(input.summary, "summary", 64 * 1024),
    artifacts,
    consumedKnowledge,
  };
}

export function resultMarkerMatchesAttempt(
  assignment: ExecutionAssignment,
  marker: ResultMarker,
  observedAgentSessionId: string,
): boolean {
  const attempt = currentAttempt(assignment);
  return Boolean(attempt
    && marker.assignmentId === assignment.id
    && marker.attemptId === attempt.id
    && marker.nonce === attempt.nonce
    && observedAgentSessionId === attempt.agentSessionId);
}

export function submitAssignmentResult(
  control: ExecutionControlState,
  assignmentIdValue: string,
  marker: ResultMarker,
  receipt: ResultReceipt,
  observedAgentSessionId: string,
  observedAt: string,
): ExecutionAssignment {
  const assignment = control.assignments.find((candidate) => candidate.id === assignmentIdValue);
  if (!assignment) throw new Error(`Unknown result assignment: ${assignmentIdValue}.`);
  if (assignment.state !== "working") throw new Error(`Assignment ${assignment.id} is ${assignment.state}, not working.`);
  const attempt = currentAttempt(assignment);
  if (!attempt) throw new Error(`Assignment ${assignment.id} has no execution attempt.`);
  if (!resultMarkerMatchesAttempt(assignment, marker, observedAgentSessionId)) {
    throw new Error("Result marker does not match the controller-bound assignment, attempt, nonce, and agent session.");
  }
  if (
    receipt.assignmentId !== assignment.id
    || receipt.attemptId !== attempt.id
    || receipt.nonce !== attempt.nonce
    || receipt.agentSessionId !== attempt.agentSessionId
  ) {
    throw new Error("Result receipt provenance does not match the controller-bound attempt.");
  }
  attempt.submittedAt = observedAt;
  assignment.result = {
    assignmentId: assignment.id,
    attemptId: attempt.id,
    agentSessionId: attempt.agentSessionId,
    summary: receipt.summary,
    artifacts: receipt.artifacts,
    consumedKnowledgeDigests: [...new Set(receipt.consumedKnowledge.map((item) => item.digest))].sort(),
    outputDigest: createHash("sha256").update(receipt.summary).digest("hex"),
    submittedAt: observedAt,
    verifiedAt: null,
  };
  transition(control, assignment, "result_submitted", `Session-bound receipt ${basename(attempt.receiptPath)} submitted.`, observedAt);
  return assignment;
}

export function verifyAssignmentResult(
  control: ExecutionControlState,
  assignmentIdValue: string,
  actualArtifacts: readonly ExecutionArtifactDigest[],
  verifiedAt: string,
): ExecutionAssignment {
  const assignment = control.assignments.find((candidate) => candidate.id === assignmentIdValue);
  if (!assignment || assignment.state !== "result_submitted" || !assignment.result) {
    throw new Error(`Assignment ${assignmentIdValue} has no submitted result to verify.`);
  }
  const expectedPaths = [...assignment.expectedArtifacts].sort();
  const actualPaths = actualArtifacts.map((artifact) => artifact.logicalPath).sort();
  if (expectedPaths.length !== actualPaths.length || expectedPaths.some((path, index) => path !== actualPaths[index])) {
    throw new Error(`Result artifacts do not match the assignment contract for ${assignment.id}.`);
  }
  const declaredByPath = new Map(assignment.result.artifacts.map((artifact) => [artifact.logicalPath, artifact]));
  for (const artifact of actualArtifacts) {
    const declared = declaredByPath.get(artifact.logicalPath);
    if (!declared || declared.sha256 !== artifact.sha256 || declared.bytes !== artifact.bytes) {
      throw new Error(`Artifact ${artifact.logicalPath} does not match its result receipt digest.`);
    }
  }
  const requiredKnowledge = new Set([
    ...assignment.requiredKnowledgeDigests,
    ...assignment.knowledgeInputKeys.map((key) => control.knowledge.find((item) => item.key === key)?.contentDigest).filter((value): value is string => Boolean(value)),
  ]);
  const consumed = new Set(assignment.result.consumedKnowledgeDigests);
  const missing = [...requiredKnowledge].filter((digest) => !consumed.has(digest));
  if (missing.length > 0) throw new Error(`Result omitted ${missing.length} required knowledge version(s).`);
  assignment.result.artifacts = actualArtifacts.map((artifact) => ({ ...artifact }));
  assignment.result.verifiedAt = verifiedAt;
  const attempt = currentAttempt(assignment)!;
  attempt.verifiedAt = verifiedAt;
  for (const knowledge of control.knowledge) {
    if (consumed.has(knowledge.contentDigest) && !knowledge.reusedByAssignmentIds.includes(assignment.id)) {
      knowledge.reusedByAssignmentIds.push(assignment.id);
    }
  }
  transition(control, assignment, "result_verified", "Session provenance, artifact digests, and knowledge inputs verified.", verifiedAt);
  transition(control, assignment, "complete", "Verified result admitted to dependent parent work.", verifiedAt);
  return assignment;
}

export function captureKnowledgeVersion(
  control: ExecutionControlState,
  input: Omit<ExecutionKnowledgeVersion, "key" | "reusedByAssignmentIds">,
): ExecutionKnowledgeVersion {
  const key = `${input.scope}:${input.id}:${input.version}:${input.contentDigest}`;
  const existing = control.knowledge.find((knowledge) => knowledge.key === key);
  if (existing) return existing;
  const conflicting = control.knowledge.find((knowledge) => (
    knowledge.scope === input.scope && knowledge.id === input.id && knowledge.version === input.version
  ));
  if (conflicting) throw new Error(`Knowledge ${input.id}@${input.version} changed content without a version increment.`);
  const knowledge: ExecutionKnowledgeVersion = { ...input, key, reusedByAssignmentIds: [] };
  control.knowledge.push(knowledge);
  control.knowledge.sort((left, right) => left.learnedAt.localeCompare(right.learnedAt) || left.key.localeCompare(right.key));
  control.revision += 1;
  return knowledge;
}

export function assignKnowledgeInputs(control: ExecutionControlState, assignment: ExecutionAssignment): void {
  const dependencyIds = new Set(assignment.dependencyAssignmentIds);
  const ownPrior = control.knowledge.filter((knowledge) => (
    knowledge.sourceRoleId === assignment.roleId
    && knowledge.sourceAssignmentId !== assignment.id
  ));
  const childKnowledge = control.knowledge.filter((knowledge) => (
    (knowledge.sourceAssignmentId !== null && dependencyIds.has(knowledge.sourceAssignmentId))
    || knowledge.reusedByAssignmentIds.some((assignmentIdValue) => dependencyIds.has(assignmentIdValue))
  ));
  assignment.knowledgeInputKeys = [...new Set([...ownPrior, ...childKnowledge].map((knowledge) => knowledge.key))].sort();
  control.revision += 1;
}

export function resultMarkerLine(assignment: ExecutionAssignment, attempt: ExecutionAttempt): string {
  return `RECUSOPUS_RESULT ${assignment.id} ${attempt.id} ${attempt.nonce}`;
}

export function buildAssignmentPrompt(
  control: ExecutionControlState,
  assignment: ExecutionAssignment,
  attempt: ExecutionAttempt,
): string {
  const dependencies = assignment.dependencyAssignmentIds
    .map((id) => control.assignments.find((candidate) => candidate.id === id))
    .filter((candidate): candidate is ExecutionAssignment => Boolean(candidate?.result))
    .map((candidate) => ({
      roleId: candidate.roleId,
      summary: candidate.result!.summary,
      artifacts: candidate.result!.artifacts,
      outputDigest: candidate.result!.outputDigest,
    }));
  const knowledge = assignment.knowledgeInputKeys
    .map((key) => control.knowledge.find((candidate) => candidate.key === key))
    .filter((candidate): candidate is ExecutionKnowledgeVersion => Boolean(candidate))
    .map((candidate) => ({
      id: candidate.id,
      type: candidate.type,
      version: candidate.version,
      digest: candidate.contentDigest,
      sourceRoleId: candidate.sourceRoleId,
      content: candidate.content,
    }));
  return [
    "RECUSOPUS VERIFIED WORK ASSIGNMENT",
    `Logical role: ${assignment.roleId}`,
    `Assignment ID: ${assignment.id}`,
    `Execution attempt: ${attempt.id}`,
    `Bound agent session: ${attempt.agentSessionId}`,
    `Idempotency nonce: ${attempt.nonce}`,
    "If this exact attempt/nonce already produced its receipt, do not repeat the work. Re-emit the same result marker.",
    "Do not start until every dependency result below has been supplied. Do not delegate this assignment to another role.",
    "Use the supplied versioned knowledge when relevant and record every consumed digest in the receipt.",
    "Write the result receipt as JSON to the exact path below, then begin the final reply with the exact marker line.",
    `Receipt path: ${attempt.receiptPath}`,
    `Marker: ${resultMarkerLine(assignment, attempt)}`,
    "Receipt schema:",
    JSON.stringify({
      schema: RECURSOPUS_RESULT_SCHEMA,
      assignmentId: assignment.id,
      attemptId: attempt.id,
      nonce: attempt.nonce,
      agentSessionId: attempt.agentSessionId,
      summary: "concise result",
      artifacts: assignment.expectedArtifacts.map((logicalPath) => ({ logicalPath, sha256: "64 lowercase hex characters", bytes: 0 })),
      consumedKnowledge: [...new Set([
        ...assignment.requiredKnowledgeDigests,
        ...knowledge.map((item) => item.digest),
      ])].map((digest) => ({ digest })),
    }),
    "",
    "TASK",
    assignment.task,
    "",
    "VERIFIED CHILD RESULTS",
    JSON.stringify(dependencies, null, 2),
    "",
    "VERSIONED KNOWLEDGE INPUTS",
    JSON.stringify(knowledge, null, 2),
  ].join("\n");
}

function relayPrompt(path: readonly string[], payload: string): string {
  if (path.length === 0) return payload;
  const [next, ...rest] = path;
  return [
    "RECUSOPUS SCHEDULER RELAY",
    "This is control-plane routing, not your own scientific assignment.",
    `Send the payload below exactly once to direct child ${next} using agent_message.send(receiver_role='child', receiver_name='${next}').`,
    "Do not execute, summarize, modify, or broadcast the payload. Do not send a heartbeat or acknowledgement.",
    "PAYLOAD",
    relayPrompt(rest, payload),
  ].join("\n");
}

export function rolePath(roleId: string, roles: readonly ExecutionRoleDefinition[]): string[] {
  const byId = new Map(roles.map((role) => [role.id, role]));
  const path: string[] = [];
  let cursor = byId.get(roleId);
  const seen = new Set<string>();
  while (cursor?.parentRoleId) {
    if (seen.has(cursor.id)) throw new Error(`Cycle in topology path for ${roleId}.`);
    seen.add(cursor.id);
    path.unshift(cursor.id);
    cursor = byId.get(cursor.parentRoleId);
  }
  return path;
}

export function buildDispatchWavePrompt(
  control: ExecutionControlState,
  assignments: readonly ExecutionAssignment[],
  roles: readonly ExecutionRoleDefinition[],
): string {
  const root = roles.find((role) => role.parentRoleId === null);
  if (!root) throw new Error("Cannot dispatch a topology without a root role.");
  const routed = assignments.map((assignment) => {
    const attempt = currentAttempt(assignment);
    if (!attempt) throw new Error(`Assignment ${assignment.id} has no current attempt.`);
    const payload = buildAssignmentPrompt(control, assignment, attempt);
    const path = rolePath(assignment.roleId, roles);
    return {
      assignmentId: assignment.id,
      targetRoleId: assignment.roleId,
      dispatch: path.length === 0 ? payload : relayPrompt(path, payload),
    };
  });
  return [
    "RECUSOPUS BOUNDED DISPATCH WAVE",
    `Dispatch exactly ${routed.length} assignment(s). This wave is already bounded by controller capacity and queue pressure.`,
    "For routed work, execute each supplied relay instruction exactly once. Do not perform the target work in the root.",
    "Return one local DISPATCHED summary after all sends are accepted. Do not wait for results and do not send status chatter.",
    "",
    JSON.stringify(routed, null, 2),
  ].join("\n");
}

export function allPhaseAssignmentsComplete(control: ExecutionControlState, phaseId: string): boolean {
  const assignments = control.assignments.filter((assignment) => assignment.phaseId === phaseId);
  return assignments.length > 0 && assignments.every((assignment) => assignment.state === "complete");
}

export function validateExecutionControlState(input: unknown): ExecutionControlState {
  if (!isRecord(input) || input.schema !== RECURSOPUS_EXECUTION_SCHEMA) {
    throw new Error(`Execution state must use schema ${RECURSOPUS_EXECUTION_SCHEMA}.`);
  }
  validateExecutionPolicy(input.policy);
  if (!Array.isArray(input.assignments) || !Array.isArray(input.knowledge) || !Array.isArray(input.events)) {
    throw new Error("Execution state assignments, knowledge, and events must be arrays.");
  }
  if (input.assignments.length > 1_000_000 || input.knowledge.length > 1_000_000 || input.events.length > 20_000) {
    throw new Error("Execution state exceeds its bounded collection limits.");
  }
  const assignmentIds = new Set<string>();
  const attemptIds = new Set<string>();
  for (const [index, candidate] of input.assignments.entries()) {
    if (!isRecord(candidate)) throw new Error(`assignments[${index}] must be an object.`);
    const id = string(candidate.id, `assignments[${index}].id`, 256);
    if (assignmentIds.has(id)) throw new Error(`Duplicate execution assignment ${id}.`);
    assignmentIds.add(id);
    if (!["created", "assigned", "working", "result_submitted", "result_verified", "complete"].includes(String(candidate.state))) {
      throw new Error(`Unsupported verified-work state: ${String(candidate.state)}.`);
    }
    stringList(candidate.dependencyAssignmentIds, `assignments[${index}].dependencyAssignmentIds`);
    stringList(candidate.expectedArtifacts, `assignments[${index}].expectedArtifacts`);
    stringList(candidate.requiredKnowledgeDigests, `assignments[${index}].requiredKnowledgeDigests`);
    stringList(candidate.knowledgeInputKeys, `assignments[${index}].knowledgeInputKeys`);
    if (!Array.isArray(candidate.attempts)) throw new Error(`assignments[${index}].attempts must be an array.`);
    string(candidate.phaseId, `assignments[${index}].phaseId`, 512);
    string(candidate.roleId, `assignments[${index}].roleId`, 512);
    string(candidate.runtimeName, `assignments[${index}].runtimeName`, 512);
    string(candidate.task, `assignments[${index}].task`);
    integer(candidate.depth, `assignments[${index}].depth`, 0, 100_000);
    if (candidate.parentRoleId !== null) string(candidate.parentRoleId, `assignments[${index}].parentRoleId`, 512);
    if (candidate.agentSessionId !== null) string(candidate.agentSessionId, `assignments[${index}].agentSessionId`, 1_024);
    if (candidate.activeSessionId !== null) string(candidate.activeSessionId, `assignments[${index}].activeSessionId`, 1_024);
    for (const [attemptIndex, attempt] of candidate.attempts.entries()) {
      if (!isRecord(attempt)) throw new Error(`assignments[${index}].attempts[${attemptIndex}] must be an object.`);
      const attemptId = string(attempt.id, `assignments[${index}].attempts[${attemptIndex}].id`, 256);
      if (attemptIds.has(attemptId)) throw new Error(`Duplicate execution attempt ${attemptId}.`);
      attemptIds.add(attemptId);
      integer(attempt.ordinal, `assignments[${index}].attempts[${attemptIndex}].ordinal`, 1, 10_000);
      string(attempt.nonce, `assignments[${index}].attempts[${attemptIndex}].nonce`, 256);
      string(attempt.agentSessionId, `assignments[${index}].attempts[${attemptIndex}].agentSessionId`, 1_024);
      if (attempt.activeSessionId !== null) string(attempt.activeSessionId, `assignments[${index}].attempts[${attemptIndex}].activeSessionId`, 1_024);
      string(attempt.receiptPath, `assignments[${index}].attempts[${attemptIndex}].receiptPath`, 8_192);
      integer(attempt.dispatchCount, `assignments[${index}].attempts[${attemptIndex}].dispatchCount`, 1, 20);
      string(attempt.dispatchedAt, `assignments[${index}].attempts[${attemptIndex}].dispatchedAt`, 128);
      string(attempt.lastDispatchedAt, `assignments[${index}].attempts[${attemptIndex}].lastDispatchedAt`, 128);
      if (attempt.submittedAt !== null) string(attempt.submittedAt, `assignments[${index}].attempts[${attemptIndex}].submittedAt`, 128);
      if (attempt.verifiedAt !== null) string(attempt.verifiedAt, `assignments[${index}].attempts[${attemptIndex}].verifiedAt`, 128);
    }
    if (candidate.state === "created" && (candidate.agentSessionId !== null || candidate.attempts.length > 0)) {
      throw new Error(`Created assignment ${id} cannot have a bound session or attempt.`);
    }
    if (candidate.state !== "created" && candidate.agentSessionId === null) {
      throw new Error(`Assignment ${id} is ${String(candidate.state)} without a bound agent session.`);
    }
    if (["working", "result_submitted", "result_verified", "complete"].includes(String(candidate.state)) && candidate.attempts.length === 0) {
      throw new Error(`Assignment ${id} is ${String(candidate.state)} without an execution attempt.`);
    }
    if (candidate.result !== null) {
      if (!isRecord(candidate.result)) throw new Error(`assignments[${index}].result must be an object or null.`);
      string(candidate.result.assignmentId, `assignments[${index}].result.assignmentId`, 256);
      string(candidate.result.attemptId, `assignments[${index}].result.attemptId`, 256);
      string(candidate.result.agentSessionId, `assignments[${index}].result.agentSessionId`, 1_024);
      string(candidate.result.summary, `assignments[${index}].result.summary`);
      stringList(candidate.result.consumedKnowledgeDigests, `assignments[${index}].result.consumedKnowledgeDigests`);
      if (!Array.isArray(candidate.result.artifacts)) throw new Error(`assignments[${index}].result.artifacts must be an array.`);
      const outputDigest = string(candidate.result.outputDigest, `assignments[${index}].result.outputDigest`, 64);
      if (!/^[a-f0-9]{64}$/i.test(outputDigest)) throw new Error(`assignments[${index}].result.outputDigest is not SHA-256.`);
      if (candidate.result.assignmentId !== id) throw new Error(`Assignment ${id} contains a foreign result receipt.`);
    } else if (["result_submitted", "result_verified", "complete"].includes(String(candidate.state))) {
      throw new Error(`Assignment ${id} is ${String(candidate.state)} without a result.`);
    }
  }
  for (const candidate of input.assignments as unknown as ExecutionAssignment[]) {
    for (const dependency of candidate.dependencyAssignmentIds) {
      if (!assignmentIds.has(dependency)) throw new Error(`Assignment ${candidate.id} has missing dependency ${dependency}.`);
    }
  }
  const knowledgeKeys = new Set<string>();
  for (const [index, candidate] of input.knowledge.entries()) {
    if (!isRecord(candidate)) throw new Error(`knowledge[${index}] must be an object.`);
    const key = string(candidate.key, `knowledge[${index}].key`, 1_024);
    if (knowledgeKeys.has(key)) throw new Error(`Duplicate knowledge version ${key}.`);
    knowledgeKeys.add(key);
    string(candidate.id, `knowledge[${index}].id`, 1_024);
    if (!["Memory", "Skill", "Prompt Note", "Refinement"].includes(String(candidate.type))) {
      throw new Error(`knowledge[${index}].type is unsupported.`);
    }
    string(candidate.title, `knowledge[${index}].title`, 4_096);
    string(candidate.content, `knowledge[${index}].content`);
    const contentDigest = string(candidate.contentDigest, `knowledge[${index}].contentDigest`, 64);
    if (!/^[a-f0-9]{64}$/i.test(contentDigest)) throw new Error(`knowledge[${index}].contentDigest is not SHA-256.`);
    string(candidate.version, `knowledge[${index}].version`, 512);
    if (candidate.scope !== "local" && candidate.scope !== "global") throw new Error(`knowledge[${index}].scope is unsupported.`);
    string(candidate.nativePath, `knowledge[${index}].nativePath`, 8_192);
    string(candidate.sourceRoleId, `knowledge[${index}].sourceRoleId`, 512);
    string(candidate.sourceSessionId, `knowledge[${index}].sourceSessionId`, 1_024);
    if (candidate.sourceAssignmentId !== null && !assignmentIds.has(String(candidate.sourceAssignmentId))) {
      throw new Error(`Knowledge ${key} references a missing source assignment.`);
    }
    if (candidate.sourceAttemptId !== null && !attemptIds.has(String(candidate.sourceAttemptId))) {
      throw new Error(`Knowledge ${key} references a missing source attempt.`);
    }
    for (const assignmentIdValue of stringList(candidate.reusedByAssignmentIds, `knowledge[${index}].reusedByAssignmentIds`)) {
      if (!assignmentIds.has(assignmentIdValue)) throw new Error(`Knowledge ${key} references a missing reuse assignment.`);
    }
  }
  for (const [index, candidate] of input.events.entries()) {
    if (!isRecord(candidate)) throw new Error(`events[${index}] must be an object.`);
    string(candidate.id, `events[${index}].id`, 256);
    string(candidate.at, `events[${index}].at`, 128);
    const assignmentIdValue = string(candidate.assignmentId, `events[${index}].assignmentId`, 256);
    if (!assignmentIds.has(assignmentIdValue)) throw new Error(`Execution event references missing assignment ${assignmentIdValue}.`);
    if (candidate.from !== null && !["created", "assigned", "working", "result_submitted", "result_verified", "complete"].includes(String(candidate.from))) {
      throw new Error(`events[${index}].from is unsupported.`);
    }
    if (!["created", "assigned", "working", "result_submitted", "result_verified", "complete"].includes(String(candidate.to))) {
      throw new Error(`events[${index}].to is unsupported.`);
    }
    string(candidate.detail, `events[${index}].detail`, 8_192);
  }
  integer(input.revision, "execution.revision", 0, Number.MAX_SAFE_INTEGER);
  return input as unknown as ExecutionControlState & { policy: ExecutionPolicy };
}
