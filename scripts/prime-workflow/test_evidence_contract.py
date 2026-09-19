import unittest
from evidence_contract import CommandContract, cell_citation_errors, predicate_values, predicate_claim_errors, review_reasons


class EvidenceContractTest(unittest.TestCase):
    def test_help_and_validation_share_the_schema(self):
        c = CommandContract({"facts": {"fields": {"features": {"type": "array", "itemsType": "string", "maxItems": 2, "minItems": 1}}, "example": {"features": ["F1"]}},
                             "submit": {"fields": {"data": {"type": "object"}}, "example": {"data": {"summary": "Example"}}}})
        for help in c.help().values():
            c.validate(help["example"])
        for command in [{"action": "facts", "fact_ids": ["F1"]}, {"action": "facts", "features": ["F1", "F2", "F3"]}, {"action": "submit", "result": {}}]:
            with self.assertRaises(ValueError):
                c.validate(command)

    def test_invalid_example_or_unknown_constraint_fails_at_startup(self):
        with self.assertRaises(ValueError):
            CommandContract({"read": {"fields": {"page": {"type": "integer", "minimum": 0}}, "example": {"page": -1}}})
        with self.assertRaises(ValueError):
            CommandContract({"read": {"fields": {"page": {"type": "integer", "ignoredConstraint": 1}}, "example": {"page": 0}}})

    def test_all_bad_rows_and_fields_are_reported_without_changes(self):
        cases = [{"sample_id": "s1", "features": {"x": None, "y": 3}}, {"sample_id": "s2", "features": {"x": 0, "y": None}}]
        facts = {"F1": {"feature": "x"}, "F2": {"feature": "y"}}
        rows = [{"sample_id": sid, "support": [fid], "oppose": [], "unknown": [other], "critical_fields": []}
                for sid, fid, other in [("s1", "F1", "F2"), ("s2", "F2", "F1")]]
        errors = cell_citation_errors(rows, cases, facts)
        self.assertEqual(len(errors), 4)
        self.assertTrue(all(any(sid in e for e in errors) for sid in ["s1", "s2"]))
        self.assertIsNone(cases[0]["features"]["x"])
        self.assertIn("Missing sample", cell_citation_errors(rows[:1], cases, facts)[-1])

    def test_explicit_quartile_vs_median_cannot_be_confused(self):
        predicates = [{"id": name, "field": "x", "op": "lte", "cutoff": cut, "unit": "scaled", "source_fact_id": "F1"}
                      for name, cut in [("low_quartile", -1), ("below_median", 0)]]
        self.assertEqual(predicate_values({"x": -.4}, predicates), {"low_quartile": False, "below_median": True})
        self.assertEqual(len(predicate_claim_errors({"x": -.4}, predicates, {"low_quartile": True, "below_median": True})), 1)
        self.assertEqual(predicate_values({"x": None}, predicates), {"low_quartile": None, "below_median": None})
        for value in [False, "-0.4", float("nan")]:
            with self.assertRaises(ValueError):
                predicate_values({"x": value}, predicates)
        with self.assertRaises(ValueError):
            predicate_values({}, predicates)

    def test_typed_review_policy_does_not_escalate_every_mixed_direction(self):
        opinions = [{"score": .41, "conflict": True}, {"score": .43, "conflict": True}]
        q = review_reasons(opinions, spread_threshold=.3, directional_conflicts=["two heuristics point differently"])
        self.assertFalse(q["needs_review"])
        self.assertEqual(q["directional_conflicts"], ["two heuristics point differently"])
        q = review_reasons(opinions, spread_threshold=.3, source_conflicts=["two measured values"], critical_missing=["required field"])
        self.assertEqual(q["reasons"], ["source_conflict", "critical_missing_evidence"])
        self.assertTrue(review_reasons([{"score": .1}, {"score": .8}], spread_threshold=.3)["needs_review"])
        self.assertTrue(review_reasons(opinions, spread_threshold=.3, directional_conflicts=["x"], review_directional_conflicts=True)["needs_review"])
        with self.assertRaises(ValueError):
            review_reasons([{"score": float("nan")}], spread_threshold=.3)


if __name__ == "__main__":
    unittest.main()
