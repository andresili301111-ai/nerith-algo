#!/usr/bin/env python3
"""Render a bounded, human-readable GitHub Actions summary for Cloud Autopilot."""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any

MAX_SUMMARY_CHARS = 12_000


def _clip(value: Any, limit: int) -> str:
    text = ("" if value is None else str(value)).replace("\r", " ").replace("\n", " ").strip()
    if len(text) <= limit:
        return text
    return text[: max(0, limit - 1)] + "…"


def render_summary(report: dict[str, Any]) -> str:
    """Include operational facts, never the full histories/tool payloads."""
    if not isinstance(report, dict):
        raise ValueError("workflow report must be a JSON object")

    lines = [
        "## NERITH Cloud Autopilot",
        "",
        f"- **Status:** {_clip(report.get('status', 'unknown'), 80)}",
        f"- **Stop reason:** {_clip(report.get('stop_reason', 'unknown'), 160)}",
        f"- **Completed iterations:** {report.get('completed_iterations', 0)}",
        f"- **Changed files:** {len(report.get('changed', [])) if isinstance(report.get('changed'), list) else 0}",
        f"- **Quota exhausted:** {bool(report.get('quota_exhausted', False))}",
        "",
        "### Result",
        _clip(report.get("summary", "No summary was produced."), 1200),
    ]

    changed = report.get("changed")
    if isinstance(changed, list) and changed:
        lines.extend(["", "### Changed paths"])
        lines.extend(f"- {_clip(path, 240)}" for path in changed[:30])
        if len(changed) > 30:
            lines.append(f"- … and {len(changed) - 30} more")

    checks = report.get("checks")
    if isinstance(checks, list) and checks:
        lines.extend(["", "### Validation"])
        for item in checks[:30]:
            if isinstance(item, dict):
                lines.append(
                    f"- {_clip(item.get('check', 'check'), 80)}: "
                    f"{'passed' if item.get('success') is True else 'not passed'}"
                )
        if len(checks) > 30:
            lines.append(f"- … and {len(checks) - 30} more checks")

    iterations = report.get("iterations")
    if isinstance(iterations, list) and iterations:
        lines.extend(["", "### Iterations"])
        for item in iterations[-12:]:
            if isinstance(item, dict):
                lines.append(
                    f"- #{item.get('iteration', '?')} — "
                    f"{_clip(item.get('status', 'unknown'), 60)}: "
                    f"{_clip(item.get('summary', ''), 300)}"
                )

    usage = report.get("token_usage")
    if isinstance(usage, dict):
        lines.extend([
            "",
            "### Usage",
            f"- Provider-reported Neurons: {_clip(usage.get('provider_reported_neurons', 'not reported'), 80)}",
            f"- Local estimate: {_clip(usage.get('estimated_neurons', 'not available'), 80)}",
            f"- Requests in ledger: {_clip(usage.get('requests', 'not available'), 40)}",
            "- Provider usage and local estimates are different measurements, not an invoice.",
        ])

    rendered = "\n".join(lines).strip()
    if len(rendered) > MAX_SUMMARY_CHARS:
        rendered = rendered[: MAX_SUMMARY_CHARS - 32].rstrip() + "\n\n… summary truncated."
    return rendered + "\n"


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: workflow_report.py REPORT.json", file=sys.stderr)
        return 2
    try:
        payload = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
        sys.stdout.write(render_summary(payload))
    except (OSError, UnicodeError, json.JSONDecodeError, ValueError, TypeError) as error:
        print(f"Could not render Autopilot summary: {type(error).__name__}: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
