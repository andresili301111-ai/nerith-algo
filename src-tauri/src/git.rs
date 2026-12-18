use serde::Serialize;
use std::{
    path::Path,
    process::{Command, Stdio},
};
use tauri::State;

use crate::workspace::WorkspaceState;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitChange {
    pub path: String,
    pub status: String,
    pub staged: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatus {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub changes: Vec<GitChange>,
}

fn run_git(root: &Path) -> Result<String, String> {
    let output = Command::new("git")
        .args([
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--untracked-files=normal",
        ])
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "Git is not installed or could not be started.".to_string())?;

    if !output.status.success() {
        return Ok(String::new());
    }

    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn classify(index: char, worktree: char) -> (&'static str, bool) {
    if index == 'U'
        || worktree == 'U'
        || (index == 'A' && worktree == 'A')
        || (index == 'D' && worktree == 'D')
    {
        return ("conflict", index != ' ');
    }
    if index == '?' && worktree == '?' {
        return ("untracked", false);
    }
    if index == 'R' || worktree == 'R' {
        return ("renamed", index != ' ');
    }
    if index == 'D' || worktree == 'D' {
        return ("deleted", index != ' ');
    }
    if index == 'A' || worktree == 'A' {
        return ("added", index != ' ');
    }

    ("modified", index != ' ')
}

fn parse_status(output: &str) -> GitStatus {
    let mut tokens = output.split('\0');
    let header = tokens.next().unwrap_or_default();

    if !header.starts_with("## ") {
        return GitStatus {
            is_repo: false,
            branch: None,
            changes: Vec::new(),
        };
    }

    let branch = header
        .trim_start_matches("## ")
        .split("...")
        .next()
        .map(str::to_string);
    let mut changes = Vec::new();

    while let Some(record) = tokens.next() {
        if record.len() < 4 {
            continue;
        }

        let bytes = record.as_bytes();
        let index = bytes[0] as char;
        let worktree = bytes[1] as char;
        let path = record[3..].to_string();

        if path.is_empty() {
            continue;
        }

        if index == 'R' || worktree == 'R' || index == 'C' || worktree == 'C' {
            let _ = tokens.next();
        }

        let (status, staged) = classify(index, worktree);
        changes.push(GitChange {
            path,
            status: status.to_string(),
            staged,
        });
    }

    changes.sort_by(|left, right| {
        left.path
            .to_lowercase()
            .cmp(&right.path.to_lowercase())
    });

    GitStatus {
        is_repo: true,
        branch,
        changes,
    }
}

#[tauri::command(async)]
pub fn git_status(workspace: State<'_, WorkspaceState>) -> Result<GitStatus, String> {
    let root = workspace
        .0
        .lock()
        .map_err(|_| "Workspace state is unavailable.".to_string())?
        .clone()
        .ok_or_else(|| "Open a workspace folder first.".to_string())?;

    let output = run_git(&root)?;
    Ok(parse_status(&output))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_and_common_worktree_states() {
        let parsed = parse_status(
            "## main...origin/main\0 M src/main.rs\0A  staged.ts\0?? new.py\0 D old.txt\0",
        );

        assert!(parsed.is_repo);
        assert_eq!(parsed.branch.as_deref(), Some("main"));
        assert_eq!(parsed.changes.len(), 4);
        assert_eq!(parsed.changes[0].status, "untracked");
        assert_eq!(
            parsed
                .changes
                .iter()
                .find(|change| change.path == "src/main.rs")
                .unwrap()
                .status,
            "modified"
        );
        assert!(
            parsed
                .changes
                .iter()
                .find(|change| change.path == "staged.ts")
                .unwrap()
                .staged
        );
        assert_eq!(
            parsed
                .changes
                .iter()
                .find(|change| change.path == "old.txt")
                .unwrap()
                .status,
            "deleted"
        );
    }

    #[test]
    fn consumes_rename_source_record() {
        let parsed = parse_status("## feature/demo\0R  new-name.ts\0old-name.ts\0 M keep.ts\0");

        assert_eq!(parsed.changes.len(), 2);
        assert_eq!(parsed.changes[0].path, "keep.ts");
        assert_eq!(parsed.changes[1].path, "new-name.ts");
        assert_eq!(parsed.changes[1].status, "renamed");
    }

    #[test]
    fn non_repository_output_is_empty() {
        let parsed = parse_status("");

        assert!(!parsed.is_repo);
        assert!(parsed.changes.is_empty());
    }
}
