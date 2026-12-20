"""Fail-closed contracts for bounded NERITH specialist implementation work.
This module validates task ownership and proposed patches before a future worker runner
may apply them. It does not execute model calls or mutate the repository.
"""
from __future__ import annotations
from dataclasses import dataclass
from fnmatch import fnmatch
from typing import Iterable

MAX_SPECIALISTS_PER_RUN = 4
MAX_FILES_PER_TASK = 12
MAX_PATCH_CHARS = 80_000

@dataclass(frozen=True)
class WorkerTask:
    task_id: str
    agent_id: str
    objective: str
    allowed_paths: tuple[str, ...]
    depends_on: tuple[str, ...] = ()

@dataclass(frozen=True)
class PatchProposal:
    task_id: str
    files: tuple[str, ...]
    patch_text: str

def validate_task_graph(tasks: Iterable[WorkerTask]) -> list[str]:
    items = list(tasks)
    errors: list[str] = []
    by_id = {task.task_id: task for task in items}
    if len(by_id) != len(items):
        errors.append("duplicate task_id")
    if len(items) > MAX_SPECIALISTS_PER_RUN:
        errors.append(f"worker count exceeds hard cap ({MAX_SPECIALISTS_PER_RUN})")
    for task in items:
        if not task.task_id.strip() or not task.agent_id.strip() or not task.objective.strip():
            errors.append("task id, agent id, and objective must be non-empty")
        if not task.allowed_paths:
            errors.append(f"{task.task_id}: no allowed paths")
        if len(task.allowed_paths) > MAX_FILES_PER_TASK:
            errors.append(f"{task.task_id}: too many allowed path patterns")
        if task.task_id in task.depends_on:
            errors.append(f"{task.task_id}: task cannot depend on itself")
        for dependency in task.depends_on:
            if dependency not in by_id:
                errors.append(f"{task.task_id}: unknown dependency {dependency}")
    for index, left in enumerate(items):
        for right in items[index + 1:]:
            overlap = any(
                a == b or a == "**" or b == "**" or fnmatch(a, b) or fnmatch(b, a)
                or a.rstrip("*") == b.rstrip("*")
                for a in left.allowed_paths for b in right.allowed_paths
            )
            ordered = left.task_id in right.depends_on or right.task_id in left.depends_on
            if overlap and not ordered:
                errors.append(f"ambiguous file ownership: {left.task_id} and {right.task_id}")
    visiting: set[str] = set()
    visited: set[str] = set()
    def visit(task_id: str) -> None:
        if task_id in visiting:
            errors.append(f"dependency cycle at {task_id}")
            return
        if task_id in visited or task_id not in by_id:
            return
        visiting.add(task_id)
        for dep in by_id[task_id].depends_on:
            visit(dep)
        visiting.remove(task_id)
        visited.add(task_id)
    for task in items:
        visit(task.task_id)
    return list(dict.fromkeys(errors))

def validate_patch(proposal: PatchProposal, task: WorkerTask) -> list[str]:
    errors: list[str] = []
    if proposal.task_id != task.task_id:
        errors.append("patch task_id does not match assigned task")
    if not proposal.patch_text.strip():
        errors.append("empty patch")
    if len(proposal.patch_text) > MAX_PATCH_CHARS:
        errors.append("patch exceeds size limit")
    if not proposal.files:
        errors.append("patch contains no declared files")
    if len(set(proposal.files)) != len(proposal.files):
        errors.append("patch contains duplicate file paths")
    for path in proposal.files:
        normalized = path.replace("\\", "/")
        if normalized.startswith("/") or any(part in {"", ".", ".."} for part in normalized.split("/")):
            errors.append(f"unsafe path: {path}")
            continue
        if not any(fnmatch(normalized, pattern) for pattern in task.allowed_paths):
            errors.append(f"path outside task ownership: {path}")
    return errors

def find_patch_conflicts(proposals: Iterable[PatchProposal]) -> list[str]:
    owners: dict[str, str] = {}
    conflicts: list[str] = []
    for proposal in proposals:
        for path in proposal.files:
            previous = owners.get(path)
            if previous is not None and previous != proposal.task_id:
                conflicts.append(f"{path}: {previous} conflicts with {proposal.task_id}")
            else:
                owners[path] = proposal.task_id
    return conflicts
