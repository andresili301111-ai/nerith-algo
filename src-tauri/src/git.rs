use serde::Serialize;
use std::{
    env,
    ffi::OsString,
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

fn git_program() -> OsString {
    let executable = format!("git{}", env::consts::EXE_SUFFIX);
    if let Some(path) = env::var_os("PATH") {
        for directory in env::split_paths(&path) {
            let candidate = directory.join(&executable);
            if candidate.is_file() {
                return candidate.into_os_string();
            }
        }
    }

    #[cfg(target_os = "macos")]
    for candidate in [
        "/usr/bin/git",
        "/opt/homebrew/bin/git",
        "/usr/local/bin/git",
    ] {
        if Path::new(candidate).is_file() {
            return OsString::from(candidate);
        }
    }

    #[cfg(target_os = "linux")]
    for candidate in ["/usr/bin/git", "/usr/local/bin/git"] {
        if Path::new(candidate).is_file() {
            return OsString::from(candidate);
        }
    }

    OsString::from(executable)
}

fn git_output(root: &Path, args: &[&str]) -> Result<Option<String>, String> {
    let output = Command::new(git_program())
        .args(args)
        .current_dir(root)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|_| "Git is not installed or could not be started.".to_string())?;

    if !output.status.success() {
        return Ok(None);
    }

    Ok(Some(String::from_utf8_lossy(&output.stdout).into_owned()))
}

fn run_git(root: &Path) -> Result<(String, String), String> {
    let Some(prefix) = git_output(root, &["rev-parse", "--show-prefix"])? else {
        return Ok((String::new(), String::new()));
    };
    let prefix = prefix
        .trim_end_matches(|character| character == '\r' || character == '\n')
        .to_string();

    let Some(status) = git_output(
        root,
        &[
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--branch",
            "--untracked-files=normal",
        ],
    )?
    else {
        return Ok((String::new(), prefix));
    };

    Ok((status, prefix))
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

fn parse_status(output: &str, prefix: &str) -> GitStatus {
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
        let raw_path = &record[3..];
        let relative_path = if prefix.is_empty() {
            raw_path
        } else if let Some(path) = raw_path.strip_prefix(prefix) {
            path
        } else {
            // Git reports paths relative to the repository root. Ignore entries
            // outside the selected workspace when the user opened a subfolder.
            continue;
        };
        let path = relative_path.trim_end_matches('/').to_string();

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

    changes.sort_by(|left, right| left.path.to_lowercase().cmp(&right.path.to_lowercase()));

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

    let (output, prefix) = run_git(&root)?;
    Ok(parse_status(&output, &prefix))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_branch_and_common_worktree_states() {
        let parsed = parse_status(
            "## main...origin/main\0 M src/main.rs\0A  staged.ts\0?? new.py\0 D old.txt\0",
            "",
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
        let parsed = parse_status(
            "## feature/demo\0R  new-name.ts\0old-name.ts\0 M keep.ts\0",
            "",
        );

        assert_eq!(parsed.changes.len(), 2);
        assert_eq!(parsed.changes[0].path, "keep.ts");
        assert_eq!(parsed.changes[1].path, "new-name.ts");
        assert_eq!(parsed.changes[1].status, "renamed");
    }

    #[test]
    fn strips_repository_prefix_for_workspace_subdirectories() {
        let parsed = parse_status(
            "## main\0 M project/src/main.rs\0?? project/new-dir/\0",
            "project/",
        );

        assert_eq!(parsed.changes.len(), 2);
        assert_eq!(parsed.changes[0].path, "new-dir");
        assert_eq!(parsed.changes[0].status, "untracked");
        assert_eq!(parsed.changes[1].path, "src/main.rs");
    }

    #[test]
    fn non_repository_output_is_empty() {
        let parsed = parse_status("", "");

        assert!(!parsed.is_repo);
        assert!(parsed.changes.is_empty());
    }
}
