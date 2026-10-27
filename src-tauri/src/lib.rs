mod project_store;
mod cloud_sync;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            project_store::configure_resource_directory(app.handle());
            project_store::configure_asset_protocol_scope(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            cloud_sync::cloud_status, cloud_sync::cloud_configure, cloud_sync::cloud_test,
            cloud_sync::cloud_sync_now, cloud_sync::cloud_history, cloud_sync::cloud_restore, cloud_sync::cloud_reconcile,
            project_store::projects_root_path,
            project_store::consume_initial_welcome_state,
            project_store::list_projects,
            project_store::create_project,
            project_store::export_project,
            project_store::create_auto_backup,
            project_store::import_project,
            project_store::import_local_image,
            project_store::import_image_bytes,
            project_store::list_image_assets,
            project_store::import_remote_image,
            project_store::rename_project,
            project_store::delete_project,
            project_store::list_documents,
            project_store::list_directories,
            project_store::create_document,
            project_store::create_directory,
            project_store::rename_directory,
            project_store::save_document,
            project_store::delete_document,
            project_store::delete_directory,
            project_store::reorder_documents,
            project_store::move_document,
            project_store::reorder_directories,
            project_store::sync_document_references,
            project_store::list_backlinks,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Loreweave");
}
