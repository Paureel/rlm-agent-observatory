/** Durable native workflows; role creation is admitted independently of task readiness. */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import lockfile from "proper-lockfile";
import {
	createWorkflow,
	dispatchWorkflowTasks,
	formatWorkflowTaskPrompt,
	finalizeWorkflowDeliveries,
	mutateWorkflow,
	readWorkflow,
	reconcileWorkflowConditions,
	retryWorkflowTasks,
	validateWorkflowSpec,
	type WorkflowRole,
	type WorkflowState,
	type WorkflowTask,
	workflowBlockReason,
	workflowStatePath,
} from "./core/native-workflow.js";
import { concurrencyLimit, readMemoryFreePercent, runtimePhase, sessionReadyForWork } from "./core/workflow-runtime.js";
import { DaemonClient } from "./modes/daemon/daemon-client.js";
import type { SessionSummary } from "./modes/daemon/daemon-session-list.js";

const [manifest, socket] = process.argv.slice(2);
if (!manifest || !socket) throw new Error("Usage: native-workflow-cli <manifest.json> <daemon-socket>");
const manifestSpec = validateWorkflowSpec(JSON.parse(await readFile(resolve(manifest), "utf8")));
const statePath = workflowStatePath(manifestSpec.cwd);
const spec = (await createWorkflow(statePath, manifestSpec)).spec;
const runnerPath = resolve(dirname(statePath), "runner");
await mkdir(dirname(runnerPath), { recursive: true });
await writeFile(runnerPath, "Recursopus native workflow runner\n");
const release = await lockfile.lock(runnerPath, { stale: 30000, retries: 0 });
const client = new DaemonClient(socket);
async function list(): Promise<SessionSummary[]> {
	const r = await client.request({ type: "list" }, 30000);
	if (!r.success) throw new Error(r.error);
	return (r.data as { sessions: SessionSummary[] }).sessions;
}
async function prompt(activeSessionId: string, message: string): Promise<void> {
	const state = await readWorkflow(statePath);
	if (stopping || runtimePhase(state.createdAt, state.spec.runtimePolicy) !== "work") return;
	const r = await client.request({ type: "prompt", activeSessionId, message, queueIfBusy: true }, 30000);
	if (!r.success) throw new Error(r.error);
}
async function send(t: WorkflowTask): Promise<void> {
	const s = await readWorkflow(statePath);
	await prompt(
		s.bindings[t.role].activeSessionId,
		formatWorkflowTaskPrompt(s.spec, t),
	);
}
function idle(r: SessionSummary): boolean {
	return sessionReadyForWork(r);
}
function wantedRoles(s: WorkflowState): Set<string> {
	const wanted = new Set<string>();
	for (const t of s.tasks)
		if (t.state === "pending" && !t.delivery) {
			const bound = s.bindings[t.role];
			// Determine readiness independently from the still-missing session binding.
			const projected = {
				...s,
				bindings: {
					...s.bindings,
					[t.role]: bound ?? {
						sessionId: "pending",
						activeSessionId: "pending",
					},
				},
			};
			if (workflowBlockReason(projected, t)) continue;
			let role = s.spec.roles.find((r) => r.id === t.role);
			while (role) {
				wanted.add(role.id);
				role = s.spec.roles.find((r) => r.id === role?.parent);
			}
		}
	return wanted;
}
function occupied(s: WorkflowState, roster: SessionSummary[]): Set<string> {
	const roles = new Set(s.tasks.filter((t) => ["running", "dispatched"].includes(t.state)).map((t) => t.role));
	for (const role of s.spec.roles) {
		if (roster.some((r) => r.sessionId === s.bindings[role.id]?.sessionId && !idle(r))) roles.add(role.id);
		if (!s.bindings[role.id] && s.admissionDispatches?.[role.id]) {
			roles.add(role.id);
			if (role.parent) roles.add(role.parent);
		}
	}
	return roles;
}
async function materialize(s: WorkflowState, roster: SessionSummary[], limit: number): Promise<void> {
	if (runtimePhase(s.createdAt, s.spec.runtimePolicy) !== "work") return;
	const busy = occupied(s, roster);
	const resident = roster.filter(
		(r) => r.activeSessionId && Object.values(s.bindings).some((b) => b.sessionId === r.sessionId),
	).length;
	let boots = s.spec.roles.filter((r) => !s.bindings[r.id] && s.admissionDispatches?.[r.id]).length;
	let reservations = resident + boots;
	boots += roster.filter(
		(r) =>
			["starting", "recovering"].includes(r.workerState ?? "") &&
			Object.values(s.bindings).some((b) => b.sessionId === r.sessionId),
	).length;
	const wanted = wantedRoles(s);
	const parentsUsed = new Set<string>();
	for (const role of s.spec.roles) {
		if (!role.parent || !wanted.has(role.id) || s.bindings[role.id] || parentsUsed.has(role.parent)) continue;
		const parent = s.bindings[role.parent];
		if (
			!parent ||
			!roster.some((r) => r.sessionId === parent.sessionId && idle(r)) ||
			s.tasks.some((t) => t.role === role.parent && ["running", "dispatched"].includes(t.state))
		)
			continue;
		const prior = s.admissionDispatches?.[role.id];
		if (
			!prior &&
			(busy.size + 2 > limit ||
				reservations >= (s.spec.runtimePolicy?.maxResident ?? 1000) ||
				boots >= (s.spec.runtimePolicy?.maxBoots ?? 4))
		)
			continue;
		if (prior && Date.now() - Date.parse(prior.at) < 90000) continue;
		if ((prior?.attempts ?? 0) >= 3) throw new Error(`Role admission stalled: ${role.id}`);
		await mutateWorkflow(statePath, (state) => {
			state.admissionDispatches ??= {};
			state.admissionDispatches[role.id] = {
				attempts: (prior?.attempts ?? 0) + 1,
				at: new Date().toISOString(),
			};
		});
		const childPrompt = `You are ${role.id}, depth ${role.depth}. This is admission only. Reply ready and end your turn; no research or additional spawning. Keep this resident session alive for native workflow tasks. Use the configured model ${spec.model.provider}/${spec.model.id} and reasoning ${spec.model.thinking}. Native workflow messaging uses artifact receipts; do not call agent_message.send.`;
		await prompt(
			parent.activeSessionId,
			`Materialize only your approved direct child ${role.id}. In IPython run:\nchildren = await rlm.list_subagents()\nif not any(c.session_name == ${JSON.stringify(role.name)} and c.status not in ['error','cancelled'] for c in children):\n    child = await rlm.run(${JSON.stringify(childPrompt)}, name=${JSON.stringify(role.name)}, model=${JSON.stringify(`${spec.model.provider}/${spec.model.id}`)})\nThen end your turn. Do not wait for scientific results or create other children.`,
		);
		parentsUsed.add(role.parent);
		busy.add(role.parent);
		busy.add(role.id);
		if (!prior) {
			boots++;
			reservations++;
		}
	}
}
function validateBinding(s: WorkflowState, role: WorkflowRole, entry: SessionSummary, roster: SessionSummary[]): void {
	if (
		entry.model?.provider !== spec.model.provider ||
		entry.model?.id !== spec.model.id ||
		entry.thinkingLevel !== spec.model.thinking ||
		entry.rlmDepth !== role.depth
	)
		throw new Error(`Unexpected model/reasoning/depth: ${role.id}`);
	if (s.bindings[role.id] && s.bindings[role.id].sessionId !== entry.sessionId)
		throw new Error(`Role identity changed: ${role.id}`);
	if (role.parent) {
		const parent = roster.find((r) => r.sessionId === s.bindings[role.parent!]?.sessionId);
		if (!parent || !(entry.parentSessionId === parent.sessionId || entry.parentSessionPath === parent.sessionFile))
			throw new Error(`Native parent mismatch: ${role.id}`);
	}
}
let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
let stopping = false;
let shutdown: Promise<void> | undefined;
async function stopOwnedSessions(reason = "deadline"): Promise<void> {
	stopping = true;
	const s = await readWorkflow(statePath);
	const roster = await list();
	const owned: Array<{ role: WorkflowRole; entry: SessionSummary }> = [];
	// Validate the entire original roster before parent sessions disappear.
	for (const entry of roster) {
		const role = s.spec.roles.find(
			(r) =>
				s.bindings[r.id]?.sessionId === entry.sessionId ||
				(!s.bindings[r.id] && s.admissionDispatches?.[r.id] && r.name === entry.sessionName),
		);
		if (!role || !entry.activeSessionId) continue;
		validateBinding(s, role, entry, roster);
		owned.push({ role, entry });
	}
	const archive = resolve(dirname(statePath), "archive");
	await mkdir(archive, { recursive: true });
	await writeFile(resolve(archive, "roster.json"), JSON.stringify(roster.filter((r) => owned.some((o) => o.entry.sessionId === r.sessionId)), null, 2));
	const failures: string[] = [];
	for (const { role, entry } of owned.sort((a, b) => b.role.depth - a.role.depth)) {
		try {
			const result = await client.request({ type: "kill", activeSessionId: entry.activeSessionId! });
			// Only accept a raced/cascaded close after confirming it left the live roster.
			if (!result.success && (await list()).some((r) => r.activeSessionId === entry.activeSessionId))
				failures.push(`${role.id}: ${result.error}`);
		} catch (error) { failures.push(`Stop ${role.id}: ${String(error)}`); }
	}
	// Logs survive retirement; archival must not depend on live-pool membership.
	for (const role of s.spec.roles) {
		const file = owned.find((o) => o.role.id === role.id)?.entry.sessionFile ?? s.bindings[role.id]?.sessionFile;
		if (!file) continue;
		try { await copyFile(file, resolve(archive, `${role.id}.session.jsonl`)); }
		catch (error) { failures.push(`Archive ${role.id}: ${String(error)}`); }
	}
	await mutateWorkflow(statePath, (state) => {
		state.events.push({
			at: new Date().toISOString(),
			taskId: "",
			type: reason === "deadline" ? "runtime_deadline" : "runtime_stopped",
			detail: failures.length ? `Shutdown needs attention: ${failures.join("; ")}` : "Owned sessions stopped; partial receipts preserved",
		});
	});
	await copyFile(statePath, resolve(archive, "state.json"));
	if (failures.length) throw new Error(failures.join("; "));
}
try {
	await client.connect();
	for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => {
		shutdown ??= stopOwnedSessions(signal);
		void shutdown.catch((error) => { console.error(String(error)); process.exitCode = 1; });
	});
	const initial = await readWorkflow(statePath);
	if (initial.tasks.every((t) => ["complete", "skipped"].includes(t.state))) {
		console.log(JSON.stringify({ event: "native_workflow_already_complete" }));
	} else {
		if (initial.spec.runtimePolicy?.maxWorkMs !== undefined) {
			const remaining =
				Date.parse(initial.createdAt) +
				initial.spec.runtimePolicy.maxWorkMs +
				(initial.spec.runtimePolicy.drainMs ?? 180000) -
				Date.now();
			if (remaining <= 0) {
				await stopOwnedSessions();
				throw new Error("Persisted workflow deadline has expired");
			}
			const armDeadline = (): void => {
				const remaining =
					Date.parse(initial.createdAt) +
					initial.spec.runtimePolicy!.maxWorkMs! +
					(initial.spec.runtimePolicy!.drainMs ?? 180000) -
					Date.now();
				deadlineTimer = setTimeout(
					() => {
						if (runtimePhase(initial.createdAt, initial.spec.runtimePolicy) !== "stop") {
							armDeadline();
							return;
						}
						shutdown ??= stopOwnedSessions();
						void shutdown.catch((error) => {
							console.error(String(error));
							process.exitCode = 1;
						});
					},
					Math.max(1, Math.min(remaining, 2147483647)),
				);
			};
			armDeadline();
		}
		let roster = await list();
		const rootRole = spec.roles.find((r) => r.parent === null)!;
		let root = roster.find((r) => r.sessionName === rootRole.name);
		if (!root) {
			if (runtimePhase(initial.createdAt, initial.spec.runtimePolicy) !== "work")
				throw new Error("No root admission after work deadline");
			const r = await client.request(
				{
					type: "create",
					lifecycle: "resident",
					name: rootRole.name,
					config: {
						cwd: spec.cwd,
						provider: spec.model.provider,
						model: spec.model.id,
						thinking: spec.model.thinking as ThinkingLevel,
						executionMode: "print",
						telemetryDisabled: true,
						noContextFiles: true,
					},
				},
				60000,
			);
			if (!r.success) throw new Error(r.error);
			root = r.data as SessionSummary;
		}
		if (!root.activeSessionId) throw new Error("Root has no active session identity");
		const rootId = root.activeSessionId;
		for (const command of [
			{
				type: "set_rlm_max_depth" as const,
				activeSessionId: rootId,
				maxDepth: spec.admissionPolicy?.maxDepth ?? Math.max(...spec.roles.map((r) => r.depth)),
			},
			{ type: "agent_messages_pause" as const, activeSessionId: rootId },
		]) {
			const r = await client.request(command);
			if (!r.success) throw new Error(r.error);
		}
		await mutateWorkflow(statePath, (s) => {
			if (s.bindings[rootRole.id] && s.bindings[rootRole.id].sessionId !== root.sessionId)
				throw new Error("Root identity changed on resume");
			s.bindings[rootRole.id] = {
				sessionId: root.sessionId,
				activeSessionId: rootId,
				sessionFile: root.sessionFile,
			};
		});
		if (!(await readWorkflow(statePath)).bootstrapSubmitted) {
			await prompt(
				rootId,
				`${spec.bootstrapPrompt}\nAdmission is lazy and runner-managed. Do not spawn initial children. In IPython print((await workflow.status())["features"]) to verify the native extension, then end your turn.`,
			);
			await mutateWorkflow(statePath, (s) => {
				s.bootstrapSubmitted = true;
			});
		}
		console.log(
			JSON.stringify({
				event: "native_workflow_started",
				workflow: spec.id,
				statePath,
			}),
		);
		let last = "";
		let memoryChecked = 0,
			limit = spec.maxConcurrent;
		while (!stopping) {
			roster = await list();
			await reconcileWorkflowConditions(statePath);
			await finalizeWorkflowDeliveries(statePath);
			await mutateWorkflow(statePath, (s) => {
				for (const role of [...s.spec.roles].sort((a, b) => a.depth - b.depth)) {
					const entries = roster.filter((r) => r.sessionName === role.name);
					if (entries.length > 1) throw new Error(`Ambiguous duplicate role: ${role.id}`);
					const entry = entries[0];
					if (!entry?.activeSessionId) continue;
					validateBinding(s, role, entry, roster);
					s.bindings[role.id] = {
						sessionId: entry.sessionId,
						activeSessionId: entry.activeSessionId,
						sessionFile: entry.sessionFile,
					};
				}
			});
			let s = await readWorkflow(statePath);
			if (s.tasks.every((t) => ["complete", "skipped"].includes(t.state))) {
				console.log(
					JSON.stringify({
						event: "native_workflow_complete",
						at: new Date().toISOString(),
					}),
				);
				break;
			}
			const phase = runtimePhase(s.createdAt, s.spec.runtimePolicy);
			if (phase === "stop") {
				shutdown ??= stopOwnedSessions();
				await shutdown;
				break;
			}
			if (phase === "drain") {
				await sleep(1000);
				continue;
			}
			if (spec.runtimePolicy?.adaptiveConcurrency !== false && Date.now() - memoryChecked > 30000) {
				const percent = await readMemoryFreePercent();
				memoryChecked = Date.now();
				limit = concurrencyLimit(spec.maxConcurrent, percent);
				console.log(JSON.stringify({ event: "memory_capacity", percent, limit }));
			}
			await materialize(s, roster, limit);
			s = await readWorkflow(statePath);
			const available = new Set(
				s.spec.roles
					.filter((role) => roster.some((r) => r.sessionId === s.bindings[role.id]?.sessionId && idle(r)))
					.map((r) => r.id),
			);
			// Admission prompts reserve the parent's turn just like task dispatch.
			for (const role of s.spec.roles)
				if (!s.bindings[role.id] && role.parent && (await readWorkflow(statePath)).admissionDispatches?.[role.id])
					available.delete(role.parent);
			const busy = occupied(s, roster);
			const free = Math.max(0, limit - busy.size);
			const ready = new Set(
				[...available]
					.filter(
						(id) =>
							!busy.has(id) &&
							s.tasks.some((t) => t.role === id && t.state === "pending" && !workflowBlockReason(s, t)),
					)
					.slice(0, free),
			);
			for (const task of [
				...(await retryWorkflowTasks(statePath, available)),
				...(await dispatchWorkflowTasks(statePath, ready)),
			]) {
				try {
					await send(task);
				} catch (error) {
					console.error(
						JSON.stringify({
							event: "delivery_error",
							task: task.id,
							error: String(error),
						}),
					);
				}
			}
			s = await readWorkflow(statePath);
			const counts: Record<string, number> = {};
			for (const t of s.tasks) counts[t.state] = (counts[t.state] ?? 0) + 1;
			const summary = JSON.stringify({
				bound: Object.keys(s.bindings).length,
				roles: s.spec.roles.length,
				counts,
			});
			if (last !== summary) {
				console.log(
					JSON.stringify({
						at: new Date().toISOString(),
						...JSON.parse(summary),
					}),
				);
				last = summary;
			}
			if (s.tasks.every((t) => ["complete", "skipped"].includes(t.state))) {
				console.log(
					JSON.stringify({
						event: "native_workflow_complete",
						at: new Date().toISOString(),
						counts,
					}),
				);
				break;
			}
			if (s.tasks.some((t) => ["failed", "invalidated"].includes(t.state)))
				throw new Error("Workflow needs attention; failed/invalidated tasks preserved");
			await sleep(2000);
		}
	}
} finally {
	if (deadlineTimer) clearTimeout(deadlineTimer);
	try {
		await shutdown;
	} finally {
		client.close();
		await release();
	}
}
