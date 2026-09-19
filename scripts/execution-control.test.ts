import assert from "node:assert/strict";
import test from "node:test";

import {
  RECURSOPUS_RESULT_SCHEMA,
  assignKnowledgeInputs,
  beginAssignmentAttempt,
  bindAssignmentSession,
  buildAssignmentPrompt,
  captureKnowledgeVersion,
  createExecutionControlState,
  ensurePhaseAssignments,
  parseResultMarker,
  planDispatchWave,
  planTimedOutRedispatches,
  recordRedispatch,
  resultMarkerLine,
  resultMarkerMatchesAttempt,
  submitAssignmentResult,
  verifyAssignmentResult,
  type ExecutionAssignment,
  type ResultReceipt,
} from "./execution-control.js";

const at = "2026-08-14T08:00:00.000Z";
const policy = {
  maxConcurrent: 2,
  maxDispatchPerParent: 2,
  queueHighWatermark: 4,
  attemptTimeoutMs: 10_000,
  maxDispatchAttempts: 3,
};
const roles = [
  { id: "root", runtimeName: "Root", parentRoleId: null, depth: 0, assignmentTemplate: "Integrate", requiredHarnessDigests: [] },
  { id: "branch-a", runtimeName: "Branch A", parentRoleId: "root", depth: 1, assignmentTemplate: "Integrate A", requiredHarnessDigests: [] },
  { id: "branch-b", runtimeName: "Branch B", parentRoleId: "root", depth: 1, assignmentTemplate: "Analyze B", requiredHarnessDigests: [] },
  { id: "leaf-a", runtimeName: "Leaf A", parentRoleId: "branch-a", depth: 2, assignmentTemplate: "Analyze A", requiredHarnessDigests: [] },
];

function setup() {
  const control = createExecutionControlState(policy);
  const assignments = ensurePhaseAssignments(control, "run", "iteration-1", roles, "C:/runtime/results", at);
  for (const assignment of assignments) {
    bindAssignmentSession(control, assignment.roleId, { sessionId: `session:${assignment.roleId}` }, at, "iteration-1");
  }
  return { control, assignments };
}

function receipt(assignment: ExecutionAssignment, summary = "verified output"): ResultReceipt {
  const attempt = assignment.attempts.at(-1)!;
  return {
    schema: RECURSOPUS_RESULT_SCHEMA,
    assignmentId: assignment.id,
    attemptId: attempt.id,
    nonce: attempt.nonce,
    agentSessionId: attempt.agentSessionId,
    summary,
    artifacts: [],
    consumedKnowledge: assignment.knowledgeInputKeys.map(() => ({ digest: "unused" })),
  };
}

function finish(control: ReturnType<typeof createExecutionControlState>, assignment: ExecutionAssignment, observedAt = at): void {
  const attempt = assignment.attempts.at(-1)!;
  const marker = parseResultMarker(resultMarkerLine(assignment, attempt));
  assert.ok(marker);
  submitAssignmentResult(control, assignment.id, marker, receipt(assignment), attempt.agentSessionId, observedAt);
  verifyAssignmentResult(control, assignment.id, [], observedAt);
}

test("verified lifecycle is distinct and children gate dependent parents", () => {
  const { control } = setup();
  assert.deepEqual(planDispatchWave(control, 0).assignments.map((item) => item.roleId), ["leaf-a", "branch-b"]);
  assert.equal(planDispatchWave(control, 4).assignments.length, 0);

  const leaf = control.assignments.find((item) => item.roleId === "leaf-a")!;
  const branchB = control.assignments.find((item) => item.roleId === "branch-b")!;
  beginAssignmentAttempt(control, leaf.id, "C:/runtime/results", at);
  beginAssignmentAttempt(control, branchB.id, "C:/runtime/results", at);
  assert.equal(leaf.state, "working");
  assert.equal(planDispatchWave(control, 0).assignments.length, 0);

  finish(control, leaf);
  finish(control, branchB);
  assert.equal(leaf.state, "complete");
  assert.deepEqual(planDispatchWave(control, 0).assignments.map((item) => item.roleId), ["branch-a"]);
  assert.deepEqual(
    control.events.filter((entry) => entry.assignmentId === leaf.id).map((entry) => entry.to),
    ["created", "assigned", "working", "result_submitted", "result_verified", "complete"],
  );
});

test("stale child previews do not consume a parent's newly written receipt", () => {
  const { control } = setup();
  const leaf = control.assignments.find((item) => item.roleId === "leaf-a")!;
  const leafAttempt = beginAssignmentAttempt(control, leaf.id, "C:/runtime/results", at);
  const childMarker = parseResultMarker(resultMarkerLine(leaf, leafAttempt))!;
  finish(control, leaf);
  const parent = control.assignments.find((item) => item.roleId === "branch-a")!;
  const attempt = beginAssignmentAttempt(control, parent.id, "C:/runtime/results", at);
  const parentReceipt = receipt(parent);
  const validMarker = parseResultMarker(resultMarkerLine(parent, attempt))!;
  const observations = [
    childMarker,
    { ...validMarker, attemptId: "attempt:older" },
    { ...validMarker, nonce: `${attempt.nonce}\\nArtifact` },
    validMarker,
  ];
  for (const marker of observations.slice(0, -1)) {
    assert.equal(resultMarkerMatchesAttempt(parent, marker, attempt.agentSessionId), false);
    assert.equal(parent.state, "working");
  }
  assert.equal(resultMarkerMatchesAttempt(parent, validMarker, "session:other-agent"), false);
  assert.equal(resultMarkerMatchesAttempt(parent, validMarker, attempt.agentSessionId), true);
  submitAssignmentResult(control, parent.id, validMarker, parentReceipt, attempt.agentSessionId, at);
  verifyAssignmentResult(control, parent.id, [], at);
  assert.equal(parent.state, "complete");
});

test("result provenance cannot be impersonated by another session", () => {
  const { control } = setup();
  const leaf = control.assignments.find((item) => item.roleId === "leaf-a")!;
  const attempt = beginAssignmentAttempt(control, leaf.id, "C:/runtime/results", at);
  const marker = parseResultMarker(resultMarkerLine(leaf, attempt));
  assert.ok(marker);
  assert.throws(
    () => submitAssignmentResult(control, leaf.id, marker, receipt(leaf), "session:other-agent", at),
    /does not match the controller-bound/,
  );
  assert.equal(leaf.state, "working");
});

test("crash recovery redispatches the same nonce instead of duplicating work", () => {
  const { control } = setup();
  const leaf = control.assignments.find((item) => item.roleId === "leaf-a")!;
  const attempt = beginAssignmentAttempt(control, leaf.id, "C:/runtime/results", at);
  const timedOut = planTimedOutRedispatches(control, new Set(), Date.parse(at) + policy.attemptTimeoutMs + 1);
  assert.deepEqual(timedOut.map((item) => item.id), [leaf.id]);
  const recovered = recordRedispatch(control, leaf.id, "2026-08-14T08:00:11.000Z");
  assert.equal(recovered.id, attempt.id);
  assert.equal(recovered.nonce, attempt.nonce);
  assert.equal(recovered.dispatchCount, 2);
  assert.equal(leaf.attempts.length, 1);
});

test("versioned native knowledge propagates upward and reuse is verified", () => {
  const { control } = setup();
  const leaf = control.assignments.find((item) => item.roleId === "leaf-a")!;
  const parent = control.assignments.find((item) => item.roleId === "branch-a")!;
  const knowledge = captureKnowledgeVersion(control, {
    id: "stable-rule",
    type: "Skill",
    title: "Stable rule",
    content: "Apply the validated rule before aggregation.",
    contentDigest: "a".repeat(64),
    version: "v1",
    scope: "local",
    nativePath: "C:/prime/session/harness/harness_state.json",
    sourceRoleId: leaf.roleId,
    sourceSessionId: leaf.agentSessionId!,
    sourceAssignmentId: leaf.id,
    sourceAttemptId: null,
    learnedAt: at,
  });
  assert.throws(() => captureKnowledgeVersion(control, {
    id: knowledge.id,
    type: knowledge.type,
    title: knowledge.title,
    content: "silently changed",
    contentDigest: "b".repeat(64),
    version: knowledge.version,
    scope: knowledge.scope,
    nativePath: knowledge.nativePath,
    sourceRoleId: knowledge.sourceRoleId,
    sourceSessionId: knowledge.sourceSessionId,
    sourceAssignmentId: knowledge.sourceAssignmentId,
    sourceAttemptId: knowledge.sourceAttemptId,
    learnedAt: knowledge.learnedAt,
  }), /without a version increment/);

  leaf.state = "complete";
  assignKnowledgeInputs(control, parent);
  assert.deepEqual(parent.knowledgeInputKeys, [knowledge.key]);
  const attempt = beginAssignmentAttempt(control, parent.id, "C:/runtime/results", at);
  assert.match(buildAssignmentPrompt(control, parent, attempt), /Apply the validated rule before aggregation/);
  const marker = parseResultMarker(resultMarkerLine(parent, attempt));
  assert.ok(marker);
  const parentReceipt = receipt(parent);
  parentReceipt.consumedKnowledge = [{ digest: knowledge.contentDigest }];
  submitAssignmentResult(control, parent.id, marker, parentReceipt, attempt.agentSessionId, at);
  verifyAssignmentResult(control, parent.id, [], at);
  assert.deepEqual(knowledge.reusedByAssignmentIds, [parent.id]);
  const root = control.assignments.find((item) => item.roleId === "root")!;
  assignKnowledgeInputs(control, root);
  assert.deepEqual(root.knowledgeInputKeys, [knowledge.key]);
});
