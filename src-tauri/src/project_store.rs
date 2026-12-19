use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::Manager;
use std::{collections::HashSet, fs, io::{Read, Write}, path::{Path, PathBuf}, sync::OnceLock, time::{Duration, SystemTime, UNIX_EPOCH}};
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive, ZipWriter, write::SimpleFileOptions};

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Project { pub id: String, pub name: String }

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
#[derive(Default, Debug)]
pub struct Document { #[serde(default,skip_serializing_if="Option::is_none")] pub setting: Option<crate::setting::Profile>, #[serde(default)] pub revision: String, pub id: String, pub title: String, pub kind: String, pub icon: String, pub icon_color: String, pub content: String, pub directory_id: Option<String>, pub sort_order: i64, pub updated_at: String }

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Directory { pub id: String, pub title: String, pub kind: String, pub sort_order: i64, pub document_count: i64 }

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Backlink { pub id: String, pub title: String, pub kind: String, pub icon: String, pub icon_color: String }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAsset { pub id: String, pub path: String }

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BackupManifest { format: String, version: u8, project_name: String }

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct InitializationRecord {
    #[serde(default)]
    app_version: String,
    #[serde(default)]
    initialized_at: u64,
    #[serde(default)]
    bundled_projects: Vec<String>,
    #[serde(default)]
    welcome_shown: bool,
}

const BACKUP_MANIFEST_ENTRY: &str = "loreweave-backup.json";
const BACKUP_FORMAT: &str = "loreweave-project";
const BACKUP_VERSION: u8 = 1;
const AUTO_BACKUP_DIRECTORY: &str = "backups";
const MAX_AUTO_BACKUP_COUNT: usize = 30;
const INITIALIZATION_RECORD_FILE: &str = "initialization.json";
mod bundled_help;
static RESOURCE_DIRECTORY: OnceLock<PathBuf> = OnceLock::new();
#[cfg(test)]
static TEST_PROJECTS_ROOT: OnceLock<PathBuf> = OnceLock::new();

pub fn configure_resource_directory(app: &tauri::AppHandle) {
    if let Ok(path) = app.path().resource_dir() {
        let _ = RESOURCE_DIRECTORY.set(path);
    }
}

pub fn configure_local_projects(app: &tauri::AppHandle) {
    if let Ok(root) = projects_root() {
        let _ = app.asset_protocol_scope().allow_directory(&root, true);
        if let Err(error) = bundled_help::install_on_startup(&root) {
            eprintln!("Could not import bundled help: {error}");
        }
    }
}

fn bundled_resources_root() -> PathBuf {
    if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources")
    } else {
        RESOURCE_DIRECTORY.get().cloned().unwrap_or_default()
    }
}

fn bundled_project_source(project_id: &str) -> Option<PathBuf> {
    let root = bundled_resources_root();
    [root.join(project_id), root.join("resources").join(project_id)]
        .into_iter()
        .find(|path| path.join("project.json").is_file() && path.join("loreweave.sqlite").is_file())
}

fn initialize_bundled_projects(root: &Path) -> Result<(), String> {
    let record_path = root.parent().ok_or("Loreweave data directory is unavailable")?.join(INITIALIZATION_RECORD_FILE);
    if record_path.is_file() { return Ok(()); }

    let mut bundled_projects = Vec::new();
    if !contains_projects(root)? {
        let id = "example-project";
        let target = root.join(id);
        if !target.exists() {
            if let Some(source) = bundled_project_source(id) {
                copy_directory_recursively(&source, &target)?;
                bundled_projects.push(id.to_string());
            }
        }
    }
    let initialized_at = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_secs();
    let record = InitializationRecord { app_version: env!("CARGO_PKG_VERSION").to_string(), initialized_at, bundled_projects, welcome_shown: false };
    fs::write(record_path, serde_json::to_vec_pretty(&record).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    Ok(())
}

pub(crate) fn projects_root() -> Result<PathBuf, String> {
    #[cfg(test)]
    if let Some(root) = TEST_PROJECTS_ROOT.get() {
        fs::create_dir_all(root).map_err(|error| error.to_string())?;
        return Ok(root.clone());
    }
    let root = if cfg!(debug_assertions) {
        let tauri_directory = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let workspace = tauri_directory.parent().ok_or("Workspace root not found")?.to_path_buf();
        let development_root = workspace.join("local-projects");
        let legacy_root = tauri_directory.join("local-projects");
        if !development_root.exists() && legacy_root.exists() { fs::rename(&legacy_root, &development_root).map_err(|error| error.to_string())?; }
        development_root
    } else {
        let app_data = std::env::var_os("APPDATA").ok_or("Windows application data directory is unavailable")?;
        PathBuf::from(app_data).join("Loreweave").join("local-projects")
    };
    fs::create_dir_all(&root).map_err(|error| error.to_string())?;
    initialize_bundled_projects(&root)?;
    Ok(root)
}
fn contains_projects(path: &Path) -> Result<bool, String> {
    if !path.is_dir() { return Ok(false); }
    for entry in fs::read_dir(path).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.path().join("project.json").is_file() { return Ok(true); }
    }
    Ok(false)
}
fn copy_directory_recursively(source: &Path, destination: &Path) -> Result<(), String> {
    fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(source).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        if source_path.is_dir() { copy_directory_recursively(&source_path, &destination_path)?; }
        else if source_path.is_file() { fs::copy(&source_path, &destination_path).map_err(|error| error.to_string())?; }
    }
    Ok(())
}

#[tauri::command]
pub fn projects_root_path() -> Result<String, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    Ok(projects_root()?.to_string_lossy().to_string())
}

#[tauri::command]
pub fn consume_initial_welcome_state() -> Result<bool, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let root = projects_root()?;
    let record_path = root.parent().ok_or("Loreweave data directory is unavailable")?.join(INITIALIZATION_RECORD_FILE);
    let mut record = match fs::read_to_string(&record_path) {
        Ok(raw) => serde_json::from_str::<InitializationRecord>(&raw).map_err(|error| error.to_string())?,
        Err(_) => return Ok(false),
    };
    if record.welcome_shown { return Ok(false); }
    record.welcome_shown = true;
    fs::write(record_path, serde_json::to_vec_pretty(&record).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    Ok(true)
}
pub(crate) fn project_path(id: &str) -> Result<PathBuf, String> { if !loreweave_sync_core::safe_id(id) || id.contains(['/', '\\']) { return Err("Invalid project id".into()); } Ok(projects_root()?.join(id)) }
fn database_path(id: &str) -> Result<PathBuf, String> { Ok(project_path(id)?.join("loreweave.sqlite")) }
fn assets_path(id: &str) -> Result<PathBuf, String> {
    let path = project_path(id)?.join("assets");
    fs::create_dir_all(&path).map_err(|error| error.to_string())?;
    Ok(path)
}
const MAX_IMAGE_SIZE: u64 = 20 * 1024 * 1024;
fn image_extension(path: &Path) -> Result<String, String> {
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("").to_lowercase();
    if ["png", "jpg", "jpeg", "gif", "webp", "avif"].contains(&extension.as_str()) { Ok(extension) } else { Err("Unsupported image type".into()) }
}
fn find_existing_image_asset(project_id: &str, bytes: &[u8]) -> Result<Option<ImageAsset>, String> {
    let assets = assets_path(project_id)?;
    for entry in fs::read_dir(&assets).map_err(|error| error.to_string())? {
        let path = entry.map_err(|error| error.to_string())?.path();
        if !path.is_file() || fs::metadata(&path).map_err(|error| error.to_string())?.len() != bytes.len() as u64 { continue; }
        if fs::read(&path).map_err(|error| error.to_string())? != bytes { continue; }
        let Some(id) = path.file_stem().and_then(|value| value.to_str()).filter(|value| !value.is_empty()) else { continue; };
        return Ok(Some(ImageAsset { id: id.to_string(), path: path.to_string_lossy().to_string() }));
    }
    Ok(None)
}
fn save_image_bytes(project_id: &str, bytes: &[u8], extension: &str) -> Result<ImageAsset, String> {
    if bytes.len() as u64 > MAX_IMAGE_SIZE { return Err("Image files may not exceed 20 MB".into()); }
    if let Some(existing) = find_existing_image_asset(project_id, bytes)? { return Ok(existing); }
    let id = Uuid::new_v4().to_string();
    let path = assets_path(project_id)?.join(format!("{}.{}", id, extension));
    fs::write(&path, bytes).map_err(|error| error.to_string())?;
    Ok(ImageAsset { id, path: path.to_string_lossy().to_string() })
}

fn normalize_image_extension(extension: &str) -> Result<String, String> {
    let extension = extension.trim().trim_start_matches('.').to_lowercase();
    if ["png", "jpg", "jpeg", "gif", "webp", "avif"].contains(&extension.as_str()) {
        Ok(extension)
    } else {
        Err("Unsupported image type".into())
    }
}
fn collect_image_asset_ids(value: &serde_json::Value, asset_ids: &mut HashSet<String>) {
    match value {
        serde_json::Value::Object(object) => {
            if let Some(serde_json::Value::String(asset_id)) = object.get("assetId") { asset_ids.insert(asset_id.clone()); }
            for value in object.values() { collect_image_asset_ids(value, asset_ids); }
        }
        serde_json::Value::Array(values) => for value in values { collect_image_asset_ids(value, asset_ids); },
        _ => {}
    }
}
fn image_asset_ids_from_content(content: &str) -> HashSet<String> {
    let mut asset_ids = HashSet::new();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(content) { collect_image_asset_ids(&value, &mut asset_ids); }
    asset_ids
}
fn cleanup_unused_image_assets(_project_id: &str, _connection: &Connection) -> Result<(), String> {
    // Conservative retention: pending outbox and conflict history can still reference old images.
    Ok(())
}
pub(crate) fn migrate(connection: &Connection) -> Result<(), String> {
    migrate_documents(connection)?;
    crate::cloud_sync::install_journal(connection)
}

pub(crate) fn migrate_documents(connection: &Connection) -> Result<(), String> {
    connection.execute_batch(include_str!("../migrations/001_initial.sql")).map_err(|error| error.to_string())?;
    let has_icon: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('documents') WHERE name = 'icon')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !has_icon { connection.execute_batch(include_str!("../migrations/002_document_icons.sql")).map_err(|error| error.to_string())?; }
    let has_icon_color: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM pragma_table_info('documents') WHERE name = 'icon_color')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !has_icon_color { connection.execute_batch(include_str!("../migrations/003_document_icon_colors.sql")).map_err(|error| error.to_string())?; }
    connection.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY)").map_err(|error| error.to_string())?;
    let aligned_defaults: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = '004-default-icons')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !aligned_defaults {
        connection.execute_batch(include_str!("../migrations/004_align_default_document_icons.sql")).map_err(|error| error.to_string())?;
        connection.execute("INSERT INTO schema_migrations (version) VALUES ('004-default-icons')", []).map_err(|error| error.to_string())?;
    }
    let has_references: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = '005-document-references')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !has_references {
        connection.execute_batch(include_str!("../migrations/005_document_references.sql")).map_err(|error| error.to_string())?;
        connection.execute("INSERT INTO schema_migrations (version) VALUES ('005-document-references')", []).map_err(|error| error.to_string())?;
    }
    let has_directories: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = '006-directories')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !has_directories {
        connection.execute_batch(include_str!("../migrations/006_directories.sql")).map_err(|error| error.to_string())?;
        connection.execute("INSERT INTO schema_migrations (version) VALUES ('006-directories')", []).map_err(|error| error.to_string())?;
    }
    connection.execute_batch(include_str!("../migrations/007_project_memory.sql")).map_err(|e| e.to_string())?;
    connection.execute_batch(include_str!("../migrations/008_reviews.sql")).map_err(|e| e.to_string())?;
    connection.execute_batch(include_str!("../migrations/009_timeline.sql")).map_err(|e| e.to_string())?;
    connection.execute_batch(include_str!("../migrations/010_setting_profiles.sql")).map_err(|e| e.to_string())
}
pub(crate) fn open_database(id: &str) -> Result<Connection, String> {
    let path = database_path(id)?;
    if !path.exists() { return Err("Project not found".into()); }
    let connection = Connection::open(path).map_err(|error| error.to_string())?;
    migrate(&connection)?;
    Ok(connection)
}
fn default_icon(kind: &str) -> &'static str { match kind { "setting" => "notebook-pen", "note" => "scroll-text", "flag" => "flag", _ => "file-text" } }
const MAX_DOCUMENT_TITLE_LENGTH: usize = 20;
fn normalized_document_title(title: &str) -> Result<String, String> {
    let trimmed = title.trim();
    if trimmed.is_empty() { return Err("Document title is required".into()); }
    if trimmed.chars().count() > MAX_DOCUMENT_TITLE_LENGTH { return Err(format!("Document titles may not exceed {} characters", MAX_DOCUMENT_TITLE_LENGTH)); }
    Ok(trimmed.to_string())
}

#[tauri::command]
pub fn list_projects() -> Result<Vec<Project>, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let root = projects_root()?;
    let mut projects = Vec::new();
    for entry in fs::read_dir(root).map_err(|error| error.to_string())? {
        let entry = entry.map_err(|error| error.to_string())?;
        if entry.path().join("project.json").is_file() && !crate::cloud_sync::project_deleted(&entry.file_name().to_string_lossy())? {
            let name = fs::read_to_string(entry.path().join("project.json")).map_err(|error| error.to_string())?;
            projects.push(Project { id: entry.file_name().to_string_lossy().to_string(), name });
        }
    }
    projects.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(projects)
}

#[tauri::command]
pub fn create_project(name: String) -> Result<Project, String> {
    create_typed_project(name, None)
}

#[tauri::command]
pub fn create_typed_project(name: String, profile: Option<crate::mcp_service::memory::Profile>) -> Result<Project, String> {
    let profile = profile.unwrap_or_default().validated()?;
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let trimmed = name.trim();
    if trimmed.is_empty() { return Err("Project name is required".into()); }
    let id = Uuid::new_v4().to_string();
    let path = project_path(&id)?;
    fs::create_dir_all(path.join("assets")).map_err(|error| error.to_string())?;
    fs::write(path.join("project.json"), trimmed).map_err(|error| error.to_string())?;
    let connection = Connection::open(database_path(&id)?).map_err(|error| error.to_string())?;
    migrate(&connection)?;
    profile.save(&connection)?;
    crate::cloud_sync::record_project(&id, trimmed, false)?;
    Ok(Project { id, name: trimmed.to_string() })
}

#[tauri::command]
pub fn import_local_image(project_id: String, source_path: String) -> Result<ImageAsset, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let source = PathBuf::from(source_path);
    if !source.is_file() { return Err("Image file not found".into()); }
    let metadata = fs::metadata(&source).map_err(|error| error.to_string())?;
    if metadata.len() > MAX_IMAGE_SIZE { return Err("Image files may not exceed 20 MB".into()); }
    let extension = image_extension(&source)?;
    let bytes = fs::read(source).map_err(|error| error.to_string())?;
    save_image_bytes(&project_id, &bytes, &extension)
}

#[tauri::command]
pub fn import_image_bytes(project_id: String, bytes: Vec<u8>, extension: String) -> Result<ImageAsset, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    if bytes.is_empty() { return Err("Image data is empty".into()); }
    let extension = normalize_image_extension(&extension)?;
    save_image_bytes(&project_id, &bytes, &extension)
}

#[tauri::command]
pub fn list_image_assets(project_id: String) -> Result<Vec<ImageAsset>, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut assets = Vec::new();
    for entry in fs::read_dir(assets_path(&project_id)?).map_err(|error| error.to_string())? {
        let path = entry.map_err(|error| error.to_string())?.path();
        if !path.is_file() || image_extension(&path).is_err() { continue; }
        let Some(id) = path.file_stem().and_then(|value| value.to_str()).filter(|value| !value.is_empty()) else { continue; };
        assets.push(ImageAsset { id: id.to_string(), path: path.to_string_lossy().to_string() });
    }
    assets.sort_by(|left, right| left.id.cmp(&right.id));
    Ok(assets)
}

#[tauri::command]
pub fn import_remote_image(project_id: String, url: String) -> Result<ImageAsset, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let parsed = reqwest::Url::parse(&url).map_err(|_| "Invalid image URL".to_string())?;
    if !["http", "https"].contains(&parsed.scheme()) { return Err("Only http and https image URLs are supported".into()); }
    let response = reqwest::blocking::Client::builder().timeout(Duration::from_secs(25)).build().map_err(|error| error.to_string())?.get(parsed.clone()).send().map_err(|error| error.to_string())?.error_for_status().map_err(|error| error.to_string())?;
    if response.content_length().is_some_and(|size| size > MAX_IMAGE_SIZE) { return Err("Image files may not exceed 20 MB".into()); }
    let content_type = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("");
    let extension = image_extension(Path::new(parsed.path())).or_else(|_| match content_type.split(';').next().unwrap_or("") {
        "image/png" => Ok::<String, String>("png".into()),
        "image/jpeg" => Ok("jpg".into()),
        "image/gif" => Ok("gif".into()),
        "image/webp" => Ok("webp".into()),
        "image/avif" => Ok("avif".into()),
        _ => Err("Unsupported image type".into()),
    })?;
    let bytes = response.bytes().map_err(|error| error.to_string())?;
    save_image_bytes(&project_id, &bytes, &extension)
}

#[tauri::command]
pub fn rename_project(project_id: String, name: String) -> Result<Project, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let trimmed = name.trim();
    if trimmed.is_empty() { return Err("Project name is required".into()); }
    let path = project_path(&project_id)?;
    if !path.join("project.json").is_file() { return Err("Project not found".into()); }
    crate::cloud_sync::record_project(&project_id, trimmed, false)?;
    fs::write(path.join("project.json"), trimmed).map_err(|error| error.to_string())?;
    Ok(Project { id: project_id, name: trimmed.to_string() })
}

#[tauri::command]
pub fn delete_project(project_id: String) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let path = project_path(&project_id)?;
    if !path.join("project.json").is_file() { return Err("Project not found".into()); }
    crate::cloud_sync::prepare_local()?;
    let name = fs::read_to_string(path.join("project.json")).map_err(|error| error.to_string())?;
    crate::mcp_service::changes::forget(&project_id)?;
    crate::cloud_sync::record_project(&project_id, &name, true)
}

fn write_project_backup(project_id: &str, destination: &Path) -> Result<(), String> {
    let source = project_path(project_id)?;
    if !source.join("project.json").is_file() || !source.join("loreweave.sqlite").is_file() { return Err("Project not found".into()); }
    if destination.as_os_str().is_empty() { return Err("Choose a backup destination".into()); }
    let project_name = fs::read_to_string(source.join("project.json")).map_err(|error| error.to_string())?;
    let backup_file = fs::File::create(destination).map_err(|error| error.to_string())?;
    let mut archive = ZipWriter::new(backup_file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let write_entry = |archive: &mut ZipWriter<fs::File>, entry_name: &str, source_path: &Path| -> Result<(), String> {
        archive.start_file(entry_name, options).map_err(|error| error.to_string())?;
        let bytes = fs::read(source_path).map_err(|error| error.to_string())?;
        archive.write_all(&bytes).map_err(|error| error.to_string())
    };
    let manifest = BackupManifest { format: BACKUP_FORMAT.into(), version: BACKUP_VERSION, project_name };
    archive.start_file(BACKUP_MANIFEST_ENTRY, options).map_err(|error| error.to_string())?;
    archive.write_all(&serde_json::to_vec(&manifest).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    write_entry(&mut archive, "project.json", &source.join("project.json"))?;
    write_entry(&mut archive, "loreweave.sqlite", &source.join("loreweave.sqlite"))?;
    let assets = source.join("assets");
    if assets.is_dir() {
        for entry in fs::read_dir(assets).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            if !path.is_file() { continue; }
            let name = entry.file_name().to_string_lossy().to_string();
            write_entry(&mut archive, &format!("assets/{name}"), &path)?;
        }
    }
    archive.finish().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn export_project(project_id: String, destination: String) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    write_project_backup(&project_id, &PathBuf::from(destination))
}

#[tauri::command]
pub fn create_auto_backup(project_id: String, keep_count: usize) -> Result<String, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let keep_count = keep_count.clamp(1, MAX_AUTO_BACKUP_COUNT);
    let backup_directory = project_path(&project_id)?.join(AUTO_BACKUP_DIRECTORY);
    fs::create_dir_all(&backup_directory).map_err(|error| error.to_string())?;
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|error| error.to_string())?.as_millis();
    let backup_path = backup_directory.join(format!("auto-{timestamp}.loreweave"));
    write_project_backup(&project_id, &backup_path)?;
    let mut backups = fs::read_dir(&backup_directory).map_err(|error| error.to_string())?
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.is_file() && path.extension().is_some_and(|extension| extension.eq_ignore_ascii_case("loreweave")))
        .collect::<Vec<_>>();
    backups.sort();
    let overflow = backups.len().saturating_sub(keep_count);
    for path in backups.into_iter().take(overflow) {
        fs::remove_file(path).map_err(|error| error.to_string())?;
    }
    Ok(backup_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn import_project(source_path: String) -> Result<Project, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let source = PathBuf::from(source_path);
    if !source.is_file() { return Err("Backup file not found".into()); }
    let mut archive = ZipArchive::new(fs::File::open(&source).map_err(|error| error.to_string())?).map_err(|error| error.to_string())?;
    let manifest = {
        let mut entry = archive.by_name(BACKUP_MANIFEST_ENTRY).map_err(|_| "Not a Loreweave backup file".to_string())?;
        let mut raw = String::new();
        entry.read_to_string(&mut raw).map_err(|error| error.to_string())?;
        serde_json::from_str::<BackupManifest>(&raw).map_err(|_| "Invalid Loreweave backup metadata".to_string())?
    };
    let name = manifest.project_name.trim();
    if manifest.format != BACKUP_FORMAT || manifest.version != BACKUP_VERSION || name.is_empty() { return Err("Unsupported Loreweave backup file".into()); }
    let id = Uuid::new_v4().to_string();
    let target = project_path(&id)?;
    fs::create_dir_all(target.join("assets")).map_err(|error| error.to_string())?;
    let restore_result = (|| -> Result<(), String> {
        {
            let mut database = archive.by_name("loreweave.sqlite").map_err(|_| "Backup database is missing".to_string())?;
            let mut output = fs::File::create(target.join("loreweave.sqlite")).map_err(|error| error.to_string())?;
            std::io::copy(&mut database, &mut output).map_err(|error| error.to_string())?;
        }
        fs::write(target.join("project.json"), name).map_err(|error| error.to_string())?;
        for index in 0..archive.len() {
            let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
            if entry.is_dir() || !entry.name().starts_with("assets/") { continue; }
            if entry.size() > MAX_IMAGE_SIZE { return Err("Backup contains an oversized asset".into()); }
            let enclosed = entry.enclosed_name().ok_or("Backup contains an unsafe asset path")?;
            if enclosed.parent() != Some(Path::new("assets")) { return Err("Backup contains an unsafe asset path".into()); }
            let file_name = enclosed.file_name().ok_or("Backup contains an invalid asset path")?;
            let mut output = fs::File::create(target.join("assets").join(file_name)).map_err(|error| error.to_string())?;
            std::io::copy(&mut entry, &mut output).map_err(|error| error.to_string())?;
        }
        let imported = Connection::open(target.join("loreweave.sqlite")).map_err(|e| e.to_string())?;
        imported.execute_batch("DROP TRIGGER IF EXISTS sync_documents_insert; DROP TRIGGER IF EXISTS sync_documents_update; DROP TRIGGER IF EXISTS sync_documents_delete; DROP TRIGGER IF EXISTS sync_directories_insert; DROP TRIGGER IF EXISTS sync_directories_update; DROP TRIGGER IF EXISTS sync_directories_delete; DROP TABLE IF EXISTS sync_context; DROP TABLE IF EXISTS sync_journal;").map_err(|e| e.to_string())?;
        drop(imported);
        let connection = open_database(&id)?;
        let has_documents: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'documents')", [], |row| row.get(0)).map_err(|error| error.to_string())?;
        if !has_documents { return Err("Backup database is invalid".into()); }
        Ok(())
    })();
    if let Err(error) = restore_result {
        let _ = fs::remove_dir_all(&target);
        return Err(error);
    }
    Ok(Project { id, name: name.to_string() })
}

pub(crate) const DOCUMENT_COLUMNS: &str = "id,title,kind,icon,icon_color,content,directory_id,sort_order,updated_at,(SELECT profile FROM setting_profiles WHERE document_id=documents.id AND documents.kind='setting')";
pub(crate) fn document_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Document> {
    Ok(Document {
        setting: row.get::<_,Option<String>>(9)?.map(|s|serde_json::from_str(&s)).transpose().map_err(|e|rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, Box::new(e)))?,
        id: row.get(0)?, title: row.get(1)?, kind: row.get(2)?, icon: row.get(3)?,
        icon_color: row.get(4)?, content: row.get(5)?, directory_id: row.get(6)?,
        sort_order: row.get(7)?, updated_at: row.get(8)?, revision: String::new(),
    })
}
#[tauri::command]
pub fn list_documents(project_id: String) -> Result<Vec<Document>, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let connection = open_database(&project_id)?;
    let mut statement = connection.prepare(&format!("SELECT {DOCUMENT_COLUMNS} FROM documents ORDER BY kind, directory_id, sort_order, id")).map_err(|error| error.to_string())?;
    let mut documents = statement.query_map([], document_row)
        .map_err(|error| error.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?;
    for document in &mut documents { document.revision = crate::document_service::revision(document); }
    Ok(documents)
}

#[tauri::command]
pub fn list_directories(project_id: String) -> Result<Vec<Directory>, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let connection = open_database(&project_id)?;
    let mut statement = connection.prepare("SELECT f.id, f.title, f.kind, f.sort_order, COUNT(d.id) FROM directories f LEFT JOIN documents d ON d.directory_id = f.id GROUP BY f.id ORDER BY f.kind, f.sort_order, f.created_at").map_err(|error| error.to_string())?;
    let directories = statement.query_map([], |row| Ok(Directory { id: row.get(0)?, title: row.get(1)?, kind: row.get(2)?, sort_order: row.get(3)?, document_count: row.get(4)? }))
        .map_err(|error| error.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?;
    Ok(directories)
}

#[tauri::command]
pub fn create_directory(project_id: String, title: String, kind: String) -> Result<Directory, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    if !["setting", "body", "note", "flag"].contains(&kind.as_str()) { return Err("Invalid directory kind".into()); }
    let connection = open_database(&project_id)?;
    let title = normalized_document_title(&title)?;
    let duplicate: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM directories WHERE kind = ?1 AND title = ?2)", params![&kind, &title], |row| row.get(0)).map_err(|error| error.to_string())?;
    if duplicate { return Err("A directory with this title already exists in this type".into()); }
    let id = Uuid::new_v4().to_string();
    let order: i64 = connection.query_row("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM directories WHERE kind = ?1", [&kind], |row| row.get(0)).map_err(|error| error.to_string())?;
    connection.execute("INSERT INTO directories (id, title, kind, sort_order) VALUES (?1, ?2, ?3, ?4)", params![&id, &title, &kind, order]).map_err(|error| error.to_string())?;
    Ok(Directory { id, title, kind, sort_order: order, document_count: 0 })
}

#[tauri::command]
pub fn rename_directory(project_id: String, directory_id: String, title: String) -> Result<Directory, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let connection = open_database(&project_id)?;
    let title = normalized_document_title(&title)?;
    let kind: String = connection.query_row("SELECT kind FROM directories WHERE id = ?1", [&directory_id], |row| row.get(0)).map_err(|_| "Directory not found".to_string())?;
    let duplicate: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM directories WHERE id != ?1 AND kind = ?2 AND title = ?3)", params![&directory_id, &kind, &title], |row| row.get(0)).map_err(|error| error.to_string())?;
    if duplicate { return Err("A directory with this title already exists in this type".into()); }
    connection.execute("UPDATE directories SET title = ?1 WHERE id = ?2", params![&title, &directory_id]).map_err(|error| error.to_string())?;
    let (sort_order, document_count): (i64, i64) = connection.query_row("SELECT f.sort_order, COUNT(d.id) FROM directories f LEFT JOIN documents d ON d.directory_id = f.id WHERE f.id = ?1 GROUP BY f.id", [&directory_id], |row| Ok((row.get(0)?, row.get(1)?))).map_err(|error| error.to_string())?;
    Ok(Directory { id: directory_id, title, kind, sort_order, document_count })
}

#[tauri::command]
pub fn delete_directory(project_id: String, directory_id: String) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut connection = open_database(&project_id)?;
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    let exists: bool = transaction.query_row("SELECT EXISTS(SELECT 1 FROM directories WHERE id = ?1)", [&directory_id], |row| row.get(0)).map_err(|error| error.to_string())?;
    if !exists { return Err("Directory not found".into()); }
    transaction.execute("DELETE FROM document_references WHERE source_document_id IN (SELECT id FROM documents WHERE directory_id = ?1) OR target_document_id IN (SELECT id FROM documents WHERE directory_id = ?1)", [&directory_id]).map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM setting_profiles WHERE document_id IN (SELECT id FROM documents WHERE directory_id=?1)",[&directory_id]).map_err(|e|e.to_string())?;
    transaction.execute("DELETE FROM documents WHERE directory_id = ?1", [&directory_id]).map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM directories WHERE id = ?1", [&directory_id]).map_err(|error| error.to_string())?;
    crate::mcp_service::reviews::prune_checks(&transaction)?;
    transaction.commit().map_err(|error| error.to_string())?;
    cleanup_unused_image_assets(&project_id, &connection)?;
    Ok(())
}

#[cfg(test)]
pub fn create_document(project_id:String,title:String,kind:String,directory_id:Option<String>)->Result<Document,String>{
    let profile=(kind=="setting").then(||serde_json::from_str(r#"{"base":"general","summary":"测试资料"}"#).unwrap());
    create_document_with_profile(project_id,title,kind,directory_id,profile,None)
}
fn check_setting_cover(project_id: &str, profile: Option<&crate::setting::Profile>, previous: Option<&crate::setting::Profile>) -> Result<(), String> {
    if let Some(id) = profile.and_then(|p| p.cover_asset_id.as_deref()) {
        // An old missing asset must not prevent unrelated edits after import.
        if previous.and_then(|p| p.cover_asset_id.as_deref()) != Some(id)
            && !list_image_assets(project_id.into())?.iter().any(|a| a.id == id)
        {
            return Err("找不到设定封面，请重新选择项目图片".into());
        }
    }
    Ok(())
}
#[tauri::command]
pub fn create_document_with_profile(project_id: String, title: String, kind: String, directory_id: Option<String>, setting:Option<crate::setting::Profile>, type_color: Option<String>) -> Result<Document, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    if !["setting", "body", "note", "flag"].contains(&kind.as_str()) { return Err("Invalid document kind".into()); }
    let mut db = open_database(&project_id)?;
    let connection = db.transaction().map_err(|e|e.to_string())?;
    let title = normalized_document_title(&title)?;
    let duplicate: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM documents WHERE kind = ?1 AND title = ?2)", params![&kind, &title], |row| row.get(0)).map_err(|error| error.to_string())?;
    if duplicate { return Err("A document with this title already exists in this type".into()); }
    if let Some(ref id) = directory_id {
        let matches_kind: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM directories WHERE id = ?1 AND kind = ?2)", params![id, &kind], |row| row.get(0)).map_err(|error| error.to_string())?;
        if !matches_kind { return Err("Invalid directory".into()); }
    }
    let id = Uuid::new_v4().to_string();
    let order: i64 = connection.query_row("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM documents WHERE kind = ?1 AND directory_id IS ?2", params![&kind, &directory_id], |row| row.get(0)).map_err(|error| error.to_string())?;
    let icon = default_icon(&kind).to_string();
    connection.execute("INSERT INTO documents (id, title, kind, icon, directory_id, sort_order) VALUES (?1, ?2, ?3, ?4, ?5, ?6)", params![&id, &title, &kind, &icon, &directory_id, order]).map_err(|error| error.to_string())?;
    check_setting_cover(&project_id, setting.as_ref(), None)?;
    crate::setting::save(&connection,&id,&kind,&title,setting.as_ref(),true)?;
    if let Some(color) = type_color {
        crate::setting::save_type_color(&connection, setting.as_ref(), &color)?;
    }
    connection.commit().map_err(|e|e.to_string())?;
    let mut document = Document { setting, revision: String::new(), id, title, kind, icon, icon_color: "#d7d4dc".into(), content: String::new(), directory_id, sort_order: order, updated_at: "刚刚".into() };
    document.revision = crate::document_service::revision(&document);
    Ok(document)
}

#[cfg(test)]
pub fn save_document(project_id: String, document: Document) -> Result<String, String> {
    write_document(project_id, document, None)
}

fn write_document(project_id: String, document: Document, type_color: Option<String>) -> Result<String, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut database = open_database(&project_id)?;
    let connection = database.transaction().map_err(|e|e.to_string())?;
    let mut title = normalized_document_title(&document.title)?;
    let duplicate: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM documents WHERE id != ?1 AND kind = (SELECT kind FROM documents WHERE id = ?1) AND title = ?2)", params![&document.id, &title], |row| row.get(0)).map_err(|error| error.to_string())?;
    if duplicate && document.kind=="setting" {return Err("同一项目下的设定名称不能重复".into());}
    if duplicate {
        // A remote collision can rename this document while its editor still holds
        // the old title. Never reject the user's new body solely for that stale title.
        let base = title.clone();
        for number in 0..10000 {
            let suffix = format!("-{}{}", document.id.chars().take(6).collect::<String>(), if number == 0 { String::new() } else { number.to_string() });
            title = format!("{}{}", base.chars().take(MAX_DOCUMENT_TITLE_LENGTH - suffix.chars().count()).collect::<String>(), suffix);
            let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM documents WHERE id != ?1 AND kind = (SELECT kind FROM documents WHERE id = ?1) AND title = ?2)", params![&document.id, &title], |row| row.get(0)).map_err(|error| error.to_string())?;
            if !exists { break; }
            if number == 9999 { return Err("Unable to resolve title conflict".into()); }
        }
    }
    let previous = connection.query_row(&format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1"),[&document.id],document_row).map_err(|e|e.to_string())?;
    if document.kind!=previous.kind {return Err("Invalid document kind".into());}
    if title!=previous.title || document.setting!=previous.setting {
        check_setting_cover(&project_id, document.setting.as_ref(), previous.setting.as_ref())?;
        crate::setting::save(&connection,&document.id,&previous.kind,&title,document.setting.as_ref().or(previous.setting.as_ref()),false)?;
    }
    if let Some(color) = type_color {
        crate::setting::save_type_color(&connection, document.setting.as_ref(), &color)?;
        // Changing only the shared palette should not change the document's modification time.
        if crate::document_service::revision(&document) == document.revision {
            connection.commit().map_err(|e| e.to_string())?;
            return Ok(previous.updated_at);
        }
    }
    let previous_content=previous.content;
    let image_references_changed = image_asset_ids_from_content(&previous_content) != image_asset_ids_from_content(&document.content);
    connection.execute("UPDATE documents SET title = ?1, icon = ?2, icon_color = ?3, content = ?4, updated_at = CURRENT_TIMESTAMP WHERE id = ?5", params![title, document.icon, document.icon_color, document.content, document.id]).map_err(|error| error.to_string())?;
    crate::document_service::sync_references(&connection, &document.id, &document.content)?;
    if image_references_changed { cleanup_unused_image_assets(&project_id, &connection)?; }
    let updated = connection.query_row("SELECT updated_at FROM documents WHERE id = ?1", [&document.id], |row| row.get::<_,String>(0)).map_err(|error| error.to_string())?;
    connection.commit().map_err(|e|e.to_string())?;
    Ok(updated)
}

#[tauri::command]
pub fn delete_document(project_id: String, document_id: String) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut connection = open_database(&project_id)?;
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM document_references WHERE source_document_id = ?1 OR target_document_id = ?1", [&document_id]).map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM setting_profiles WHERE document_id=?1",[&document_id]).map_err(|e|e.to_string())?;
    let deleted = transaction.execute("DELETE FROM documents WHERE id = ?1", [&document_id]).map_err(|error| error.to_string())?;
    if deleted != 1 { return Err("Document not found".into()); }
    crate::mcp_service::reviews::prune_checks(&transaction)?;
    transaction.commit().map_err(|error| error.to_string())?;
    cleanup_unused_image_assets(&project_id, &connection)?;
    Ok(())
}

#[cfg(test)]
pub fn sync_document_references(project_id: String, source_document_id: String, target_document_ids: Vec<String>) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut connection = open_database(&project_id)?;
    let unique_targets = target_document_ids.iter().collect::<HashSet<_>>();
    if unique_targets.len() != target_document_ids.len() { return Err("Invalid document references".into()); }
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    transaction.execute("DELETE FROM document_references WHERE source_document_id = ?1", [&source_document_id]).map_err(|error| error.to_string())?;
    for target_id in target_document_ids {
        let target_exists: bool = transaction.query_row("SELECT EXISTS(SELECT 1 FROM documents WHERE id = ?1)", [&target_id], |row| row.get(0)).map_err(|error| error.to_string())?;
        if !target_exists { return Err("Reference target document not found".into()); }
        transaction.execute("INSERT INTO document_references (source_document_id, target_document_id) VALUES (?1, ?2)", params![source_document_id, target_id]).map_err(|error| error.to_string())?;
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn list_backlinks(project_id: String, target_document_id: String) -> Result<Vec<Backlink>, String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let connection = open_database(&project_id)?;
    let mut statement = connection.prepare("SELECT d.id, d.title, d.kind, d.icon, d.icon_color FROM document_references r JOIN documents d ON d.id = r.source_document_id WHERE r.target_document_id = ?1 ORDER BY d.kind, d.sort_order, d.created_at").map_err(|error| error.to_string())?;
    let backlinks = statement.query_map([target_document_id], |row| Ok(Backlink { id: row.get(0)?, title: row.get(1)?, kind: row.get(2)?, icon: row.get(3)?, icon_color: row.get(4)? }))
        .map_err(|error| error.to_string())?.collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?;
    Ok(backlinks)
}

#[tauri::command]
pub fn reorder_documents(project_id: String, kind: String, directory_id: Option<String>, document_ids: Vec<String>) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    if !["setting", "body", "note", "flag"].contains(&kind.as_str()) { return Err("Invalid document kind".into()); }
    let mut connection = open_database(&project_id)?;
    if let Some(ref id) = directory_id {
        let matches_kind: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM directories WHERE id = ?1 AND kind = ?2)", params![id, &kind], |row| row.get(0)).map_err(|error| error.to_string())?;
        if !matches_kind { return Err("Invalid directory".into()); }
    }
    let unique_count = document_ids.iter().collect::<HashSet<_>>().len();
    if unique_count != document_ids.len() { return Err("Invalid document order".into()); }
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    for (index, id) in document_ids.iter().enumerate() {
        let updated = transaction.execute("UPDATE documents SET directory_id = ?1, sort_order = ?2 WHERE id = ?3 AND kind = ?4", params![directory_id, index as i64, id, kind]).map_err(|error| error.to_string())?;
        if updated != 1 { return Err("Invalid document order".into()); }
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn move_document(project_id: String, document_id: String, directory_id: Option<String>) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut connection = open_database(&project_id)?;
    let kind: String = connection.query_row("SELECT kind FROM documents WHERE id = ?1", [&document_id], |row| row.get(0)).map_err(|_| "Document not found".to_string())?;
    if let Some(ref id) = directory_id {
        let matches_kind: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM directories WHERE id = ?1 AND kind = ?2)", params![id, &kind], |row| row.get(0)).map_err(|error| error.to_string())?;
        if !matches_kind { return Err("Invalid directory".into()); }
    }
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    let order: i64 = transaction.query_row("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM documents WHERE kind = ?1 AND directory_id IS ?2 AND id != ?3", params![&kind, &directory_id, &document_id], |row| row.get(0)).map_err(|error| error.to_string())?;
    transaction.execute("UPDATE documents SET directory_id = ?1, sort_order = ?2 WHERE id = ?3", params![directory_id, order, &document_id]).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn reorder_directories(project_id: String, kind: String, directory_ids: Vec<String>) -> Result<(), String> {
    let _data_guard = crate::cloud_sync::DATA_LOCK.lock();
    if !["setting", "body", "note", "flag"].contains(&kind.as_str()) { return Err("Invalid directory kind".into()); }
    let mut connection = open_database(&project_id)?;
    let count: i64 = connection.query_row("SELECT COUNT(*) FROM directories WHERE kind = ?1", [&kind], |row| row.get(0)).map_err(|error| error.to_string())?;
    let unique_count = directory_ids.iter().collect::<HashSet<_>>().len();
    if count as usize != directory_ids.len() || unique_count != directory_ids.len() { return Err("Invalid directory order".into()); }
    let transaction = connection.transaction().map_err(|error| error.to_string())?;
    for (index, id) in directory_ids.iter().enumerate() {
        let updated = transaction.execute("UPDATE directories SET sort_order = ?1 WHERE id = ?2 AND kind = ?3", params![index as i64, id, &kind]).map_err(|error| error.to_string())?;
        if updated != 1 { return Err("Invalid directory order".into()); }
    }
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod mcp_baseline;

#[cfg(test)]
mod tests {
    use super::*;

    fn content_with_asset(asset_id: &str) -> String {
        serde_json::json!({
            "type": "doc",
            "content": [{
                "type": "paragraph",
                "content": [{ "type": "text", "text": "正文" }]
            }, {
                "type": "image",
                "attrs": { "assetId": asset_id, "src": "asset://image.png" }
            }]
        }).to_string()
    }

    #[test]
    fn validates_titles_and_default_icons() {
        assert_eq!(normalized_document_title("  第一章  ").unwrap(), "第一章");
        assert!(normalized_document_title("   ").is_err());
        assert!(normalized_document_title("一".repeat(MAX_DOCUMENT_TITLE_LENGTH + 1).as_str()).is_err());
        assert_eq!(default_icon("setting"), "notebook-pen");
        assert_eq!(default_icon("body"), "file-text");
        assert_eq!(default_icon("flag"), "flag");
    }

    #[test]
    fn collects_image_asset_ids_from_nested_content() {
        let ids = image_asset_ids_from_content(&serde_json::json!({
            "content": [
                { "attrs": { "assetId": "a" } },
                { "content": [{ "attrs": { "assetId": "b" } }, { "attrs": { "assetId": "a" } }] }
            ]
        }).to_string());
        assert_eq!(ids.len(), 2);
        assert!(ids.contains("a"));
        assert!(ids.contains("b"));
        assert!(image_asset_ids_from_content("not json").is_empty());
    }

    #[test]
    fn project_document_reference_image_and_backup_flow_round_trips() {
        let root = std::env::temp_dir().join(format!("loreweave-test-{}", Uuid::new_v4()));
        let _ = fs::remove_dir_all(&root);
        TEST_PROJECTS_ROOT.set(root.clone()).expect("test root should only be set once");

        let project = create_project("  测试项目  ".into()).expect("project should be created");
        assert_eq!(project.name, "测试项目");
        assert_eq!(list_projects().unwrap().len(), 1);

        let profile = serde_json::from_value(serde_json::json!({
            "base":"concept", "custom":"纪年", "summary":"世界历法"
        })).unwrap();
        let mut setting = create_document_with_profile(project.id.clone(), "世界观".into(), "setting".into(), None, Some(profile), Some("orange".into())).unwrap();
        let colors = || crate::setting::list_setting_type_colors(project.id.clone()).unwrap();
        assert_eq!(colors()["纪年"], "orange");
        let mut bad = setting.clone();
        bad.setting.as_mut().unwrap().summary = "应回滚".into();
        assert!(save_document_versioned(project.id.clone(), bad, Some("invalid".into())).is_err());
        let original = list_documents(project.id.clone()).unwrap().pop().unwrap();
        assert_eq!(original.setting, setting.setting);
        assert_eq!(colors()["纪年"], "orange");
        setting = save_document_versioned(project.id.clone(), setting, Some("green".into())).unwrap();
        assert_eq!(setting.revision, original.revision);
        assert_eq!(setting.updated_at, original.updated_at);
        assert_eq!(colors()["纪年"], "green");
        let mut body = create_document(project.id.clone(), "第一章".into(), "body".into(), None).unwrap();
        let directory = create_directory(project.id.clone(), "正文目录".into(), "body".into()).unwrap();
        let chapter = create_document(project.id.clone(), "第一节".into(), "body".into(), Some(directory.id.clone())).unwrap();
        assert_eq!(list_directories(project.id.clone()).unwrap()[0].document_count, 1);
        assert_eq!(list_documents(project.id.clone()).unwrap().len(), 3);

        let first_asset = import_image_bytes(project.id.clone(), vec![1, 2, 3, 4], "png".into()).unwrap();
        let duplicate_asset = import_image_bytes(project.id.clone(), vec![1, 2, 3, 4], ".png".into()).unwrap();
        assert_eq!(first_asset.id, duplicate_asset.id);
        assert_eq!(list_image_assets(project.id.clone()).unwrap().len(), 1);
        let mut invalid = setting.clone();
        invalid.setting.as_mut().unwrap().cover_asset_id = Some("../missing".into());
        assert!(save_document_versioned(project.id.clone(),invalid,None).unwrap_err().contains("封面"));
        setting.setting.as_mut().unwrap().cover_asset_id = Some(first_asset.id.clone());
        setting.setting.as_mut().unwrap().attributes.push(crate::setting::Attribute {
            key:"纪元".into(), value:"元年".into(), show_on_hover:true
        });
        setting = save_document_versioned(project.id.clone(),setting,None).unwrap();

        body.content = content_with_asset(&first_asset.id);
        save_document(project.id.clone(), body.clone()).unwrap();
        sync_document_references(project.id.clone(), body.id.clone(), vec![setting.id.clone()]).unwrap();
        let backlinks = list_backlinks(project.id.clone(), setting.id.clone()).unwrap();
        assert_eq!(backlinks.len(), 1);
        assert_eq!(backlinks[0].id, body.id);

        reorder_documents(project.id.clone(), "body".into(), Some(directory.id.clone()), vec![chapter.id.clone()]).unwrap();
        move_document(project.id.clone(), body.id.clone(), Some(directory.id.clone())).unwrap();
        assert_eq!(list_directories(project.id.clone()).unwrap()[0].document_count, 2);

        let mut flag=create_document(project.id.clone(),"旧钥匙".into(),"flag".into(),None).unwrap();
        flag.content=serde_json::json!({"type":"doc","content":[{"type":"flagPlan","attrs":{
            "id":"lines","phase":"setup","settingId":setting.id,"leaves":[{"routeId":"*","reason":"开放结局"}]
        }}]}).to_string();
        save_document(project.id.clone(),flag.clone()).unwrap();
        let backup_path = root.join("manual.loreweave");
        export_project(project.id.clone(), backup_path.to_string_lossy().to_string()).unwrap();
        assert!(backup_path.is_file());
        let restored = import_project(backup_path.to_string_lossy().to_string()).unwrap();
        assert_eq!(restored.name, "测试项目");
        assert_eq!(list_documents(restored.id.clone()).unwrap().len(), 4);
        let restored_flag=list_documents(restored.id.clone()).unwrap().into_iter().find(|d|d.id==flag.id).unwrap();
        assert_eq!(restored_flag.content,flag.content);
        let restored_setting=list_documents(restored.id.clone()).unwrap().into_iter().find(|d|d.id==setting.id).unwrap();
        assert_eq!(restored_setting.setting,setting.setting);
        assert_eq!(restored_setting.revision,setting.revision);
        let restored_colors = || crate::setting::list_setting_type_colors(restored.id.clone()).unwrap();
        assert_eq!(restored_colors()["纪年"], "green");
        save_document_versioned(restored.id.clone(), restored_setting, Some("violet".into())).unwrap();
        assert!(restored_colors().is_empty());
        assert_eq!(colors()["纪年"], "green");
        assert_eq!(list_image_assets(restored.id.clone()).unwrap().len(), 1);
        assert_eq!(list_backlinks(restored.id.clone(), setting.id).unwrap().len(), 1);

        let first_automatic_backup = create_auto_backup(project.id.clone(), 1).unwrap();
        assert!(Path::new(&first_automatic_backup).is_file());
        std::thread::sleep(Duration::from_millis(2));
        let automatic_backup = create_auto_backup(project.id.clone(), 1).unwrap();
        assert!(Path::new(&automatic_backup).is_file());
        assert_ne!(first_automatic_backup, automatic_backup);
        assert_eq!(fs::read_dir(root.join(&project.id).join(AUTO_BACKUP_DIRECTORY)).unwrap().count(), 1);

        delete_directory(project.id.clone(), directory.id).unwrap();
        assert_eq!(list_documents(project.id.clone()).unwrap().len(), 2);
        delete_project(project.id).unwrap();
        assert_eq!(list_projects().unwrap().len(), 1);
        delete_project(restored.id).unwrap();
        assert!(list_projects().unwrap().is_empty());
        crate::cloud_sync::exercise_local_replica();
        crate::mcp_service::exercise_mcp();
        mcp_baseline::check_example_reads();
        bundled_help::check_backup_round_trip(&root);
        fs::remove_dir_all(root).unwrap();
    }
}

#[tauri::command]
pub fn save_document_versioned(project_id: String, document: Document, type_color: Option<String>) -> Result<Document,String> {
    let _guard=crate::cloud_sync::DATA_LOCK.lock();
    if document.revision.is_empty() { return Err("VERSION_CONFLICT: 请重新读取文档后保存".into()); }
    if !list_projects()?.iter().any(|p|p.id==project_id) { return Err("VERSION_CONFLICT: 项目已删除，本地草稿已保留".into()); }
    if !document.revision.is_empty() {
        let current = list_documents(project_id.clone())?.into_iter().find(|d|d.id==document.id).ok_or("VERSION_CONFLICT: 文档已删除，本地草稿已保留")?;
        if crate::document_service::revision(&current) != document.revision { return Err("VERSION_CONFLICT: 本地草稿已保留，请先查看最新内容".into()); }
    }
    let id=document.id.clone(); write_document(project_id.clone(),document,type_color)?;
    list_documents(project_id)?.into_iter().find(|d|d.id==id).ok_or("Document not found".into())
}
