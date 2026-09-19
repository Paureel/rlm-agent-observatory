import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import lockfile from "proper-lockfile";
import type { HostRequestHandlers } from "./kernel/index.js";
import { type FieldEvidence, resolveFieldEvidence, validateFieldEvidence } from "./workflow-evidence.js";
import { type RuntimePolicy, runtimeName, scopedRuntimeName, runtimePhase, validateRuntimePolicy } from "./workflow-runtime.js";
import { checkResults, type ResultContract, validateResultContract } from "./workflow-validation.js";

export interface WorkflowRole {
	id: string;
	name: string;
	parent: string | null;
	depth: number;
}
export interface WorkflowCondition {
	taskId: string;
	logicalPath: string;
	pointer: string;
	equals: string | number | boolean | null;
}
export interface WorkflowTaskSpec {
	id: string;
	role: string;
	dependsOn: string[];
	inputs: string[];
	outputs: string[];
	prompt: string;
	kind?: "work" | "discovery" | "review" | "final";
	when?: WorkflowCondition;
	joinDescendants?: boolean;
	allowSkippedDependencies?: boolean;
	requiresCapabilities?: string[];
	onCapabilityUnavailable?: "block" | "skip";
	capability?: { key: string; maxAttempts: number; retryDelayMs: number };
	replaySafe?: boolean;
	resultContract?: ResultContract;
	/** Controller-only receipt; never dispatches inference or computes scientific answers. */
	delivery?: { summary: string };
}
export interface WorkflowSpec {
	schema: "prime-workflow@1";
	id: string;
	cwd: string;
	roles: WorkflowRole[];
	tasks: WorkflowTaskSpec[];
	maxConcurrent: number;
	taskTimeoutMs: number;
	maxDispatches: number;
	bootstrapPrompt: string;
	taskTransport?: { kind: "adapter"; instructions: string };
	model: { provider: string; id: string; thinking: string };
	admissionPolicy?: { maxRoles: number; maxDepth: number };
	evidencePolicy?: Record<string, string[]>;
	runtimePolicy?: RuntimePolicy;
}
export function formatWorkflowTaskPrompt(spec: WorkflowSpec, task: WorkflowTaskSpec): string {
	const receiptRules = "Correct only diagnosed inconsistencies using the original inputs. A saved false/unknown result may be correct; never change evidence just to pass. End the turn after submission, including a retrying or failed receipt; quote the receipt accurately. The runner schedules retries. Do not wait in a loop.";
	if (spec.taskTransport?.kind === "adapter") {
		return [
			`[Native workflow task: ${task.id}]`,
			spec.taskTransport.instructions,
			task.prompt,
			receiptRules,
			"The configured adapter owns native claiming, evidence access, conditional admission and completion. Do only this assignment through that adapter. Do not execute separate native API calls or materialize children during task work.",
		].join("\n\n");
	}
	return [
		`[Native workflow task: ${task.id}]`,
		`In IPython, begin packet = await workflow.claim(${JSON.stringify(task.id)}). workflow is preloaded. Read packet["inputs"] immutable paths. Save to packet["outputPaths"] absolute paths; legacy outputs are relative to packet["cwd"], never your controller's directory. If state is complete, stop. Do only this assignment.`,
		task.prompt,
		"If packet has validationFailures, correct only the diagnosed inconsistency using the original inputs. Inspect packet.resultContract.",
		`Submit await workflow.complete(${JSON.stringify(task.id)}, 'the exact saved summary when a result contract declares one', packet["attemptId"]).`,
		receiptRules,
		"If your assignment requires specialization, use workflow.admit(role, tasks, trigger) with a completed input as trigger. Do not call rlm.run during scientific tasks: the runner will ask the correct parent to materialize approved children.",
	].join("\n\n");
}
export interface WorkflowArtifact {
	logicalPath: string;
	path: string;
	sha256: string;
	bytes: number;
	producerTaskId: string | null;
	version: string;
}
export interface WorkflowBinding {
	sessionId: string;
	activeSessionId: string;
	sessionFile?: string;
}
export interface WorkflowTask extends WorkflowTaskSpec {
	state: "pending" | "dispatched" | "running" | "complete" | "failed" | "invalidated" | "skipped";
	sessionId?: string;
	dispatchedAt?: string;
	lastDispatchAt?: string;
	claimedAt?: string;
	completedAt?: string;
	dispatches: number;
	attemptId?: string;
	boundInputs: WorkflowArtifact[];
	artifacts: WorkflowArtifact[];
	error?: string;
	skipReason?: string;
	retryAfter?: string;
	capabilityAttempts?: number;
	validationAttempts?: number;
	validationFailures?: string[];
	history?: Array<{
		attemptId?: string;
		artifacts: WorkflowArtifact[];
		state: string;
		at: string;
		reason: string;
	}>;
}
export interface WorkflowEvent {
	at: string;
	taskId: string;
	type: string;
	detail: string;
}
export interface WorkflowState {
	schema: "prime-workflow-state@1";
	spec: WorkflowSpec;
	bindings: Record<string, WorkflowBinding>;
	tasks: WorkflowTask[];
	baseline: WorkflowArtifact[];
	events: WorkflowEvent[];
	createdAt: string;
	updatedAt: string;
	revision: number;
	bootstrapSubmitted: boolean;
	initialSpecDigest?: string;
	runtimeNamespace?: string;
	admissions?: Record<
		string,
		{
			requestedBy: string;
			trigger: WorkflowArtifact;
			condition: WorkflowCondition;
			at: string;
			active?: boolean;
			history?: WorkflowArtifact[];
		}
	>;
	admissionDispatches?: Record<string, { attempts: number; at: string }>;
	capabilities?: Record<
		string,
		{
			available: boolean;
			retryable: boolean;
			taskId: string;
			version: string;
			reason: string;
		}
	>;
	stoppedScopes?: Record<string, string>;
	evidence?: FieldEvidence[];
}
function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}
function identifier(value: unknown): value is string {
	return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$/.test(value);
}
function stringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((x) => typeof x === "string" && x.length > 0);
}
function safePath(path: string): boolean {
	return !isAbsolute(path) && !path.split(/[\\/]/).includes("..") && path.length > 0;
}
export function validateWorkflowSpec(value: unknown): WorkflowSpec {
	value = structuredClone(value);
	if (
		!record(value) ||
		value.schema !== "prime-workflow@1" ||
		!identifier(value.id) ||
		typeof value.cwd !== "string" ||
		!isAbsolute(value.cwd)
	)
		throw new Error("Invalid workflow identity/cwd");
	if (!Array.isArray(value.roles) || !value.roles.length || !Array.isArray(value.tasks) || !value.tasks.length)
		throw new Error("Workflow requires roles and tasks");
	if (!Number.isInteger(value.maxConcurrent) || Number(value.maxConcurrent) < 1 || Number(value.maxConcurrent) > 100)
		throw new Error("Invalid workflow concurrency");
	if (
		!Number.isInteger(value.taskTimeoutMs) ||
		Number(value.taskTimeoutMs) < 1000 ||
		!Number.isInteger(value.maxDispatches) ||
		Number(value.maxDispatches) < 1
	)
		throw new Error("Invalid retry policy");
	if (
		typeof value.bootstrapPrompt !== "string" ||
		!record(value.model) ||
		![value.model.provider, value.model.id, value.model.thinking].every((x) => typeof x === "string" && x.length > 0)
	)
		throw new Error("Invalid model/bootstrap");
	if (value.taskTransport !== undefined &&
		(!record(value.taskTransport) || value.taskTransport.kind !== "adapter" ||
			typeof value.taskTransport.instructions !== "string" ||
			!value.taskTransport.instructions.trim() || value.taskTransport.instructions.length > 16000))
		throw new Error("Invalid task transport: adapter instructions are required");
	validateRuntimePolicy(value.runtimePolicy as RuntimePolicy | undefined);
	const normalizedRoles = value.roles.map((r) =>
		record(r) && typeof r.name === "string" ? { ...r, name: runtimeName(r.name) } : r,
	);
	value.roles = normalizedRoles;
	const roles = new Map<string, Record<string, unknown>>();
	for (const r of normalizedRoles) {
		if (
			!record(r) ||
			!identifier(r.id) ||
			typeof r.name !== "string" ||
			!r.name ||
			!(r.parent === null || identifier(r.parent)) ||
			!Number.isInteger(r.depth) ||
			Number(r.depth) < 0 ||
			roles.has(r.id)
		)
			throw new Error("Invalid or duplicate role");
		roles.set(r.id, r);
	}
	if (
		[...roles.values()].filter((r) => r.parent === null).length !== 1 ||
		new Set([...roles.values()].map((r) => r.name)).size !== roles.size
	)
		throw new Error("Require one root and unique runtime names");
	for (const r of roles.values())
		if (
			r.parent === null
				? r.depth !== 0
				: !roles.has(String(r.parent)) || Number(roles.get(String(r.parent))?.depth) + 1 !== r.depth
		)
			throw new Error("Invalid parent/depth");
	const tasks = new Map<string, Record<string, unknown>>();
	const outputOwners = new Set<string>();
	for (const t of value.tasks) {
		if (
			!record(t) ||
			!identifier(t.id) ||
			tasks.has(t.id) ||
			!roles.has(String(t.role)) ||
			!stringArray(t.dependsOn) ||
			new Set(t.dependsOn).size !== t.dependsOn.length ||
			!stringArray(t.inputs) ||
			!stringArray(t.outputs) ||
			!t.outputs.length ||
			typeof t.prompt !== "string"
		)
			throw new Error("Invalid task");
		if (t.delivery !== undefined && (!record(t.delivery) ||
			Object.keys(t.delivery).some((key) => key !== "summary") ||
			typeof t.delivery.summary !== "string" || t.delivery.summary.length < 12 || t.delivery.summary.length > 4000 ||
			t.kind !== "final" || t.outputs.length !== 1 || !t.outputs[0].endsWith(".json") ||
			t.capability !== undefined || t.resultContract !== undefined ||
			(t.dependsOn.length === 0 && !t.joinDescendants)))
			throw new Error("Delivery requires a final receipt task, dependencies and one JSON output");
		for (const path of [...t.inputs, ...t.outputs])
			if (!safePath(path)) throw new Error("Artifact path must be workspace-relative");
		for (const path of t.outputs) {
			if (outputOwners.has(path)) throw new Error("Output paths must have one immutable producer");
			outputOwners.add(path);
		}
		tasks.set(t.id, t);
	}
	const visited = new Set<string>(),
		visiting = new Set<string>();
	function visit(id: string): void {
		if (visiting.has(id)) throw new Error("Task dependency cycle");
		if (visited.has(id)) return;
		const t = tasks.get(id);
		if (!t) throw new Error(`Missing dependency ${id}`);
		visiting.add(id);
		for (const dep of t.dependsOn as string[]) visit(dep);
		visiting.delete(id);
		visited.add(id);
	}
	for (const id of tasks.keys()) visit(id);
	const typed = value as unknown as WorkflowSpec;
	const policy = typed.admissionPolicy;
	if (
		policy &&
		(!Number.isInteger(policy.maxRoles) ||
			policy.maxRoles < roles.size ||
			policy.maxRoles > 1000 ||
			!Number.isInteger(policy.maxDepth) ||
			policy.maxDepth < Math.max(...typed.roles.map((r) => r.depth)) ||
			policy.maxDepth > 20)
	)
		throw new Error("Invalid dynamic admission policy");
	const capabilityKeys = new Set<string>();
	for (const t of typed.tasks) {
		validateResultContract(
			t.resultContract,
			[...t.inputs, ...t.dependsOn.flatMap((id) => typed.tasks.find((d) => d.id === id)!.outputs)],
			t.outputs,
		);
		if ((t.resultContract?.maxAttempts ?? 1) > 1 && !t.replaySafe)
			throw new Error("Result correction requires replay-safe work");
		if (t.inputs.some((path) => outputOwners.has(path)))
			throw new Error("Future outputs must be dependencies, not baseline inputs");
		if (t.kind && !["work", "discovery", "review", "final"].includes(t.kind)) throw new Error("Invalid task kind");
		if (t.when) {
			if (
				!t.dependsOn.includes(t.when.taskId) ||
				!typed.tasks.find((p) => p.id === t.when!.taskId)?.outputs.includes(t.when.logicalPath) ||
				typeof t.when.pointer !== "string" ||
				!t.when.pointer.startsWith("/") ||
				!(t.when.equals === null || ["string", "number", "boolean"].includes(typeof t.when.equals))
			)
				throw new Error("Condition must reference a declared dependency output");
		}
		if (t.capability) {
			if (
				!identifier(t.capability.key) ||
				capabilityKeys.has(t.capability.key) ||
				t.outputs.length !== 1 ||
				!t.replaySafe ||
				!Number.isInteger(t.capability.maxAttempts) ||
				t.capability.maxAttempts < 1 ||
				t.capability.maxAttempts > 10 ||
				!Number.isInteger(t.capability.retryDelayMs) ||
				t.capability.retryDelayMs < 0
			)
				throw new Error("Invalid capability probe policy");
			capabilityKeys.add(t.capability.key);
		}
	}
	for (const t of typed.tasks)
		for (const key of t.requiresCapabilities ?? []) {
			const producer = typed.tasks.find((p) => p.capability?.key === key);
			if (!producer || !t.dependsOn.includes(producer.id))
				throw new Error("Capability gate requires its probe as an explicit dependency");
		}
	for (const t of typed.tasks)
		if (t.joinDescendants) {
			const descendants = new Set(
				typed.roles.filter((r) => roleIsWithin(typed, r.id, t.role) && r.id !== t.role).map((r) => r.id),
			);
			function reaches(id: string, target: string): boolean {
				return (
					id === target ||
					(typed.tasks.find((x) => x.id === id)?.dependsOn ?? []).some((dep) => reaches(dep, target))
				);
			}
			if (typed.tasks.some((other) => descendants.has(other.role) && reaches(other.id, t.id)))
				throw new Error("Descendant join creates a dependency cycle");
		}
	return typed;
}
export function workflowStatePath(cwd: string): string {
	return process.env.PRIME_AGENT_WORKFLOW_STATE ?? join(cwd, ".prime-workflow", "state.json");
}
function hash(data: Uint8Array | string): string {
	return createHash("sha256").update(data).digest("hex");
}
async function inside(root: string, path: string): Promise<string> {
	const base = await realpath(root),
		full = await realpath(resolve(root, path)),
		rel = relative(base, full);
	if (rel === ".." || rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(rel))
		throw new Error("Artifact escapes workspace");
	return full;
}
async function snapshotArtifact(
	statePath: string,
	spec: WorkflowSpec,
	path: string,
	producer: string | null,
): Promise<WorkflowArtifact> {
	const source = await inside(spec.cwd, path),
		data = await readFile(source),
		sha256 = hash(data);
	const target = join(dirname(statePath), "artifacts", producer ?? "baseline", sha256);
	await mkdir(dirname(target), { recursive: true });
	if (!existsSync(target)) {
		await writeFile(target, data, { flag: "wx", mode: 0o444 });
		await chmod(target, 0o444);
	} else if (hash(await readFile(target)) !== sha256) throw new Error("Immutable artifact corrupted");
	return {
		logicalPath: path,
		path: target,
		sha256,
		bytes: data.byteLength,
		producerTaskId: producer,
		version: sha256,
	};
}
export async function verifyWorkflowArtifacts(artifacts: WorkflowArtifact[]): Promise<void> {
	for (const a of artifacts) {
		const data = await readFile(a.path);
		if (data.byteLength !== a.bytes || hash(data) !== a.sha256)
			throw new Error(`Input version changed: ${a.logicalPath}`);
	}
}
export async function readWorkflow(path: string): Promise<WorkflowState> {
	return JSON.parse(await readFile(path, "utf8")) as WorkflowState;
}
async function persist(path: string, state: WorkflowState): Promise<void> {
	state.updatedAt = new Date().toISOString();
	state.revision += 1;
	const tmp = `${path}.${randomUUID()}.tmp`;
	await writeFile(tmp, JSON.stringify(state, null, 2));
	await rename(tmp, path);
}
export async function mutateWorkflow<T>(path: string, fn: (state: WorkflowState) => Promise<T> | T): Promise<T> {
	const release = await lockfile.lock(path, {
		realpath: false,
		stale: 30000,
		retries: { retries: 100, minTimeout: 10, maxTimeout: 100 },
	});
	try {
		const state = await readWorkflow(path),
			before = JSON.stringify(state),
			result = await fn(state);
		if (JSON.stringify(state) !== before) await persist(path, state);
		return result;
	} finally {
		await release();
	}
}
export async function createWorkflow(path: string, spec: WorkflowSpec): Promise<WorkflowState> {
	spec = validateWorkflowSpec(spec);
	await mkdir(dirname(path), { recursive: true });
	if (existsSync(path)) {
		const current = await readWorkflow(path);
		if ((current.initialSpecDigest ?? hash(JSON.stringify(current.spec))) !== hash(JSON.stringify(spec)))
			throw new Error("Resume manifest differs from persisted workflow");
		return current;
	}
	const now = new Date().toISOString();
	const initialSpecDigest = hash(JSON.stringify(spec));
	const runtimeNamespace = `wf-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
	spec = { ...spec, roles: spec.roles.map((role) => ({ ...role, name: scopedRuntimeName(role.name, runtimeNamespace) })) };
	const baseline = [];
	for (const input of new Set(spec.tasks.flatMap((t) => t.inputs)))
		baseline.push(await snapshotArtifact(path, spec, input, null));
	const state: WorkflowState = {
		schema: "prime-workflow-state@1",
		spec,
		bindings: {},
		tasks: spec.tasks.map((t) => ({
			...t,
			state: "pending",
			dispatches: 0,
			boundInputs: [],
			artifacts: [],
		})),
		baseline,
		events: [],
		createdAt: now,
		updatedAt: now,
		revision: 0,
		bootstrapSubmitted: false,
		initialSpecDigest,
		runtimeNamespace,
		admissions: {},
		capabilities: {},
		stoppedScopes: {},
		evidence: [],
		admissionDispatches: {},
	};
	await writeFile(path, JSON.stringify(state, null, 2), { flag: "wx" });
	return state;
}
function event(s: WorkflowState, t: WorkflowTask, type: string, detail: string): void {
	s.events.push({ at: new Date().toISOString(), taskId: t.id, type, detail });
}
export function roleIsWithin(spec: WorkflowSpec, roleId: string, ancestor: string): boolean {
	let current = spec.roles.find((r) => r.id === roleId);
	while (current) {
		if (current.id === ancestor) return true;
		current = spec.roles.find((r) => r.id === current?.parent);
	}
	return false;
}
export function workflowDependencies(s: WorkflowState, t: WorkflowTask): WorkflowTask[] {
	return s.tasks.filter(
		(other) =>
			t.dependsOn.includes(other.id) ||
			(t.joinDescendants && other.role !== t.role && roleIsWithin(s.spec, other.role, t.role)),
	);
}
export function workflowBlockReason(s: WorkflowState, t: WorkflowTask): string | null {
	if (t.state !== "pending") return null;
	const phase = runtimePhase(s.createdAt, s.spec.runtimePolicy);
	if (phase === "stop" || (phase === "drain" && !t.delivery))
		return "Workflow deadline reached; pending work preserved";
	if (t.retryAfter && Date.parse(t.retryAfter) > Date.now()) return `Capability retry scheduled for ${t.retryAfter}`;
	const deps = workflowDependencies(s, t);
	const waiting = deps.filter((d) => d.state !== "complete" && !(t.allowSkippedDependencies && d.state === "skipped"));
	if (waiting.length) return `Waiting for ${waiting.map((d) => d.id).join(", ")}`;
	const missing = (t.requiresCapabilities ?? []).filter((key) => !s.capabilities?.[key]?.available);
	if (missing.length) return `Capability unavailable: ${missing.join(", ")}`;
	if (!t.delivery && !s.bindings[t.role]) return `Awaiting role admission: ${t.role}`;
	return null;
}
export function workflowReady(s: WorkflowState, t: WorkflowTask): boolean {
	return t.state === "pending" && workflowBlockReason(s, t) === null;
}
async function conditionMatches(s: WorkflowState, condition: WorkflowCondition): Promise<boolean> {
	const producer = s.tasks.find((t) => t.id === condition.taskId);
	if (producer?.state !== "complete") throw new Error("Admission/condition producer is not complete");
	const artifact = producer.artifacts.find((a) => a.logicalPath === condition.logicalPath);
	if (!artifact) throw new Error("Condition artifact missing");
	await verifyWorkflowArtifacts([artifact]);
	let value: unknown = JSON.parse(await readFile(artifact.path, "utf8"));
	for (const part of condition.pointer.slice(1).split("/")) {
		const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
		value = record(value) || Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined;
	}
	// Absent is not false: a misspelled field must not silently skip required work.
	if (value === undefined) throw new Error(`Condition field missing: ${condition.pointer}`);
	return value === condition.equals;
}
function skip(s: WorkflowState, t: WorkflowTask, reason: string): void {
	t.state = "skipped";
	t.skipReason = reason;
	t.completedAt = new Date().toISOString();
	event(s, t, "skipped", reason);
}
export async function reconcileWorkflowConditions(path: string): Promise<void> {
	await mutateWorkflow(path, async (s) => {
		for (const [roleId, admission] of Object.entries(s.admissions ?? {})) {
			const producer = s.tasks.find((t) => t.id === admission.condition.taskId);
			if (producer?.state !== "complete") continue;
			const current = producer.artifacts.find((a) => a.logicalPath === admission.condition.logicalPath);
			if (!current || current.sha256 === admission.trigger.sha256) continue;
			const enabled = await conditionMatches(s, admission.condition);
			admission.history ??= [];
			admission.history.push(admission.trigger);
			admission.trigger = current;
			admission.active = enabled;
			event(s, producer, "role_admission_revalidated", `${roleId}: ${enabled}; trigger=${current.sha256}`);
			if (!enabled)
				for (const t of s.tasks)
					if (t.state === "pending" && roleIsWithin(s.spec, t.role, roleId))
						skip(s, t, "Role admission trigger no longer holds");
		}
		let changed = true;
		while (changed) {
			changed = false;
			for (const t of s.tasks)
				if (t.state === "pending") {
					const deps = workflowDependencies(s, t);
					const stopped =
						t.kind === "discovery" &&
						Object.keys(s.stoppedScopes ?? {}).some((r) => roleIsWithin(s.spec, t.role, r));
					if (stopped || (!t.allowSkippedDependencies && deps.some((d) => d.state === "skipped"))) {
						skip(
							s,
							t,
							stopped ? "Discovery stopped by an authorized ancestor" : "Required dependency was skipped",
						);
						changed = true;
						continue;
					}
					if (!deps.every((d) => ["complete", "skipped"].includes(d.state))) continue;
					try {
						if (t.when && !(await conditionMatches(s, t.when))) {
							skip(s, t, "Admission condition evaluated false");
							changed = true;
						} else if (
							t.onCapabilityUnavailable === "skip" &&
							(t.requiresCapabilities ?? []).some((key) => !s.capabilities?.[key]?.available)
						) {
							skip(s, t, "Required capability exhausted or unavailable");
							changed = true;
						}
					} catch (error) {
						t.state = "failed";
						t.error = String(error);
						event(s, t, "condition_rejected", t.error);
						changed = true;
					}
				}
		}
	});
}
export async function dispatchWorkflowTasks(path: string, availableRoles: Set<string>): Promise<WorkflowTask[]> {
	await reconcileWorkflowConditions(path);
	return mutateWorkflow(path, async (s) => {
		if (runtimePhase(s.createdAt, s.spec.runtimePolicy) !== "work") return [];
		const busy = new Set(s.tasks.filter((t) => t.state === "dispatched" || t.state === "running").map((t) => t.role));
		let slots =
			s.spec.maxConcurrent - s.tasks.filter((t) => t.state === "dispatched" || t.state === "running").length;
		const selected: WorkflowTask[] = [];
		for (const t of s.tasks) {
			if (slots <= 0) break;
			if (t.delivery || !workflowReady(s, t) || !availableRoles.has(t.role) || busy.has(t.role) || !s.bindings[t.role]) continue;
			t.boundInputs = [
				...s.baseline.filter((a) => t.inputs.includes(a.logicalPath)),
				...workflowDependencies(s, t)
					.filter((d) => d.state === "complete")
					.flatMap((d) => d.artifacts),
			];
			try {
				await verifyWorkflowArtifacts(t.boundInputs);
			} catch (error) {
				t.state = "failed";
				t.error = String(error);
				event(s, t, "input_rejected", t.error);
				continue;
			}
			t.sessionId = s.bindings[t.role].sessionId;
			t.state = "dispatched";
			t.attemptId = randomUUID();
			t.dispatches = 1;
			t.dispatchedAt = new Date().toISOString();
			t.lastDispatchAt = t.dispatchedAt;
			event(s, t, "dispatched", `Dependencies verified; ${t.boundInputs.length} immutable input versions bound`);
			selected.push(structuredClone(t));
			busy.add(t.role);
			slots -= 1;
		}
		return selected;
	});
}

/** Finish explicitly declared bookkeeping during drain without admitting an agent. */
export async function finalizeWorkflowDeliveries(path: string): Promise<string[]> {
	await reconcileWorkflowConditions(path);
	return mutateWorkflow(path, async (s) => {
		const completed: string[] = [];
		let changed = true;
		while (changed && runtimePhase(s.createdAt, s.spec.runtimePolicy) !== "stop") {
			changed = false;
			for (const t of s.tasks) {
				if (!t.delivery || !workflowReady(s, t)) continue;
				const deps = workflowDependencies(s, t);
				const inputs = [...s.baseline.filter((a) => t.inputs.includes(a.logicalPath)),
					...deps.filter((d) => d.state === "complete").flatMap((d) => d.artifacts)];
				try {
					await verifyWorkflowArtifacts(inputs);
					const output = t.outputs[0];
					const outputDir = resolve(s.spec.cwd, dirname(output));
					let ancestor = outputDir;
					while (!existsSync(ancestor)) ancestor = dirname(ancestor);
					await inside(s.spec.cwd, relative(s.spec.cwd, ancestor));
					await mkdir(outputDir, { recursive: true });
					await inside(s.spec.cwd, dirname(output));
					const body = JSON.stringify({ execution: "native_delivery", taskId: t.id,
						summary: t.delivery.summary, dependencies: deps.map((d) => ({ id: d.id, state: d.state })),
						sourceVersions: inputs.map((a) => ({ logicalPath: a.logicalPath, sha256: a.sha256, producerTaskId: a.producerTaskId })) }, null, 2) + "\n";
					const target = resolve(s.spec.cwd, output);
					if (runtimePhase(s.createdAt, s.spec.runtimePolicy) === "stop") return completed;
					if (existsSync(target)) {
						if (await readFile(await inside(s.spec.cwd, output), "utf8") !== body)
							throw new Error("Existing delivery output differs; preserve and inspect it");
					} else await writeFile(target, body, { flag: "wx" });
					const artifact = await snapshotArtifact(path, s.spec, output, t.id);
					if (runtimePhase(s.createdAt, s.spec.runtimePolicy) === "stop") return completed;
					t.boundInputs = inputs;
					t.artifacts = [artifact];
					t.state = "complete";
					t.completedAt = new Date().toISOString();
					event(s, t, "complete", `Native delivery receipt: ${t.delivery.summary}`);
					completed.push(t.id);
					changed = true;
				} catch (error) {
					t.state = "failed";
					t.error = String(error);
					event(s, t, "delivery_rejected", t.error);
				}
			}
		}
		return completed;
	});
}
export async function retryWorkflowTasks(path: string, availableRoles: Set<string>): Promise<WorkflowTask[]> {
	return mutateWorkflow(path, (s) => {
		if (runtimePhase(s.createdAt, s.spec.runtimePolicy) !== "work") return [];
		const selected: WorkflowTask[] = [];
		for (const t of s.tasks)
			if (
				(t.state === "dispatched" || t.state === "running") &&
				Date.now() - Date.parse(t.lastDispatchAt ?? s.createdAt) > s.spec.taskTimeoutMs
			) {
				if (!availableRoles.has(t.role)) continue;
				if (t.dispatches >= s.spec.maxDispatches) {
					t.state = "failed";
					t.error = "Native task timeout exhausted";
					event(s, t, "failed", t.error);
					continue;
				}
				if (!availableRoles.has(t.role)) continue;
				t.dispatches += 1;
				t.lastDispatchAt = new Date().toISOString();
				event(s, t, "redispatched", "Same native task/attempt; completed outputs are not accepted twice");
				selected.push(structuredClone(t));
			}
		return selected;
	});
}
function ownedTask(s: WorkflowState, id: unknown, sessionId: string): WorkflowTask {
	const t = s.tasks.find((x) => x.id === id);
	if (!t || t.sessionId !== sessionId || s.bindings[t.role]?.sessionId !== sessionId)
		throw new Error("Task is not bound to this caller session");
	return t;
}
export async function claimWorkflowTask(
	path: string,
	sessionId: string,
	id: unknown,
): Promise<Record<string, unknown>> {
	return mutateWorkflow(path, async (s) => {
		const t = ownedTask(s, id, sessionId);
		if (t.state === "complete") return { state: t.state, taskId: t.id, artifacts: t.artifacts };
		if (
			!["dispatched", "running"].includes(t.state) ||
			!workflowDependencies(s, t).every(
				(dep) => dep.state === "complete" || (t.allowSkippedDependencies && dep.state === "skipped"),
			)
		)
			throw new Error("Task inputs are not ready");
		await verifyWorkflowArtifacts(t.boundInputs);
		t.state = "running";
		t.claimedAt ??= new Date().toISOString();
		event(s, t, "claimed", "Caller received exact immutable input versions");
		return {
			state: t.state,
			taskId: t.id,
			role: t.role,
			attemptId: t.attemptId,
			inputs: t.boundInputs,
			outputs: t.outputs,
			cwd: s.spec.cwd,
			outputPaths: t.outputs.map((output) => ({ logicalPath: output, path: resolve(s.spec.cwd, output) })),
			prompt: t.prompt,
			resultContract: t.resultContract,
			validationFailures: t.validationFailures,
			skippedDependencies: workflowDependencies(s, t)
				.filter((d) => d.state === "skipped")
				.map((d) => ({ id: d.id, reason: d.skipReason })),
		};
	});
}
export async function completeWorkflowTask(
	path: string,
	sessionId: string,
	id: unknown,
	summary: unknown,
	attemptId?: unknown,
): Promise<Record<string, unknown>> {
	return mutateWorkflow(path, async (s) => {
		const t = ownedTask(s, id, sessionId);
		if ((t.capability || t.history?.length || attemptId !== undefined) && attemptId !== t.attemptId)
			throw new Error("Stale or missing task attempt");
		if (t.state === "complete") return { state: t.state, taskId: t.id, artifacts: t.artifacts };
		if (
			t.state !== "running" ||
			!t.claimedAt ||
			!workflowDependencies(s, t).every(
				(dep) => dep.state === "complete" || (t.allowSkippedDependencies && dep.state === "skipped"),
			)
		)
			throw new Error("Claim ready inputs before completing work");
		if (typeof summary !== "string" || summary.length < 12 || summary.length > 4000)
			throw new Error("Provide a concise result summary");
		await verifyWorkflowArtifacts(t.boundInputs);
		const artifacts = [];
		for (const output of t.outputs) artifacts.push(await snapshotArtifact(path, s.spec, output, t.id));
		if (t.resultContract) {
			const failures = await checkResults(t.resultContract, t.boundInputs, artifacts, summary);
			t.validationAttempts = (t.validationAttempts ?? 0) + 1;
			t.validationFailures = failures;
			if (failures.length) {
				const reason = failures.join("; ");
				t.history ??= [];
				t.history.push({
					attemptId: t.attemptId,
					artifacts,
					state: "rejected",
					at: new Date().toISOString(),
					reason,
				});
				t.state = t.replaySafe && t.validationAttempts < (t.resultContract.maxAttempts ?? 1) ? "pending" : "failed";
				t.error = reason;
				delete t.claimedAt;
				delete t.attemptId;
				event(s, t, "result_rejected", reason);
				return {
					state: t.state === "pending" ? "retrying" : "failed",
					taskId: t.id,
					failures,
					artifacts,
				};
			}
			delete t.error;
		}
		if (t.capability) {
			const result: unknown = JSON.parse(await readFile(artifacts[0].path, "utf8"));
			if (
				!record(result) ||
				typeof result.available !== "boolean" ||
				typeof result.retryable !== "boolean" ||
				typeof result.reason !== "string"
			)
				throw new Error("Capability output requires available/retryable/reason");
			t.capabilityAttempts = (t.capabilityAttempts ?? 0) + 1;
			const retryable = !result.available && result.retryable && t.capabilityAttempts < t.capability.maxAttempts;
			s.capabilities ??= {};
			s.capabilities[t.capability.key] = {
				available: result.available,
				retryable,
				taskId: t.id,
				version: artifacts[0].sha256,
				reason: result.reason,
			};
			if (retryable) {
				t.history ??= [];
				t.history.push({
					attemptId: t.attemptId,
					artifacts,
					state: "retryable",
					at: new Date().toISOString(),
					reason: result.reason,
				});
				t.state = "pending";
				t.retryAfter = new Date(Date.now() + t.capability.retryDelayMs).toISOString();
				delete t.claimedAt;
				delete t.attemptId;
				event(s, t, "capability_retry", result.reason);
				return {
					state: "retrying",
					taskId: t.id,
					retryAfter: t.retryAfter,
					artifacts,
				};
			}
		}
		t.artifacts = artifacts;
		t.state = "complete";
		t.completedAt = new Date().toISOString();
		event(s, t, "complete", summary);
		return {
			state: t.state,
			taskId: t.id,
			completedAt: t.completedAt,
			artifacts,
		};
	});
}
export async function invalidateWorkflowTask(
	path: string,
	sessionId: string,
	id: unknown,
	reason: unknown,
): Promise<Record<string, unknown>> {
	return mutateWorkflow(path, (s) => {
		const root = s.spec.roles.find((r) => r.parent === null);
		if (!root || s.bindings[root.id]?.sessionId !== sessionId)
			throw new Error("Only the workflow root can invalidate inputs");
		if (typeof reason !== "string" || reason.length < 12 || !s.tasks.some((t) => t.id === id))
			throw new Error("Invalid invalidation request");
		const affected = new Set([String(id)]);
		let added = true;
		while (added) {
			added = false;
			for (const t of s.tasks)
				if (!affected.has(t.id) && t.dependsOn.some((dep) => affected.has(dep))) {
					affected.add(t.id);
					added = true;
				}
		}
		for (const t of s.tasks)
			if (affected.has(t.id)) {
				t.state = "invalidated";
				t.error = reason;
				event(s, t, "invalidated", reason);
			}
		return {
			invalidated: [...affected],
			note: "Declare a new revision for recovery; invalidation never silently replays side effects",
		};
	});
}
export function createWorkflowHostHandlers(cwd: string, sessionId: string | undefined): HostRequestHandlers {
	if (!sessionId) return {};
	const path = workflowStatePath(cwd);
	return {
		"workflow.claim": (p) => claimWorkflowTask(path, sessionId, p.task_id),
		"workflow.complete": (p) => completeWorkflowTask(path, sessionId, p.task_id, p.summary, p.attempt_id),
		"workflow.invalidate": (p) => invalidateWorkflowTask(path, sessionId, p.task_id, p.reason),
		"workflow.admit": (p) => admitWorkflowRole(path, sessionId, p.role, p.tasks, p.trigger),
		"workflow.recover": (p) => recoverWorkflowCapability(path, sessionId, p.task_id, p.reason),
		"workflow.stop": (p) => stopWorkflowDiscovery(path, sessionId, p.role_id, p.reason),
		"workflow.record_evidence": (p) => recordWorkflowEvidence(path, sessionId, p.task_id, p.records),
		"workflow.evidence": async (p) => {
			const s = await readWorkflow(path);
			if (!Object.values(s.bindings).some((b) => b.sessionId === sessionId))
				throw new Error("Caller is not in this workflow");
			return {
				fields: [...new Set((s.evidence ?? []).filter((e) => e.entity === p.entity).map((e) => e.field))].map(
					(field) =>
						resolveFieldEvidence(
							currentWorkflowEvidence(s),
							String(p.entity),
							field,
							s.spec.evidencePolicy?.[field],
						),
				),
			};
		},
		"workflow.status": async () => {
			const s = await readWorkflow(path);
			if (!Object.values(s.bindings).some((b) => b.sessionId === sessionId))
				throw new Error("Caller is not in this workflow");
			return {
				workflow: s.spec.id,
				tasks: s.tasks.map((t) => ({
					id: t.id,
					role: t.role,
					state: t.state,
					dependsOn: t.dependsOn,
					blockedReason: workflowBlockReason(s, t),
					skipReason: t.skipReason,
				})),
				revision: s.revision,
				features: [
					"dynamic-admission-v1",
					"capability-recovery-v1",
					"field-evidence-v1",
					"conditional-tasks-v1",
					"result-contracts-v1",
					"runtime-policy-v1",
				],
				roles: s.spec.roles,
				capabilities: s.capabilities,
			};
		},
	};
}

export async function admitWorkflowRole(
	path: string,
	sessionId: string,
	requestedRole: unknown,
	tasks: unknown,
	trigger: unknown,
): Promise<Record<string, unknown>> {
	return mutateWorkflow(path, async (s) => {
		const role = record(requestedRole) && typeof requestedRole.name === "string"
			? { ...requestedRole, name: scopedRuntimeName(requestedRole.name, s.runtimeNamespace) }
			: requestedRole;
		if (runtimePhase(s.createdAt, s.spec.runtimePolicy) !== "work")
			throw new Error("Workflow admission deadline reached");
		const parent = s.spec.roles.find((r) => s.bindings[r.id]?.sessionId === sessionId);
		if (!parent || !s.spec.admissionPolicy) throw new Error("Dynamic admission is not authorized");
		if (
			!record(role) ||
			role.parent !== parent.id ||
			role.depth !== parent.depth + 1 ||
			!Array.isArray(tasks) ||
			!tasks.length ||
			!record(trigger)
		)
			throw new Error("Admission must create a direct child with work and trigger evidence");
		if (Object.keys(s.stoppedScopes ?? {}).some((id) => roleIsWithin(s.spec, parent.id, id)))
			throw new Error("Discovery has stopped in this scope");
		const condition = trigger as unknown as WorkflowCondition;
		if (typeof condition.pointer !== "string" || !condition.pointer.startsWith("/"))
			throw new Error("Invalid admission condition");
		const producer = s.tasks.find((t) => t.id === condition.taskId);
		const artifact = producer?.artifacts.find((a) => a.logicalPath === condition.logicalPath);
		const owned = s.tasks.filter((t) => t.role === parent.id && t.state === "running");
		if (
			!artifact ||
			!owned.some((t) =>
				t.boundInputs.some((a) => a.sha256 === artifact.sha256 && a.logicalPath === artifact.logicalPath),
			)
		)
			throw new Error("Trigger must be a completed immutable input of the caller's active task");
		if (!(await conditionMatches(s, condition))) throw new Error("Admission trigger is false");
		const previous = s.spec.roles.find((r) => r.id === role.id);
		if (previous) {
			const specs = s.spec.tasks.filter((t) => t.role === previous.id);
			if (JSON.stringify(previous) !== JSON.stringify(role) || JSON.stringify(specs) !== JSON.stringify(tasks))
				throw new Error("Conflicting admission replay");
			return { admitted: previous.id, replay: true };
		}
		if (
			s.spec.roles.length >= s.spec.admissionPolicy.maxRoles ||
			Number(role.depth) > s.spec.admissionPolicy.maxDepth
		)
			throw new Error("Dynamic admission bound exceeded");
		for (const t of s.tasks)
			if (t.joinDescendants && roleIsWithin(s.spec, parent.id, t.role) && !["pending", "skipped"].includes(t.state))
				throw new Error("Cannot change a subtree after its join was dispatched");
		if (
			tasks.some(
				(t) =>
					!record(t) ||
					t.role !== role.id ||
					!Array.isArray(t.dependsOn) ||
					!t.dependsOn.includes(condition.taskId),
			)
		)
			throw new Error("Child tasks must bind their trigger producer");
		const next = validateWorkflowSpec({
			...s.spec,
			roles: [...s.spec.roles, role],
			tasks: [...s.spec.tasks, ...tasks],
		});
		const additions = next.tasks.filter((t) => !s.tasks.some((old) => old.id === t.id));
		for (const input of new Set(additions.flatMap((t) => t.inputs)))
			if (!s.baseline.some((a) => a.logicalPath === input))
				throw new Error("Dynamic tasks may only use already frozen baseline inputs");
		s.spec = next;
		s.tasks.push(
			...additions.map(
				(t): WorkflowTask => ({
					...t,
					state: "pending",
					dispatches: 0,
					boundInputs: [],
					artifacts: [],
				}),
			),
		);
		s.admissions ??= {};
		s.admissions[String(role.id)] = {
			requestedBy: parent.id,
			trigger: artifact,
			condition,
			at: new Date().toISOString(),
		};
		event(s, owned[0], "role_admitted", `${String(role.id)} under ${parent.id}; trigger=${artifact.sha256}`);
		return {
			admitted: role.id,
			depth: role.depth,
			tasks: additions.map((t) => t.id),
			triggerVersion: artifact.sha256,
		};
	});
}

export async function recoverWorkflowCapability(
	path: string,
	sessionId: string,
	id: unknown,
	reason: unknown,
): Promise<Record<string, unknown>> {
	return mutateWorkflow(path, (s) => {
		const root = s.spec.roles.find((r) => r.parent === null);
		if (!root || s.bindings[root.id]?.sessionId !== sessionId)
			throw new Error("Only the workflow root can recover capability gates");
		const probe = s.tasks.find((t) => t.id === id);
		if (!probe?.capability || typeof reason !== "string" || reason.length < 12)
			throw new Error("Recovery requires a capability probe and reason");
		const affected = new Set([probe.id]);
		let expanded = true;
		while (expanded) {
			expanded = false;
			for (const t of s.tasks)
				if (!affected.has(t.id) && workflowDependencies(s, t).some((dep) => affected.has(dep.id))) {
					affected.add(t.id);
					expanded = true;
				}
		}
		const consumers = s.tasks.filter((t) => affected.has(t.id));
		if (consumers.some((t) => ["running", "dispatched"].includes(t.state)))
			throw new Error("Recovery requires affected roles to be idle; active saves are preserved");
		if (consumers.some((t) => !t.replaySafe))
			throw new Error("Recovery requires every affected task to declare replaySafe");
		for (const t of consumers) {
			t.history ??= [];
			t.history.push({
				attemptId: t.attemptId,
				artifacts: t.artifacts,
				state: t.state,
				at: new Date().toISOString(),
				reason,
			});
			t.state = "pending";
			t.artifacts = [];
			t.boundInputs = [];
			t.dispatches = 0;
			delete t.attemptId;
			delete t.claimedAt;
			delete t.completedAt;
			delete t.validationAttempts;
			delete t.validationFailures;
			delete t.retryAfter;
			delete t.error;
			delete t.skipReason;
			if (t.capability) {
				t.capabilityAttempts = 0;
				delete s.capabilities?.[t.capability.key];
			}
			event(s, t, "recovery_invalidated", reason);
		}
		return { recovered: [...affected], preservedPriorReceipts: true };
	});
}

export async function stopWorkflowDiscovery(
	path: string,
	sessionId: string,
	roleId: unknown,
	reason: unknown,
): Promise<Record<string, unknown>> {
	await mutateWorkflow(path, (s) => {
		const caller = s.spec.roles.find((r) => s.bindings[r.id]?.sessionId === sessionId);
		if (
			!caller ||
			typeof roleId !== "string" ||
			!roleIsWithin(s.spec, roleId, caller.id) ||
			typeof reason !== "string" ||
			reason.length < 12
		)
			throw new Error("Stop requires an owned scope and reason");
		s.stoppedScopes ??= {};
		s.stoppedScopes[roleId] = reason;
		for (const t of s.tasks)
			if (t.state === "pending" && t.kind === "discovery" && roleIsWithin(s.spec, t.role, roleId))
				skip(s, t, reason);
	});
	await reconcileWorkflowConditions(path);
	const s = await readWorkflow(path);
	return {
		skipped: s.tasks.filter((t) => t.state === "skipped").map((t) => t.id),
		activeWorkPreserved: true,
	};
}

export function currentWorkflowEvidence(s: WorkflowState): FieldEvidence[] {
	return (s.evidence ?? []).filter((e) => {
		const producer =
			e.artifact.producerTaskId === null ? null : s.tasks.find((t) => t.id === e.artifact.producerTaskId);
		const current =
			e.artifact.producerTaskId === null ? s.baseline : producer?.state === "complete" ? producer.artifacts : [];
		return current.some((a) => a.logicalPath === e.artifact.logicalPath && a.sha256 === e.artifact.sha256);
	});
}

export async function recordWorkflowEvidence(
	path: string,
	sessionId: string,
	taskId: unknown,
	value: unknown,
): Promise<Record<string, unknown>> {
	return mutateWorkflow(path, async (s) => {
		const task = ownedTask(s, taskId, sessionId);
		if (task.state !== "running" || !Array.isArray(value) || value.length > 1000)
			throw new Error("Evidence requires an active claimed task and bounded records");
		await verifyWorkflowArtifacts(task.boundInputs);
		const records = value.map(validateFieldEvidence);
		const combined = [...(s.evidence ?? [])];
		for (const e of records) {
			if (
				!task.boundInputs.some(
					(a) =>
						a.logicalPath === e.artifact.logicalPath &&
						a.sha256 === e.artifact.sha256 &&
						a.producerTaskId === e.artifact.producerTaskId,
				)
			)
				throw new Error("Evidence provenance is not a bound input version");
			if (s.spec.evidencePolicy && !s.spec.evidencePolicy[e.field])
				throw new Error("Evidence field absent from workflow policy");
			const existing = combined.find((old) => old.id === e.id);
			if (existing && JSON.stringify(existing) !== JSON.stringify(e)) throw new Error("Evidence ID conflict");
			if (!existing) combined.push(e);
		}
		for (const e of records) resolveFieldEvidence(combined, e.entity, e.field, s.spec.evidencePolicy?.[e.field]);
		s.evidence = combined;
		event(s, task, "evidence_recorded", `${records.length} field records bound to verified input versions`);
		return { acceptedIds: records.map((e) => e.id) };
	});
}
