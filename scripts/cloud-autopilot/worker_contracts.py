"""Fail-closed contracts for bounded NERITH specialist implementation work."""
from __future__ import annotations

from dataclasses import dataclass
from fnmatch import fnmatch
from pathlib import PurePosixPath
import re
from typing import Iterable

MAX_SPECIALISTS_PER_RUN = 4
MAX_FILES_PER_TASK = 6
MAX_PATCH_CHARS = 5_000
ALLOWED_REPOSITORY_ROOTS = frozenset({"src", "tests", "docs"})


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


def normalize_repo_path(value: str) -> str:
    """Validate a literal repository-relative POSIX path; reject Windows/UNC aliases."""
    if (not isinstance(value, str) or not value or len(value) > 500
            or "\\" in value or value.startswith("/")
            or re.match(r"^[A-Za-z]:", value)
            or any(ord(char) < 32 or ord(char) == 127 for char in value)):
        raise ValueError(f"unsafe path: {value!r} (repository paths must be relative POSIX paths)")
    parts = value.split("/")
    if any(part in {"", ".", ".."} for part in parts):
        raise ValueError(f"unsafe path: {value!r} (repository paths must be relative POSIX paths)")
    if parts[0] not in ALLOWED_REPOSITORY_ROOTS:
        raise ValueError(f"repository path is outside approved roots: {value!r}")
    if ":" in parts[0]:
        raise ValueError(f"unsafe path: {value!r} (repository paths must be relative POSIX paths)")
    return PurePosixPath(*parts).as_posix()


def _validate_scope_pattern(pattern: str) -> str:
    if (not isinstance(pattern, str) or not pattern or len(pattern) > 300
            or "\\" in pattern or pattern.startswith("/")
            or re.match(r"^[A-Za-z]:", pattern)
            or any(ord(char) < 32 or ord(char) == 127 for char in pattern)):
        raise ValueError("invalid allowed-path pattern")
    parts = pattern.split("/")
    if any(part in {"", ".", ".."} for part in parts):
        raise ValueError(f"unsafe allowed-path pattern: {pattern!r}")
    if parts[0] not in ALLOWED_REPOSITORY_ROOTS:
        raise ValueError(f"allowed-path pattern is outside approved roots: {pattern!r}")
    return pattern


def validate_task_graph(tasks: Iterable[WorkerTask]) -> list[str]:
    """Validate task data before using identifiers in maps, sets, or graph traversal."""
    try:
        items = list(tasks)
    except (TypeError, ValueError):
        return ["worker tasks must be an iterable of WorkerTask contracts"]
    errors: list[str] = []
    malformed = False
    if not items:
        return ["worker task graph is empty"]
    if len(items) > MAX_SPECIALISTS_PER_RUN:
        errors.append(f"worker count exceeds hard cap ({MAX_SPECIALISTS_PER_RUN})")
    if any(not isinstance(task, WorkerTask) for task in items):
        return errors + ["every worker task must use the WorkerTask contract"]

    valid_ids: list[str] = []
    valid_paths: dict[str, tuple[str, ...]] = {}
    valid_dependencies: dict[str, tuple[str, ...]] = {}
    for task in items:
        task_id_valid = (
            isinstance(task.task_id, str) and bool(task.task_id.strip())
            and len(task.task_id) <= 120
        )
        if not task_id_valid:
            malformed = True
            errors.append("task id must be a bounded non-empty string")
        elif task.task_id in valid_ids:
            malformed = True
            errors.append("duplicate task_id")
        else:
            valid_ids.append(task.task_id)

        if (not isinstance(task.agent_id, str) or not task.agent_id.strip()
                or len(task.agent_id) > 80
                or not isinstance(task.objective, str) or not task.objective.strip()
                or len(task.objective) > 4_000):
            malformed = True
            errors.append(f"{task.task_id!r}: agent id and objective must be bounded non-empty strings")

        if not isinstance(task.allowed_paths, tuple) or not 1 <= len(task.allowed_paths) <= MAX_FILES_PER_TASK:
            malformed = True
            errors.append(f"{task.task_id!r}: provide 1-{MAX_FILES_PER_TASK} allowed path patterns")
        else:
            normalized_patterns = []
            for pattern in task.allowed_paths:
                try:
                    normalized_patterns.append(_validate_scope_pattern(pattern))
                except (TypeError, ValueError) as error:
                    malformed = True
                    errors.append(f"{task.task_id!r}: {error}")
            if len(set(normalized_patterns)) != len(normalized_patterns):
                malformed = True
                errors.append(f"{task.task_id!r}: duplicate allowed path patterns")
            if task_id_valid and len(normalized_patterns) == len(task.allowed_paths):
                valid_paths[task.task_id] = tuple(normalized_patterns)

        if not isinstance(task.depends_on, tuple):
            malformed = True
            errors.append(f"{task.task_id!r}: dependencies must be a tuple of unique task IDs")
        elif any(not isinstance(value, str) or not value.strip() or len(value) > 120
                 for value in task.depends_on):
            malformed = True
            errors.append(f"{task.task_id!r}: dependencies must contain bounded non-empty string IDs")
        elif len(set(task.depends_on)) != len(task.depends_on):
            malformed = True
            errors.append(f"{task.task_id!r}: dependencies must be unique")
        else:
            if task_id_valid:
                valid_dependencies[task.task_id] = task.depends_on
            if task_id_valid and task.task_id in task.depends_on:
                errors.append(f"{task.task_id}: task cannot depend on itself")

    # Malformed data must never reach hash/set/fnmatch operations. Ordinary graph
    # errors (unknown dependencies, cycles, worker cap) remain fully diagnosable.
    if malformed:
        return list(dict.fromkeys(errors))

    by_id = {task.task_id: task for task in items}
    for task_id, dependencies in valid_dependencies.items():
        for dependency in dependencies:
            if dependency not in by_id:
                errors.append(f"{task_id}: unknown dependency {dependency}")

    for index, left in enumerate(items):
        left_paths = valid_paths.get(left.task_id, ())
        for right in items[index + 1:]:
            right_paths = valid_paths.get(right.task_id, ())
            overlap = any(
                a == b or a == "**" or b == "**" or fnmatch(a, b) or fnmatch(b, a)
                or a.rstrip("*") == b.rstrip("*")
                for a in left_paths for b in right_paths
            )
            ordered = left.task_id in valid_dependencies.get(right.task_id, ()) or right.task_id in valid_dependencies.get(left.task_id, ())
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
        for dependency in valid_dependencies.get(task_id, ()):
            visit(dependency)
        visiting.remove(task_id)
        visited.add(task_id)

    for task in items:
        visit(task.task_id)
    return list(dict.fromkeys(errors))

def parse_unified_diff_paths(patch_text: str) -> tuple[str, ...]:
    """Extract and validate actual file paths from a narrow, text-only Git unified diff."""
    if not isinstance(patch_text, str) or not patch_text.strip():
        raise ValueError("empty patch")
    if len(patch_text) > MAX_PATCH_CHARS:
        raise ValueError("patch exceeds size limit")
    if any(marker in patch_text for marker in (
        "GIT binary patch", "Binary files ", "rename from ", "rename to ",
        "deleted file mode ", "old mode ", "new mode ",
    )):
        raise ValueError("binary patches, renames, deletions, and file-mode changes are not allowed")
    for line in patch_text.splitlines():
        if line.startswith("new file mode ") and line != "new file mode 100644":
            raise ValueError("only regular 100644 new files are allowed")

    paths: list[str] = []
    for line in patch_text.splitlines():
        if not line.startswith("diff --git "):
            continue
        header = line[len("diff --git "):]
        if header.startswith('"') or " b/" not in header:
            raise ValueError("quoted or malformed Git diff paths are not supported")
        old_part, new_part = header.split(" b/", 1)
        if not old_part.startswith("a/"):
            raise ValueError("malformed Git diff old path")
        old_path = old_part[2:]
        new_path = new_part
        if old_path != new_path:
            raise ValueError("patch renames are not allowed")
        paths.append(normalize_repo_path(new_path))

    if not paths:
        raise ValueError("patch contains no Git diff file headers")
    if len(paths) > MAX_FILES_PER_TASK:
        raise ValueError(f"patch changes more than {MAX_FILES_PER_TASK} files")
    if len(set(paths)) != len(paths):
        raise ValueError("patch contains duplicate file headers")

    old_headers = [line[4:] for line in patch_text.splitlines() if line.startswith("--- ")]
    new_headers = [line[4:] for line in patch_text.splitlines() if line.startswith("+++ ")]
    if len(old_headers) != len(paths) or len(new_headers) != len(paths):
        raise ValueError("patch file headers do not match its diff file count")
    for path, old_header, new_header in zip(paths, old_headers, new_headers):
        if old_header not in {f"a/{path}", "/dev/null"}:
            raise ValueError(f"patch old-file header does not match declared path: {path}")
        if new_header != f"b/{path}":
            raise ValueError(f"patch new-file header does not match declared path: {path}")
    return tuple(paths)


def validate_patch(proposal: PatchProposal, task: WorkerTask) -> list[str]:
    errors: list[str] = []
    if not isinstance(proposal, PatchProposal) or not isinstance(task, WorkerTask):
        return ["proposal and task must use their declared contracts"]
    if proposal.task_id != task.task_id:
        errors.append("patch task_id does not match assigned task")
    if not isinstance(proposal.files, tuple) or not proposal.files:
        errors.append("patch contains no declared files")
        declared: tuple[str, ...] = ()
    else:
        declared_list = []
        for path in proposal.files:
            try:
                declared_list.append(normalize_repo_path(path))
            except ValueError as error:
                errors.append(str(error))
        declared = tuple(declared_list)
        if len(set(declared)) != len(declared):
            errors.append("patch contains duplicate file paths")
    if not isinstance(proposal.patch_text, str) or not proposal.patch_text.strip():
        errors.append("empty patch")
    elif len(proposal.patch_text) > MAX_PATCH_CHARS:
        errors.append("patch exceeds size limit")
    else:
        try:
            actual_paths = parse_unified_diff_paths(proposal.patch_text)
            if set(actual_paths) != set(declared):
                errors.append("declared files do not exactly match the unified diff paths")
        except ValueError as error:
            errors.append(str(error))
    for path in declared:
        if not any(fnmatch(path, pattern) for pattern in task.allowed_paths):
            errors.append(f"path outside task ownership: {path}")
    return list(dict.fromkeys(errors))


def find_patch_conflicts(proposals: Iterable[PatchProposal]) -> list[str]:
    owners: dict[str, str] = {}
    conflicts: list[str] = []
    for proposal in proposals:
        for path in proposal.files:
            try:
                normalized = normalize_repo_path(path)
            except ValueError:
                conflicts.append(f"unsafe path in proposal from {proposal.task_id}")
                continue
            previous = owners.get(normalized)
            if previous is not None and previous != proposal.task_id:
                conflicts.append(f"{normalized}: {previous} conflicts with {proposal.task_id}")
            else:
                owners[normalized] = proposal.task_id
    return conflicts
