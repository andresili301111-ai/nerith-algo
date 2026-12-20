import importlib.util
import pathlib
import sys
import unittest

ROOT = pathlib.Path(__file__).parents[1]
SCRIPT_DIR = ROOT / "scripts" / "cloud-autopilot"
sys.path.insert(0, str(SCRIPT_DIR))
SPEC = importlib.util.spec_from_file_location("nerith_dispatcher", SCRIPT_DIR / "dispatcher.py")
assert SPEC and SPEC.loader
DISPATCHER = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = DISPATCHER
SPEC.loader.exec_module(DISPATCHER)


class SpecialistDispatcherTests(unittest.TestCase):
    def test_selects_relevant_roles_and_respects_hard_cap(self):
        roles = DISPATCHER.select_specialists("Improve IDE editor, Monaco diagnostics, security tests", 3)
        ids = {role.id for role in roles}
        self.assertIn("ide", ids)
        self.assertIn("security", ids)
        self.assertIn("qa", ids)
        self.assertLessEqual(len(roles), 3)

    def test_generic_task_uses_safe_default_roles(self):
        roles = DISPATCHER.select_specialists("Improve the application safely", 2)
        self.assertEqual([role.id for role in roles], ["architecture", "qa"])

    def test_rejects_invalid_agent_count(self):
        for count in (0, 5, True, 1.5):
            with self.subTest(count=count), self.assertRaises(ValueError):
                DISPATCHER.select_specialists("fix tests", count)

    def test_dispatch_uses_independent_role_specific_messages(self):
        calls = []

        def invoke(role, messages):
            calls.append((role.id, messages))
            return {"content": f"Findings from {role.id}"}

        result = DISPATCHER.dispatch_specialists(
            "Fix the Monaco editor and add regression tests",
            invoke,
            max_agents=2,
            context="Current app uses Monaco.",
        )
        self.assertEqual(result["mode"], "independent_advisory_contexts")
        self.assertFalse(result["mutating"])
        self.assertEqual(result["execution"], "sequential")
        self.assertEqual(result["completed_agents"], 2)
        self.assertEqual(len(calls), 2)
        self.assertNotEqual(calls[0][1][1]["content"], calls[1][1][1]["content"])
        self.assertIn("Current app uses Monaco.", calls[0][1][1]["content"])

    def test_tool_calls_are_rejected_without_execution(self):
        def invoke(role, messages):
            return {"tool_calls": [{"function": {"name": "write_file"}}], "content": ""}

        result = DISPATCHER.dispatch_specialists("fix IDE editor", invoke, max_agents=1)
        self.assertEqual(result["rejected_agents"], 1)
        self.assertEqual(result["reports"][0]["status"], "rejected_tool_call")

    def test_empty_specialist_response_is_reported(self):
        result = DISPATCHER.dispatch_specialists(
            "fix IDE editor", lambda role, messages: {"content": "  "}, max_agents=1
        )
        self.assertEqual(result["reports"][0]["status"], "empty_response")


if __name__ == "__main__":
    unittest.main()
