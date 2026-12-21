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


    def test_scheduled_checkpoint_gate_runs_before_expensive_setup(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        preflight = workflow.split("  schedule-preflight:", 1)[1].split(
            "  safe-preflight:", 1
        )[0]
        engineering = workflow.split("  autonomous-engineering:", 1)[1]
        self.assertIn("should_run: ${{ steps.gate.outputs.should_run }}", preflight)
        self.assertIn('if [ "$GITHUB_EVENT_NAME" = "schedule" ]; then', preflight)
        self.assertIn('gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=nerith-autopilot-checkpoint&per_page=100"', preflight)
        self.assertIn(".artifacts | map(select(.expired == false)) | sort_by(.created_at) | last | .workflow_run.id // empty", preflight)
        self.assertIn('! -s "$RUNNER_TEMP/nerith-schedule-checkpoint/checkpoint.json"', preflight)
        self.assertIn("needs: schedule-preflight", engineering)
        self.assertIn("if: needs.schedule-preflight.outputs.should_run == 'true'", engineering)
        for expensive in (
            "actions/checkout@",
            "actions/setup-python@",
            "actions/setup-node@",
            "npm ci",
            "playwright install",
            "provider_preflight.py",
        ):
            self.assertNotIn(expensive, preflight)

    def test_scheduled_run_starts_a_fresh_cycle_without_a_checkpoint(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        agent_step = workflow.split(
            "- name: Run Cloud Autopilot", 1
        )[1].split("- name: Prepare daily Neuron usage ledger artifact", 1)[0]
        self.assertNotIn('if [ "$GITHUB_EVENT_NAME" = "schedule" ] && [ "$NERITH_CHECKPOINT_RESTORED" != "true" ]; then', agent_step)
        self.assertNotIn('"stop_reason": "scheduled_no_checkpoint"', agent_step)
        self.assertIn("AUTOPILOT_BUDGET_SECONDS=$((235 * 60))", agent_step)
        gate = workflow.split("  schedule-preflight:", 1)[1].split(
            "  safe-preflight:", 1
        )[0]
        self.assertIn("No pending checkpoint; starting a fresh engineering cycle.", gate)
        self.assertIn('SHOULD_RUN=true', gate)


    def test_cloud_autopilot_supports_manual_and_scheduled_checkpoint_resume(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch:", workflow)
        self.assertIn("  schedule:", workflow)
        self.assertIn('    - cron: "23 */6 * * *"', workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' || github.event_name == 'schedule'", workflow)
        self.assertNotIn("  issues:", workflow)
        self.assertNotIn("github.event_name == 'issues'", workflow)


    def test_manual_execute_is_default_and_preflight_remains_safe_option(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("default: execute", workflow)
        self.assertIn("          - preflight", workflow)
        self.assertIn("          - execute", workflow)
        gate = workflow.split("  schedule-preflight:", 1)[1].split(
            "  safe-preflight:", 1
        )[0]
        self.assertIn("Safe preflight mode selected; Cloud AI engineering job is disabled.", gate)
        safe = workflow.split("  safe-preflight:", 1)[1].split(
            "  autonomous-engineering:", 1
        )[0]
        self.assertIn("github.event.inputs.mode == 'preflight'", safe)
        self.assertIn("gh run download", safe)
        self.assertIn("actions/artifacts?name=nerith-autopilot-checkpoint&per_page=100", safe)
        self.assertIn("latest checkpoint artifact", safe)
        self.assertIn("SELECTED_WORKFLOW_ID", safe)
        self.assertIn("CURRENT_WORKFLOW_ID", safe)
        self.assertIn("AUTO_SELECTED=false", safe)
        self.assertIn('The newest checkpoint artifact is a consumed marker; no resumable work remains.', safe)
        self.assertIn('The explicitly selected run does not contain a resumable checkpoint.', safe)
        self.assertIn("git merge-base --is-ancestor", safe)
        self.assertNotIn("CF_ACCOUNT_", safe)
        self.assertNotIn("python scripts/cloud-autopilot/provider_preflight.py", safe)
        self.assertIn("does not run provider_preflight.py", safe)
        self.assertNotIn("Run Cloud Autopilot", safe)

    def test_manual_execute_mode_remains_explicit(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("github.event.inputs.mode || 'preflight'", workflow)
        self.assertIn("github.event_name == 'workflow_dispatch' || github.event_name == 'schedule'", workflow)

    def test_autopilot_changes_run_both_agent_tests_and_required_doctor(self) -> None:
        ci = CI_WORKFLOW.read_text(encoding="utf-8")
        web_doctor = ci.split("  web-doctor:", 1)[1].split(
            "  write-summary:", 1
        )[0]
        self.assertIn(
            "if: needs.detect-changes.outputs.web_app == 'true'",
            web_doctor,
        )
        self.assertIn(
            "if: needs.detect-changes.outputs.cloud_agent == 'true'",
            ci,
        )
        cloud_filter = ci.split("case \"$file\" in", 1)[1].split("esac", 1)[0]
        self.assertIn("scripts/cloud-autopilot/*", cloud_filter)
        self.assertIn("web=true ;;", cloud_filter)
        self.assertIn(
            "required Doctor status must execute, not be skipped",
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

    def test_agent_inherits_model_selected_by_cloudflare_preflight(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        preflight = workflow.split(
            "- name: Validate configured Cloudflare account secrets", 1
        )[1].split("- name: Restore daily Neuron usage ledger", 1)[0]
        agent = workflow.split(
            "- name: Run Cloud Autopilot\n        id: agent", 1
        )[1].split("- name: Validate completed iteration reports", 1)[0]
        self.assertIn("vars.NERITH_MODEL", preflight)
        self.assertNotIn("NERITH_MODEL:", agent)
        preflight_source = (WORKFLOW.parents[2] / "scripts" / "cloud-autopilot" / "provider_preflight.py").read_text(encoding="utf-8")
        self.assertIn('NERITH_MODEL=', preflight_source)
        self.assertNotIn("DEFAULT_MODEL_FALLBACKS", preflight_source)
        self.assertIn("return [preferred]", preflight_source)
        self.assertIn("model fallback is not implemented by the runner", preflight_source)

    def test_usage_ledger_is_persisted_without_a_fixed_neuron_budget(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertNotIn('NERITH_DAILY_NEURON_BUDGET: "1000"', workflow)
        self.assertNotIn('NERITH_DAILY_NEURON_BUDGET:', workflow)
        self.assertIn("Restore daily Neuron usage ledger", workflow)
        self.assertIn("Upload daily Neuron usage ledger", workflow)
        self.assertIn("nerith-autopilot-usage-ledger", workflow)
        self.assertNotIn("MAX_ITERATIONS=", workflow)
        self.assertIn('"iteration_safety_cap": None', workflow)
        self.assertIn("AUTOPILOT_DEADLINE_EPOCH - $(date +%s)", workflow)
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


    def test_no_progress_guard_is_reported_as_workflow_failure(self):
        workflow = WORKFLOW.read_text(encoding="utf-8")
        branch = workflow.split('if [ "$AGENT_STATUS" = "no_progress_loop" ]; then', 1)[1].split("elif [", 1)[0]
        self.assertIn("AGENT_ERROR=true", branch)
        self.assertNotIn("AGENT_ERROR=false", branch)

    def test_external_research_is_gated_until_a_plan_exists(self):
        agent = (WORKFLOW.parents[2] / "scripts" / "cloud-autopilot" / "agent.py").read_text(encoding="utf-8")
        self.assertIn('if not has_plan:', agent)
        self.assertIn('"write_file", "edit_file", "run_check", "run_checks"', agent)
        self.assertIn('if not has_plan:', agent)
        self.assertIn('if not has_plan and FILE_READ_CALLS >= MAX_DISCOVERY_FILE_READS:', agent)
        self.assertIn('unavailable.update(DISCOVERY_PROGRESS_TOOLS)', agent)

    def test_github_research_http_errors_are_actionable_not_bare_http_errors(self):
        agent = (WORKFLOW.parents[2] / "scripts" / "cloud-autopilot" / "agent.py").read_text(encoding="utf-8")
        self.assertIn("GitHub API request failed with HTTP", agent)
        self.assertIn("Stop external research", agent)

    def test_manual_launch_starts_fresh_unless_resume_run_id_is_explicit(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        restore = workflow.split(
            "- name: Restore a previous quota checkpoint", 1
        )[1].split("- name: Run Cloud Autopilot", 1)[0]
        self.assertIn(
            'if [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ] && [ -z "$EXPLICIT_RESUME_RUN_ID" ]; then',
            restore,
        )
        manual_branch = restore.split(
            'if [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ]', 1
        )[1].split('if [ "$GITHUB_EVENT_NAME" = "schedule" ]', 1)[0]
        self.assertIn("Manual launch starts a fresh engineering cycle", manual_branch)
        self.assertNotIn("actions/artifacts?name=nerith-autopilot-checkpoint", manual_branch)
        self.assertIn('if [ "$GITHUB_EVENT_NAME" = "schedule" ] && [ -z "$RESUME_RUN_ID" ]; then', restore)
        self.assertIn('EXPLICIT_RESUME_RUN_ID="$RESUME_RUN_ID"', restore)

    def test_manual_dispatch_is_not_blocked_by_scheduled_checkpoint_gate(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        gate = workflow.split("  schedule-preflight:", 1)[1].split(
            "  safe-preflight:", 1
        )[0]
        self.assertIn('SHOULD_RUN=true', gate)
        self.assertIn('if [ "$GITHUB_EVENT_NAME" = "workflow_dispatch" ]', gate)
        self.assertIn("github.event.inputs.mode || 'preflight'", gate)
        self.assertIn('SHOULD_RUN=false', gate.split(
            'if [ "$GITHUB_EVENT_NAME" = "schedule" ]; then', 1
        )[0])
        self.assertIn('if [ "$GITHUB_EVENT_NAME" = "schedule" ]; then', gate)
        self.assertIn("actions/artifacts?name=nerith-autopilot-checkpoint&per_page=100", gate)
        self.assertIn('echo "should_run=$SHOULD_RUN" >> "$GITHUB_OUTPUT"', gate)


    def test_clean_checkpoint_with_missing_branch_resumes_on_fresh_branch(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        restore = workflow.split(
            "- name: Restore a previous quota checkpoint", 1
        )[1].split("- name: Run Cloud Autopilot", 1)[0]
        self.assertIn('BRANCH_AVAILABLE=false', restore)
        self.assertIn('if [ ! -s "$RUNNER_TEMP/nerith-resume/changes.patch" ]', restore)
        self.assertIn('git merge-base --is-ancestor "$RESUME_HEAD_SHA" origin/main', restore)
        self.assertIn('changed = report.get("changed")', restore)
        self.assertIn('if not isinstance(changed, list) or changed:', restore)
        self.assertIn("resuming conversation on a fresh branch", restore)
        self.assertIn('echo "restored=true" >> "$GITHUB_OUTPUT"', restore)

    def test_squash_merged_checkpoint_branch_resumes_only_unfinished_patch(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        restore = workflow.split(
            "- name: Restore a previous quota checkpoint", 1
        )[1].split("- name: Run Cloud Autopilot", 1)[0]
        self.assertIn(
            'pulls?state=closed&head=$GITHUB_REPOSITORY:$RESUME_BRANCH',
            restore,
        )
        self.assertIn('if [ -n "$MERGED_PR_NUMBER" ]; then', restore)
        self.assertIn('RESUME_BRANCH=""', restore)
        self.assertIn("Checkpoint branch was merged in PR", restore)
        self.assertIn("git ref/heads/main", restore)
        run_step = workflow.split("- name: Run Cloud Autopilot", 1)[1]
        self.assertIn(
            'RESUME_PATCH="$RUNNER_TEMP/nerith-resume/changes.patch"',
            run_step,
        )
        self.assertIn(
            'git merge-base --is-ancestor "$RESUME_HEAD_SHA" origin/main',
            run_step,
        )

    def test_missing_branch_with_unrestorable_changes_is_rejected(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        restore = workflow.split(
            "- name: Restore a previous quota checkpoint", 1
        )[1].split("- name: Run Cloud Autopilot", 1)[0]
        self.assertIn('elif [ -n "$EXPLICIT_RESUME_RUN_ID" ]; then', restore)
        self.assertIn("source state cannot be reconstructed", restore)
        self.assertIn("Ignoring stale automatic checkpoint", restore)
        self.assertIn("Scheduled runs automatically resume the latest checkpoint artifact", restore)
        self.assertIn("actions/artifacts?name=nerith-autopilot-checkpoint&per_page=100", restore)

    def test_schedule_gate_validates_checkpoint_json_before_expensive_setup(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        preflight = workflow.split("  schedule-preflight:", 1)[1].split(
            "  autonomous-engineering:", 1
        )[0]
        self.assertIn("python3 -", preflight)
        self.assertIn('checkpoint.get("version") == 1', preflight)
        self.assertIn('isinstance(messages, list)', preflight)
        self.assertIn('isinstance(report.get("changed"), list)', preflight)
        self.assertIn("Checkpoint is malformed or has no resumable conversation state.", preflight)
        self.assertIn('report.get("status") in {"no_progress_loop", "tool_error_loop", "error", "finished", "agent_error", "invalid_checkpoint"}', preflight)
        self.assertIn("Malformed checkpoint; scheduled execution paused for manual review.", preflight)
        self.assertIn("Terminal checkpoint detected; scheduled execution paused.", preflight)
        self.assertIn("Checkpoint download failed; pausing the scheduled run", preflight)


    def test_successful_fresh_cycle_supersedes_older_checkpoint(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        marker = workflow.split("- name: Prepare consumed checkpoint marker", 1)[1].split(
            "- name: Prepare Autopilot event journal artifact", 1
        )[0]
        self.assertIn("if: success() && steps.agent.outputs.checkpoint_saved != 'true'", marker)
        self.assertNotIn("steps.restore.outputs.restored", marker)
        self.assertIn("name: nerith-autopilot-checkpoint", marker)

    def test_terminal_automatic_checkpoints_are_not_resumed(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        restore = workflow.split(
            "- name: Restore a previous quota checkpoint", 1
        )[1].split("- name: Run Cloud Autopilot", 1)[0]
        self.assertIn("CHECKPOINT_STATUS", restore)
        self.assertIn("no_progress_loop|tool_error_loop|error|finished", restore)
        self.assertIn("Ignoring terminal checkpoint status", restore)
        self.assertIn("cannot be resumed", restore)
        gate = workflow.split("  schedule-preflight:", 1)[1].split(
            "  safe-preflight:", 1
        )[0]
        self.assertIn('report.get("status") in {"no_progress_loop", "tool_error_loop", "error", "finished", "agent_error", "invalid_checkpoint"}', gate)
        self.assertIn("SHOULD_RUN=false", gate)
        workflow = WORKFLOW.read_text(encoding="utf-8")
        turn_limit = workflow.split(
            'if [ "$TURN_LIMIT_NO_PROGRESS" -ge "$MAX_NO_PROGRESS_TURN_LIMITS" ]; then', 1
        )[1].split('echo "Per-session turn/tool limit reached.', 1)[0]
        self.assertIn('report["status"] = "no_progress_loop"', turn_limit)
        self.assertIn('report["stop_reason"] = "repeated_turn_limit_without_progress"', turn_limit)
        self.assertIn("atomic_write_json(checkpoint_path, payload)", turn_limit)

    def test_invalid_automatic_checkpoint_falls_back_to_fresh_cycle(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        restore = workflow.split(
            "- name: Restore a previous quota checkpoint", 1
        )[1].split("- name: Run Cloud Autopilot", 1)[0]
        self.assertIn("from durable_state import validate_checkpoint", restore)
        self.assertIn("validate_checkpoint(payload, expected_version=1)", restore)
        self.assertIn("Ignoring malformed automatic checkpoint; starting a fresh engineering cycle.", restore)
        self.assertIn("The explicitly selected checkpoint is invalid; refusing unsafe resume.", restore)

    def test_checkpoint_ancestry_checks_unshallow_main_history(self) -> None:
        workflow = WORKFLOW.read_text(encoding="utf-8")
        safe = workflow.split("  safe-preflight:", 1)[1].split(
            "  autonomous-engineering:", 1
        )[0]
        restore = workflow.split("- name: Restore a previous quota checkpoint", 1)[1].split(
            "- name: Run Cloud Autopilot", 1
        )[0]
        self.assertIn('git fetch --no-tags --unshallow origin main', safe)
        self.assertLess(safe.index('--unshallow origin main'), safe.index('git merge-base --is-ancestor'))
        self.assertIn('git fetch --no-tags --unshallow origin main', restore)
        self.assertLess(restore.index('--unshallow origin main'), restore.index('git merge-base --is-ancestor'))

class CloudAutopilotControlPlaneTests(unittest.TestCase):
    def test_autopilot_can_edit_only_its_control_plane_not_its_safety_tests(self) -> None:
        agent = (WORKFLOW.parents[2] / "scripts" / "cloud-autopilot" / "agent.py").read_text(encoding="utf-8")
        self.assertIn('READ_ALLOWED_ROOTS = ("src", "src-tauri", "tests", "docs", "scripts", "public", ".devcontainer", ".github")', agent)
        self.assertIn('WRITE_ALLOWED_ROOTS = ("src", "tests", "docs", "scripts/cloud-autopilot")', agent)
        self.assertIn('WRITE_ALLOWED_FILES = frozenset({".github/workflows/cloud-autopilot.yml"})', agent)
        self.assertIn('".github/workflows/autopilot-pr-merge.yml"', agent)
        self.assertIn('rel.name.startswith("test_cloud_autopilot_")', agent)
        self.assertIn('unavailable.add("run_workers")', agent)
        self.assertIn("Use one coordinator only.", agent)

    def test_autopilot_merge_is_isolated_and_checks_every_required_context(self) -> None:
        merge_workflow = (WORKFLOW.parent / "autopilot-pr-merge.yml").read_text(encoding="utf-8")
        for required in (
            "Cloud agent safety tests",
            "Doctor validation suite",
            "Rust workspace backend",
            "Scan repository for secrets",
            "Audit npm dependencies",
            "Build and deploy web app",
        ):
            self.assertIn(required, merge_workflow)
        self.assertIn("expected_head_sha", merge_workflow)
        self.assertIn("reviewThreads(first:100)", merge_workflow)
        self.assertIn("reviewDecision", merge_workflow)
        self.assertEqual(merge_workflow.count('item.get("created_at") or ""'), 4)
        self.assertEqual(merge_workflow.count('os.environ["DISPATCH_STARTED_AT"]'), 2)
        self.assertIn("id: dispatch", merge_workflow)
        self.assertIn("DISPATCH_STARTED_AT: ${{ steps.dispatch.outputs.started_at }}", merge_workflow)
        self.assertIn("All six required checks succeeded", merge_workflow)
        self.assertNotIn('item.get("started_at") or ""', merge_workflow)
        self.assertIn("merge_method=squash", merge_workflow)
        self.assertIn('if [[ "$HEAD_BRANCH" == nerith-autopilot/* ]]; then', merge_workflow)
        self.assertIn("git/refs/heads/$HEAD_BRANCH", merge_workflow)
        self.assertIn("main does not contain the confirmed merge commit", merge_workflow)
        self.assertIn("actions: write", merge_workflow)
        self.assertIn("checks: read", merge_workflow)
        self.assertIn("timeout-minutes: 90", merge_workflow)
        self.assertEqual(merge_workflow.count("deadline=$((SECONDS + 2400))"), 2)
        workflow = WORKFLOW.read_text(encoding="utf-8")
        self.assertIn("timeout-minutes: 350", workflow)
        self.assertIn("AUTOPILOT_BUDGET_SECONDS=$((235 * 60))", workflow)
        self.assertIn("timeout 95m gh run watch", workflow)
        self.assertLess(235 + 95, 350)
        self.assertIn("actions: write", workflow.split("concurrency:", 1)[0])
        schedule_gate = workflow.split("  schedule-preflight:", 1)[1].split(
            "  safe-preflight:", 1
        )[0]
        self.assertIn("actions: read", schedule_gate)
        self.assertIn("contents: read", schedule_gate)
        self.assertIn("autopilot-pr-merge.yml", workflow)
        self.assertIn("contents/.github/workflows/autopilot-pr-merge.yml?ref=main", workflow)
        self.assertIn("guard_bootstrap_required=true", workflow)
        self.assertIn("first merge must be performed by the repository owner", workflow.lower())
        self.assertIn('path.parts[0] == "tests" and path.name.startswith("test_cloud_autopilot_")', workflow)
        native_workflow = (WORKFLOW.parent / "native-ide.yml").read_text(encoding="utf-8")
        self.assertIn("workflow_dispatch:", native_workflow)
        self.assertIn('echo "required=true" >> "$GITHUB_OUTPUT"', native_workflow)

if __name__ == "__main__":
    unittest.main()
