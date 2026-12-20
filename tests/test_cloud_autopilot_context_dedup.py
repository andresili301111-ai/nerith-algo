"""Regression tests for tool-aware file dedup and safe check-log compaction."""
import json
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))
from context_optimizer import optimize_tool_results

BODY = "export const value = 1;\n" * 80


def call(call_id, name):
    return {"role": "assistant", "content": None, "tool_calls": [
        {"id": call_id, "type": "function", "function": {"name": name, "arguments": "{}"}}
    ]}


def result(call_id, payload):
    return {"role": "tool", "tool_call_id": call_id,
            "content": json.dumps(payload, ensure_ascii=False)}


def read_one(call_id, path, content=BODY):
    return [call(call_id, "read_file"),
            result(call_id, {"path": path, "content": content,
                             "sha256": __import__("hashlib").sha256(content.encode()).hexdigest(), "read_instance": call_id})]


def check(call_id, name, ok, output="log line\n" * 100):
    return [call(call_id, "run_check"),
            result(call_id, {"check": name, "success": ok,
                             "exit_code": 0 if ok else 1, "output": output, "run_instance": call_id})]


class ToolAwareFileDedupTests(unittest.TestCase):
    def test_repeated_same_file_body_is_compacted(self):
        messages = read_one("a", "src/a.ts") + read_one("b", "src/a.ts")
        optimized, stats = optimize_tool_results(messages)
        first = json.loads(optimized[1]["content"])
        second = json.loads(optimized[3]["content"])
        self.assertIn("identical file body", first["content"])
        self.assertEqual(second["content"], BODY)
        self.assertEqual(stats["file_duplicates"], 1)

    def test_changed_content_for_same_path_is_not_compacted(self):
        messages = read_one("a", "src/a.ts") + read_one("b", "src/a.ts", BODY + "// changed\n")
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["file_duplicates"], 0)

    def test_same_body_different_path_is_not_compacted(self):
        messages = read_one("a", "src/a.ts") + read_one("b", "src/b.ts")
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["file_duplicates"], 0)

    def test_unrelated_tool_with_path_and_content_is_untouched(self):
        messages = [
            call("a", "write_file"),
            result("a", {"path": "src/a.ts", "content": BODY, "sha256": "x", "write_instance": "first"}),
            call("b", "write_file"),
            result("b", {"path": "src/a.ts", "content": BODY, "sha256": "x", "write_instance": "second"}),
        ]
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["file_duplicates"], 0)

    def test_read_files_result_is_supported(self):
        messages = [
            call("a", "read_files"),
            result("a", {"files": [{"path": "src/a.ts", "content": BODY, "sha256": "x"}]}),
            *read_one("b", "src/a.ts"),
        ]
        optimized, stats = optimize_tool_results(messages)
        self.assertIn("identical file body", json.loads(optimized[1]["content"])["files"][0]["content"])
        self.assertEqual(json.loads(optimized[3]["content"])["content"], BODY)
        self.assertEqual(stats["file_duplicates"], 1)


class SafeCheckLogCompactionTests(unittest.TestCase):
    def test_failed_check_log_is_preserved_after_later_pass(self):
        messages = check("a", "build", False, "TS2322 error\n" * 100) + check("b", "build", True)
        optimized, stats = optimize_tool_results(messages)
        self.assertIn("TS2322 error", json.loads(optimized[1]["content"])["output"])
        self.assertEqual(stats["superseded_check_outputs"], 0)

    def test_earlier_success_log_can_be_compacted_after_later_pass(self):
        messages = check("a", "build", True) + check("b", "build", True)
        optimized, stats = optimize_tool_results(messages)
        self.assertIn("earlier successful log", json.loads(optimized[1]["content"])["output"])
        self.assertIn("log line", json.loads(optimized[3]["content"])["output"])
        self.assertEqual(stats["superseded_check_outputs"], 1)

    def test_failed_check_shaped_result_from_other_tool_is_untouched(self):
        messages = [
            call("a", "write_file"),
            result("a", {"check": "build", "success": False, "exit_code": 1, "output": "x" * 2000}),
            call("b", "write_file"),
            result("b", {"check": "build", "success": True, "exit_code": 0, "output": "y" * 2000}),
        ]
        optimized, stats = optimize_tool_results(messages)
        self.assertEqual(optimized, messages)
        self.assertEqual(stats["superseded_check_outputs"], 0)


if __name__ == "__main__":
    unittest.main()
