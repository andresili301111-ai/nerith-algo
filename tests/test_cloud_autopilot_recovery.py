from __future__ import annotations

import importlib.util
import tempfile
import unittest
from pathlib import Path

AGENT_PATH = Path(__file__).resolve().parents[1] / "scripts" / "cloud-autopilot" / "agent.py"
SPEC = importlib.util.spec_from_file_location("nerith_cloud_agent_recovery", AGENT_PATH)
assert SPEC and SPEC.loader
agent = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(agent)


class CloudAutopilotRecoveryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_root = agent.ROOT
        agent.ROOT = Path(self.temp_dir.name)
        (agent.ROOT / "src").mkdir()
        agent.WRITE_COUNT = 0
        agent.WRITTEN_BYTES = 0
        agent.READ_FILE_CACHE.clear()

    def tearDown(self) -> None:
        agent.ROOT = self.original_root
        self.temp_dir.cleanup()

    def test_normalizes_plain_text_and_text_block_payloads(self) -> None:
        self.assertEqual(agent.normalize_write_content("hello"), "hello")
        self.assertEqual(
            agent.normalize_write_content([
                {"type": "text", "text": "alpha"},
                {"type": "text", "text": "beta"},
            ]),
            "alphabeta",
        )
        self.assertEqual(agent.normalize_write_content({"type": "text", "text": "ok"}), "ok")

    def test_rejects_non_text_payload_without_stringifying_it(self) -> None:
        with self.assertRaisesRegex(ValueError, "plain UTF-8 text"):
            agent.normalize_write_content({"binary": "not source"})
        with self.assertRaisesRegex(ValueError, "mixed/non-text"):
            agent.normalize_write_content([
                {"type": "text", "text": "safe"},
                {"type": "image", "data": "opaque"},
            ])

    def test_identical_write_is_a_noop_and_does_not_consume_write_budget(self) -> None:
        path = agent.ROOT / "src" / "same.ts"
        path.write_text("const value = 1;\\n", encoding="utf-8")
        digest = __import__("hashlib").sha256(path.read_bytes()).hexdigest()
        agent.WRITE_COUNT = agent.MAX_WRITES
        agent.WRITTEN_BYTES = agent.MAX_TOTAL_WRITTEN
        result = agent.write_file({
            "path": "src/same.ts",
            "content": "const value = 1;\\n",
            "expected_sha256": digest,
        })
        self.assertTrue(result["unchanged"])
        self.assertEqual(result["bytes_written"], 0)
        self.assertEqual(agent.WRITE_COUNT, agent.MAX_WRITES)
        self.assertEqual(agent.WRITTEN_BYTES, agent.MAX_TOTAL_WRITTEN)

    def test_identical_edit_is_not_reported_as_a_source_change(self) -> None:
        path = agent.ROOT / "src" / "same-edit.ts"
        path.write_text("const value = 1;\\n", encoding="utf-8")
        digest = __import__("hashlib").sha256(path.read_bytes()).hexdigest()
        result = agent.edit_file({
            "path": "src/same-edit.ts",
            "old_text": "value = 1",
            "new_text": "value = 1",
            "expected_sha256": digest,
        })
        self.assertTrue(result["unchanged"])
        self.assertEqual(result["bytes_written"], 0)
        self.assertEqual(agent.WRITE_COUNT, 0)

    def test_write_file_recovers_text_block_and_preserves_hash_guard(self) -> None:
        path = agent.ROOT / "src" / "sample.ts"
        path.write_text("old", encoding="utf-8")
        digest = __import__("hashlib").sha256(b"old").hexdigest()
        result = agent.write_file({
            "path": "src/sample.ts",
            "content": [{"type": "text", "text": "new"}],
            "expected_sha256": digest,
        })
        self.assertEqual(path.read_text(encoding="utf-8"), "new")
        self.assertEqual(result["sha256"], __import__("hashlib").sha256(b"new").hexdigest())

    def test_write_recovery_hint_offers_one_safe_alternative(self) -> None:
        hint = agent.tool_recovery_hint("write_file", "ValueError", "Content must be UTF-8 text")
        self.assertIn("plain JSON string", hint)
        self.assertIn("stop", hint.lower())

    def test_security_block_is_never_suggested_to_bypass(self) -> None:
        hint = agent.tool_recovery_hint("write_file", "ValueError", "Potential secret in proposed content")
        self.assertIn("do not bypass", hint)
        self.assertIn("different safe text file", hint)



    def test_finish_requires_a_completed_plan_even_without_file_changes(self) -> None:
        with self.assertRaisesRegex(ValueError, "engineering plan tasks remain unfinished"):
            agent.finish({"summary": "Nothing changed."}, {"changed": [], "plan": []})

    def test_finish_requires_an_explicit_reason_when_no_files_changed(self) -> None:
        report = {"changed": [], "plan": [{"id": "audit", "status": "done"}]}
        with self.assertRaisesRegex(ValueError, "no_change_reason"):
            agent.finish({"summary": "No changes."}, report)
        reason = (
            "The inspected target already satisfies the requested behavior; "
            "no safe change can be justified without altering correct functionality."
        )
        result = agent.finish({"summary": "Audit completed.", "no_change_reason": reason}, report)
        self.assertTrue(result["finished"])
        self.assertEqual(report["no_change_reason"], reason)

    def test_successful_checks_alone_are_not_session_progress(self) -> None:
        self.assertFalse(agent.session_has_source_write_progress(0, 0))
        self.assertTrue(agent.session_has_source_write_progress(1, 0))
        self.assertFalse(agent.session_has_source_write_progress(2, 2))

    def test_edit_file_internal_read_does_not_consume_model_read_budget(self) -> None:
        path = agent.ROOT / "src" / "sample.ts"
        path.write_text("const value = 1;\\n", encoding="utf-8")
        digest = __import__("hashlib").sha256(path.read_bytes()).hexdigest()
        visible_reads = agent.FILE_READ_CALLS
        internal_reads = agent.INTERNAL_EDIT_READS
        result = agent.edit_file({
            "path": "src/sample.ts",
            "old_text": "value = 1",
            "new_text": "value = 2",
            "expected_sha256": digest,
        })
        self.assertEqual(path.read_text(encoding="utf-8"), "const value = 2;\\n")
        self.assertEqual(agent.FILE_READ_CALLS, visible_reads)
        self.assertEqual(agent.INTERNAL_EDIT_READS, internal_reads + 1)
        self.assertEqual(result["replacements"], 1)


if __name__ == "__main__":
    unittest.main()
