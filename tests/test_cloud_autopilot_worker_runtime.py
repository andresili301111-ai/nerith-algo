import json
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).parents[1]
SCRIPT_DIR = ROOT / "scripts" / "cloud-autopilot"
sys.path.insert(0, str(SCRIPT_DIR))

from worker_contracts import PatchProposal, WorkerTask, parse_unified_diff_paths, validate_patch
from worker_runtime import run_worker_batch


def unified_diff(path: str, old: str = "old", new: str = "new") -> str:
    return (
        f"diff --git a/{path} b/{path}\n"
        f"index 1234567..89abcde 100644\n"
        f"--- a/{path}\n"
        f"+++ b/{path}\n"
        "@@ -1 +1 @@\n"
        f"-{old}\n"
        f"+{new}\n"
    )


def worker_response(task_id: str, path: str) -> dict:
    return {"role": "assistant", "content": json.dumps({
        "task_id": task_id,
        "files": [path],
        "patch_text": unified_diff(path),
    })}


def review_response(verdict: str = "approve", findings=None) -> dict:
    return {"role": "assistant", "content": json.dumps({
        "verdict": verdict,
        "summary": "Independent review complete.",
        "findings": [] if findings is None else findings,
    })}


def assignment(task_id: str, path: str, context_path: str | None = None) -> dict:
    return {
        "task_id": task_id,
        "agent_id": "ide",
        "objective": f"Implement {task_id}.",
        "allowed_paths": ["src/features/ide/**"],
        "context_paths": [context_path or path],
        "depends_on": [],
    }


class WorkerRuntimeTests(unittest.TestCase):
    def run_batch(self, assignments, responses, apply_patch=None, rollback_patch=None, max_workers=2):
        calls = []
        applied = []
        rollbacks = []

        def invoke(role, messages, stage):
            calls.append((role.id, stage, messages))
            return responses(role, stage, len(calls))

        def read_context(paths):
            return "\n".join(f"FILE: {path}\nconst source = true;" for path in paths)

        def apply(proposal, task):
            applied.append((task.task_id, proposal.files))
            if apply_patch:
                return apply_patch(proposal, task, len(applied))
            return {"success": True}

        def rollback(proposal, task):
            rollbacks.append(task.task_id)
            if rollback_patch:
                return rollback_patch(proposal, task)
            return {"success": True}

        report = {}
        result = run_worker_batch(
            assignments,
            invoke=invoke,
            read_context=read_context,
            apply_patch=apply,
            rollback_patch=rollback,
            report=report,
            max_workers=max_workers,
        )
        return result, calls, applied, rollbacks, report

    def test_patch_only_worker_requires_both_independent_reviewers(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            if stage == "implementation":
                return worker_response("editor-task", path)
            return review_response()

        result, calls, applied, rollbacks, report = self.run_batch(
            [assignment("editor-task", path)], responses
        )
        self.assertEqual(result["status"], "applied_pending_checks")
        self.assertEqual([item[:2] for item in calls], [
            ("ide", "implementation"), ("qa", "review"), ("security", "review")
        ])
        self.assertEqual(applied, [("editor-task", (path,))])
        self.assertEqual(rollbacks, [])
        self.assertEqual(report["worker_execution"]["applied_files"], [path])

    def test_rejects_patch_when_qa_or_security_does_not_approve(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            if stage == "implementation":
                return worker_response("editor-task", path)
            return review_response("reject", ["A required regression test is missing."]) if role.id == "qa" else review_response()

        result, calls, applied, rollbacks, report = self.run_batch(
            [assignment("editor-task", path)], responses
        )
        self.assertEqual(result["status"], "review_rejected")
        self.assertEqual(applied, [])
        self.assertEqual(rollbacks, [])
        self.assertEqual({item[0] for item in calls}, {"ide", "qa", "security"})

    def test_rejects_worker_tool_calls_and_malformed_json(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            return {"role": "assistant", "tool_calls": [{"id": "x"}], "content": "{}"}

        result, *_ = self.run_batch([assignment("editor-task", path)], responses)
        self.assertEqual(result["status"], "worker_rejected")
        self.assertEqual(result["tasks"][0]["status"], "rejected")

    def test_rejects_malformed_worker_json(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            return {"role": "assistant", "content": "not-json"}

        result, *_ = self.run_batch([assignment("editor-task", path)], responses)
        self.assertEqual(result["status"], "worker_rejected")

    def test_rejects_duplicate_worker_json_keys(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            content = '{"task_id":"editor-task","task_id":"other","files":' + json.dumps([path]) + ',"patch_text":' + json.dumps(unified_diff(path)) + '}'
            return {"role": "assistant", "content": content}
        result, *_ = self.run_batch([assignment("editor-task", path)], responses)
        self.assertEqual(result["status"], "worker_rejected")

    def test_rejects_duplicate_reviewer_verdict_keys(self):
        from worker_runtime import _parse_review
        message = {"role": "assistant", "content": '{"verdict":"reject","verdict":"approve","summary":"ambiguous","findings":[]}'}
        result = _parse_review(message, "qa")
        self.assertEqual(result["verdict"], "reject")
        self.assertTrue(result["findings"])

    def test_rejects_truncated_reviewer_even_when_partial_json_looks_approving(self):
        from worker_runtime import _parse_review
        message = {
            "role": "assistant",
            "content": json.dumps({"verdict": "approve", "summary": "Looks good.", "findings": []}),
            "_nerith_finish_reason": "length",
        }
        result = _parse_review(message, "security")
        self.assertEqual(result["verdict"], "reject")
        self.assertIn("truncated reviewer response", result["findings"])

    def test_rejects_unhashable_task_or_agent_identifiers_before_dispatch(self):
        invalid_task = assignment("editor-task", "src/features/ide/editor.ts")
        invalid_task["task_id"] = []
        with self.assertRaisesRegex(ValueError, "bounded non-empty"):
            self.run_batch([invalid_task], lambda *args: self.fail("model must not be called"))

        invalid_agent = assignment("editor-task", "src/features/ide/editor.ts")
        invalid_agent["agent_id"] = []
        with self.assertRaisesRegex(ValueError, "bounded non-empty"):
            self.run_batch([invalid_agent], lambda *args: self.fail("model must not be called"))

    def test_rejects_nonstandard_json_constants_in_worker_response(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            return {"role": "assistant", "content": '{"task_id":NaN,"files":[],"patch_text":""}'}
        result, *_ = self.run_batch([assignment("editor-task", path)], responses)
        self.assertEqual(result["status"], "worker_rejected")

    def test_rejects_scope_violation_before_any_model_call(self):
        invalid = assignment("editor-task", "src/features/backtesting/engine.ts")
        invalid["allowed_paths"] = ["src/features/backtesting/**"]
        calls = []

        with self.assertRaisesRegex(ValueError, "cannot write scope"):
            self.run_batch([invalid], lambda *args: calls.append(args))
        self.assertEqual(calls, [])

    def test_rejects_context_reads_outside_approved_repository_roots(self):
        invalid = assignment("editor-task", "src/features/ide/editor.ts",
                             context_path=".github/workflows/cloud-autopilot.yml")
        calls = []
        with self.assertRaisesRegex(ValueError, "approved src/tests/docs roots"):
            self.run_batch([invalid], lambda *args: calls.append(args))
        self.assertEqual(calls, [])

    def test_rejects_context_path_traversal_before_any_model_call(self):
        invalid = assignment("editor-task", "src/features/ide/editor.ts",
                             context_path="src/../../.env")
        calls = []
        with self.assertRaisesRegex(ValueError, "approved src/tests/docs roots"):
            self.run_batch([invalid], lambda *args: calls.append(args))
        self.assertEqual(calls, [])

    def test_rejects_declared_diff_path_mismatch(self):
        path = "src/features/ide/editor.ts"
        def responses(role, stage, index):
            if stage == "implementation":
                payload = {
                    "task_id": "editor-task",
                    "files": [path],
                    "patch_text": unified_diff("src/features/ide/other.ts"),
                }
                return {"role": "assistant", "content": json.dumps(payload)}
            return review_response()

        result, *_ = self.run_batch([assignment("editor-task", path)], responses)
        self.assertEqual(result["status"], "worker_rejected")
        self.assertEqual(result["applied_files"], [])

    def test_failed_apply_rolls_back_prior_success_and_reports_empty_applied_set(self):
        first = "src/features/ide/editor/first.ts"
        second = "src/features/ide/tabs/second.ts"
        def responses(role, stage, index):
            if stage == "implementation":
                return worker_response("task-1" if index == 1 else "task-2", first if index == 1 else second)
            return review_response()

        first_task = assignment("task-1", first)
        second_task = assignment("task-2", second)
        first_task["allowed_paths"] = ["src/features/ide/editor/**"]
        second_task["allowed_paths"] = ["src/features/ide/tabs/**"]
        tasks = [first_task, second_task]
        result, calls, applied, rollbacks, report = self.run_batch(
            tasks,
            responses,
            apply_patch=lambda proposal, task, count: {"success": count == 1},
        )
        self.assertEqual(result["status"], "apply_failed")
        self.assertEqual(rollbacks, ["task-1"])
        self.assertEqual(result["applied_files"], [])
        self.assertEqual(result["tasks"][0]["status"], "rolled_back")

    def test_patch_parser_rejects_windows_paths_and_renames(self):
        for path in ("C:/src/features/ide/editor.ts", "../src/features/ide/editor.ts"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                parse_unified_diff_paths(unified_diff(path))

        rename = (
            "diff --git a/src/features/ide/old.ts b/src/features/ide/new.ts\n"
            "--- a/src/features/ide/old.ts\n"
            "+++ b/src/features/ide/new.ts\n"
            "@@ -1 +1 @@\n-old\n+new\n"
        )
        with self.assertRaisesRegex(ValueError, "renames"):
            parse_unified_diff_paths(rename)

    def test_patch_parser_rejects_deletions_and_executable_file_modes(self):
        deleted = (
            "diff --git a/src/features/ide/editor.ts b/src/features/ide/editor.ts\n"
            "deleted file mode 100644\n"
            "--- a/src/features/ide/editor.ts\n"
            "+++ /dev/null\n"
            "@@ -1 +0,0 @@\n-old\n"
        )
        with self.assertRaisesRegex(ValueError, "deletions"):
            parse_unified_diff_paths(deleted)

        executable = (
            "diff --git a/src/features/ide/run.sh b/src/features/ide/run.sh\n"
            "new file mode 100755\n"
            "--- /dev/null\n"
            "+++ b/src/features/ide/run.sh\n"
            "@@ -0,0 +1 @@\n"
            "+echo unsafe\n"
        )
        with self.assertRaises(ValueError):
            parse_unified_diff_paths(executable)


    def test_empty_worker_response_is_recorded_without_aborting_agent(self):
        path = "src/features/ide/editor.ts"
        result, calls, applied, rollbacks, report = self.run_batch(
            [assignment("empty-task", path)],
            lambda *args: {"role": "assistant", "content": ""},
        )
        self.assertEqual(result["status"], "worker_rejected")
        self.assertEqual(result["tasks"][0]["status"], "rejected")
        self.assertIn("empty or oversized", result["tasks"][0]["error"])
        self.assertEqual(applied, [])
        self.assertEqual(rollbacks, [])
        self.assertEqual(report["worker_execution"]["status"], "worker_rejected")

    def test_truncated_worker_response_is_recorded_without_applying_patch(self):
        path = "src/features/ide/editor.ts"
        message = worker_response("truncated-task", path)
        message["_nerith_finish_reason"] = "length"
        result, calls, applied, rollbacks, report = self.run_batch(
            [assignment("truncated-task", path)],
            lambda *args: message,
        )
        self.assertEqual(result["status"], "worker_rejected")
        self.assertIn("truncated", result["tasks"][0]["error"])
        self.assertEqual(applied, [])
        self.assertEqual(rollbacks, [])


    def test_provider_quota_exceptions_are_not_swallowed_as_worker_failures(self):
        path = "src/features/ide/editor.ts"
        class QuotaExhausted(RuntimeError):
            pass
        with self.assertRaisesRegex(QuotaExhausted, "quota"):
            self.run_batch(
                [assignment("quota-task", path)],
                lambda *args: (_ for _ in ()).throw(QuotaExhausted("quota reached")),
            )

if __name__ == "__main__":
    unittest.main()
