"""Deterministic, tool-aware prompt-context compaction for NERITH.

Only results tied to known tool calls are eligible. File-body compaction is
restricted to read_file/read_files. Check-log compaction is restricted to
run_check and never removes failed-run logs. Original messages/checkpoints are
never mutated.
"""
from __future__ import annotations

import hashlib
import json
from typing import Any

DEFAULT_MIN_DUPLICATE_BYTES = 512
FILE_TOOLS = {"read_file", "read_files"}
CHECK_TOOL = "run_check"


def _serialized_chars(messages: list[dict[str, Any]]) -> int:
    return len(json.dumps(messages, ensure_ascii=False, separators=(",", ":")))


def _tool_names_by_call_id(messages: list[dict[str, Any]]) -> dict[str, str]:
    """Resolve tool result IDs to the assistant function that requested them.

    Ambiguous IDs are deliberately excluded rather than guessed.
    """
    names: dict[str, str] = {}
    ambiguous: set[str] = set()
    for message in messages:
        if not isinstance(message, dict) or message.get("role") != "assistant":
            continue
        calls = message.get("tool_calls")
        if not isinstance(calls, list):
            continue
        for call in calls:
            if not isinstance(call, dict) or not isinstance(call.get("function"), dict):
                continue
            call_id = call.get("id")
            name = call["function"].get("name")
            if not isinstance(call_id, str) or not call_id or not isinstance(name, str) or not name:
                continue
            if call_id in names and names[call_id] != name:
                ambiguous.add(call_id)
            else:
                names[call_id] = name
    for call_id in ambiguous:
        names.pop(call_id, None)
    return names


def _tool_name(message: Any, names: dict[str, str]) -> str | None:
    if not isinstance(message, dict) or message.get("role") != "tool":
        return None
    call_id = message.get("tool_call_id")
    return names.get(call_id) if isinstance(call_id, str) else None


def _tool_json(message: Any) -> tuple[Any, dict | None]:
    if not isinstance(message, dict) or message.get("role") != "tool":
        return message, None
    body = message.get("content")
    if not isinstance(body, str):
        return message, None
    try:
        parsed = json.loads(body)
    except (ValueError, TypeError, RecursionError):
        return message, None
    return message, parsed if isinstance(parsed, dict) else None


def _file_records(parsed: dict, tool_name: str) -> list[dict]:
    if tool_name == "read_file":
        if (isinstance(parsed.get("path"), str) and isinstance(parsed.get("content"), str)
                and not parsed.get("error")):
            return [parsed]
        return []
    if tool_name == "read_files":
        files = parsed.get("files")
        if isinstance(files, list):
            return [item for item in files if isinstance(item, dict)
                    and isinstance(item.get("path"), str)
                    and isinstance(item.get("content"), str)
                    and not item.get("error")]
    return []


def _content_key(record: dict) -> tuple[str, str]:
    digest = hashlib.sha256(record["content"].encode("utf-8")).hexdigest()
    return record["path"], digest


def dedupe_file_contents(
    messages: list[dict[str, Any]], names: dict[str, str], *,
    min_bytes: int = DEFAULT_MIN_DUPLICATE_BYTES,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Compact repeated exact file bodies only when produced by read_file/read_files."""
    stats = {"file_duplicates": 0, "file_duplicate_bytes_saved": 0}
    parsed_by_index: dict[int, dict] = {}
    last_seen: dict[tuple[str, str], tuple[int, int]] = {}
    for index, message in enumerate(messages):
        tool_name = _tool_name(message, names)
        if tool_name not in FILE_TOOLS:
            continue
        _, parsed = _tool_json(message)
        if parsed is None:
            continue
        records = _file_records(parsed, tool_name)
        if not records:
            continue
        parsed_by_index[index] = parsed
        for position, record in enumerate(records):
            if len(record["content"].encode("utf-8")) >= min_bytes:
                last_seen[_content_key(record)] = (index, position)
    if not parsed_by_index:
        return messages, stats

    optimized = list(messages)
    for index, parsed in parsed_by_index.items():
        tool_name = _tool_name(messages[index], names)
        changed = False
        for position, record in enumerate(_file_records(parsed, tool_name or "")):
            body = record["content"]
            size = len(body.encode("utf-8"))
            if size < min_bytes:
                continue
            key = _content_key(record)
            if last_seen.get(key) == (index, position):
                continue
            marker = ("[NERITH context optimizer: identical file body retained in a later "
                      f"{tool_name} result; sha256={key[1]}; bytes={size}]")
            marker_size = len(marker.encode("utf-8"))
            if marker_size >= size:
                continue
            record["content"] = marker
            changed = True
            stats["file_duplicates"] += 1
            stats["file_duplicate_bytes_saved"] += size - marker_size
        if changed:
            optimized[index] = {**messages[index], "content": json.dumps(parsed, ensure_ascii=False)}
    return optimized, stats


def collapse_superseded_checks(
    messages: list[dict[str, Any]], names: dict[str, str], *,
    min_bytes: int = DEFAULT_MIN_DUPLICATE_BYTES,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Compact only earlier successful run_check logs; preserve every failed log."""
    stats = {"superseded_check_outputs": 0, "superseded_check_bytes_saved": 0}
    runs: list[tuple[int, dict]] = []
    for index, message in enumerate(messages):
        if _tool_name(message, names) != CHECK_TOOL:
            continue
        _, parsed = _tool_json(message)
        if (parsed is not None and isinstance(parsed.get("check"), str)
                and isinstance(parsed.get("success"), bool)
                and isinstance(parsed.get("output"), str)):
            runs.append((index, parsed))
    last_pass: dict[str, int] = {}
    for index, parsed in runs:
        if parsed["success"] is True:
            last_pass[parsed["check"]] = index
    optimized = list(messages)
    for index, parsed in runs:
        # Never discard diagnostic evidence from a failed run.
        if parsed["success"] is not True:
            continue
        later_pass = last_pass.get(parsed["check"])
        if later_pass is None or later_pass <= index:
            continue
        size = len(parsed["output"].encode("utf-8"))
        if size < min_bytes:
            continue
        marker = ("[NERITH context optimizer: earlier successful log superseded by a later "
                  f"passing {parsed['check']} check; bytes={size}]")
        marker_size = len(marker.encode("utf-8"))
        if marker_size >= size:
            continue
        parsed["output"] = marker
        optimized[index] = {**messages[index], "content": json.dumps(parsed, ensure_ascii=False)}
        stats["superseded_check_outputs"] += 1
        stats["superseded_check_bytes_saved"] += size - marker_size
    return optimized, stats



def compact_successful_check_outputs(
    messages: list[dict[str, Any]], names: dict[str, str], *,
    max_chars: int = 14_000,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Bound successful check logs in the request copy; preserve head, tail and metadata.

    Failed check output is never truncated. The durable conversation/checkpoint keeps
    the original messages because optimize_tool_results works on copied messages.
    """
    stats = {"successful_check_outputs_truncated": 0, "successful_check_chars_saved": 0}
    if not isinstance(max_chars, int) or isinstance(max_chars, bool) or max_chars < 256:
        raise ValueError("max_chars must be an integer >= 256")
    optimized = list(messages)
    for index, message in enumerate(messages):
        if _tool_name(message, names) != CHECK_TOOL:
            continue
        _, parsed = _tool_json(message)
        if (parsed is None or parsed.get("success") is not True
                or not isinstance(parsed.get("output"), str)):
            continue
        output = parsed["output"]
        if len(output) <= max_chars:
            continue
        # Keep useful beginning and ending context, including final summaries.
        head_size = max_chars // 2
        tail_size = max_chars - head_size
        marker = (
            f"\n[NERITH context optimizer: omitted {len(output) - max_chars} "
            "characters from the middle of a successful check log]\n"
        )
        retained_budget = max(0, max_chars - len(marker))
        head_size = retained_budget // 2
        tail_size = retained_budget - head_size
        compacted = output[:head_size] + marker + output[-tail_size:]
        if len(compacted) >= len(output):
            continue
        parsed["output"] = compacted
        optimized[index] = {**message, "content": json.dumps(parsed, ensure_ascii=False)}
        stats["successful_check_outputs_truncated"] += 1
        stats["successful_check_chars_saved"] += len(output) - len(compacted)
    return optimized, stats

def optimize_tool_results(
    messages: list[dict[str, Any]],
    *,
    min_bytes: int = DEFAULT_MIN_DUPLICATE_BYTES,
    dedupe_files: bool = True,
    collapse_checks: bool = True,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    stats = {
        "messages_before": len(messages) if isinstance(messages, list) else 0,
        "messages_after": len(messages) if isinstance(messages, list) else 0,
        "chars_before": 0, "chars_after": 0, "chars_saved": 0,
        "duplicate_tool_results": 0, "duplicate_bytes_saved": 0,
        "normalized_json_duplicates": 0,
        "file_duplicates": 0, "file_duplicate_bytes_saved": 0,
        "superseded_check_outputs": 0, "superseded_check_bytes_saved": 0,\n        "successful_check_outputs_truncated": 0, "successful_check_chars_saved": 0,
    }
    if not isinstance(messages, list):
        return messages, stats
    stats["chars_before"] = _serialized_chars(messages)
    names = _tool_names_by_call_id(messages)

    # Generic deduplication is scoped to the same known tool, not merely equal JSON.
    last_occurrence: dict[tuple[str, str], int] = {}
    candidates: list[tuple[int, tuple[str, str], str, int, bool]] = []
    for index, message in enumerate(messages):
        tool_name = _tool_name(message, names)
        if tool_name is None:
            continue
        body = message.get("content")
        if not isinstance(body, str):
            continue
        encoded = body.encode("utf-8")
        if len(encoded) < min_bytes:
            continue
        normalized = False
        try:
            parsed = json.loads(body)
            canonical = json.dumps(parsed, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
            normalized = canonical != encoded
            digest = hashlib.sha256(b"json:" + canonical).hexdigest()
        except (ValueError, TypeError, RecursionError):
            digest = hashlib.sha256(b"text:" + encoded).hexdigest()
        raw_digest = hashlib.sha256(encoded).hexdigest()
        key = (tool_name, digest)
        last_occurrence[key] = index
        candidates.append((index, key, raw_digest, len(encoded), normalized))

    optimized = list(messages)
    for index, key, raw_digest, byte_count, normalized in candidates:
        if last_occurrence[key] != index:
            marker = ("[NERITH context optimizer: exact duplicate result from the same tool; "
                      f"identical full result retained later; sha256={raw_digest}; bytes={byte_count}]")
            original = messages[index]["content"]
            saved = len(original.encode("utf-8")) - len(marker.encode("utf-8"))
            if saved > 0:
                optimized[index] = {**messages[index], "content": marker}
                stats["duplicate_tool_results"] += 1
                stats["duplicate_bytes_saved"] += saved
                if normalized:
                    stats["normalized_json_duplicates"] += 1

    if dedupe_files:
        optimized, file_stats = dedupe_file_contents(optimized, names, min_bytes=min_bytes)
        stats.update(file_stats)
    if collapse_checks:
        optimized, check_stats = collapse_superseded_checks(optimized, names, min_bytes=min_bytes)
        stats.update(check_stats)

    optimized, success_stats = compact_successful_check_outputs(optimized, names)
    stats.update(success_stats)

    stats["chars_after"] = _serialized_chars(optimized)
    if stats["chars_after"] >= stats["chars_before"]:
        stats["chars_after"] = stats["chars_before"]
        stats["messages_after"] = len(messages)
        for key in ("duplicate_tool_results", "duplicate_bytes_saved", "normalized_json_duplicates",
                    "file_duplicates", "file_duplicate_bytes_saved", "superseded_check_outputs",
                    "superseded_check_bytes_saved", "successful_check_outputs_truncated",\n                    "successful_check_chars_saved"):
            stats[key] = 0
        return messages, stats
    stats["messages_after"] = len(optimized)
    stats["chars_saved"] = stats["chars_before"] - stats["chars_after"]
    return optimized, stats
