mod agent;
mod git;
mod teardown;
mod terminal;
mod workspace;

use tauri::Manager;
use workspace::{WorkspaceState, WorkspaceTrustState};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(WorkspaceState::default())
        .manage(WorkspaceTrustState::default())
        .manage(terminal::TerminalManager::default())
        .invoke_handler(tauri::generate_handler![
            workspace::open_workspace,
            workspace::workspace_root_path,
            workspace::workspace_trust_status,
            workspace::trust_workspace,
            workspace::list_workspace_files,
            workspace::read_workspace_file,
            workspace::write_workspace_file,
            workspace::create_workspace_file,
            workspace::create_workspace_directory,
            workspace::rename_workspace_entry,
            workspace::delete_workspace_entry,
            workspace::search_workspace,
            terminal::terminal_create,
            terminal::terminal_write,
            terminal::terminal_ack_output,
            terminal::terminal_resize,
            terminal::terminal_close,
            agent::agent_list_models,
            agent::agent_run_task,
            git::git_status
        ])
        .build(tauri::generate_context!())
        .expect("error while building NERITH ALGO");

    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested { .. } => {
            app.state::<terminal::TerminalManager>().shutdown_all();
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => {
            app.state::<terminal::TerminalManager>()
                .close_sessions_for_window(&label);
        }
        _ => {}
    });
}
