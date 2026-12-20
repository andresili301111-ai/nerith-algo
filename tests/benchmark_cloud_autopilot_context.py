"""Multi-scenario synthetic benchmark for Cloud Autopilot context compaction.

Run: python3 tests/benchmark_cloud_autopilot_context.py

This measures serialized request bytes and a rough bytes/3 token estimate only.
It does not call Cloudflare or measure billed Neurons.
"""
from __future__ import annotations

import copy
import json
import pathlib
import sys
from typing import Any

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results


def call(call_id: str, name: str) -> dict[str, Any]:
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": "{}"},
        }],
    }


def result(call_id: str, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "role": "tool",
        "tool_call_id": call_id,
        "content": json.dumps(payload, ensure_ascii=False),
    }


def _file_read(call_id: str, path: str, body: str, tool: str = "read_file") -> list[dict[str, Any]]:
    if tool == "read_files":
        payload = {"files": [{"path": path, "content": body}]}
    else:
        payload = {"path": path, "content": body}
    return [call(call_id, tool), result(call_id, payload)]


def _check(call_id: str, name: str, success: bool, output: str) -> list[dict[str, Any]]:
    return [
        call(call_id, "run_check"),
        result(call_id, {
            "check": name,
            "success": success,
            "exit_code": 0 if success else 1,
            "output": output,
        }),
    ]


def build_scenarios() -> dict[str, list[dict[str, Any]]]:
    repeated_source = "export const stable = true;\\n" * 900
    batch_source = "export function parse(input) { return input.trim(); }\\n" * 500
    check_log = "PASS: deterministic test output\\n" * 1_200
    failure_log = "ERROR: assertion failed; expected 42, got 41\\n" * 500

    repeated_reads: list[dict[str, Any]] = []
    for index in range(5):
        repeated_reads += _file_read(f"repeat-{index}", "src/stable.ts", repeated_source)

    batch_reads: list[dict[str, Any]] = []
    batch_reads += _file_read("batch-1", "src/parser.ts", batch_source, "read_files")
    batch_reads += _file_read("batch-2", "src/parser.ts", batch_source)

    successful_checks: list[dict[str, Any]] = []
    successful_checks += _check("unit-1", "unit", True, check_log)
    successful_checks += _check("unit-2", "unit", True, check_log + "SUMMARY: all passed\\n")
    successful_checks += _check("unit-3", "unit", True, check_log + "SUMMARY: all passed\\n")

    mixed_workflow: list[dict[str, Any]] = []
    mixed_workflow += _file_read("mix-read-1", "src/core.py", repeated_source)
    mixed_workflow += _file_read("mix-read-2", "src/core.py", repeated_source)
    mixed_workflow += _check("mix-fail", "typecheck", False, failure_log)
    mixed_workflow += _check("mix-pass", "typecheck", True, check_log)
    mixed_workflow += [call("mix-write-1", "write_file"),
                       result("mix-write-1", {"path": "out.txt", "written": True, "revision": 1})]
    mixed_workflow += [call("mix-write-2", "write_file"),
                       result("mix-write-2", {"path": "out.txt", "written": True, "revision": 2})]

    no_redundancy: list[dict[str, Any]] = []
    for index in range(4):
        no_redundancy += _file_read(
            f"unique-{index}", f"src/file_{index}.py",
            (f"# version {index}\\n" + ("unique content " * 400)),
        )
    no_redundancy += _check("negative-fail", "integration", False, failure_log)

    return {
        "repeated_file_reads": repeated_reads,
        "read_files_batch_then_read_file": batch_reads,
        "successive_successful_checks": successful_checks,
        "mixed_realistic_workflow": mixed_workflow,
        "negative_control_no_duplicates": no_redundancy,
    }


def _serialized_bytes(messages: list[dict[str, Any]]) -> int:
    return len(json.dumps(messages, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


def _quality_checks(
    scenario: str,
    original: list[dict[str, Any]],
    optimized: list[dict[str, Any]],
) -> dict[str, bool]:
    original_tools = {
        item.get("tool_call_id"): item
        for item in original
        if isinstance(item, dict) and item.get("role") == "tool"
    }
    optimized_tools = {
        item.get("tool_call_id"): item
        for item in optimized
        if isinstance(item, dict) and item.get("role") == "tool"
    }
    failed_logs_preserved = True
    for call_id, message in original_tools.items():
        try:
            before = json.loads(message.get("content", ""))
        except (ValueError, TypeError):
            continue
        if isinstance(before, dict) and before.get("success") is False:
            after_message = optimized_tools.get(call_id)
            try:
                after = json.loads(after_message.get("content", "")) if after_message else None
            except (ValueError, TypeError):
                after = None
            if after != before:
                failed_logs_preserved = False
                break

    latest_file_bodies_preserved = True
    latest_by_path: dict[str, str] = {}
    for message in original:
        if not isinstance(message, dict) or message.get("role") != "tool":
            continue
        try:
            payload = json.loads(message.get("content", ""))
        except (ValueError, TypeError):
            continue
        records = []
        if isinstance(payload, dict) and isinstance(payload.get("path"), str) and isinstance(payload.get("content"), str):
            records.append(payload)
        if isinstance(payload, dict) and isinstance(payload.get("files"), list):
            records.extend(
                row for row in payload["files"]
                if isinstance(row, dict) and isinstance(row.get("path"), str) and isinstance(row.get("content"), str)
            )
        for row in records:
            latest_by_path[row["path"]] = row["content"]
    for path, body in latest_by_path.items():
        found = False
        for message in optimized_tools.values():
            try:
                payload = json.loads(message.get("content", ""))
            except (ValueError, TypeError):
                continue
            candidates = []
            if isinstance(payload, dict):
                candidates.append(payload)
                if isinstance(payload.get("files"), list):
                    candidates.extend(payload["files"])
            if any(row.get("path") == path and row.get("content") == body
                   for row in candidates if isinstance(row, dict)):
                found = True
                break
        if not found:
            latest_file_bodies_preserved = False
            break

    return {
        "failed_logs_preserved": failed_logs_preserved,
        "latest_file_bodies_preserved": latest_file_bodies_preserved,
        "original_messages_unchanged": original == copy.deepcopy(original),
    }


def benchmark_scenarios() -> dict[str, Any]:
    reports: dict[str, Any] = {}
    for name, messages in build_scenarios().items():
        original_snapshot = copy.deepcopy(messages)
        compacted, stats = optimize_tool_results(messages)
        before = _serialized_bytes(messages)
        after = _serialized_bytes(compacted)
        reports[name] = {
            "request_bytes_before": before,
            "request_bytes_after": after,
            "request_bytes_saved": max(0, before - after),
            "estimated_tokens_before_bytes_div_3": (before + 2) // 3,
            "estimated_tokens_after_bytes_div_3": (after + 2) // 3,
            "estimated_tokens_saved": max(0, before - after) // 3,
            "optimizer": stats,
            "quality": {
                **_quality_checks(name, original_snapshot, compacted),
                "original_messages_unchanged": messages == original_snapshot,
            },
        }
    totals = {
        key: sum(item[key] for item in reports.values())
        for key in ("request_bytes_before", "request_bytes_after", "request_bytes_saved",
                    "estimated_tokens_before_bytes_div_3", "estimated_tokens_after_bytes_div_3",
                    "estimated_tokens_saved")
    }
    return {
        "synthetic": True,
        "scenario_count": len(reports),
        "scenarios": reports,
        "totals": totals,
        "billing_note": "Synthetic UTF-8 size estimates only; not Cloudflare provider usage or billed Neurons.",
    }


def main() -> None:
    print(json.dumps(benchmark_scenarios(), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
