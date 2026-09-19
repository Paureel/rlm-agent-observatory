import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export type ResultValue = { value: JsonValue } | { source: "input" | "output"; path: string; pointer: string };
export type ResultRule =
	| { all: ResultRule[] }
	| { any: ResultRule[] }
	| { not: ResultRule }
	| { op: "eq" | "ne" | "lt" | "lte" | "gt" | "gte"; left: ResultValue; right: ResultValue }
	| { op: "truth"; value: ResultValue; rule: ResultRule };
export interface ResultContract {
	checks: Array<{ id: string; rule: ResultRule }>;
	maxAttempts?: number;
	summary?: { path: string; pointer: string };
}
interface Artifact {
	logicalPath: string;
	path: string;
}
function object(x: unknown): x is Record<string, unknown> {
	return !!x && typeof x === "object" && !Array.isArray(x);
}
function pointer(p: unknown): p is string {
	return typeof p === "string" && (p === "" || p.startsWith("/")) && !/~(?![01])/.test(p);
}
export function validateResultContract(
	contract: ResultContract | undefined,
	inputs: string[],
	outputs: string[],
): void {
	if (contract === undefined) return;
	if (
		!object(contract) ||
		!Array.isArray(contract.checks) ||
		!contract.checks.length ||
		contract.checks.length > 100 ||
		!Number.isInteger(contract.maxAttempts ?? 1) ||
		(contract.maxAttempts ?? 1) < 1 ||
		(contract.maxAttempts ?? 1) > 3
	)
		throw new Error("Invalid result contract");
	const value = (v: ResultValue): void => {
		if (!object(v)) throw new Error("Invalid result value");
		if ("value" in v) {
			if (v.value === undefined) throw new Error("Missing literal value");
			return;
		}
		if (
			!["input", "output"].includes(v.source) ||
			!pointer(v.pointer) ||
			!(v.source === "input" ? inputs : outputs).includes(v.path)
		)
			throw new Error("Result contract references an undeclared artifact or invalid pointer");
	};
	const rule = (r: ResultRule, depth = 0): void => {
		if (!object(r) || depth > 16) throw new Error("Invalid result rule");
		if ("all" in r || "any" in r) {
			const children = "all" in r ? r.all : r.any;
			if (!Array.isArray(children) || !children.length || children.length > 100)
				throw new Error("Empty or oversized result rule");
			for (const child of children) rule(child, depth + 1);
		} else if ("not" in r) rule(r.not, depth + 1);
		else if (r.op === "truth") {
			value(r.value);
			rule(r.rule, depth + 1);
		} else if (["eq", "ne", "lt", "lte", "gt", "gte"].includes(r.op)) {
			value(r.left);
			value(r.right);
		} else throw new Error("Unknown result rule");
	};
	const ids = new Set<string>();
	for (const c of contract.checks) {
		if (!c || typeof c.id !== "string" || !c.id || ids.has(c.id)) throw new Error("Invalid result check ID");
		ids.add(c.id);
		rule(c.rule);
	}
	if (contract.summary && (!outputs.includes(contract.summary.path) || !pointer(contract.summary.pointer)))
		throw new Error("Invalid result summary reference");
}
export async function checkResults(
	contract: ResultContract,
	inputs: Artifact[],
	outputs: Artifact[],
	summary: string,
): Promise<string[]> {
	const cache = new Map<string, unknown>();
	async function get(v: ResultValue): Promise<unknown> {
		if ("value" in v) return v.value;
		const candidates = (v.source === "input" ? inputs : outputs).filter((a) => a.logicalPath === v.path);
		if (candidates.length !== 1) throw new Error(`Missing or ambiguous ${v.source}: ${v.path}`);
		const artifact = candidates[0];
		if (!cache.has(artifact.path)) cache.set(artifact.path, JSON.parse(await readFile(artifact.path, "utf8")));
		let node = cache.get(artifact.path);
		for (const part of v.pointer === ""
			? []
			: v.pointer
					.slice(1)
					.split("/")
					.map((x) => x.replace(/~1/g, "/").replace(/~0/g, "~"))) {
			if (node === null || typeof node !== "object" || !Object.hasOwn(node, part))
				throw new Error(`Missing field ${v.path}#${v.pointer}`);
			node = (node as Record<string, unknown>)[part];
		}
		return node;
	}
	async function evaluate(r: ResultRule): Promise<boolean> {
		if ("all" in r) return (await Promise.all(r.all.map(evaluate))).every(Boolean);
		if ("any" in r) return (await Promise.all(r.any.map(evaluate))).some(Boolean);
		if ("not" in r) return !(await evaluate(r.not));
		if (r.op === "truth") return isDeepStrictEqual(await get(r.value), await evaluate(r.rule));
		const left = await get(r.left), right = await get(r.right);
		if (r.op === "eq" || r.op === "ne") {
			const equal = isDeepStrictEqual(left, right);
			return r.op === "eq" ? equal : !equal;
		}
		if (typeof left !== "number" || typeof right !== "number" || !Number.isFinite(left) || !Number.isFinite(right))
			throw new Error(`Numeric predicate ${r.op} requires finite numbers; missing is not zero`);
		switch (r.op) {
			case "lt": return left < right;
			case "lte": return left <= right;
			case "gt": return left > right;
			case "gte": return left >= right;
		}
	}
	const failures: string[] = [];
	for (const check of contract.checks) {
		try {
			if (!(await evaluate(check.rule))) failures.push(`${check.id}: contract mismatch`);
		} catch (error) {
			failures.push(`${check.id}: ${String(error)}`);
		}
	}
	if (contract.summary) {
		try {
			if ((await get({ source: "output", ...contract.summary })) !== summary)
				failures.push("Completion summary differs from saved summary");
		} catch (error) {
			failures.push(`Completion summary: ${String(error)}`);
		}
	}
	return failures;
}
