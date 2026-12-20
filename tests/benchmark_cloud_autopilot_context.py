"""Synthetic context-compaction benchmark; estimates are NOT provider billing data.

Run: python3 tests/benchmark_cloud_autopilot_context.py
"""
from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results


def call(call_id: str, name: str) -> dict:
    return {"role": "assistant", "content": None, "tool_calls": [
        {"id": call_id, "type": "function",
         "function": {"name": name, "arguments": "{}"}}
    ]}


def result(call_id: str, payload: dict) -> dict:
    return {"role": "tool", "tool_call_id": call_id,
            "content": json.dumps(payload, ensure_ascii=False)}


def main() -> None:
    file_body = "export const stable = true;\n" * 900
    check_log = "PASS: deterministic test output\n" * 1200
    messages = [
        call("read-1", "read_file"),
        result("read-1", {"path": "src/stable.ts", "content": file_body}),
        call("read-2", "read_file"),
        result("read-2", {"path": "src/stable.ts", "content": file_body}),
        call("check-1", "run_check"),
        result("check-1", {"check": "unit", "success": True,
                           "exit_code": 0, "output": check_log}),
    ]
    compacted, stats = optimize_tool_results(messages)
    before = len(json.dumps(messages, ensure_ascii=False, separators=(",", ":")).encode())
    after = len(json.dumps(compacted, ensure_ascii=False, separators=(",", ":")).encode())
    print(json.dumps({
        "synthetic": True,
        "request_bytes_before": before,
        "request_bytes_after": after,
        "request_bytes_saved": before - after,
        "estimated_tokens_before_bytes_div_3": (before + 2) // 3,
        "estimated_tokens_after_bytes_div_3": (after + 2) // 3,
        "estimated_tokens_saved": max(0, (before - after) // 3),
        "optimizer": stats,
        "billing_note": "This is a synthetic UTF-8 size estimate, not Cloudflare Neurons usage.",
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
