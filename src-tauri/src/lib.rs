mod document_service;
mod auto_references;
mod mcp;
mod mcp_service;
mod project_store;
mod setting;
mod cloud_sync;
mod updates;
mod icons;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().pubkey(updates::public_key()).build())
        .manage(updates::Downloads::default())
        .setup(|app| {
            project_store::configure_resource_directory(app.handle());
            project_store::configure_local_projects(app.handle());
            mcp::initialize(app.handle()).map_err(std::io::Error::other)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            updates::can_install_update, updates::download_update, updates::cancel_update, updates::install_update,
            mcp::mcp_status, mcp::mcp_configure, mcp::mcp_connection_config, mcp::mcp_reset_token,
            mcp::mcp_editor_ack, mcp::mcp_history, mcp::mcp_restore, mcp::mcp_clear_history,
            project_store::save_document_versioned,
            auto_references::backfill::undo_setting_links, auto_references::backfill::setting_link_rebase,
            mcp_service::desktop::read_changed_documents,
            cloud_sync::cloud_status, cloud_sync::cloud_configure, cloud_sync::cloud_test,
            cloud_sync::cloud_sync_now, cloud_sync::cloud_history, cloud_sync::cloud_restore, cloud_sync::cloud_reconcile,
            project_store::projects_root_path,
            project_store::consume_initial_welcome_state,
            project_store::list_projects,
            project_store::create_project,
            project_store::create_typed_project,
            project_store::scenes::project_workbench,
            project_store::scenes::save_scene_changes,
            mcp_service::memory::project_library,
            mcp_service::memory::stale_memories,
            mcp_service::memory::save_library,
            mcp_service::events::project_timeline,
            mcp_service::events::preview_event_times,
            mcp_service::events::branches::preview_route,
            mcp_service::events::branches::inspect_passage,
            mcp_service::events::branches::audit::inspect_story,
            mcp_service::events::branches::flags::flag_report,
            mcp_service::events::save_timeline,
            mcp_service::reviews::project_reviews,
            mcp_service::reviews::save_review,
            project_store::export_project,
            project_store::health::project_health,
            project_store::health::verify_backup,
            project_store::create_auto_backup,
            project_store::import_project,
            project_store::import_local_image,
            project_store::copy_project_image,
            project_store::import_image_bytes,
            project_store::list_image_assets,
            project_store::import_remote_image,
            project_store::rename_project,
            project_store::delete_project,
            project_store::list_documents,
            project_store::recovery::list_recovery_drafts,
            project_store::recovery::create_recovery_copy,
            project_store::recovery::save_recovery_draft,
            project_store::recovery::delete_recovery_draft,
            project_store::recovery::promote_recovery_draft,
            project_store::read_project_document,
            project_store::list_directories,
            project_store::create_document_with_profile,
            setting::list_setting_types,
            setting::list_setting_type_colors,
            project_store::create_directory,
            project_store::rename_directory,
            project_store::delete_document,
            project_store::delete_directory,
            project_store::reorder_documents,
            project_store::move_document,
            project_store::reorder_directories,
            project_store::list_backlinks,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Loreweave");
}
