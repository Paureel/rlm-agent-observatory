"""Reusable adapter contracts. Validate provenance/interpretation; never invent scores.

An adapter owns its command handlers and authorization. These helpers do not
execute commands, open files, admit roles, or replace the native workflow gates.
"""
import copy
import math


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


class CommandContract:
    """Generate help and validate calls from the same bounded field definitions."""
    TYPES = {"string": lambda x: isinstance(x, str), "integer": lambda x: type(x) is int,
             "number": finite, "boolean": lambda x: type(x) is bool,
             "array": lambda x: isinstance(x, list), "object": lambda x: isinstance(x, dict)}

    def __init__(self, commands):
        self.commands = copy.deepcopy(commands)
        if not self.commands:
            raise ValueError("Declare at least one command")
        for action, spec in self.commands.items():
            if not isinstance(action, str) or not action or not isinstance(spec.get("fields"), dict):
                raise ValueError("Each command needs a name and fields")
            for name, rule in spec["fields"].items():
                if name == "action" or rule.get("type") not in self.TYPES:
                    raise ValueError("Invalid command field definition")
                if set(rule) - {"type", "required", "minItems", "maxItems", "minimum", "maximum", "description", "itemsType", "enum"}:
                    raise ValueError("Unsupported field constraint")
                if "itemsType" in rule and rule["itemsType"] not in self.TYPES:
                    raise ValueError("Invalid array item type")
            if "example" not in spec:
                raise ValueError("Each command requires a valid example")
            self.validate({"action": action, **spec["example"]})

    def help(self):
        return {action: {"description": spec.get("description", ""),
                         "fields": copy.deepcopy(spec["fields"]),
                         "example": {"action": action, **copy.deepcopy(spec["example"])}}
                for action, spec in self.commands.items()}

    def validate(self, command):
        if not isinstance(command, dict) or command.get("action") not in self.commands:
            raise ValueError("Use a documented action: " + ", ".join(self.commands))
        fields = self.commands[command["action"]]["fields"]
        errors = ["Unknown argument " + name for name in command if name not in fields and name != "action"]
        for name, rule in fields.items():
            if name not in command:
                if rule.get("required", True):
                    errors.append("Missing argument " + name)
                continue
            value = command[name]
            if not self.TYPES[rule["type"]](value):
                errors.append(name + " must be " + rule["type"])
                continue
            if "enum" in rule and not any(type(value) is type(x) and value == x for x in rule["enum"]):
                errors.append(name + " must be one of " + repr(rule["enum"]))
            if isinstance(value, list):
                if not rule.get("minItems", 0) <= len(value) <= rule.get("maxItems", float("inf")):
                    errors.append(name + " has an invalid item count")
                if "itemsType" in rule and any(not self.TYPES[rule["itemsType"]](x) for x in value):
                    errors.append(name + " has invalid item types")
            if finite(value) and not rule.get("minimum", -float("inf")) <= value <= rule.get("maximum", float("inf")):
                errors.append(name + " is outside its declared range")
        if errors:
            raise ValueError("; ".join(errors))
        return command


def cell_citation_errors(rows, cases, facts, observed_keys=("support", "oppose"),
                         unknown_keys=("unknown", "critical_fields")):
    """Aggregate row/field errors against raw cells; do not silently repair them."""
    by_id = {c["sample_id"]: c for c in cases}
    if len(by_id) != len(cases):
        raise ValueError("Duplicate source sample IDs")
    errors, seen = [], set()
    for row in rows:
        sid = row.get("sample_id")
        if not isinstance(sid, str) or sid not in by_id or sid in seen:
            errors.append(f"Invalid, extra or duplicate sample ID: {sid!r}")
            continue
        seen.add(sid)
        for key in observed_keys + unknown_keys:
            ids = row.get(key)
            if not isinstance(ids, list) or any(not isinstance(x, str) for x in ids) or len(set(ids)) != len(ids):
                errors.append(f"{sid}: {key} must contain unique fact IDs")
                continue
            for fid in ids:
                feature = facts.get(fid, {}).get("feature")
                cells = by_id[sid]["features"]
                if feature is None or feature not in cells:
                    errors.append(f"{sid}: {key} references unavailable fact {fid}")
                elif (cells[feature] is None) != (key in unknown_keys):
                    errors.append(f"{sid}: {key} cites {fid} ({feature}); raw value is {cells[feature]!r}")
    errors.extend(f"Missing sample: {sid}" for sid in sorted(set(by_id) - seen))
    return errors


def predicate_values(cells, predicates):
    """Named numeric predicates pin what terms such as 'low' actually mean.

    Callers must freeze this definition (including cutoff/source/unit) as a
    native input. A missing observation returns None, never False or zero.
    """
    out = {}
    compare = {"lt": lambda x, y: x < y, "lte": lambda x, y: x <= y,
               "gt": lambda x, y: x > y, "gte": lambda x, y: x >= y}
    for p in predicates:
        if (not isinstance(p.get("id"), str) or not p["id"] or p["id"] in out
                or p.get("op") not in compare or not finite(p.get("cutoff"))
                or not isinstance(p.get("unit"), str) or not p["unit"]
                or not isinstance(p.get("source_fact_id"), str) or not p["source_fact_id"]):
            raise ValueError("Predicate requires unique ID, operator, finite cutoff, unit and source fact ID")
        if p.get("field") not in cells:
            raise ValueError("Predicate field is missing from the packet")
        value = cells[p["field"]]
        if value is not None and not finite(value):
            raise ValueError("Numeric predicate observation must be finite or null")
        out[p["id"]] = None if value is None else compare[p["op"]](value, p["cutoff"])
    return out


def predicate_claim_errors(cells, predicates, claims):
    expected = predicate_values(cells, predicates)
    if not isinstance(claims, dict) or set(claims) != set(expected):
        return ["Claims must include exactly the frozen predicate IDs"]
    return [f"{key}: claimed {claims[key]!r}; frozen predicate evaluates to {value!r}"
            for key, value in expected.items() if type(claims[key]) is not type(value) or claims[key] != value]


def review_reasons(opinions, *, spread_threshold, source_conflicts=(), critical_missing=(),
                   directional_conflicts=(), review_directional_conflicts=False):
    """Distinguish material triggers from ordinary mixed heuristic directions.

    The caller must derive source conflicts/missingness from validated evidence,
    freeze this policy before inference and bind it to the admission task.
    Legacy undifferentiated `conflict` flags are deliberately not interpreted.
    """
    if not opinions or not finite(spread_threshold) or not 0 <= spread_threshold <= 1:
        raise ValueError("Require opinions and a finite threshold in [0,1]")
    scores = [o.get("score") for o in opinions]
    if any(not finite(s) or not 0 <= s <= 1 for s in scores):
        raise ValueError("All opinion scores must be finite and in [0,1]")
    reasons = []
    if max(scores) - min(scores) >= spread_threshold:
        reasons.append("prediction_disagreement")
    if source_conflicts:
        reasons.append("source_conflict")
    if critical_missing:
        reasons.append("critical_missing_evidence")
    if directional_conflicts and review_directional_conflicts:
        reasons.append("directional_conflict")
    return {"needs_review": bool(reasons), "reasons": reasons,
            "score_spread": max(scores) - min(scores),
            "directional_conflicts": list(directional_conflicts)}
