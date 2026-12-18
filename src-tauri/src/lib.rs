mod workspace;

use workspace::WorkspaceState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(WorkspaceState::default())
        .invoke_handler(tauri::generate_handler![
            workspace::open_workspace,
            workspace::workspace_root_path,
            workspace::list_workspace_files,
            workspace::read_workspace_file,
            workspace::write_workspace_file,
            workspace::create_workspace_file,
            workspace::create_workspace_directory,
            workspace::rename_workspace_entry,
            workspace::delete_workspace_entry,
            workspace::search_workspace
        ])
        .run(tauri::generate_context!())
        .expect("error while running NERITH ALGO");
}
