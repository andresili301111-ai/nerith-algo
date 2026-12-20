use serde::Serialize;
use std::{
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use walkdir::WalkDir;

const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const MAX_TREE_ENTRIES: usize = 10_000;
const MAX_SEARCH_RESULTS: usize = 2_000;
const MAX_SEARCH_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
const MAX_SEARCH_ENTRIES: usize = 10_000;

#[derive(Default)]
pub struct WorkspaceState(pub Mutex<Option<PathBuf>>);

#[derive(Default)]
pub struct WorkspaceTrustState(pub Mutex<bool>);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub path: String,
    pub name: String,
    pub kind: String,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub path: String,
    pub line_number: usize,
    pub line: String,
}

fn workspace_root(state: &State<'_, WorkspaceState>) -> Result<PathBuf, String> {
    state
        .0
        .lock()
        .map_err(|_| "Workspace state is unavailable.".to_string())?
        .clone()
        .ok_or_else(|| "Open a workspace folder first.".to_string())
}

fn relative_path(input: &str) -> Result<PathBuf, String> {
    if input.trim().is_empty() {
        return Err("A workspace-relative path is required.".into());
    }
    let path = Path::new(input);
    if path.is_absolute()
        || path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err("Path must stay inside the selected workspace.".into());
    }
    if path.components().any(|component| {
        matches!(
            component,
            Component::Normal(name) if name == ".git" || name == ".nerith-trash"
        )
    }) {
        return Err("Access to reserved workspace metadata is blocked.".into());
    }
    Ok(path.to_path_buf())
}

fn existing_path(root: &Path, input: &str) -> Result<PathBuf, String> {
    let relative = relative_path(input)?;
    let candidate = root.join(relative);
    let canonical = candidate
        .canonicalize()
        .map_err(|_| "The requested workspace item does not exist.".to_string())?;
    if !canonical.starts_with(root) {
        return Err("Access outside the selected workspace is blocked.".into());
    }
    let metadata = fs::symlink_metadata(&candidate)
        .map_err(|_| "Could not inspect the requested workspace item.".to_string())?;
    if metadata.file_type().is_symlink() {
        return Err("Symbolic links are not opened by the workspace editor.".into());
    }
    Ok(canonical)
}

fn new_file_path(root: &Path, input: &str) -> Result<PathBuf, String> {
    let relative = relative_path(input)?;
    let candidate = root.join(relative);
    let parent = candidate
        .parent()
        .ok_or_else(|| "A parent folder is required.".to_string())?
        .canonicalize()
        .map_err(|_| "The parent folder does not exist.".to_string())?;
    if !parent.starts_with(root) {
        return Err("Access outside the selected workspace is blocked.".into());
    }
    Ok(parent.join(
        candidate
            .file_name()
            .ok_or_else(|| "A file name is required.".to_string())?,
    ))
}

fn ignored_directory(name: &str) -> bool {
    matches!(
        name,
        ".git" | ".nerith-trash" | "node_modules" | "target" | "dist" | ".next" | ".venv" | "venv"
    )
}

#[tauri::command]
pub async fn open_workspace(
    app: AppHandle,
    window: tauri::Window,
    state: State<'_, WorkspaceState>,
    trust: State<'_, WorkspaceTrustState>,
    terminals: State<'_, crate::terminal::TerminalManager>,
) -> Result<Option<String>, String> {
    let Some(selected) = app
        .dialog()
        .file()
        .set_title("Open NERITH workspace")
        .blocking_pick_folder()
    else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|_| "The selected folder path is unavailable.".to_string())?
        .canonicalize()
        .map_err(|_| "The selected folder could not be opened.".to_string())?;
    if !path.is_dir() {
        return Err("Select a folder, not a file.".into());
    }
    terminals.close_sessions_for_window(window.label());
    *trust
        .0
        .lock()
        .map_err(|_| "Workspace trust state is unavailable.".to_string())? = false;
    *state
        .0
        .lock()
        .map_err(|_| "Workspace state is unavailable.".to_string())? = Some(path.clone());
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn trust_workspace(
    workspace: State<'_, WorkspaceState>,
    trust: State<'_, WorkspaceTrustState>,
) -> Result<(), String> {
    if workspace
        .0
        .lock()
        .map_err(|_| "Workspace state is unavailable.".to_string())?
        .is_none()
    {
        return Err("Open a workspace before trusting it.".into());
    }
    *trust
        .0
        .lock()
        .map_err(|_| "Workspace trust state is unavailable.".to_string())? = true;
    Ok(())
}

#[tauri::command]
pub fn workspace_trust_status(state: State<'_, WorkspaceTrustState>) -> Result<bool, String> {
    Ok(*state
        .0
        .lock()
        .map_err(|_| "Workspace trust state is unavailable.".to_string())?)
}

#[tauri::command]
pub fn workspace_root_path(state: State<'_, WorkspaceState>) -> Result<Option<String>, String> {
    Ok(state
        .0
        .lock()
        .map_err(|_| "Workspace state is unavailable.".to_string())?
        .as_ref()
        .map(|path| path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub fn list_workspace_files(
    state: State<'_, WorkspaceState>,
) -> Result<Vec<WorkspaceEntry>, String> {
    let root = workspace_root(&state)?;
    let mut entries = Vec::new();
    for entry in WalkDir::new(&root)
        .min_depth(1)
        .max_depth(12)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            !entry.file_type().is_dir() || !ignored_directory(&entry.file_name().to_string_lossy())
        })
        .filter_map(Result::ok)
    {
        if entries.len() >= MAX_TREE_ENTRIES {
            break;
        }
        if entry.file_type().is_symlink() {
            continue;
        }
        let relative = entry
            .path()
            .strip_prefix(&root)
            .map_err(|_| "Workspace traversal escaped its root.".to_string())?;
        let metadata = entry
            .metadata()
            .map_err(|_| "Could not inspect a workspace item.".to_string())?;
        entries.push(WorkspaceEntry {
            path: relative.to_string_lossy().replace('\\', "/"),
            name: entry.file_name().to_string_lossy().into_owned(),
            kind: if entry.file_type().is_dir() {
                "directory"
            } else {
                "file"
            }
            .into(),
            size: metadata.len(),
        });
    }
    entries.sort_by(|a, b| {
        let a_dir = a.kind == "directory";
        let b_dir = b.kind == "directory";
        b_dir.cmp(&a_dir).then_with(|| a.path.cmp(&b.path))
    });
    Ok(entries)
}

#[tauri::command]
pub fn read_workspace_file(
    path: String,
    state: State<'_, WorkspaceState>,
) -> Result<String, String> {
    let root = workspace_root(&state)?;
    let file = existing_path(&root, &path)?;
    if !file.is_file() {
        return Err("The selected workspace item is not a file.".into());
    }
    let metadata = fs::metadata(&file).map_err(|_| "Could not inspect the file.".to_string())?;
    if metadata.len() > MAX_FILE_BYTES {
        return Err("Files larger than 2 MB are not opened in the editor.".into());
    }
    fs::read_to_string(file)
        .map_err(|_| "The file is not valid UTF-8 text or cannot be read.".into())
}

#[tauri::command]
pub fn write_workspace_file(
    path: String,
    content: String,
    state: State<'_, WorkspaceState>,
) -> Result<(), String> {
    if content.len() as u64 > MAX_FILE_BYTES {
        return Err("Files larger than 2 MB cannot be saved by the editor.".into());
    }
    let root = workspace_root(&state)?;
    let target = new_file_path(&root, &path)?;
    if target.exists() {
        let canonical = existing_path(&root, &path)?;
        if !canonical.is_file() {
            return Err("Only regular files can be overwritten.".into());
        }
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "System clock is unavailable.".to_string())?
        .as_nanos();
    let temp = target.with_file_name(format!(".nerith-write-{}-{nonce}.tmp", std::process::id()));
    let result = (|| -> Result<(), String> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| "Could not create a temporary save file.".to_string())?;
        file.write_all(content.as_bytes())
            .map_err(|_| "Could not write the file contents.".to_string())?;
        file.sync_all()
            .map_err(|_| "Could not flush the file contents.".to_string())?;
        fs::rename(&temp, &target).map_err(|_| "Could not replace the target file.".to_string())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[tauri::command]
pub fn create_workspace_file(path: String, state: State<'_, WorkspaceState>) -> Result<(), String> {
    let root = workspace_root(&state)?;
    let target = new_file_path(&root, &path)?;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map(|_| ())
        .map_err(|_| "Could not create the file. It may already exist.".to_string())
}

#[tauri::command]
pub fn create_workspace_directory(
    path: String,
    state: State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_root(&state)?;
    let target = new_file_path(&root, &path)?;
    fs::create_dir(target)
        .map_err(|_| "Could not create the folder. It may already exist.".to_string())
}

#[tauri::command]
pub fn rename_workspace_entry(
    path: String,
    new_path: String,
    state: State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_root(&state)?;
    let source = existing_path(&root, &path)?;
    let target = new_file_path(&root, &new_path)?;
    if target.exists() {
        return Err("An item with that name already exists.".into());
    }
    fs::rename(source, target).map_err(|_| "Could not rename the workspace item.".to_string())
}

#[tauri::command]
pub fn delete_workspace_entry(
    path: String,
    state: State<'_, WorkspaceState>,
) -> Result<(), String> {
    let root = workspace_root(&state)?;
    let target = existing_path(&root, &path)?;
    if target == root {
        return Err("The workspace root cannot be deleted.".into());
    }
    if target.is_dir() {
        fs::remove_dir_all(target).map_err(|_| "Could not delete the workspace folder.".to_string())
    } else {
        fs::remove_file(target).map_err(|_| "Could not delete the workspace file.".to_string())
    }
}

#[tauri::command]
pub fn search_workspace(
    query: String,
    case_sensitive: bool,
    state: State<'_, WorkspaceState>,
) -> Result<Vec<SearchMatch>, String> {
    let query = query.trim();
    if query.is_empty() || query.len() > 256 {
        return Err("Search text must contain between 1 and 256 characters.".into());
    }
    let root = workspace_root(&state)?;
    let needle = if case_sensitive {
        query.to_string()
    } else {
        query.to_lowercase()
    };
    let mut results = Vec::new();
    let mut scanned = 0usize;
    let mut scanned_bytes = 0u64;
    let mut visited_entries = 0usize;
    for entry in WalkDir::new(&root)
        .min_depth(1)
        .max_depth(12)
        .follow_links(false)
        .into_iter()
        .filter_entry(|entry| {
            !entry.file_type().is_dir() || !ignored_directory(&entry.file_name().to_string_lossy())
        })
        .filter_map(Result::ok)
    {
        visited_entries += 1;
        if visited_entries > MAX_SEARCH_ENTRIES
            || results.len() >= MAX_SEARCH_RESULTS
            || scanned >= 5_000
            || scanned_bytes >= MAX_SEARCH_TOTAL_BYTES
        {
            break;
        }
        if !entry.file_type().is_file() {
            continue;
        }
        scanned += 1;
        let metadata = match entry.metadata() {
            Ok(value) if value.len() <= MAX_SEARCH_FILE_BYTES => value,
            _ => continue,
        };
        scanned_bytes = scanned_bytes.saturating_add(metadata.len());
        if scanned_bytes > MAX_SEARCH_TOTAL_BYTES {
            break;
        }
        let contents = match fs::read_to_string(entry.path()) {
            Ok(value) => value,
            Err(_) => continue,
        };
        for (index, line) in contents.lines().enumerate() {
            let haystack = if case_sensitive {
                line.to_string()
            } else {
                line.to_lowercase()
            };
            if haystack.contains(&needle) {
                let relative = entry
                    .path()
                    .strip_prefix(&root)
                    .map_err(|_| "Workspace traversal escaped its root.".to_string())?;
                results.push(SearchMatch {
                    path: relative.to_string_lossy().replace('\\', "/"),
                    line_number: index + 1,
                    line: line.chars().take(500).collect(),
                });
                if results.len() >= MAX_SEARCH_RESULTS {
                    break;
                }
            }
        }
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_absolute_and_parent_paths() {
        assert!(relative_path("/etc/passwd").is_err());
        assert!(relative_path("../outside.txt").is_err());
        assert!(relative_path("folder/../../outside.txt").is_err());
        assert!(relative_path("src/main.rs").is_ok());
        assert!(relative_path(".git/config").is_err());
    }

    #[test]
    fn ignored_build_and_dependency_directories() {
        assert!(ignored_directory("node_modules"));
        assert!(ignored_directory(".git"));
        assert!(ignored_directory("target"));
        assert!(!ignored_directory("src"));
    }
}
