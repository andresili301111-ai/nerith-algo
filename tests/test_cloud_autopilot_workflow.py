from __future__ import annotations

import unittest
from pathlib import Path


WORKFLOW = Path(__file__).resolve().parents[1] / ".github" / "workflows" / "cloud-autopilot.yml"
CI_WORKFLOW = Path(__file__).resolve().parents[1] / ".github" / "workflows" / "ci.yml"


class CloudAutopilotWorkflowTests(unittest.TestCase):
    def test_fresh_cycle_skips_all_checkpoint_branch_restore_logic(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn(
            "NERITH_CHECKPOINT_RESTORED: ${{ steps.restore.outputs.restored || 'false' }}",
            workflow,
        )
        agent_step = workflow.split(
            "- name: Run Cloud Autopilot", 1
        )[1].split("- name: Validate completed iteration reports", 1)[0]
        guard = 'if [ "$NERITH_CHECKPOINT_RESTORED" = "true" ]; then'
        self.assertIn(guard, agent_step)
        resume_logic = agent_step.index(guard)
        fresh_fallback = agent_step.index(
            'BRANCH="nerith-autopilot/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"',
            resume_logic,
        )
        self.assertIn("git switch -c \"$BRANCH\"", agent_step[fresh_fallback:])
        self.assertLess(resume_logic, fresh_fallback)
        self.assertIn(
            "No checkpoint was restored (fresh run or safely ignored stale automatic checkpoint).",
            agent_step,
        )


    def test_cloud_autopilot_requires_manual_workflow_dispatch(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch:", workflow)
        self.assertNotIn("  schedule:", workflow)
        self.assertNotIn("  issues:", workflow)
        self.assertNotIn("github.event_name == 'schedule'", workflow)
        self.assertNotIn("github.event_name == 'issues'", workflow)

    def test_cloud_autopilot_changes_also_run_doctor_validation(self) -> None:
        ci = CI_WORKFLOW.read_text(encoding="utf-8")
        self.assertIn(
            "needs.detect-changes.outputs.web_app == 'true' || needs.detect-changes.outputs.cloud_agent == 'true'",
            ci,
        )

    def test_cloudflare_account_pool_accepts_one_or_more_complete_pairs(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        validator = workflow.split(
            "- name: Validate configured Cloudflare account secrets", 1
        )[1].split("- name: Restore daily Neuron usage ledger", 1)[0]
        self.assertIn('configured=$((configured + 1))', validator)
        self.assertIn('[ "$configured" -lt 1 ]', validator)
        self.assertIn("both ID and API token are required", validator)
        self.assertNotIn("All nine Cloudflare account secret pairs are configured.", validator)

    def test_usage_ledger_is_persisted_without_a_fixed_neuron_budget(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertNotIn('NERITH_DAILY_NEURON_BUDGET: "1000"', workflow)
        self.assertNotIn('NERITH_DAILY_NEURON_BUDGET:', workflow)
        self.assertIn("Restore daily Neuron usage ledger", workflow)
        self.assertIn("Upload daily Neuron usage ledger", workflow)
        self.assertIn("nerith-autopilot-usage-ledger", workflow)
        self.assertIn("MAX_ITERATIONS=12", workflow)
        self.assertIn("latest daily ledger restored above is authoritative", workflow)
        self.assertIn('[ ! -s "$RUNNER_TEMP/nerith-autopilot-usage.json" ]', workflow)

    def test_resume_patch_is_only_applied_inside_restored_checkpoint_guard(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        agent_step = workflow.split(
            "- name: Run Cloud Autopilot", 1
        )[1].split("- name: Validate completed iteration reports", 1)[0]
        guard_start = agent_step.index(
            'if [ "$NERITH_CHECKPOINT_RESTORED" = "true" ]; then'
        )
        fallback_start = agent_step.index(
            "# No checkpoint was restored", guard_start
        )
        self.assertLess(guard_start, agent_step.index("git apply \"$RESUME_PATCH\""))
        self.assertLess(
            agent_step.index("git apply \"$RESUME_PATCH\""),
            fallback_start,
        )


    def test_manual_task_input_uses_the_environment_variable_read_by_agent(self):
        workflow = WORKFLOW.read_text(encoding="utf-8")
        agent = (WORKFLOW.parents[2] / "scripts" / "cloud-autopilot" / "agent.py").read_text(encoding="utf-8")
        self.assertIn("NERITH_TASK: ${{ github.event.inputs.task || '' }}", workflow)
        self.assertIn('os.environ.get("NERITH_TASK", "")', agent)
        self.assertNotIn("NERITH_TASK_INPUT:", workflow)
        self.assertIn('ORIGINAL_TASK="${NERITH_TASK:-}"', workflow)
        self.assertNotIn('ORIGINAL_TASK="$NERITH_TASK_INPUT"', workflow)

if __name__ == "__main__":
    unittest.main()
