//! Recovery copies live in the SQLite backup but outside documents, references,
//! cloud journals, MCP snapshots and all story queries. Publication is explicit.
use super::*;
use crate::{
    cloud_sync::{self, DATA_LOCK},
    document_service as doc,
};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
use std::collections::HashMap;

mod publish;
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(super) use tests::exercise;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn uuid() -> String {
    Uuid::new_v4().to_string()
}
fn active(id: &str) -> Result<bool> {
    Ok(project_path(id)?.join("project.json").is_file() && !cloud_sync::project_deleted(id)?)
}
fn database(id: &str) -> Result<Connection> {
    if !active(id)? {
        return Err("VERSION_CONFLICT: 项目已删除".into());
    }
    open_database(id)
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Origin {
    kind: String,
    source_document_id: String,
    detached: bool,
    missing_images: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    copy_revision: Option<String>,
}

#[derive(Serialize, Deserialize, Debug)]
pub struct Draft {
    #[serde(flatten)]
    pub(super) document: Document,
    recovery: Origin,
}

fn visit(node: &mut Value, f: &mut impl FnMut(&mut Value)) {
    f(node);
    for key in ["content", "marks"] {
        if let Some(children) = node.get_mut(key).and_then(Value::as_array_mut) {
            for child in children {
                visit(child, f)
            }
        }
    }
}

// Look up only referenced Flags, including those absent from the reference index.
pub(super) fn align_flag_titles(c: &Connection, content: &mut String) -> Result<()> {
    if !content.contains("flagToken") {
        return Ok(());
    }
    let Ok(mut tree) = serde_json::from_str::<Value>(content) else {
        return Ok(());
    };
    let mut ids = HashSet::new();
    visit(&mut tree, &mut |n| {
        if n["type"] == "flagToken" {
            if let Some(id) = n["attrs"]["targetId"].as_str() {
                ids.insert(id.to_owned());
            }
        }
    });
    let mut query = c
        .prepare_cached("SELECT title FROM documents WHERE kind='flag' AND id=?1")
        .map_err(err)?;
    let mut titles = HashMap::<String, String>::new();
    for id in ids {
        if let Some(title) = query
            .query_row([&id], |r| r.get(0))
            .optional()
            .map_err(err)?
        {
            titles.insert(id, title);
        }
    }
    let mut changed = false;
    visit(&mut tree, &mut |n| {
        if n["type"] == "flagToken" {
            if let Some(title) = n["attrs"]["targetId"]
                .as_str()
                .and_then(|id| titles.get(id))
            {
                if n["attrs"]["title"] != *title {
                    n["attrs"]["title"] = json!(title);
                    changed = true;
                }
            }
        }
    });
    if changed {
        *content = tree.to_string()
    }
    Ok(())
}

fn current(c: &Connection, id: &str, expected: &str) -> Result<Draft> {
    let raw: String = c
        .query_row(
            "SELECT snapshot FROM recovery_drafts WHERE id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .ok_or("VERSION_CONFLICT: 恢复草稿已转正或已删除")?;
    let draft: Draft = serde_json::from_str(&raw).map_err(err)?;
    if draft.document.id != id || draft.document.revision != expected || expected.is_empty() {
        return Err("VERSION_CONFLICT: 恢复草稿已变化，请重新核对".into());
    }
    Ok(draft)
}

impl Draft {
    // The request key identifies the source, not the current content of its copy.
    // Compare after relocation, which assigns fresh asset IDs in a new project.
    fn matches_copy(&self, c: &Connection, mut existing: Draft) -> Result<bool> {
        if existing.recovery.copy_revision.as_ref() == Some(&existing.document.revision) {
            return Ok(true);
        }
        // Older snapshots have no baseline. Also ignore derived Flag title updates.
        let mut requested = self.document.clone();
        requested.id = existing.document.id.clone();
        requested.title = normalized_document_title(&requested.title)?;
        if !existing.recovery.detached {
            align_flag_titles(c, &mut existing.document.content)?;
            align_flag_titles(c, &mut requested.content)?;
        }
        Ok(doc::revision(&requested) == doc::revision(&existing.document))
    }

    fn prepare(&mut self, c: &Connection, dir: &Path) -> Result<()> {
        let d = &mut self.document;
        d.title = normalized_document_title(&d.title)?;
        if !self.recovery.detached {
            align_flag_titles(c, &mut d.content)?;
        }
        let ids = assets(d);
        self.recovery.missing_images = if ids.is_empty() {
            0
        } else {
            let files = image_files(dir)?;
            ids.iter().filter(|id| !files.contains_key(*id)).count()
        };
        d.revision = doc::revision(d);
        d.updated_at = c
            .query_row("SELECT CURRENT_TIMESTAMP", [], |r| r.get(0))
            .map_err(err)?;
        Ok(())
    }
}

#[tauri::command(async)]
pub fn list_recovery_drafts(project_id: String) -> Result<Vec<Draft>> {
    let _guard = DATA_LOCK.lock();
    let c = database(&project_id)?;
    let mut drafts = snapshots(&c)?;
    if !drafts.is_empty() {
        let files = image_files(&project_path(&project_id)?)?;
        for draft in &mut drafts {
            draft.recovery.missing_images = assets(&draft.document)
                .iter()
                .filter(|id| !files.contains_key(*id))
                .count();
            if !draft.recovery.detached {
                align_flag_titles(&c, &mut draft.document.content)?;
            }
        }
    }
    Ok(drafts)
}

pub(super) fn snapshots(c: &Connection) -> Result<Vec<Draft>> {
    let mut query = c
        .prepare("SELECT snapshot FROM recovery_drafts ORDER BY rowid DESC")
        .map_err(err)?;
    let rows = query
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(err)?;
    rows.map(|row| serde_json::from_str(&row.map_err(err)?).map_err(err))
        .collect()
}

#[tauri::command(async)]
pub fn save_recovery_draft(project_id: String, document: Document) -> Result<Draft> {
    let _guard = DATA_LOCK.lock();
    let mut db = database(&project_id)?;
    let tx = db.transaction().map_err(err)?;
    let mut draft = current(&tx, &document.id, &document.revision)?;
    draft.document.title = document.title;
    draft.document.icon = document.icon;
    draft.document.icon_color = document.icon_color;
    draft.document.content = document.content;
    draft.prepare(&tx, &project_path(&project_id)?)?;
    let raw = serde_json::to_string(&draft).map_err(err)?;
    tx.execute(
        "UPDATE recovery_drafts SET snapshot=?2 WHERE id=?1",
        params![document.id, raw],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(draft)
}

#[tauri::command(async)]
pub fn delete_recovery_draft(
    project_id: String,
    document_id: String,
    expected_revision: String,
) -> Result<mutations::Deletion> {
    let _guard = DATA_LOCK.lock();
    let mut db = database(&project_id)?;
    let tx = db.transaction().map_err(err)?;
    current(&tx, &document_id, &expected_revision)?;
    tx.execute("DELETE FROM recovery_drafts WHERE id=?1", [&document_id])
        .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(mutations::Deletion {
        removed_ids: [document_id].into(),
        updated: vec![],
    })
}

pub(super) fn assets(d: &Document) -> HashSet<String> {
    let mut ids = image_asset_ids_from_content(&d.content);
    if let Some(cover) = d.setting.as_ref().and_then(|s| s.cover_asset_id.clone()) {
        ids.insert(cover);
    }
    ids
}

// Resolve only project-owned files, never paths or URLs supplied by rich text.
pub(super) fn image_files(dir: &Path) -> Result<HashMap<String, PathBuf>> {
    let path = dir.join("assets");
    let mut out = HashMap::new();
    if !path.is_dir() || path.is_symlink() {
        return Ok(out);
    }
    for entry in fs::read_dir(path).map_err(err)? {
        let entry = entry.map_err(err)?;
        let path = entry.path();
        if entry.file_type().map_err(err)?.is_file()
            && image_extension(&path).is_ok()
            && entry.metadata().map_err(err)?.len() > 0
        {
            if let Some(id) = path.file_stem().and_then(|s| s.to_str()) {
                out.insert(id.to_owned(), path);
            }
        }
    }
    Ok(out)
}

// A URL-only image has no project asset to migrate. Keep its exact address as
// editable text so opening a recovered copy never contacts the original site.
fn online_image_note(image: &Value) -> Option<Value> {
    let attrs = &image["attrs"];
    if attrs["assetId"].as_str().is_some_and(|id| !id.is_empty()) {
        return None;
    }
    let src = attrs["src"].as_str()?.trim();
    let (scheme, _) = src.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("https") && !scheme.eq_ignore_ascii_case("http") {
        return None;
    }
    let url = reqwest::Url::parse(src).ok()?;
    // WebView2 serves local project files via an HTTP-shaped asset origin.
    if url.host_str()?.trim_end_matches('.') == "asset.localhost" {
        return None;
    }
    let label = attrs["alt"]
        .as_str()
        .filter(|alt| !alt.is_empty())
        .unwrap_or("在线图片");
    let text = format!("[{label} · 未下载] {src}");
    Some(json!({"type":"paragraph","content":[{"type":"text","text":text}]}))
}

fn relocate(d: &mut Document, source: &Path, dir: &Path, created: &mut Vec<PathBuf>) -> Result<()> {
    let files = image_files(source)?;
    if dir.join("assets").is_symlink() {
        return Err("无法写入恢复项目的图片目录".into());
    }
    let mut replacements = HashMap::new();
    fs::create_dir_all(dir.join("assets")).map_err(err)?;
    for old in assets(d) {
        // Missing IDs also get a new identity to prevent binding an unrelated image.
        let id = uuid();
        if let Some(path) = files.get(&old) {
            let target = dir
                .join("assets")
                .join(format!("{}.{}", id, image_extension(path)?));
            created.push(target.clone());
            fs::copy(path, target).map_err(err)?;
        }
        replacements.insert(old, id);
    }
    if let Some(s) = &mut d.setting {
        s.cover_asset_id = s
            .cover_asset_id
            .as_ref()
            .and_then(|id| replacements.get(id).cloned());
    }
    if let Ok(mut tree) = serde_json::from_str::<Value>(&d.content) {
        visit(&mut tree, &mut |n| {
            if n["type"] == "image" {
                if let Some(note) = online_image_note(n) {
                    *n = note;
                } else if let Some(id) = n["attrs"]["assetId"]
                    .as_str()
                    .and_then(|id| replacements.get(id))
                {
                    n["attrs"]["assetId"] = json!(id);
                    n["attrs"]["src"] = json!(format!("loreweave-asset:{id}"));
                } else {
                    // Keep the caption, never resolve an old path in a new project.
                    let id = uuid();
                    n["attrs"]["assetId"] = json!(id);
                    n["attrs"]["src"] = json!(format!("loreweave-asset:{id}"));
                }
            }
        });
        d.content = tree.to_string();
    }
    Ok(())
}

const FROM: &str = "recovery-source";
#[tauri::command(async)]
pub fn create_recovery_copy(
    project_id: String,
    mut document: Document,
    at: u64,
    origin: Option<Value>,
) -> Result<String> {
    let _guard = DATA_LOCK.lock();
    let source = project_path(&project_id)?;
    let detached = !active(&project_id)?;
    let key = doc::hash(&json!([
        project_id,
        document.id,
        at,
        doc::revision(&document)
    ]));
    let previous = origin
        .map(serde_json::from_value::<Origin>)
        .transpose()
        .map_err(err)?;
    let kind = previous
        .as_ref()
        .map_or(&document.kind, |o| &o.kind)
        .clone();
    if !matches!(kind.as_str(), "body" | "setting" | "flag" | "note") {
        return Err("无效的文档类别".into());
    }
    let recovery = Origin {
        kind,
        source_document_id: previous
            .as_ref()
            .map_or(&document.id, |o| &o.source_document_id)
            .clone(),
        detached: detached || previous.is_some_and(|o| o.detached),
        missing_images: 0,
        copy_revision: None,
    };
    // The editor uses the neutral note layout, never registers a story cursor.
    document.kind = "note".into();
    document.directory_id = None;
    document.sort_order = 0;
    document.id = uuid();
    let mut draft = Draft { document, recovery };
    let mut save = |dir: &Path| -> Result<()> {
        let mut db = Connection::open(dir.join("loreweave.sqlite")).map_err(err)?;
        migrate(&db)?;
        let tx = db.transaction().map_err(err)?;
        let existing: Option<String> = tx
            .query_row(
                "SELECT snapshot FROM recovery_drafts WHERE copy_key=?1",
                [&key],
                |row| row.get(0),
            )
            .optional()
            .map_err(err)?;
        if let Some(raw) = existing {
            if draft.matches_copy(&tx, serde_json::from_str(&raw).map_err(err)?)? {
                return Ok(());
            }
            // Release the key only if the replacement is committed in this transaction.
            tx.execute(
                "UPDATE recovery_drafts SET copy_key='edited:' || id WHERE copy_key=?1",
                [&key],
            )
            .map_err(err)?;
        }
        let mut created = vec![];
        let result = (|| {
            if detached {
                relocate(&mut draft.document, &source, dir, &mut created)?;
            }
            draft.prepare(&tx, dir)?;
            draft.recovery.copy_revision = Some(draft.document.revision.clone());
            let raw = serde_json::to_string(&draft).map_err(err)?;
            tx.execute(
                "INSERT INTO recovery_drafts(id,copy_key,snapshot) VALUES(?1,?2,?3)",
                params![draft.document.id, key, raw],
            )
            .map_err(err)?;
            tx.commit().map_err(err)
        })();
        if result.is_err() {
            for path in created {
                let _ = fs::remove_file(path);
            }
        }
        result
    };
    if !detached {
        if !database_path(&project_id)?.is_file() {
            return Err("原项目数据库不可用，已保留草稿".into());
        }
        save(&source)?;
        return Ok(project_id);
    }
    // Do not infer ownership from the display name. Never revive a tombstone.
    for p in list_projects()? {
        let dir = project_path(&p.id)?;
        if fs::read_to_string(dir.join(FROM)).ok().as_ref() == Some(&project_id)
            && dir.join("loreweave.sqlite").is_file()
        {
            save(&dir)?;
            return Ok(p.id);
        }
    }
    let name = "恢复草稿";
    let id = uuid();
    let staged = tempfile::tempdir_in(projects_root()?).map_err(err)?;
    save(staged.path())?;
    fs::write(staged.path().join(FROM), &project_id).map_err(err)?;
    fs::write(staged.path().join("project.json"), name).map_err(err)?;
    fs::rename(staged.path(), project_path(&id)?).map_err(err)?;
    cloud_sync::record_project(&id, name, false)?;
    Ok(id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromotionSetting {
    title: String,
    setting: crate::setting::Profile,
    type_color: Option<String>,
}

#[tauri::command(async)]
pub fn promote_recovery_draft(
    project_id: String,
    document_id: String,
    expected_revision: String,
    plain: bool,
    profile: Option<PromotionSetting>,
) -> Result<mutations::SavedDocument> {
    let _guard = DATA_LOCK.lock();
    let mut db = database(&project_id)?;
    let tx = db.transaction().map_err(err)?;
    let draft = current(&tx, &document_id, &expected_revision)?;
    let published = publish::insert(&tx, &project_id, draft, plain, profile)?;
    // The stripped version may omit annotations, so preserve the full copy.
    if !plain {
        tx.execute("DELETE FROM recovery_drafts WHERE id=?1", [&document_id])
            .map_err(err)?;
    }
    let auto_links = crate::auto_references::backfill::apply(&tx, &published, None, None)?;
    tx.commit().map_err(err)?;
    Ok(mutations::SavedDocument { document: published, auto_links, renamed_links: Vec::new() })
}
