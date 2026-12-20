"""Deterministic, lossless prompt-context optimizations for NERITH.

Only exact duplicate tool outputs are collapsed. The newest identical result
remains verbatim in the same request, so the model still receives the complete
payload once. Original conversation messages are never mutated; checkpoints
continue to retain the full history.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any

DEFAULT_MIN_DUPLICATE_BYTES = 512


def _serialized_chars(messages: list[dict[str, Any]]) -> int:
    return len(json.dumps(messages, ensure_ascii=False, separators=(",", ":")))


def optimize_tool_results(
    messages: list[dict[str, Any]],
    *,
    min_bytes: int = DEFAULT_MIN_DUPLICATE_BYTES,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Replace earlier byte-identical tool messages with safe references.

    The last occurrence is kept verbatim. A replacement is emitted only when
    the exact same UTF-8 payload is still present later in this request.
    Non-tool messages, short outputs, near-duplicates and malformed entries
    are left untouched. This is intentionally lossless at request level.
    """
    stats = {
        "messages_before": len(messages) if isinstance(messages, list) else 0,
        "messages_after": len(messages) if isinstance(messages, list) else 0,
        "chars_before": 0,
        "chars_after": 0,
        "chars_saved": 0,
        "duplicate_tool_results": 0,
        "duplicate_bytes_saved": 0,
    }
    if not isinstance(messages, list):
        return messages, stats

    stats["chars_before"] = _serialized_chars(messages)
    last_occurrence: dict[str, int] = {}
    candidates: list[tuple[int, str, str, int, bool]] = []

    for index, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("role") != "tool":
            continue
        body = message.get("content")
        if not isinstance(body, str):
            continue
        encoded = body.encode("utf-8")
        if len(encoded) < min_bytes:
            continue
        # Canonicalize valid JSON so key order and insignificant whitespace
        # do not prevent safe duplicate detection. Keep exact text for others.
        normalized = False
        try:
            parsed = json.loads(body)
            canonical = json.dumps(
                parsed, ensure_ascii=False, sort_keys=True, separators=(",", ":")
            ).encode("utf-8")
            normalized = canonical != encoded
            digest = hashlib.sha256(b"json:" + canonical).hexdigest()
        except (ValueError, TypeError, RecursionError):
            digest = hashlib.sha256(b"text:" + encoded).hexdigest()
        raw_digest = hashlib.sha256(encoded).hexdigest()
        last_occurrence[digest] = index
        candidates.append((index, digest, raw_digest, len(encoded), normalized))

    replacements: dict[int, tuple[str, int, bool]] = {}
    for index, digest, raw_digest, byte_count, normalized in candidates:
        if last_occurrence[digest] != index:
            marker = (
                "[NERITH context optimizer: exact duplicate tool result; "
                f"the identical full result is retained later in this request; "
                f"sha256={raw_digest}; bytes={byte_count}]"
            )
            original = messages[index]["content"]
            saved = len(original.encode("utf-8")) - len(marker.encode("utf-8"))
            if saved > 0:
                replacements[index] = (marker, saved, normalized)

    if not replacements:
        stats["chars_after"] = stats["chars_before"]
        return messages, stats

    optimized = list(messages)
    for index, (marker, saved, normalized) in replacements.items():
        optimized[index] = {**messages[index], "content": marker}
        stats["duplicate_tool_results"] += 1
        stats["duplicate_bytes_saved"] += saved
        if normalized:
            stats["normalized_json_duplicates"] = stats.get("normalized_json_duplicates", 0) + 1

    stats["messages_after"] = len(optimized)
    stats["chars_after"] = _serialized_chars(optimized)
    if stats["chars_after"] >= stats["chars_before"]:
        # A transform that does not reduce the serialized request is reverted,
        # even if its UTF-8 byte count looked smaller (e.g. multibyte text).
        stats["messages_after"] = len(messages)
        stats["chars_after"] = stats["chars_before"]
        stats["duplicate_tool_results"] = 0
        stats["duplicate_bytes_saved"] = 0
        stats["normalized_json_duplicates"] = 0
        return messages, stats
    stats["chars_saved"] = stats["chars_before"] - stats["chars_after"]
    return optimized, stats
