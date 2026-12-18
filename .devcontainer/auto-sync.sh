#!/usr/bin/env bash
# Keep this Codespace workspace in sync with its tracked remote branch.
# Only fast-forward when there are no local edits, to avoid overwriting work.
set -u

while true; do
  sleep 10

  branch="$(git branch --show-current 2>/dev/null || true)"
  if [ -z "$branch" ]; then
    continue
  fi

  if ! git diff --quiet || ! git diff --cached --quiet; then
    continue
  fi

  git fetch --quiet origin "$branch" || continue
  git merge --ff-only --quiet "origin/$branch" || true
done
