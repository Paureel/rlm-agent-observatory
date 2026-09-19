import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { freemem, totalmem } from "node:os";
import { promisify } from "node:util";

/** Prime limits runtime names independently of logical role identifiers. */
export function runtimeName(name: string): string {
	if (!name.trim() || Array.from(name).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
		throw new Error("Invalid runtime name");
	const clean = name.trim();
	if (clean.length <= 64) return clean;
	let prefix = "";
	for (const character of clean) {
		if (prefix.length + character.length > 47) break;
		prefix += character;
	}
	return `${prefix}-${createHash("sha256").update(clean).digest("hex").slice(0, 16)}`;
}

/** A persisted run namespace prevents names from colliding with historical runs. */
export function scopedRuntimeName(name: string, namespace?: string): string {
	const clean = runtimeName(name);
	return namespace && !clean.startsWith(`${namespace}-`) ? runtimeName(`${namespace}-${clean}`) : clean;
}

export interface RuntimePolicy {
	maxResident?: number;
	maxBoots?: number;
	adaptiveConcurrency?: boolean;
	maxWorkMs?: number;
	drainMs?: number;
}
export function validateRuntimePolicy(p: RuntimePolicy | undefined): void {
	if (p === undefined) return;
	if (!p || typeof p !== "object" || Array.isArray(p)) throw new Error("Invalid runtime policy");
	for (const key of ["maxResident", "maxBoots", "maxWorkMs", "drainMs"] as const) {
		if (p[key] !== undefined && (!Number.isSafeInteger(p[key]) || p[key]! < (key === "drainMs" ? 0 : 1)))
			throw new Error(`Invalid runtime policy ${key}`);
	}
	if (p.adaptiveConcurrency !== undefined && typeof p.adaptiveConcurrency !== "boolean")
		throw new Error("Invalid adaptive concurrency policy");
	if (p.drainMs !== undefined && p.maxWorkMs === undefined) throw new Error("Drain requires a work deadline");
}
/** Uses persisted creation time, never the controller's restart time. */
export function runtimePhase(createdAt: string, policy?: RuntimePolicy, now = Date.now()): "work" | "drain" | "stop" {
	validateRuntimePolicy(policy);
	if (policy?.maxWorkMs === undefined) return "work";
	const start = Date.parse(createdAt);
	if (!Number.isFinite(start)) throw new Error("Invalid persisted workflow start");
	return now < start + policy.maxWorkMs
		? "work"
		: now < start + policy.maxWorkMs + (policy.drainMs ?? 180000)
			? "drain"
			: "stop";
}

export function memoryFreePercent(platform: string, pressure: string, free: number, total: number): number | undefined {
	if (platform === "darwin") {
		const match = /memory free percentage:\s*(\d+)%/i.exec(pressure);
		const percent = match ? Number(match[1]) : NaN;
		return Number.isFinite(percent) && percent >= 0 && percent <= 100 ? percent : undefined;
	}
	return total > 0 && free >= 0 && free <= total ? (100 * free) / total : undefined;
}
export function concurrencyLimit(max: number, percent?: number): number {
	if (percent === undefined || percent < 15) return Math.min(max, 1);
	if (percent < 30) return Math.max(1, Math.floor(max / 2));
	return max;
}
const exec = promisify(execFile);
export async function readMemoryFreePercent(): Promise<number | undefined> {
	try {
		const text =
			process.platform === "darwin"
				? (await exec("/usr/bin/memory_pressure", ["-Q"], { timeout: 3000 })).stdout
				: "";
		return memoryFreePercent(process.platform, text, freemem(), totalmem());
	} catch {
		return undefined;
	}
}

export function sessionReadyForWork(session: {
	isStreaming?: boolean;
	isRunningTools?: boolean;
	isCompacting?: boolean;
	workerState?: string;
}): boolean {
	return (
		(!session.workerState || session.workerState === "ready") &&
		!session.isStreaming &&
		!session.isRunningTools &&
		!session.isCompacting
	);
}
