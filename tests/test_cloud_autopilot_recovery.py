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
