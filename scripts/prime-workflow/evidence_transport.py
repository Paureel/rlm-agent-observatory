"""Lossless evidence pages for adapters using size-limited tool transports.

This module only packages supplied evidence. It does not read files, filter
scientific content, choose conclusions, or change native completion contracts.
"""
import json


def encode(value):
    return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))


def paginate_evidence(header, inputs, page=0, max_chars=60000):
    if type(page) is not int or page < 0:
        raise ValueError("Evidence page must be a nonnegative integer")
    if type(max_chars) is not int or not 1024 <= max_chars <= 60000:
        raise ValueError("Evidence page limit must be between 1024 and 60000")
    if not isinstance(inputs, dict) or any(not isinstance(p, str) for p in inputs):
        raise ValueError("Evidence inputs must map logical paths to JSON values")
    # Reserve room for page counters, path names and JSON framing. ASCII JSON
    # means the character bound also bounds the UTF-8 stdout byte count.
    envelope = {**header, "page": 0, "total_pages": 0}
    budget = max_chars - len(encode(envelope)) - 512
    if budget < 512:
        raise ValueError("Evidence metadata exceeds the page budget")
    pages = []
    current = {"inputs": {}, "input_fragments": []}
    for path, value in inputs.items():
        trial = {"inputs": {path: value}, "input_fragments": []}
        if len(encode(trial)) > budget:
            if current["inputs"]:
                pages.append(current)
                current = {"inputs": {}, "input_fragments": []}
            overhead = len(encode({"logical_path": path, "part": 0, "parts": 0, "json_fragment": ""})) + 128
            width = (budget - overhead) // 2  # JSON string escaping can double size.
            if width < 1:
                raise ValueError("Evidence logical path exceeds the page budget")
            raw = encode(value)
            chunks = [raw[i:i + width] for i in range(0, len(raw), width)]
            pages.extend({"inputs": {}, "input_fragments": [{"logical_path": path, "part": i,
                         "parts": len(chunks), "json_fragment": chunk}]} for i, chunk in enumerate(chunks))
        else:
            trial = {"inputs": {**current["inputs"], path: value}, "input_fragments": []}
            if current["inputs"] and len(encode(trial)) > budget:
                pages.append(current)
                current = {"inputs": {}, "input_fragments": []}
            current["inputs"][path] = value
    if current["inputs"] or not pages:
        pages.append(current)
    if page >= len(pages):
        raise ValueError(f"Evidence page must be less than {len(pages)}")
    response = encode({**header, "page": page, "total_pages": len(pages), **pages[page]})
    if len(response) > max_chars:
        raise ValueError("Evidence response exceeds its declared transport budget")
    return response
