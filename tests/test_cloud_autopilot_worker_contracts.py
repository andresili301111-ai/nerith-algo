import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).parents[1]
sys.path.insert(0, str(ROOT / "scripts" / "cloud-autopilot"))
from worker_contracts import PatchProposal, WorkerTask, find_patch_conflicts, validate_patch, validate_task_graph

class WorkerContractTests(unittest.TestCase):
    def test_accepts_disjoint_scopes(self):
        tasks = [WorkerTask("ide", "ide", "Improve editor", ("src/features/ide/**",)),
                 WorkerTask("qa", "qa", "Add tests", ("tests/ide/**",))]
        self.assertEqual(validate_task_graph(tasks), [])

    def test_rejects_overlapping_ownership_without_dependency(self):
        tasks = [WorkerTask("frontend", "frontend", "UI", ("src/**",)),
                 WorkerTask("ux", "ux", "Design", ("src/components/**",))]
        self.assertTrue(any("ambiguous file ownership" in e for e in validate_task_graph(tasks)))

    def test_rejects_worker_cap_and_unknown_dependency(self):
        tasks = [WorkerTask(str(i), "agent", "task", ("docs/**",), ("missing",)) for i in range(5)]
        errors = validate_task_graph(tasks)
        self.assertTrue(any("hard cap" in e for e in errors))
        self.assertTrue(any("unknown dependency" in e for e in errors))

    def test_rejects_dependency_cycle(self):
        tasks = [WorkerTask("a", "a", "A", ("a/**",), ("b",)),
                 WorkerTask("b", "b", "B", ("b/**",), ("a",))]
        self.assertTrue(any("dependency cycle" in e for e in validate_task_graph(tasks)))

    def test_patch_must_stay_inside_owned_paths(self):
        task = WorkerTask("ide", "ide", "Editor", ("src/features/ide/**",))
        proposal = PatchProposal("ide", ("src/secrets/token.txt",), "diff --git a/x b/x")
        self.assertTrue(any("outside task ownership" in e for e in validate_patch(proposal, task)))

    def test_patch_rejects_path_traversal_and_empty_content(self):
        task = WorkerTask("docs", "docs", "Docs", ("docs/**",))
        proposal = PatchProposal("docs", ("docs/../secret",), " ")
        errors = validate_patch(proposal, task)
        self.assertTrue(any("unsafe path" in e for e in errors))
        self.assertIn("empty patch", errors)

    def test_patch_conflicts_are_explicit(self):
        proposals = [PatchProposal("a", ("src/shared.ts",), "patch-a"),
                     PatchProposal("b", ("src/shared.ts",), "patch-b")]
        self.assertEqual(len(find_patch_conflicts(proposals)), 1)

if __name__ == "__main__":
    unittest.main()
