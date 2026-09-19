/** Facts retain field-level provenance; freshness alone never resolves a contradiction. */
export type EvidenceValue = string | number | boolean | null;
export interface FieldEvidence {
	id: string;
	entity: string;
	field: string;
	value: EvidenceValue;
	unit?: string;
	source: { id: string; type: string; url?: string };
	retrievedAt: string;
	artifact: {
		logicalPath: string;
		sha256: string;
		producerTaskId: string | null;
	};
	supersedes?: string[];
}
export interface FieldResolution {
	entity: string;
	field: string;
	status: "supported" | "unknown" | "conflict";
	value: EvidenceValue;
	evidenceIds: string[];
	excludedIds: string[];
	values: Array<{ value: EvidenceValue; unit?: string; evidenceIds: string[] }>;
}
export function validateFieldEvidence(value: unknown): FieldEvidence {
	if (!value || typeof value !== "object") throw new Error("Invalid field evidence");
	const e = value as FieldEvidence;
	if (
		![e.id, e.entity, e.field, e.source?.id, e.source?.type, e.artifact?.logicalPath].every(
			(s) => typeof s === "string" && s.length > 0 && s.length <= 1000,
		) ||
		!/^[a-f0-9]{64}$/.test(e.artifact.sha256) ||
		!Number.isFinite(Date.parse(e.retrievedAt)) ||
		!(
			e.value === null ||
			["string", "boolean"].includes(typeof e.value) ||
			(typeof e.value === "number" && Number.isFinite(e.value))
		) ||
		(e.unit !== undefined && typeof e.unit !== "string") ||
		(e.supersedes !== undefined &&
			(!Array.isArray(e.supersedes) || !e.supersedes.every((id) => typeof id === "string")))
	) {
		throw new Error("Invalid field evidence schema");
	}
	return e;
}
export function resolveFieldEvidence(
	records: readonly FieldEvidence[],
	entity: string,
	field: string,
	allowedSourceTypes?: readonly string[],
): FieldResolution {
	const all = records.filter((e) => e.entity === entity && e.field === field);
	const authorized = all.filter((e) => !allowedSourceTypes || allowedSourceTypes.includes(e.source.type));
	const superseded = new Set<string>();
	for (const e of authorized)
		for (const id of e.supersedes ?? []) {
			const old = authorized.find((v) => v.id === id);
			// Only a correction from the same source can replace its previous assertion.
			if (!old || old.source.id !== e.source.id || Date.parse(old.retrievedAt) >= Date.parse(e.retrievedAt)) {
				throw new Error(`Invalid evidence supersession: ${e.id} -> ${id}`);
			}
			superseded.add(id);
		}
	const active = authorized.filter((e) => !superseded.has(e.id));
	const groups = new Map<string, FieldResolution["values"][number]>();
	for (const e of active)
		if (e.value !== null) {
			const key = JSON.stringify([e.value, e.unit ?? null]);
			const group = groups.get(key) ?? {
				value: e.value,
				...(e.unit ? { unit: e.unit } : {}),
				evidenceIds: [],
			};
			group.evidenceIds.push(e.id);
			groups.set(key, group);
		}
	const values = [...groups.values()];
	return {
		entity,
		field,
		status: values.length > 1 ? "conflict" : values.length === 1 ? "supported" : "unknown",
		value: values.length === 1 ? values[0].value : null,
		evidenceIds: active.map((e) => e.id),
		excludedIds: all.filter((e) => !active.includes(e)).map((e) => e.id),
		values,
	};
}
