//! Private desktop notifications. No manuscript text is copied into events
//! or exposed as an extra field of an MCP tool result.
use crate::{document_service, project_store as store};
use rusqlite::OptionalExtension;
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Delta {
    document_ids: Vec<String>,
    directories: bool,
    types: bool,
    drafts: bool,
    timeline: bool,
    workbench: bool,
}

impl Delta {
    // Snapshots already contain the original serialized documents. Compare
    // those strings directly, without parsing, hashing or reading another book.
    pub(super) fn between(before: &Value, after: &Value) -> Option<Self> {
        if before["project"]["id"].as_str()? != after["project"]["id"].as_str()?
            || before["project"]["name"] != after["project"]["name"]
        {
            return None;
        }
        let mut old = HashMap::new();
        for d in before["documents"].as_array()? {
            old.insert(d["id"].as_str()?, d);
        }
        let workbench = before["library"]["profile"] != after["library"]["profile"];
        let mut delta = Self {
            document_ids: vec![],
            directories: before["directories"] != after["directories"],
            types: before["settingTypes"] != after["settingTypes"],
            drafts: false,
            timeline: workbench || before["timeline"] != after["timeline"],
            workbench,
        };
        for d in after["documents"].as_array()? {
            let id = d["id"].as_str()?;
            if old.remove(id) != Some(d) {
                delta.document_ids.push(id.into());
                delta.drafts |= d["kind"] == "flag";
            }
        }
        for (id, d) in old {
            delta.document_ids.push(id.into());
            delta.drafts |= d["kind"] == "flag";
        }
        // A board also derives source positions and freshness from the
        // manuscript. Include pending proposals as well as accepted events.
        if !delta.timeline && !delta.document_ids.is_empty() {
            let ids: HashSet<_> = delta.document_ids.iter().map(String::as_str).collect();
            let board = &after["timeline"];
            let events = board["events"].as_array().into_iter().flatten();
            let proposed = board["pending"]
                .as_array()
                .into_iter()
                .flatten()
                .map(|p| &p["event"]);
            delta.timeline = events.chain(proposed).any(|e| {
                e["sources"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|s| s["documentId"].as_str().is_some_and(|id| ids.contains(id)))
            });
        }
        Some(delta)
    }
}

// Read current rows by primary key, not the contents in a delayed event. A
// missing requested ID means the document has since been deleted.
#[tauri::command(async)]
pub fn read_changed_documents(
    project_id: String,
    document_ids: Vec<String>,
) -> Result<Vec<store::Document>, String> {
    let mut docs = Vec::with_capacity(document_ids.len());
    {
        let _guard = crate::cloud_sync::DATA_LOCK.lock();
        let db = store::open_database(&project_id)?;
        let mut q = db
            .prepare(&format!(
                "SELECT {} FROM documents WHERE id=?1",
                store::DOCUMENT_COLUMNS
            ))
            .map_err(super::err)?;
        for id in document_ids {
            if let Some(doc) = q
                .query_row([id], store::document_row)
                .optional()
                .map_err(super::err)?
            {
                docs.push(doc);
            }
        }
    }
    store::fill_revisions(&mut docs);
    Ok(docs)
}

// Only a stale save needs this lookup. The batch ID also protects against
// reuse of an operation ID after its original recovery record was purged.
pub(crate) fn before_link_revision(
    project: &str,
    id: &str,
    operation: &str,
    batch: &str,
) -> Result<Option<String>, String> {
    let db = super::journal()?;
    let before: Option<String> = db
        .query_row(
            "SELECT before_json FROM operations WHERE id=?1 AND project_id=?2 AND state='completed'
         AND json_extract(result_json,'$.autoLinks.batchId')=?3",
            [operation, project, batch],
            |r| r.get(0),
        )
        .optional()
        .map_err(super::err)?;
    let Some(before) = before else {
        return Ok(None);
    };
    // Skip the rest of the snapshot and avoid decoding unrelated rich text.
    #[derive(serde::Deserialize)]
    struct Snapshot {
        documents: Vec<store::Document>,
    }
    let snapshot: Snapshot = serde_json::from_str(&before).map_err(super::err)?;
    Ok(snapshot
        .documents
        .iter()
        .find(|doc| doc.id == id && doc.kind == "body")
        .map(document_service::revision))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn refreshes_only_affected_timeline_sources_and_profile() {
        let before = json!({"project":{"id":"p"},"documents":[{"id":"a"},{"id":"b"}],
            "timeline":{"pending":[{"event":{"sources":[{"documentId":"b"}]}}]}});
        let mut after = before.clone();
        after["documents"][0]["title"] = json!("unrelated");
        let delta = Delta::between(&before, &after).unwrap();
        assert!(!delta.timeline && !delta.workbench);
        after["documents"][1]["content"] = json!("changed");
        assert!(Delta::between(&before, &after).unwrap().timeline);
        after["library"]["profile"] = json!({"projectType":"novel"});
        assert!(Delta::between(&before, &after).unwrap().workbench);
    }

    #[test]
    fn includes_indirect_edits_and_deletions_without_copying_content() {
        let before = json!({"project":{"id":"p"},"documents":[{"id":"a","content":"same"},{"id":"b","content":"old"},{"id":"f","kind":"flag"}]});
        let after = json!({"project":{"id":"p"},"documents":[{"id":"a","content":"same"},{"id":"b","content":"linked"},{"id":"s","kind":"setting"}],"directories":[{}],"settingTypes":{"type":"general"}});
        let delta = Delta::between(&before, &after).unwrap();
        assert_eq!(delta.document_ids, ["b", "s", "f"]);
        assert!(delta.types && delta.directories && delta.drafts);
        assert!(!json!(delta).to_string().contains("linked"));
        assert!(Delta::between(&before, &Value::Null).is_none());
        assert!(Delta::between(&before, &before)
            .unwrap()
            .document_ids
            .is_empty());
    }
}
