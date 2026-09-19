import json
import unittest
from evidence_transport import paginate_evidence


class TransportTests(unittest.TestCase):
    def test_lossless_nested_unicode_and_oversized_document(self):
        inputs = {"sample.json": {"id": "case", "unknown": None, "flag": False},
                  "review.json": {"content": '😀"\\\n' * 30000},
                  "other.json": list(range(2000))}
        header = {"schema": {"score": "number"}, "sample_id": "case"}
        first = json.loads(paginate_evidence(header, inputs, max_chars=4096))
        restored, fragments = {}, {}
        for i in range(first["total_pages"]):
            raw = paginate_evidence(header, inputs, i, max_chars=4096)
            self.assertLessEqual(len(raw.encode()), 4096)
            page = json.loads(raw)
            self.assertEqual(page["sample_id"], "case")
            restored.update(page["inputs"])
            for part in page["input_fragments"]:
                fragments.setdefault(part["logical_path"], {})[part["part"]] = part["json_fragment"]
        restored.update({k: json.loads(''.join(v[i] for i in sorted(v))) for k, v in fragments.items()})
        self.assertEqual(restored, inputs)

    def test_invalid_cursor_and_unserializable_values_fail_closed(self):
        for page in [-1, True, .5, 99]:
            with self.assertRaises(ValueError):
                paginate_evidence({}, {"a": 1}, page)
        with self.assertRaises(ValueError):
            paginate_evidence({}, {"a": float("nan")})
        with self.assertRaises(ValueError):
            paginate_evidence({"schema": "x" * 60000}, {"a": 1})


if __name__ == "__main__":
    unittest.main()
