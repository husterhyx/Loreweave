//! Coupled document mutations. Publish changes to the editor only after commit.
use super::{document_row, Document, DOCUMENT_COLUMNS};
use crate::document_service as doc;
use rusqlite::{params, Connection, Transaction};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};

fn err(error: rusqlite::Error) -> String {
    error.to_string()
}

fn read(c: &Connection, id: &str) -> Result<Document, String> {
    let mut statement = c
        .prepare_cached(&format!(
            "SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1"
        ))
        .map_err(err)?;
    let mut row = statement
        .query_row([id], document_row)
        .map_err(|e| match e {
            rusqlite::Error::QueryReturnedNoRows => "NOT_FOUND: document".to_string(),
            other => err(other),
        })?;
    row.revision = doc::revision(&row);
    Ok(row)
}

pub(crate) enum Target<'a> {
    Document(&'a str),
    Directory(&'a str),
}

// Desktop confirmations describe exactly what the author saw. A refresh is
// not a lock: recheck this snapshot inside the transaction that deletes it.
pub(super) enum Confirmation<'a> {
    Document {
        id: &'a str,
        revision: &'a str,
    },
    Directory {
        id: &'a str,
        title: &'a str,
        revisions: &'a HashMap<String, String>,
    },
}

pub(super) fn delete_confirmed(
    tx: &Transaction<'_>,
    confirmation: Confirmation<'_>,
) -> Result<Deletion, String> {
    const CHANGED: &str = "DELETE_TARGET_CHANGED: 删除对象已变化，请重新确认";
    let check = |id: &str, revision: &str, directory: Option<&str>| {
        let doc = read(tx, id).map_err(|error| {
            if error == "NOT_FOUND: document" {
                CHANGED.to_owned()
            } else {
                error
            }
        })?;
        if doc.revision != revision
            || directory.is_some_and(|dir| doc.directory_id.as_deref() != Some(dir))
        {
            return Err(CHANGED.to_owned());
        }
        Ok(())
    };
    let target = match confirmation {
        Confirmation::Document { id, revision } => {
            check(id, revision, None)?;
            Target::Document(id)
        }
        Confirmation::Directory {
            id,
            title,
            revisions,
        } => {
            if !tx.prepare("SELECT 1 FROM directories WHERE id=?1 AND title=?2 AND (SELECT COUNT(*) FROM documents WHERE directory_id=?1)=?3")
                .map_err(err)?.exists(params![id,title,revisions.len() as i64]).map_err(err)? {
                return Err(CHANGED.to_owned());
            }
            for (doc, revision) in revisions {
                check(doc, revision, Some(id))?;
            }
            Target::Directory(id)
        }
    };
    delete(tx, target)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Deletion {
    pub removed_ids: BTreeSet<String>,
    pub updated: Vec<Document>,
}

// Keep the author's words and unrelated formatting. Only an inline Flag
// token is removed as a whole; ordinary links and legacy Flags are marks.
fn unlink(node: &mut Value, ids: &BTreeSet<String>) -> bool {
    let matches = |v: &Value| {
        v["attrs"]["targetId"]
            .as_str()
            .is_some_and(|id| ids.contains(id))
    };
    let mut changed = false;
    if let Some(marks) = node.get_mut("marks").and_then(Value::as_array_mut) {
        let before = marks.len();
        marks.retain(|mark| {
            !(matches!(
                mark["type"].as_str(),
                Some("flagReference" | "manualLink" | "documentReference")
            ) && matches(mark))
        });
        changed |= before != marks.len();
    }
    if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
        children.retain_mut(|child| {
            if child["type"] == "flagToken" && matches(child) {
                changed = true;
                return false;
            }
            changed |= unlink(child, ids);
            true
        });
    }
    changed
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelatedEdit {
    pub previous_revision: String,
    #[serde(flatten)]
    pub document: Document,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedDocument {
    #[serde(flatten)]
    pub document: Document,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub renamed_links: Vec<RelatedEdit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_links: Option<crate::auto_references::backfill::Batch>,
}

pub(crate) fn rename_flag_links(
    tx: &Transaction<'_>,
    id: &str,
    title: &str,
) -> Result<Vec<RelatedEdit>, String> {
    fn rename(node: &mut Value, id: &str, title: &str) -> bool {
        if node["type"] == "flagToken"
            && node["attrs"]["targetId"] == id
            && node["attrs"]["title"] != title
        {
            node["attrs"]["title"] = Value::String(title.to_owned());
            return true;
        }
        let mut changed = false;
        if let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) {
            for child in children {
                changed |= rename(child, id, title);
            }
        }
        changed
    }
    rewrite_references(tx, &BTreeSet::from([id.to_owned()]), |node| {
        rename(node, id, title)
    })
}

pub(crate) fn delete(tx: &Transaction<'_>, target: Target<'_>) -> Result<Deletion, String> {
    let removed_ids = match target {
        Target::Document(id) => BTreeSet::from([id.to_owned()]),
        Target::Directory(id) => {
            let mut q = tx
                .prepare("SELECT id FROM documents WHERE directory_id=?1")
                .map_err(err)?;
            let rows = q.query_map([id], |r| r.get::<_, String>(0)).map_err(err)?;
            rows.collect::<Result<BTreeSet<_>, _>>().map_err(err)?
        }
    };
    let updated = if removed_ids.is_empty() {
        Vec::new()
    } else {
        rewrite_references(tx, &removed_ids, |root| unlink(root, &removed_ids))?
            .into_iter()
            .map(|edit| edit.document)
            .collect()
    };
    for id in &removed_ids {
        tx.execute(
            "DELETE FROM document_references WHERE source_document_id=?1 OR target_document_id=?1",
            [id],
        )
        .map_err(err)?;
        tx.execute("DELETE FROM setting_profiles WHERE document_id=?1", [id])
            .map_err(err)?;
        if tx
            .execute("DELETE FROM documents WHERE id=?1", [id])
            .map_err(err)?
            != 1
        {
            return Err("NOT_FOUND: document".into());
        }
    }
    if let Target::Directory(id) = target {
        if tx
            .execute("DELETE FROM directories WHERE id=?1", [id])
            .map_err(err)?
            != 1
        {
            return Err("NOT_FOUND: directory".into());
        }
    }
    crate::mcp_service::reviews::prune_checks(tx)?;
    Ok(Deletion {
        removed_ids,
        updated,
    })
}

fn rewrite_references(
    tx: &Transaction<'_>,
    exclude: &BTreeSet<String>,
    transform: impl Fn(&mut Value) -> bool,
) -> Result<Vec<RelatedEdit>, String> {
    // Never rely on the backlink index to discover references. It may itself
    // be incomplete. Finish reading before updating the scanned table.
    // Only deserialize potential matches. Include JSON escapes even if no
    // literal ID was found (legacy IDs need not be UUIDs).
    let ids = crate::auto_references::literal_filter(exclude.iter().map(String::as_str))?;
    let mut edits = Vec::new();
    {
        let mut q = tx.prepare("SELECT id, content FROM documents WHERE instr(content,'targetId') OR instr(content,'\\u') ORDER BY id").map_err(err)?;
        let mut rows = q.query([]).map_err(err)?;
        while let Some(row) = rows.next().map_err(err)? {
            let id: String = row.get(0).map_err(err)?;
            if exclude.contains(&id) {
                continue;
            }
            let raw = row.get_ref(1).map_err(err)?.as_str().map_err(|e| e.to_string())?;
            if !raw.trim_start().starts_with('{') || !ids.is_match(raw) {
                continue;
            }
            let mut root: Value = serde_json::from_str(raw)
                .map_err(|_| format!("文档 {id} 的富文本无法读取，已取消修改"))?;
            if transform(&mut root) {
                edits.push((id, root.to_string()));
            }
        }
    }
    let mut updated = Vec::with_capacity(edits.len());
    for (id, content) in edits {
        let previous_revision = read(tx, &id)?.revision;
        if tx
            .execute(
                "UPDATE documents SET content=?1, updated_at=CURRENT_TIMESTAMP WHERE id=?2",
                params![content, id],
            )
            .map_err(err)?
            != 1
        {
            return Err("更新引用失败，已取消修改".into());
        }
        doc::sync_references(tx, &id, &content)?;
        updated.push(RelatedEdit {
            previous_revision,
            document: read(tx, &id)?,
        });
    }
    Ok(updated)
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PlacementChange {
    pub id: String,
    pub previous_revision: String,
    pub revision: String,
    pub directory_id: Option<String>,
    pub sort_order: i64,
}

// Validate and return both ends of the revision transition in the same
// transaction. A newer external body must never be accepted as a local base.
pub(super) fn place(
    tx: &Transaction<'_>,
    kind: Option<&str>,
    directory_id: Option<String>,
    ids: &[String],
    expected: &HashMap<String, String>,
) -> Result<Vec<PlacementChange>, String> {
    if ids.len() != expected.len() || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
        return Err("Invalid document order".into());
    }
    let mut changes = Vec::new();
    for (index, id) in ids.iter().enumerate() {
        let mut d = read(tx, id)?;
        if expected.get(id) != Some(&d.revision) {
            return Err(format!(
                "VERSION_CONFLICT: 《{}》已变化，请核对后重新移动",
                d.title
            ));
        }
        if kind.is_some_and(|k| k != d.kind) {
            return Err("Invalid document order".into());
        }
        if index == 0 {
            if let Some(dir) = &directory_id {
                if !tx
                    .prepare("SELECT 1 FROM directories WHERE id=?1 AND kind=?2")
                    .map_err(err)?
                    .exists(params![dir, d.kind])
                    .map_err(err)?
                {
                    return Err("Invalid directory".into());
                }
            }
        }
        let order = if kind.is_some() {
            index as i64
        } else {
            tx.query_row("SELECT COALESCE(MAX(sort_order), -1) + 1 FROM documents WHERE kind=?1 AND directory_id IS ?2 AND id!=?3",
                params![d.kind, directory_id, id], |r| r.get(0)).map_err(err)?
        };
        if d.directory_id == directory_id && d.sort_order == order {
            continue;
        }
        if tx
            .execute(
                "UPDATE documents SET directory_id=?1, sort_order=?2 WHERE id=?3",
                params![directory_id, order, id],
            )
            .map_err(err)?
            != 1
        {
            return Err("移动文档失败".into());
        }
        d.directory_id.clone_from(&directory_id);
        d.sort_order = order;
        changes.push(PlacementChange {
            revision: doc::revision(&d),
            previous_revision: d.revision,
            id: d.id,
            directory_id: d.directory_id,
            sort_order: order,
        });
    }
    Ok(changes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        crate::project_store::migrate_documents(&c).unwrap();
        c.execute_batch(
            "INSERT INTO directories(id,title,kind) VALUES ('folder','计划','flag');
            INSERT INTO documents(id,title,kind,directory_id,sort_order) VALUES
            ('f','钥匙','flag','folder',0), ('other','铃','flag',NULL,0),
            ('a','开端','body',NULL,0), ('b','结尾','body',NULL,1);",
        )
        .unwrap();
        let content = serde_json::json!({"type":"doc","content":[{"type":"paragraph","content":[
            {"type":"flagToken","attrs":{"targetId":"f"}},
            {"type":"text","text":"留下","marks":[{"type":"bold"},
                {"type":"manualLink","attrs":{"targetId":"f"}},
                {"type":"flagReference","attrs":{"targetId":"f"}},
                {"type":"documentReference","attrs":{"targetId":"f"}}]},
            {"type":"flagToken","attrs":{"targetId":"other"}}
        ]}]})
        .to_string();
        c.execute(
            "UPDATE documents SET content=?1 WHERE kind='body'",
            [&content],
        )
        .unwrap();
        // Deliberately leave B out of the index.
        doc::sync_references(&c, "a", &content).unwrap();
        c
    }

    #[test]
    fn changed_or_missing_targets_never_authorize_a_delete() {
        let mut c = fixture();
        let old = read(&c, "f").unwrap().revision;
        let original = read(&c, "a").unwrap().content;
        c.execute("UPDATE documents SET title='新标题' WHERE id='f'", [])
            .unwrap();
        let revisions = HashMap::from([("f".into(), old.clone())]);
        let tx = c.transaction().unwrap();
        for selection in [
            Confirmation::Document {
                id: "f",
                revision: &old,
            },
            Confirmation::Document {
                id: "missing",
                revision: &old,
            },
            Confirmation::Directory {
                id: "folder",
                title: "计划",
                revisions: &revisions,
            },
            Confirmation::Directory {
                id: "folder",
                title: "计划",
                revisions: &HashMap::new(),
            },
        ] {
            assert!(delete_confirmed(&tx, selection)
                .unwrap_err()
                .starts_with("DELETE_TARGET_CHANGED"));
        }
        assert_eq!(read(&tx, "a").unwrap().content, original);
        let latest = read(&tx, "f").unwrap();
        let revisions = HashMap::from([("f".into(), latest.revision.clone())]);
        tx.execute(
            "UPDATE documents SET directory_id='folder' WHERE id='other'",
            [],
        )
        .unwrap();
        assert!(delete_confirmed(
            &tx,
            Confirmation::Directory {
                id: "folder",
                title: "计划",
                revisions: &revisions
            }
        )
        .unwrap_err()
        .starts_with("DELETE_TARGET_CHANGED"));
        assert!(read(&tx, "other").is_ok());
        delete_confirmed(
            &tx,
            Confirmation::Document {
                id: "f",
                revision: &latest.revision,
            },
        )
        .unwrap();
        assert!(read(&tx, "f").is_err());
    }

    #[test]
    fn delete_failure_then_retry_includes_unindexed_links() {
        for folder in [false, true] {
            let mut c = fixture();
            let remove = |c: &mut Connection| -> Result<Deletion, String> {
                let tx = c.transaction().unwrap();
                let result = delete(
                    &tx,
                    if folder {
                        Target::Directory("folder")
                    } else {
                        Target::Document("f")
                    },
                )?;
                tx.commit().unwrap();
                Ok(result)
            };
            let before = read(&c, "a").unwrap().content;
            for trigger in [
                "UPDATE OF content ON documents WHEN OLD.id='b'",
                "DELETE ON documents WHEN OLD.id='f'",
            ] {
                c.execute_batch(&format!("CREATE TRIGGER fail BEFORE {trigger} BEGIN SELECT RAISE(ABORT,'injected'); END;")).unwrap();
                assert!(remove(&mut c).unwrap_err().contains("injected"));
                for id in ["a", "b"] {
                    assert_eq!(read(&c, id).unwrap().content, before);
                }
                assert!(read(&c, "f").is_ok());
                assert!(c
                    .prepare("SELECT 1 FROM document_references WHERE target_document_id='f'")
                    .unwrap()
                    .exists([])
                    .unwrap());
                c.execute_batch("DROP TRIGGER fail").unwrap();
            }
            let result = remove(&mut c).unwrap();
            assert_eq!(result.updated.len(), 2);
            assert!(read(&c, "f").is_err());
            assert_eq!(
                c.prepare("SELECT 1 FROM directories")
                    .unwrap()
                    .exists([])
                    .unwrap(),
                !folder
            );
            for d in result.updated {
                assert_eq!(read(&c, &d.id).unwrap().revision, d.revision);
                let children = &doc::parse(&d.content)["content"][0]["content"];
                assert_eq!(
                    children[0],
                    serde_json::json!({"type":"text","text":"留下","marks":[{"type":"bold"}]})
                );
                assert_eq!(children[1]["attrs"]["targetId"], "other");
            }
            let count = |id: &str| {
                c.query_row(
                    "SELECT count(*) FROM document_references WHERE target_document_id=?1",
                    [id],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap()
            };
            assert_eq!((count("f"), count("other")), (0, 2));
        }
    }

    #[test]
    fn flag_rename_is_atomic_and_reports_each_affected_revision() {
        let mut c = fixture();
        let rename = |c: &mut Connection| -> Result<Vec<RelatedEdit>, String> {
            let tx = c.transaction().unwrap();
            tx.execute("UPDATE documents SET title='新标题' WHERE id='f'", [])
                .unwrap();
            let edits = rename_flag_links(&tx, "f", "新标题")?;
            tx.commit().unwrap();
            Ok(edits)
        };
        let before = read(&c, "a").unwrap();
        c.execute_batch("CREATE TRIGGER fail BEFORE UPDATE ON documents WHEN OLD.id='b' BEGIN SELECT RAISE(ABORT,'injected'); END;").unwrap();
        assert!(rename(&mut c).unwrap_err().contains("injected"));
        assert_eq!(read(&c, "f").unwrap().title, "钥匙");
        assert_eq!(read(&c, "a").unwrap().revision, before.revision);
        c.execute_batch("DROP TRIGGER fail").unwrap();
        let edits = rename(&mut c).unwrap();
        assert_eq!(edits.len(), 2);
        assert_eq!(edits[0].previous_revision, before.revision);
        for edit in edits {
            let d = read(&c, &edit.document.id).unwrap();
            assert_eq!(d.revision, edit.document.revision);
            let children = &doc::parse(&d.content)["content"][0]["content"];
            assert_eq!(children[0]["attrs"]["title"], "新标题");
            assert!(children[2]["attrs"]["title"].is_null());
        }
    }

    #[test]
    fn stale_reorder_rolls_back_then_returns_all_revision_transitions() {
        let mut c = fixture();
        let ids = ["b".to_owned(), "a".to_owned()];
        let revisions = |c: &Connection| {
            ids.iter()
                .map(|id| (id.clone(), read(c, id).unwrap().revision))
                .collect::<HashMap<_, _>>()
        };
        let old = revisions(&c);
        c.execute("UPDATE documents SET content='外部编辑' WHERE id='a'", [])
            .unwrap();
        let expected = revisions(&c);
        {
            let tx = c.transaction().unwrap();
            assert!(place(&tx, Some("body"), None, &ids, &old)
                .unwrap_err()
                .starts_with("VERSION_CONFLICT"));
        }
        assert_eq!(revisions(&c), expected);
        let tx = c.transaction().unwrap();
        let changes = place(&tx, Some("body"), None, &ids, &expected).unwrap();
        tx.commit().unwrap();
        assert_eq!(changes.len(), 2);
        for change in changes {
            assert_eq!(change.previous_revision, expected[&change.id]);
            assert_eq!(change.revision, read(&c, &change.id).unwrap().revision);
            assert_ne!(change.revision, change.previous_revision);
        }
    }
}
