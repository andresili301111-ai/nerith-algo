mod git;
mod integrations;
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
        .manage(integrations::IntegrationsState::default())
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
            git::git_status,
            integrations::integrations_registry_list,
            integrations::integrations_list_connections,
            integrations::integrations_save_connection,
            integrations::integrations_connect,
            integrations::integrations_test_connection,
            integrations::integrations_disconnect,
            integrations::integrations_delete_connection,
            integrations::integrations_fetch_ticker,
            integrations::integrations_fetch_candles,
            integrations::integrations_fetch_order_book,
            integrations::integrations_fetch_trades,
            integrations::integrations_fetch_markets,
            integrations::integrations_fetch_balance,
            integrations::integrations_fetch_my_trades,
            integrations::integrations_start_stream,
            integrations::integrations_stop_stream
        ])
        .build(tauri::generate_context!())
        .expect("error while building NERITH ALGO");

    app.run(|app, event| match event {
        tauri::RunEvent::ExitRequested { .. } => {
            app.state::<terminal::TerminalManager>().shutdown_all();
            app.state::<integrations::IntegrationsState>()
                .shutdown_all();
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
