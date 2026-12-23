use super::{has_reference, names, Matcher, Result, Run};
use crate::{
    document_service as doc,
    project_store::{self as store, mutations::RelatedEdit, Document, DOCUMENT_COLUMNS},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    pub batch_id: String,
    pub setting_id: String,
    pub title: String,
    pub occurrences: usize,
    pub document_count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub updates: Vec<RelatedEdit>,
}

#[derive(Serialize, Deserialize)]
struct Entry {
    id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    before: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    operation_id: Option<String>,
    #[serde(default)]
    names: Vec<String>,
    revision: String,
    added: Vec<usize>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn terms(d: &Document) -> BTreeSet<&str> {
    names(&d.title, d.setting.as_ref())
        .filter_map(|(name, auto)| auto.then_some(name))
        .collect()
}

fn read_settings(tx: &Connection) -> Result<Vec<Document>> {
    let mut stmt = tx.prepare("SELECT d.id,d.title,p.profile FROM documents d LEFT JOIN setting_profiles p ON p.document_id=d.id WHERE d.kind='setting'").map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    let mut settings = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        settings.push(Document {
            id: row.get(0).map_err(err)?,
            title: row.get(1).map_err(err)?,
            setting: row
                .get::<_, Option<String>>(2)
                .map_err(err)?
                .map(|p| serde_json::from_str(&p))
                .transpose()
                .map_err(err)?,
            ..Default::default()
        });
    }
    Ok(settings)
}

// Called inside the same transaction as the setting write. MCP only needs the
// counts and batch ID. The desktop also needs changed documents and revisions.
pub(crate) fn apply(
    tx: &Connection,
    current: &Document,
    previous: Option<&Document>,
    mcp_operation: Option<&str>,
) -> Result<Option<Batch>> {
    if current.kind != "setting" {
        return Ok(None);
    }
    let mut added = terms(current);
    if let Some(old) = previous {
        for name in terms(old) {
            added.remove(name);
        }
    }
    if added.is_empty() {
        return Ok(None);
    }

    // Scan borrowed SQLite text once for all new terms. Avoid decoding every
    // chapter into a TipTap tree, and avoid holding a read cursor while writing.
    let filter = super::literal_filter(added.iter().copied())?;
    let mut candidates = Vec::new();
    {
        let mut stmt = tx
            .prepare("SELECT id,content FROM documents WHERE kind='body'")
            .map_err(err)?;
        let mut rows = stmt.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let raw = row.get_ref(1).map_err(err)?.as_str().map_err(err)?;
            if filter.is_match(raw) {
                candidates.push(row.get::<_, String>(0).map_err(err)?);
            }
        }
    }
    if candidates.is_empty() {
        return Ok(None);
    }
    // Include longer competing names in the matcher, but emit links only for
    // the newly enabled names. Never read the bodies of the settings here.
    let settings = read_settings(tx)?;
    let Some(matcher) = Matcher::new(settings.iter())? else {
        return Ok(None);
    };
    let mut entries = Vec::new();
    let mut batch = Batch {
        batch_id: uuid::Uuid::new_v4().to_string(),
        setting_id: current.id.clone(),
        title: current.title.clone(),
        occurrences: 0,
        document_count: 0,
        updates: Vec::new(),
    };
    let mut select = tx
        .prepare(&format!(
            "SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1 AND kind='body'"
        ))
        .map_err(err)?;
    for id in candidates {
        let mut body = select.query_row([&id], store::document_row).map_err(err)?;
        // Never reinterpret legacy HTML or a damaged rich document as plain text.
        let mut tree = match serde_json::from_str::<Value>(&body.content) {
            Ok(value) if value["type"] == "doc" => value,
            Err(_)
                if !body.content.trim_start().starts_with(['{', '[', '<'])
                    && !body.content.contains('<') =>
            {
                doc::parse(&body.content)
            }
            _ => continue,
        };
        // MCP already journals the unmodified chapter. Avoid cloning and hashing
        // its whole tree on every hit for a rare desktop conflict.
        let previous_revision = if mcp_operation.is_none() {
            doc::revision_from_tree(&body, tree.clone())
        } else {
            String::new()
        };
        let mut run = Run {
            only: Some((&current.id, &added)),
            ..Default::default()
        };
        matcher.link_block(&mut tree, &mut run);
        if run.added.is_empty() {
            continue;
        }
        write(tx, &mut body, tree)?;
        // The matcher only adds this one target. Keep all unrelated index rows.
        tx.execute("INSERT OR IGNORE INTO document_references(source_document_id,target_document_id) VALUES(?1,?2)",
            params![id,current.id]).map_err(err)?;
        batch.document_count += 1;
        batch.occurrences += run.added.len();
        entries.push(Entry {
            id,
            before: previous_revision.clone(),
            operation_id: mcp_operation.map(str::to_owned),
            names: added.iter().map(|name| (*name).to_owned()).collect(),
            revision: body.revision.clone(),
            added: run.added,
        });
        if mcp_operation.is_none() {
            batch.updates.push(RelatedEdit {
                previous_revision,
                document: body,
            });
        }
    }
    if entries.is_empty() {
        return Ok(None);
    }
    tx.execute(
        "INSERT OR REPLACE INTO setting_link_undo(setting_id,batch_id,entries) VALUES(?1,?2,?3)",
        params![
            current.id,
            batch.batch_id,
            serde_json::to_string(&entries).map_err(err)?
        ],
    )
    .map_err(err)?;
    Ok(Some(batch))
}

fn write(tx: &Connection, body: &mut Document, tree: Value) -> Result<()> {
    body.content = tree.to_string();
    body.revision = doc::revision_from_tree(body, tree);
    body.updated_at = tx.prepare_cached("UPDATE documents SET content=?1,updated_at=CURRENT_TIMESTAMP WHERE id=?2 RETURNING updated_at")
        .map_err(err)?.query_row(params![body.content,body.id], |r| r.get(0)).map_err(err)?;
    Ok(())
}

// Match the editor's "解除此次关联" action. A later Enter or blur must not
// immediately recreate the links that the author just undid.
fn unmark(
    node: &mut Value,
    target: &str,
    ordinal: &mut usize,
    pending: &mut std::slice::Iter<'_, usize>,
) {
    if node["type"] == "codeBlock" {
        return;
    }
    if node["type"] == "text" && has_reference(node, target) {
        if pending.as_slice().first() == Some(ordinal) {
            pending.next();
            if let Some(marks) = node.get_mut("marks").and_then(Value::as_array_mut) {
                for mark in marks {
                    if mark["type"] == "documentReference" && mark["attrs"]["targetId"] == target {
                        *mark = json!({"type":"ignoreReference"});
                    }
                }
            }
        }
        *ordinal += 1;
    }
    if let Some(content) = node.get_mut("content").and_then(Value::as_array_mut) {
        for child in content {
            unmark(child, target, ordinal, pending);
        }
    }
}

pub(crate) fn undo(
    tx: &Connection,
    setting_id: &str,
    batch_id: &str,
    desktop: bool,
) -> Result<Vec<RelatedEdit>> {
    const STALE: &str = "VERSION_CONFLICT: 关联的章节已修改或删除，整批撤销已取消";
    let raw: String = tx.query_row("SELECT entries FROM setting_link_undo WHERE setting_id=?1 AND batch_id=?2 AND EXISTS(SELECT 1 FROM documents WHERE id=?1 AND kind='setting')",
        params![setting_id,batch_id], |row| row.get(0)).optional().map_err(err)?
        .ok_or("NOT_FOUND: 这批自动关联已失效或已撤销")?;
    let entries: Vec<Entry> = serde_json::from_str(&raw).map_err(err)?;
    let mut updates = Vec::new();
    let mut select = tx
        .prepare(&format!(
            "SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1 AND kind='body'"
        ))
        .map_err(err)?;
    for entry in entries {
        let mut body = select
            .query_row([&entry.id], store::document_row)
            .optional()
            .map_err(err)?
            .ok_or(STALE)?;
        let mut tree = doc::parse(&body.content);
        if doc::revision_from_tree(&body, tree.clone()) != entry.revision {
            return Err(STALE.into());
        }
        let mut pending = entry.added.iter();
        unmark(&mut tree, setting_id, &mut 0, &mut pending);
        if pending.len() != 0 {
            return Err(STALE.into());
        }
        write(tx, &mut body, tree)?;
        doc::sync_references(tx, &body.id, &body.content)?;
        if desktop {
            updates.push(RelatedEdit {
                previous_revision: entry.revision,
                document: body,
            });
        }
    }
    tx.execute(
        "DELETE FROM setting_link_undo WHERE setting_id=?1 AND batch_id=?2",
        params![setting_id, batch_id],
    )
    .map_err(err)?;
    Ok(updates)
}

// Invoked only after a stale desktop save. Only our own exact revision
// transitions prove that the intervening writes were automatic links. A
// missing, expired or discontinuous batch must take the normal conflict path.
#[derive(Serialize, Debug)]
pub struct Rebase {
    revision: String,
    targets: Vec<Value>,
    allowed: std::collections::BTreeMap<String, BTreeSet<String>>,
}

#[tauri::command(async)]
pub fn setting_link_rebase(
    project_id: String,
    document_id: String,
    revision: String,
) -> Result<Option<Rebase>> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let db = store::open_database(&project_id)?;
    rebase(&db, &project_id, &document_id, &revision)
}

fn rebase(db: &Connection, project: &str, id: &str, base: &str) -> Result<Option<Rebase>> {
    if base.is_empty() {
        return Ok(None);
    }
    let current = db
        .query_row(
            &format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1 AND kind='body'"),
            [id],
            store::document_row,
        )
        .optional()
        .map_err(err)?;
    let Some(current) = current else {
        return Ok(None);
    };
    let revision = doc::revision(&current);
    let mut cursor = revision.clone();
    let mut allowed = std::collections::BTreeMap::<String, BTreeSet<String>>::new();
    let mut batches = db
        .prepare("SELECT setting_id,entries,batch_id FROM setting_link_undo WHERE instr(entries, ?1) > 0")
        .map_err(err)?;
    let mut rows = batches.query([id]).map_err(err)?;
    let mut transitions = std::collections::HashMap::new();
    while let Some(row) = rows.next().map_err(err)? {
        let raw = row.get_ref(1).map_err(err)?.as_str().map_err(err)?;
        let entries: Vec<Entry> = serde_json::from_str(raw).map_err(err)?;
        if let Some(e) = entries
            .into_iter()
            .find(|e| e.id == id && !e.names.is_empty())
        {
            let target: String = row.get(0).map_err(err)?;
            let batch: String = row.get(2).map_err(err)?;
            transitions.insert(
                e.revision,
                (e.before, target, e.names, e.operation_id, batch),
            );
        }
    }
    while cursor != base {
        let Some((prev, target, names, operation, batch)) = transitions.remove(&cursor) else {
            return Ok(None);
        };
        allowed.entry(target).or_default().extend(names);
        cursor = if let Some(op) = operation {
            let Some(previous) =
                crate::mcp_service::desktop::before_link_revision(project, id, &op, &batch)?
            else {
                return Ok(None);
            };
            previous
        } else if !prev.is_empty() {
            prev
        } else {
            return Ok(None);
        };
    }
    if allowed.is_empty() {
        return Ok(None);
    }
    let settings = read_settings(db)?;
    // A rename or a disabled alias can invalidate an earlier match.
    for (id, names) in &allowed {
        let Some(setting) = settings.iter().find(|d| &d.id == id) else {
            return Ok(None);
        };
        let active = terms(setting);
        if !names.iter().all(|n| active.contains(n.as_str())) {
            return Ok(None);
        }
    }
    let targets = settings
        .iter()
        .map(|s| {
            json!({"id":s.id,"title":s.title,
        "aliases":s.setting.as_ref().map(|p| &p.aliases),"preview":""})
        })
        .collect();
    Ok(Some(Rebase {
        revision,
        targets,
        allowed,
    }))
}

#[cfg(test)]
pub(crate) mod tests;

#[tauri::command(async)]
pub fn undo_setting_links(
    project_id: String,
    setting_id: String,
    batch_id: String,
) -> Result<Vec<RelatedEdit>> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut db = store::open_database(&project_id)?;
    let tx = db.transaction().map_err(err)?;
    let updates = undo(&tx, &setting_id, &batch_id, true)?;
    tx.commit().map_err(err)?;
    Ok(updates)
}
