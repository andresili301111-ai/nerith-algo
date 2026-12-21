"""Durable primitives for the NERITH Cloud Autopilot.

The design adapts openly documented ideas from MIT-licensed projects:
- Sudarshan: durable state outside model context, atomic checkpoints,
  append-only event history, Retry-After-aware recovery and explicit completion.
  https://github.com/Suraj1235/sudarshan-superharness
- Dodo: separating workflow state from the model conversation and recording
  verifiable lifecycle transitions.
  https://github.com/jonnyparris/dodo

This module is an independent implementation integrated with NERITH's existing
Cloudflare Workers AI and GitHub Actions contracts.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import stat
import tempfile
import time
import uuid
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from pathlib import Path
from typing import Any


def _reject_nonfinite_json_constant(value: str):
    raise ValueError(f"Non-finite JSON number is not permitted: {value}")


def _strict_json_loads(value):
    return json.loads(value, parse_constant=_reject_nonfinite_json_constant)


def parse_retry_after(value: str | None, *, now: float | None = None) -> float | None:
    """Parse Retry-After as finite delta-seconds or HTTP-date."""
    if value is None:
        return None
    raw = str(value).strip()
    if not raw or len(raw) > 256:
        return None
    try:
        seconds = float(raw)
        return seconds if math.isfinite(seconds) and seconds >= 0 else None
    except (TypeError, ValueError, OverflowError):
        pass
    try:
        current = time.time() if now is None else float(now)
        if not math.isfinite(current):
            return None
        target = parsedate_to_datetime(raw)
        if target.tzinfo is None:
            target = target.replace(tzinfo=timezone.utc)
        timestamp = target.timestamp()
        if not math.isfinite(timestamp):
            return None
        return max(0.0, timestamp - current)
    except (TypeError, ValueError, OverflowError, OSError):
        return None


def retry_delay(attempt: int, retry_after: str | None = None, *,
                base_seconds: float = 2.0, max_seconds: float = 300.0) -> float:
    """Return bounded exponential backoff, honoring a valid provider Retry-After."""
    if isinstance(attempt, bool) or not isinstance(attempt, int) or attempt < 0:
        raise ValueError("retry attempt must be a non-negative integer")
    if (isinstance(base_seconds, bool) or not isinstance(base_seconds, (int, float))
            or isinstance(max_seconds, bool) or not isinstance(max_seconds, (int, float))):
        raise ValueError("retry bounds must be finite non-negative numbers")
    try:
        base = float(base_seconds)
        maximum = float(max_seconds)
    except (TypeError, ValueError, OverflowError) as error:
        raise ValueError("retry bounds must be finite non-negative numbers") from error
    if not math.isfinite(base) or not math.isfinite(maximum) or base < 0 or maximum < 0:
        raise ValueError("retry bounds must be finite and non-negative")
    explicit = parse_retry_after(retry_after)
    if explicit is not None:
        return explicit
    return min(maximum, base * (2 ** min(attempt, 20)))


def atomic_write_json(path: str | Path, payload: dict[str, Any]) -> None:
    """Durably replace a JSON state file using same-directory temp + fsync + rename."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    encoded = (json.dumps(payload, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode("utf-8")
    temp_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=str(target.parent), prefix=f".{target.name}.",
            suffix=".tmp", delete=False,
        ) as handle:
            temp_name = handle.name
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, target)
        temp_name = None
        try:
            directory_fd = os.open(str(target.parent), os.O_RDONLY)
            try:
                os.fsync(directory_fd)
            finally:
                os.close(directory_fd)
        except OSError:
            # Some filesystems do not support directory fsync; file fsync +
            # atomic replace still prevents readers from observing partial JSON.
            pass
    finally:
        if temp_name:
            try:
                os.unlink(temp_name)
            except FileNotFoundError:
                pass


MAX_EVENT_LOG_BYTES = 2_000_000
MAX_CHECKPOINT_BYTES = 5_000_000


def append_jsonl(path: str | Path, event: dict[str, Any]) -> None:
    """Append and fsync one bounded structured lifecycle event."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.is_symlink():
        raise ValueError("Event journal symlinks are not permitted")
    record = dict(event)
    record.setdefault("event_id", uuid.uuid4().hex)
    record.setdefault("timestamp", datetime.now(timezone.utc).isoformat())
    encoded = (json.dumps(record, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n").encode("utf-8")
    if len(encoded) > MAX_EVENT_LOG_BYTES:
        raise ValueError("Event journal record exceeds the 2 MiB journal limit")
    flags = (os.O_WRONLY | os.O_CREAT | os.O_APPEND
             | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    descriptor = os.open(str(target), flags, 0o600)
    try:
        file_stat = os.fstat(descriptor)
        if not stat.S_ISREG(file_stat.st_mode):
            raise ValueError("Event journal must be a regular file")
        current_size = file_stat.st_size
        if current_size + len(encoded) > MAX_EVENT_LOG_BYTES:
            raise ValueError("Event journal reached its 2 MiB retention limit")
        with os.fdopen(descriptor, "ab", closefd=False) as handle:
            handle.write(encoded)
            handle.flush()
            os.fsync(handle.fileno())
    finally:
        os.close(descriptor)


def validate_checkpoint(payload: Any, expected_version: int) -> tuple[list, dict]:
    """Validate all persisted state and complete tool-call cycles before resume."""
    if not isinstance(payload, dict):
        raise ValueError("Autopilot checkpoint root must be an object")
    version = payload.get("version")
    if isinstance(version, bool) or not isinstance(version, int) or version != expected_version:
        raise ValueError("Unsupported Autopilot checkpoint version; start a fresh run")
    messages = payload.get("messages")
    report = payload.get("report")
    if not isinstance(messages, list) or not isinstance(report, dict):
        raise ValueError("Autopilot checkpoint is malformed; refusing unsafe resume")
    if not 2 <= len(messages) <= 512:
        raise ValueError("Autopilot checkpoint message count is outside safe bounds")
    if not isinstance(messages[0], dict) or messages[0].get("role") != "system":
        raise ValueError("Autopilot checkpoint conversation is invalid")
    allowed_roles = {"system", "user", "assistant", "tool"}
    pending_calls: dict[str, str] = {}
    seen_call_ids: set[str] = set()
    for index, message in enumerate(messages):
        if (not isinstance(message, dict) or not isinstance(message.get("role"), str)
                or message.get("role") not in allowed_roles):
            raise ValueError("Autopilot checkpoint contains an invalid message role")
        role = message["role"]
        content = message.get("content")
        if content is not None and not isinstance(content, str):
            raise ValueError("Autopilot checkpoint message content must be text")
        if isinstance(content, str) and len(content.encode("utf-8")) > 2_000_000:
            raise ValueError("Autopilot checkpoint message exceeds the safe size limit")
        if role == "system" and index != 0:
            raise ValueError("Autopilot checkpoint contains an unexpected system message")
        if role == "tool":
            call_id = message.get("tool_call_id")
            if not isinstance(call_id, str) or not call_id or call_id not in pending_calls:
                raise ValueError("Autopilot checkpoint contains an unmatched tool response")
            if not isinstance(content, str):
                raise ValueError("Autopilot checkpoint tool response content must be text")
            del pending_calls[call_id]
            continue
        if role == "assistant" and "tool_calls" in message:
            calls = message["tool_calls"]
            if calls is None:
                calls = []
            if not isinstance(calls, list):
                raise ValueError("Autopilot checkpoint contains a malformed tool-call list")
            if pending_calls:
                raise ValueError("Autopilot checkpoint contains an unfinished previous tool-call cycle")
            for call in calls:
                if (not isinstance(call, dict) or not isinstance(call.get("id"), str)
                        or not call["id"] or len(call["id"]) > 200
                        or call["id"] in seen_call_ids
                        or not isinstance(call.get("function"), dict)
                        or not isinstance(call["function"].get("name"), str)
                        or not call["function"]["name"] or len(call["function"]["name"]) > 80
                        or not isinstance(call["function"].get("arguments"), str)
                        or len(call["function"]["arguments"]) > 100_000
                        or (call.get("type") is not None and call.get("type") != "function")):
                    raise ValueError("Autopilot checkpoint contains malformed assistant tool calls")
                seen_call_ids.add(call["id"])
                try:
                    arguments = _strict_json_loads(call["function"]["arguments"])
                except (TypeError, ValueError, RecursionError) as error:
                    raise ValueError("Autopilot checkpoint contains invalid tool-call JSON") from error
                if not isinstance(arguments, dict):
                    raise ValueError("Autopilot checkpoint tool-call arguments must be objects")
                pending_calls[call["id"]] = call["function"]["name"]
        elif role in {"assistant", "user"} and pending_calls:
            raise ValueError("Autopilot checkpoint contains an incomplete tool-call cycle")
    if pending_calls:
        raise ValueError("Autopilot checkpoint ends with unanswered tool calls")
    if messages[1].get("role") not in {"user", "assistant"}:
        raise ValueError("Autopilot checkpoint is missing its initial task message")

    list_fields = ("changed", "checks", "current_change_checks", "tool_history", "provider_diagnostics")
    for field in list_fields:
        value = report.get(field)
        if value is not None and not isinstance(value, list):
            raise ValueError(f"Autopilot checkpoint report field {field} must be a list")
    for field in ("checks", "current_change_checks", "tool_history", "provider_diagnostics"):
        value = report.get(field) or []
        if len(value) > 500 or any(not isinstance(item, dict) for item in value):
            raise ValueError(f"Autopilot checkpoint report field {field} contains invalid entries")
    for field in ("checks", "current_change_checks"):
        for item in report.get(field) or []:
            if (not isinstance(item.get("check"), str)
                    or item.get("check") not in {"doctor", "build", "e2e", "bundle", "diff"}
                    or not isinstance(item.get("success"), bool)
                    or (item.get("exit_code") is not None and (
                        isinstance(item.get("exit_code"), bool)
                        or not isinstance(item.get("exit_code"), int)
                    ))
                    or (item.get("output") is not None and (
                        not isinstance(item.get("output"), str) or len(item.get("output")) > 16000
                    ))):
                raise ValueError(f"Autopilot checkpoint {field} entry is malformed")
    changed = report.get("changed") or []
    def allowed_changed_path(raw: Any) -> bool:
        if not isinstance(raw, str) or not raw or "\\" in raw or "\x00" in raw:
            return False
        candidate = Path(raw)
        if candidate.is_absolute() or len(candidate.parts) < 2 or ".." in candidate.parts:
            return False
        normalized = candidate.as_posix()
        if candidate.parts[0] == "tests" and candidate.name.startswith("test_cloud_autopilot_"):
            return False
        return (
            candidate.parts[0] in {"src", "tests", "docs"}
            or candidate.parts[:2] == ("scripts", "cloud-autopilot")
            or normalized == ".github/workflows/cloud-autopilot.yml"
        )

    if len(changed) > 500 or any(not allowed_changed_path(path) for path in changed):
        raise ValueError("Autopilot checkpoint changed paths are invalid")
    if len(set(changed)) != len(changed):
        raise ValueError("Autopilot checkpoint contains duplicate changed paths")

    error_count = report.get("consecutive_tool_errors", 0)
    if isinstance(error_count, bool) or not isinstance(error_count, int) or not 0 <= error_count <= 100:
        raise ValueError("Autopilot checkpoint tool error counter is invalid")
    not_before = report.get("provider_not_before_epoch", 0)
    try:
        valid_not_before = (
            not isinstance(not_before, bool) and isinstance(not_before, (int, float))
            and math.isfinite(float(not_before)) and not_before >= 0
        )
    except (OverflowError, TypeError, ValueError):
        valid_not_before = False
    if not valid_not_before:
        raise ValueError("Autopilot checkpoint provider retry timestamp is invalid")

    phase_state = report.get("phase_state")
    if phase_state is not None:
        phases = {"planning", "discovery", "implementation", "verification", "repair", "blocked", "completed"}
        if not isinstance(phase_state, dict) or not isinstance(phase_state.get("phase"), str) or phase_state["phase"] not in phases:
            raise ValueError("Autopilot checkpoint contains an invalid lifecycle phase")
        sequence = phase_state.get("sequence", 0)
        history = phase_state.get("history", [])
        if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 0:
            raise ValueError("Autopilot checkpoint phase sequence is invalid")
        if not isinstance(history, list) or len(history) > 32:
            raise ValueError("Autopilot checkpoint phase history is invalid")
        previous_entry = None
        previous_sequence = 0
        for entry in history:
            if (not isinstance(entry, dict)
                    or not isinstance(entry.get("from"), str) or entry.get("from") not in phases
                    or not isinstance(entry.get("to"), str) or entry.get("to") not in phases
                    or not isinstance(entry.get("sequence"), int)
                    or isinstance(entry.get("sequence"), bool)
                    or not 1 <= entry.get("sequence") <= sequence
                    or not isinstance(entry.get("reason"), str) or len(entry.get("reason")) > 240
                    or not isinstance(entry.get("timestamp"), str) or len(entry.get("timestamp")) > 64):
                raise ValueError("Autopilot checkpoint phase history entry is malformed")
            if (entry["sequence"] <= previous_sequence
                    or entry["to"] not in PHASE_TRANSITIONS[entry["from"]]
                    or (previous_entry is not None and previous_entry["to"] != entry["from"])):
                raise ValueError("Autopilot checkpoint phase history transitions are inconsistent")
            previous_sequence = entry["sequence"]
            previous_entry = entry
        if history and (
            history[-1].get("sequence") != sequence
            or history[-1].get("to") != phase_state["phase"]
        ):
            raise ValueError("Autopilot checkpoint phase history sequence is inconsistent")

    plan = report.get("plan", [])
    if not isinstance(plan, list) or len(plan) > 20:
        raise ValueError("Autopilot checkpoint engineering plan is invalid")
    if plan:
        validate_plan_update(plan, plan)

    signature = report.get("last_tool_error_signature")
    if signature is not None and (not isinstance(signature, str) or len(signature) != 64):
        raise ValueError("Autopilot checkpoint tool-error fingerprint is invalid")
    tool_calls = report.get("tool_calls", 0)
    if isinstance(tool_calls, bool) or not isinstance(tool_calls, int) or not 0 <= tool_calls <= 1_000_000:
        raise ValueError("Autopilot checkpoint tool-call counter is invalid")
    post_plan_reads = report.get("post_plan_read_only_tools", 0)
    if (isinstance(post_plan_reads, bool) or not isinstance(post_plan_reads, int)
            or not 0 <= post_plan_reads <= 1_000):
        raise ValueError("Autopilot checkpoint post-plan read counter is invalid")
    status = report.get("status")
    if status is not None and (not isinstance(status, str) or len(status) > 64):
        raise ValueError("Autopilot checkpoint status is invalid")
    summary = report.get("summary")
    if summary is not None and (not isinstance(summary, str) or len(summary) > 4000):
        raise ValueError("Autopilot checkpoint summary is invalid")

    for diagnostic in report.get("provider_diagnostics") or []:
        if (not isinstance(diagnostic.get("category"), str)
                or not isinstance(diagnostic.get("detail"), str)
                or len(diagnostic.get("detail", "")) > 1800
                or (diagnostic.get("http_status") is not None and (
                    isinstance(diagnostic.get("http_status"), bool)
                    or not isinstance(diagnostic.get("http_status"), int)
                ))
                or (diagnostic.get("attempt") is not None and (
                    isinstance(diagnostic.get("attempt"), bool)
                    or not isinstance(diagnostic.get("attempt"), int)
                    or diagnostic.get("attempt") < 0
                ))):
            raise ValueError("Autopilot checkpoint provider diagnostic is malformed")
        headers = diagnostic.get("headers", {})
        if not isinstance(headers, dict) or any(
            not isinstance(key, str) or not isinstance(value, str)
            or len(key) > 80 or len(value) > 240 for key, value in headers.items()
        ):
            raise ValueError("Autopilot checkpoint provider headers are malformed")

    model = report.get("model")
    if model is not None and (not isinstance(model, str) or len(model) > 120):
        raise ValueError("Autopilot checkpoint model identifier is invalid")
    provider_retry = report.get("provider_retry")
    if provider_retry is not None:
        if not isinstance(provider_retry, dict):
            raise ValueError("Autopilot checkpoint provider retry state is malformed")
        delay = provider_retry.get("delay_seconds")
        not_before_utc = provider_retry.get("not_before_utc")
        try:
            valid_delay = (
                not isinstance(delay, bool) and isinstance(delay, (int, float))
                and math.isfinite(float(delay)) and delay >= 0
            )
        except (OverflowError, TypeError, ValueError):
            valid_delay = False
        if not valid_delay or not isinstance(not_before_utc, str) or len(not_before_utc) > 64:
            raise ValueError("Autopilot checkpoint provider retry state is invalid")

    for item in report.get("tool_history") or []:
        tool_input = item.get("input", {})
        valid_input = (
            isinstance(tool_input, dict)
            and all(
                isinstance(key, str) and (
                    isinstance(value, str)
                    or (
                        key == "names" and isinstance(value, list)
                        and 1 <= len(value) <= 5
                        and all(isinstance(name, str) and name in {"doctor", "build", "e2e", "bundle", "diff"}
                                for name in value)
                    )
                )
                for key, value in tool_input.items()
            )
        )
        if (not isinstance(item.get("tool"), str) or not isinstance(item.get("success"), bool)
                or not valid_input
                or (item.get("source_changed") is not None and not isinstance(item.get("source_changed"), bool))
                or (item.get("repeat_blocked") is not None and not isinstance(item.get("repeat_blocked"), bool))
                or (item.get("error_type") is not None and not isinstance(item.get("error_type"), str))
                or (item.get("error_message") is not None and (
                    not isinstance(item.get("error_message"), str) or len(item.get("error_message")) > 600
                ))):
            raise ValueError("Autopilot checkpoint tool history entry is malformed")

    token_usage = report.get("token_usage")
    if token_usage is not None:
        if not isinstance(token_usage, dict):
            raise ValueError("Autopilot checkpoint token usage must be an object")
        for key in ("prompt_tokens", "completion_tokens", "estimated_prompt_tokens", "requests"):
            value = token_usage.get(key, 0)
            maximum = 1_000_000_000 if key == "requests" else 1_000_000_000_000
            if isinstance(value, bool) or not isinstance(value, int) or not 0 <= value <= maximum:
                raise ValueError("Autopilot checkpoint token usage counters are invalid")
        neurons = token_usage.get("estimated_neurons", 0.0)
        try:
            valid_neurons = (not isinstance(neurons, bool) and isinstance(neurons, (int, float))
                             and math.isfinite(float(neurons))
                             and 0 <= neurons <= 1_000_000_000_000)
        except (OverflowError, TypeError, ValueError):
            valid_neurons = False
        if not valid_neurons:
            raise ValueError("Autopilot checkpoint Neuron estimate is invalid")
        source = token_usage.get("usage_source", "pending")
        if not isinstance(source, str) or len(source) > 64:
            raise ValueError("Autopilot checkpoint usage source is invalid")

    try:
        encoded_report = json.dumps(report, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError, OverflowError, RecursionError) as error:
        raise ValueError("Autopilot checkpoint report contains non-JSON values") from error
    if len(encoded_report.encode("utf-8")) > 1_000_000:
        raise ValueError("Autopilot checkpoint report exceeds the safe size limit")
    try:
        encoded_checkpoint = json.dumps(
            {"version": expected_version, "messages": messages, "report": report},
            ensure_ascii=False, allow_nan=False,
        ).encode("utf-8")
    except (TypeError, ValueError, OverflowError, RecursionError) as error:
        raise ValueError("Autopilot checkpoint contains non-JSON conversation state") from error
    if len(encoded_checkpoint) > MAX_CHECKPOINT_BYTES:
        raise ValueError("Autopilot checkpoint exceeds the 5 MiB total size limit")
    return messages, report

def failure_fingerprint(tool: str, safe_input: dict, error_type: str, error_message: str) -> str:
    """Stable digest for detecting an identical tool failure across process resumes."""
    material = {
        "tool": str(tool)[:100],
        "input": safe_input,
        "error_type": str(error_type)[:100],
        "error_message": str(error_message)[:500],
    }
    canonical = json.dumps(material, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


PHASE_TRANSITIONS = {
    "planning": {"discovery", "implementation", "completed", "blocked"},
    "discovery": {"implementation", "completed", "blocked"},
    "implementation": {"verification", "repair", "blocked"},
    "verification": {"implementation", "repair", "completed", "blocked"},
    "repair": {"implementation", "verification", "blocked"},
    "blocked": {"discovery", "implementation"},
    "completed": set(),
}


def transition_phase(state: dict[str, Any] | None, target: str, reason: str) -> dict[str, Any]:
    """Apply a validated, auditable state-machine transition."""
    if state is not None and not isinstance(state, dict):
        raise ValueError("Autopilot phase state must be an object")
    current_state = dict(state or {})
    current = current_state.get("phase", "planning")
    if (not isinstance(current, str) or not isinstance(target, str)
            or current not in PHASE_TRANSITIONS or target not in PHASE_TRANSITIONS):
        raise ValueError("Unknown Autopilot lifecycle phase")
    if target == current:
        raw_history = current_state.get("history", [])
        raw_sequence = current_state.get("sequence", 0)
        if not isinstance(raw_history, list) or any(not isinstance(item, dict) for item in raw_history):
            raise ValueError("Autopilot phase history must be a list of objects")
        if isinstance(raw_sequence, bool) or not isinstance(raw_sequence, int) or raw_sequence < 0:
            raise ValueError("Autopilot phase sequence must be a non-negative integer")
        return current_state or {"phase": current, "sequence": 0, "history": []}
    if target not in PHASE_TRANSITIONS[current]:
        raise ValueError(f"Invalid Autopilot phase transition: {current} -> {target}")
    raw_history = current_state.get("history", [])
    raw_sequence = current_state.get("sequence", 0)
    if not isinstance(raw_history, list) or any(not isinstance(item, dict) for item in raw_history):
        raise ValueError("Autopilot phase history must be a list of objects")
    if isinstance(raw_sequence, bool) or not isinstance(raw_sequence, int) or raw_sequence < 0:
        raise ValueError("Autopilot phase sequence must be a non-negative integer")
    history = list(raw_history)
    sequence = raw_sequence + 1
    history.append({
        "sequence": sequence,
        "from": current,
        "to": target,
        "reason": str(reason)[:240],
        "timestamp": datetime.now(timezone.utc).isoformat(),
    })
    return {"phase": target, "sequence": sequence, "history": history[-32:]}


def phase_for_tool(current_state: dict[str, Any] | None, tool: str,
                   succeeded: bool, output: dict[str, Any]) -> str | None:
    """Map a verified tool outcome to the next workflow phase without regressions."""
    if current_state is not None and not isinstance(current_state, dict):
        return None
    current = (current_state or {}).get("phase", "planning")
    if not isinstance(current, str) or current not in PHASE_TRANSITIONS or not isinstance(output, dict):
        return None
    if tool in {"set_plan", "update_plan"} and succeeded:
        # A durable plan is the explicit boundary between discovery and delivery.
        return "implementation" if current in {"planning", "discovery"} else None
    if tool in {"list_files", "read_file", "read_files", "search_open_source",
                "inspect_open_source", "read_open_source_file"}:
        return "discovery" if current in {"planning", "discovery"} else None
    if tool in {"write_file", "edit_file"}:
        if succeeded:
            return "implementation"
        return "repair" if current in {"implementation", "verification"} else None
    if tool == "run_check":
        if current not in {"implementation", "verification", "repair"}:
            return None
        if output.get("success") is True:
            return "verification"
        return "repair"
    if tool == "finish" and succeeded:
        return "completed"
    return None



PLAN_STATUSES = {"pending", "in_progress", "done", "blocked"}


def validate_plan_update(existing: Any, proposed: Any) -> list[dict[str, Any]]:
    """Validate a durable, dependency-aware plan without allowing task erasure or rewriting."""
    if existing is not None and not isinstance(existing, list):
        raise ValueError("Stored engineering plan must be a list")
    if not isinstance(proposed, list) or not 1 <= len(proposed) <= 20:
        raise ValueError("Engineering plan must contain between 1 and 20 tasks")
    normalized: list[dict[str, Any]] = []
    seen: set[str] = set()
    for item in proposed:
        if not isinstance(item, dict):
            raise ValueError("Every plan task must be an object")
        task_id = item.get("id")
        description = item.get("description")
        status = item.get("status", "pending")
        dependencies = item.get("depends_on", [])
        if not isinstance(task_id, str) or not task_id or len(task_id) > 32 or not task_id.replace("-", "").replace("_", "").isalnum():
            raise ValueError("Plan task IDs must be short alphanumeric identifiers")
        if task_id in seen:
            raise ValueError("Plan task IDs must be unique")
        if not isinstance(description, str) or not description.strip() or len(description) > 240:
            raise ValueError("Plan task descriptions must contain 1-240 characters")
        if not isinstance(status, str) or status not in PLAN_STATUSES:
            raise ValueError("Invalid plan task status")
        if not isinstance(dependencies, list) or len(dependencies) > 10 or any(not isinstance(dep, str) for dep in dependencies):
            raise ValueError("Plan dependencies must be a list of at most 10 task IDs")
        if len(set(dependencies)) != len(dependencies) or task_id in dependencies:
            raise ValueError("Plan dependencies must be unique and cannot reference the task itself")
        seen.add(task_id)
        normalized.append({"id": task_id, "description": description.strip(),
                           "status": status, "depends_on": list(dependencies)})
    if sum(item["status"] == "in_progress" for item in normalized) > 1:
        raise ValueError("Only one engineering plan task may be in progress at a time")
    if not existing and any(item["status"] in {"done", "blocked"} for item in normalized):
        raise ValueError("New engineering plan tasks must start pending or in_progress")
    by_id = {item["id"]: item for item in normalized}
    for item in normalized:
        if any(dep not in by_id for dep in item["depends_on"]):
            raise ValueError(f"Task {item['id']} references an unknown dependency")
    visiting: set[str] = set()
    visited: set[str] = set()

    def visit(task_id: str) -> None:
        if task_id in visiting:
            raise ValueError("Engineering plan dependencies contain a cycle")
        if task_id in visited:
            return
        visiting.add(task_id)
        for dependency in by_id[task_id]["depends_on"]:
            visit(dependency)
        visiting.remove(task_id)
        visited.add(task_id)

    for task_id in by_id:
        visit(task_id)
    old_items = existing if isinstance(existing, list) else []
    old_by_id = {}
    for item in old_items:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or item["id"] in old_by_id:
            raise ValueError("Stored engineering plan is malformed or has duplicate task IDs")
        old_by_id[item["id"]] = item
    if old_by_id and set(old_by_id) != set(by_id):
        raise ValueError("Committed plan tasks cannot be added, removed, or renumbered")
    for task_id, old in old_by_id.items():
        new = by_id[task_id]
        if old.get("description") != new["description"] or old.get("depends_on", []) != new["depends_on"]:
            raise ValueError(f"Committed plan task {task_id} cannot be rewritten")
        old_status = old.get("status", "pending")
        new_status = new["status"]
        allowed = {
            "pending": {"pending", "in_progress", "blocked"},
            "in_progress": {"in_progress", "blocked", "done"},
            "blocked": {"blocked", "in_progress"},
            "done": {"done"},
        }
        if new_status not in allowed.get(old_status, set()):
            raise ValueError(f"Invalid plan status transition for task {task_id}: {old_status} -> {new_status}")
    for item in normalized:
        if item["status"] in {"in_progress", "done"}:
            incomplete = [dep for dep in item["depends_on"] if by_id[dep]["status"] != "done"]
            if incomplete:
                raise ValueError(f"Task {item['id']} cannot start before dependencies are done: {', '.join(incomplete)}")
    return normalized


def incomplete_plan_tasks(plan: Any) -> list[str]:
    """Return unfinished task IDs for the independent finish gate."""
    if not isinstance(plan, list) or not plan:
        return ["plan"]
    unfinished = []
    for item in plan:
        if not isinstance(item, dict):
            unfinished.append("unknown")
        elif item.get("status") != "done":
            unfinished.append(str(item.get("id", "unknown")))
    return unfinished

def missing_required_checks(checks: list[dict[str, Any]], has_changes: bool) -> list[str]:
    """Keep operator-required checks immutable and independent from model claims."""
    if not has_changes:
        return []
    passed = {
        item.get("check") for item in checks
        if isinstance(item, dict) and item.get("success") is True
    }
    return sorted({"doctor", "diff"} - passed)


DAILY_QUOTA_MARKERS = (
    "daily quota", "daily limit", "daily_limit_exceeded",
    "daily neuron", "daily neurons", "daily neuron quota",
    "daily workers ai quota", "daily workers ai neuron",
    "neuron allowance for the day", "daily allowance", "daily allocation",
    "daily free allocation", "daily free tier allocation",
    "free allocation for the day", "daily neuron allocation",
    "usage limit for the day", "free tier daily limit",
    "workers ai daily quota",
)

ACCOUNT_QUOTA_MARKERS = (
    "quota exceeded", "quota_exceeded", "quota_limit",
    "neuron limit", "neurons limit", "insufficient neurons",
    "not enough neurons", "insufficient credits", "billing limit",
    "exceeded your plan", "account quota", "usage allowance",
)



def extract_provider_error_detail(body: str, *, limit: int = 1800) -> str:
    """Extract useful provider error text while excluding credential-shaped values."""
    if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 10_000:
        raise ValueError("Provider diagnostic limit must be between 1 and 10000")
    raw = str(body or "")[:100_000]
    try:
        payload = _strict_json_loads(raw)
    except (TypeError, ValueError, RecursionError):
        payload = None

    fragments: list[str] = []

    def visit(value: Any, depth: int = 0) -> None:
        if depth > 5 or len(fragments) >= 20:
            return
        if isinstance(value, dict):
            for key, item in value.items():
                if str(key).lower() in {"message", "detail", "code", "type", "title"}:
                    if isinstance(item, (str, int, float)):
                        fragments.append(f"{key}={item}")
                elif isinstance(item, (dict, list)):
                    visit(item, depth + 1)
        elif isinstance(value, list):
            for item in value[:20]:
                visit(item, depth + 1)

    if payload is not None:
        visit(payload)
    # Never persist an unparsed provider body: malformed payloads can contain
    # arbitrary credentials, URLs, or echoed request data.
    detail = "; ".join(fragments) if fragments else "Provider returned an unstructured error response"
    detail = detail.replace("\\n", " ").replace("\n", " ")[:limit]
    # Redact credentials in structured error messages and echoed URLs.
    import re
    detail = re.sub(r"(?i)(bearer\s+)[A-Za-z0-9._~+/-]+=*", r"\1[REDACTED]", detail)
    detail = re.sub(
        r"(?i)((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|signature|client_secret|"
        r"private[_-]?key|cookie|set-cookie|session|key)\b\s*[=:]\s*)[^\s,;&]+",
        r"\1[REDACTED]", detail,
    )
    detail = re.sub(
        r"(?i)([?&](?:key|api_key|access_token|refresh_token|token|secret|password|signature|sig)=)[^&#\s]+",
        r"\1[REDACTED]", detail,
    )
    detail = re.sub(r"(?i)(authorization|x-api-key|cookie|set-cookie)(\s*[:=]\s*)[^,;\s]+",
                    r"\1\2[REDACTED]", detail)
    detail = re.sub(
        r"(?<![A-Za-z0-9])(?:sk-|sk_(?:live|test)_|rk_(?:live|test)_|ghp_|gho_|ghu_|ghs_|ghr_|"
        r"github_pat_|xox[baprs]-|AIza)[A-Za-z0-9_./+-]{12,}",
        "[REDACTED]", detail,
    )
    detail = re.sub(r"(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])", "[REDACTED_AWS_KEY]", detail)
    detail = re.sub(r"(?<![A-Za-z0-9])mfa\.[A-Za-z0-9_-]{20,}", "[REDACTED_DISCORD_TOKEN]", detail)
    detail = re.sub(
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----",
        "[REDACTED_PRIVATE_KEY]", detail, flags=re.DOTALL,
    )
    detail = re.sub(
        r"(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
        "[REDACTED_JWT]", detail,
    )
    return detail[:limit]


def classify_provider_error(status: int | None, detail: str) -> str:
    """Classify provider failures without treating every HTTP 429 as daily quota."""
    import re

    lowered = re.sub(r"\s+", " ", str(detail or "").lower()).strip()
    # Cloudflare error wording varies between model/account endpoints. Require
    # an explicit daily qualifier near a quota/limit/neuron term; a generic
    # "quota exceeded" or "rate limit" remains transient on HTTP 429.
    explicit_daily = bool(re.search(
        r"\bdaily\b.{0,48}\b(?:workers\s+ai\s+)?(?:quota|limit|neuron|neurons|allowance|allocation)\b",
        lowered,
    ))
    if explicit_daily or any(marker in lowered for marker in DAILY_QUOTA_MARKERS):
        return "daily_quota"
    if any(marker in lowered for marker in ACCOUNT_QUOTA_MARKERS):
        # A generic quota message on HTTP 429 can describe a short request window;
        # only explicit account/billing wording is terminal.
        explicit_account_markers = (
            "insufficient neurons", "not enough neurons", "insufficient credits",
            "billing limit", "exceeded your plan", "account quota", "usage allowance",
        )
        if status != 429 or any(marker in lowered for marker in explicit_account_markers):
            return "account_quota"
    if status == 429 or status in {408, 425} or (status is not None and 500 <= status <= 599):
        return "transient"
    transient_markers = (
        "rate limit", "too many requests", "temporarily unavailable",
        "temporary overload", "overloaded", "capacity exceeded",
        "try again later", "upstream timeout", "gateway timeout",
        "service unavailable", "concurrent request limit",
    )
    if any(marker in lowered for marker in transient_markers):
        return "transient"
    if status in {401, 403}:
        return "authentication_or_permission"
    return "fatal"


def selected_provider_headers(headers: Any) -> dict[str, str]:
    """Keep only non-secret headers useful for diagnosing Cloudflare throttling."""
    allowed = {
        "retry-after", "date", "cf-ray", "server", "content-type",
        "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset",
        "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset",
        "x-request-id", "cf-cache-status",
    }
    selected: dict[str, str] = {}
    if headers is None:
        return selected
    for key in allowed:
        try:
            value = headers.get(key)
        except AttributeError:
            value = None
        if value is not None:
            selected[key] = str(value)[:240]
    return selected


def provider_retry_after(headers: Any, *, now: float | None = None) -> float | None:
    """Read Retry-After or common rate-limit reset headers as a delay in seconds."""
    if headers is None:
        return None
    try:
        raw = headers.get("retry-after") or headers.get("Retry-After")
    except AttributeError:
        raw = None
    if raw is not None:
        parsed = parse_retry_after(str(raw), now=now)
        if parsed is not None:
            return parsed
    try:
        current = time.time() if now is None else float(now)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(current):
        return None
    for name in ("ratelimit-reset", "x-ratelimit-reset", "x-ratelimit-reset-requests"):
        try:
            raw_reset = headers.get(name)
        except AttributeError:
            raw_reset = None
        if raw_reset is None:
            continue
        try:
            reset = float(str(raw_reset).strip())
        except (TypeError, ValueError, OverflowError):
            continue
        if not math.isfinite(reset) or reset < 0:
            continue
        if reset > 1e11:
            reset /= 1000.0
        if reset > 1e9:
            return max(0.0, reset - current)
        return max(0.0, reset)
    return None
