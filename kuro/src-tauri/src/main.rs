#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent;
mod chats;
mod dap;
mod encoding;
mod files;
mod fim;
mod git;
mod linters;
mod lsp;
mod mcp;
mod media;
mod preview;
mod profiles;
mod search;
mod snapshots;
mod terminal;
mod watch;

use std::path::PathBuf;
use tauri::{DragDropEvent, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

/// Carpeta única para configuración, sesión y caché.
/// Si existe `kuro-data` junto al ejecutable, la app funciona en modo portable.
fn data_dir() -> PathBuf {
    let portable = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("kuro-data")));
    if let Some(dir) = portable.filter(|dir| dir.is_dir()) {
        return dir;
    }
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    base.join("Kuro")
}

fn main() {
    let dir = data_dir();
    if files::focus_if_already_running(&dir) {
        return;
    }
    let webview_dir = dir.join("webview");

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol(preview::SCHEME, |ctx, request| preview::serve(ctx.app_handle(), &request))
        .manage(files::Access::new(dir))
        .manage(terminal::Terminals::default())
        .manage(lsp::Lsp::default())
        .manage(agent::Chats::default())
        .manage(dap::Dap::default())
        .manage(fim::Fim::default())
        .manage(mcp::Mcp::default())
        .manage(watch::Watch::default())
        .manage(preview::Preview::default())
        .manage(linters::Linters::default())
        // Soltar un archivo sobre la ventana es una elección del usuario, como un diálogo.
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, position }) = event {
                let access = window.state::<files::Access>();
                let items: Vec<files::Dropped> = paths.iter().filter_map(|path| access.allow_dropped(path)).collect();
                let _ = window.emit("kuro://dropped", (items, position.x, position.y));
            }
        })
        .setup(move |app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .title("Kuro")
                .inner_size(1360.0, 860.0)
                .min_inner_size(900.0, 560.0)
                .decorations(false)
                .data_directory(webview_dir.clone())
                .build()?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            files::pick_folder,
            files::pick_files,
            files::pick_save_path,
            files::recent,
            files::reopen,
            files::read_file,
            files::write_file,
            files::stat_files,
            files::list_dir,
            files::create_entry,
            files::rename_entry,
            files::trash_entry,
            files::load_state,
            files::save_state,
            files::read_config,
            files::write_config,
            files::clipboard_read,
            files::clipboard_write,
            files::new_window,
            files::is_new_window,
            files::focus_window,
            files::set_workspace_roots,
            terminal::term_open,
            terminal::term_write,
            terminal::term_resize,
            terminal::term_close,
            profiles::terminal_list_profiles,
            preview::preview_set,
            preview::preview_asset,
            linters::linter_detect_all,
            linters::linter_run,
            linters::formatter_run,
            git::git_trust,
            git::git_status,
            git::git_stage,
            git::git_unstage,
            git::git_discard,
            git::git_diff,
            git::git_commit,
            git::git_branches,
            git::git_switch,
            git::git_log,
            git::git_sync,
            git::git_init,
            git::git_blame,
            git::git_stash,
            git::git_apply_hunk,
            chats::chat_save,
            chats::chat_list,
            chats::chat_load,
            lsp::lsp_trust,
            lsp::lsp_start,
            lsp::lsp_send,
            lsp::lsp_stop,
            dap::dap_start,
            dap::dap_send,
            dap::dap_stop,
            mcp::mcp_list_servers,
            mcp::mcp_toggle_server,
            mcp::mcp_restart_server,
            mcp::mcp_list_tools,
            mcp::mcp_call_tool,
            mcp::mcp_get_logs,
            mcp::mcp_trust,
            mcp::mcp_allow_tool,
            agent::ai_settings,
            agent::ai_set_cloud,
            agent::ai_set_key,
            agent::ai_models,
            agent::ai_model_limits,
            agent::ai_model_context,
            agent::ai_chat,
            agent::ai_cancel,
            agent::ai_complete,
            agent::ai_complete_cancel,
            agent::agent_run_command,
            agent::agent_set_turbo,
            agent::agent_command_risk,
            agent::agent_list_skills,
            agent::agent_save_skill,
            agent::agent_delete_skill,
            agent::agent_read_rules,
            agent::agent_write_rules,
            search::list_files,
            search::search_files,
            search::replace_files,
            search::preview_replace,
            git::git_file_versions,
            snapshots::snapshot_add,
            snapshots::snapshot_mark,
            snapshots::snapshot_list,
            snapshots::snapshot_before,
            snapshots::snapshot_restore,
            watch::watch_set,
            media::media_status,
            media::media_action,
            media::media_stop,
        ])
        .build(tauri::generate_context!())
        .expect("no se pudo iniciar Kuro")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                app.state::<lsp::Lsp>().stop_all();
                app.state::<dap::Dap>().stop_all();
                app.state::<mcp::Mcp>().stop_all();
                media::stop_worker();
            }
        });
}
