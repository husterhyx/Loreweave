//! A board move only permutes existing top-level blocks. The caller cannot
//! silently replace text, marks, inline anchors, or chapter-level attributes.
use super::{document_row, open_database, Document, DOCUMENT_COLUMNS};
use crate::{document_service as doc, mcp_service::memory::Profile};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

fn err(e: impl ToString) -> String {
    e.to_string()
}

#[tauri::command(async)]
pub(crate) fn project_workbench(project_id: String) -> Result<Value, String> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let db = open_database(&project_id)?;
    let profile = Profile::load(&db)?;
    let mut stmt = db
        .prepare("SELECT data FROM scene_plans ORDER BY rowid")
        .map_err(err)?;
    let plans = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(err)?
        .map(|s| serde_json::from_str::<Value>(&s.map_err(err)?).map_err(err))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(json!({"profile":profile,"plans":plans}))
}

#[derive(Deserialize)]
pub(crate) struct Block {
    source: Option<String>,
    index: Option<usize>,
    boundary: Option<Value>,
}
#[derive(Deserialize)]
pub(crate) struct Chapter {
    id: String,
    revision: String,
    blocks: Vec<Block>,
}
#[derive(Deserialize)]
pub(crate) struct PlanChange {
    before: Option<Value>,
    after: Option<Value>,
}

fn scene_id(value: &Value) -> Result<&str, String> {
    value["id"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .ok_or_else(|| "场景缺少有效标识".into())
}
fn patch_plan(c: &Connection, plan: &PlanChange) -> Result<(), String> {
    let id = scene_id(
        plan.before
            .as_ref()
            .or(plan.after.as_ref())
            .ok_or("未指定场景")?,
    )?;
    let old: Option<String> = c
        .query_row("SELECT data FROM scene_plans WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(err)?;
    if old
        .map(|s| serde_json::from_str::<Value>(&s))
        .transpose()
        .map_err(err)?
        != plan.before
    {
        return Err("场景计划已更改，请重新打开场景板".into());
    }
    if let Some(value) = &plan.after {
        if scene_id(value)? != id {
            return Err("不能替换场景标识".into());
        }
        c.execute("INSERT INTO scene_plans VALUES(?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data", params![id,value.to_string()]).map_err(err)?;
    } else {
        c.execute("DELETE FROM scene_plans WHERE id=?1", [id])
            .map_err(err)?;
    }
    Ok(())
}

fn apply(
    db: &mut Connection,
    changes: Vec<Chapter>,
    plan: Option<PlanChange>,
) -> Result<Vec<Document>, String> {
    let c = db.transaction().map_err(err)?;
    let sql = format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1 AND kind='body'");
    let mut roots = BTreeMap::new();
    let mut blocks = BTreeMap::new();
    let mut original = BTreeSet::new();
    for ch in &changes {
        let d = c.query_row(&sql, [&ch.id], document_row).map_err(err)?;
        if ch.revision != doc::revision(&d) {
            return Err("正文版本已变化，请刷新后重新安排场景".into());
        }
        let mut root = doc::parse(&d.content);
        if root["type"] != "doc" || roots.contains_key(&ch.id) {
            return Err("正文结构异常".into());
        }
        for (i, v) in root["content"]
            .take()
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            if let Some(id) = v["attrs"]["sceneBoundary"]["id"].as_str() {
                original.insert(id.to_owned());
            }
            blocks.insert((ch.id.clone(), i), v.clone());
        }
        roots.insert(ch.id.clone(), root);
    }
    if let Some(p) = &plan {
        patch_plan(&c, p)?;
        if !changes.is_empty() && p.after.is_none() {
            original.insert(scene_id(p.before.as_ref().ok_or("场景计划不存在")?)?.to_owned());
        }
    }
    let mut result = vec![];
    let mut seen = BTreeSet::new();
    for ch in changes {
        let mut root = roots.remove(&ch.id).ok_or("正文不存在")?;
        let mut content = vec![];
        for block in ch.blocks {
            let mut node = match (block.source, block.index) {
                (Some(id), Some(i)) => blocks.remove(&(id, i)).ok_or("不能重复移动同一段落")?,
                (None, None) => json!({"type":"paragraph"}),
                _ => return Err("无效的场景段落".into()),
            };
            if let Some(b) = block.boundary {
                if b["end"] != true && !seen.insert(scene_id(&b)?.to_owned()) {
                    return Err("场景标识重复，请核对场景".into());
                }
                node["attrs"]["sceneBoundary"] = b;
            } else if let Some(attrs) = node["attrs"].as_object_mut() {
                attrs.remove("sceneBoundary");
            }
            content.push(node);
        }
        if content.is_empty() {
            content.push(json!({"type":"paragraph"}));
        }
        root["content"] = Value::Array(content);
        let raw = root.to_string();
        c.execute(
            "UPDATE documents SET content=?1,updated_at=CURRENT_TIMESTAMP WHERE id=?2",
            params![raw, ch.id],
        )
        .map_err(err)?;
        doc::sync_references(&c, &ch.id, &raw)?;
        let mut saved = c.query_row(&sql, [&ch.id], document_row).map_err(err)?;
        saved.revision = doc::revision(&saved);
        result.push(saved);
    }
    if !blocks.is_empty() || !original.is_subset(&seen) {
        return Err("操作会遗漏正文或场景，已取消".into());
    }
    c.commit().map_err(err)?;
    Ok(result)
}

#[tauri::command(async)]
pub(crate) fn save_scene_changes(
    project_id: String,
    changes: Vec<Chapter>,
    plan: Option<PlanChange>,
) -> Result<Vec<Document>, String> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    if crate::cloud_sync::project_deleted(&project_id)? {
        return Err("项目已删除".into());
    }
    apply(&mut open_database(&project_id)?, changes, plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn get(c: &Connection, id: &str) -> Document {
        c.query_row(
            &format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1"),
            [id],
            document_row,
        )
        .unwrap()
    }
    fn fixture() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        super::super::migrate_documents(&c).unwrap();
        super::super::migrate_documents(&c).unwrap();
        let marker = json!({"id":"s1","title":"旧钥匙","stage":"draft"});
        let block = json!({"type":"paragraph","attrs":{"sceneBoundary":marker},"content":[
            {"type":"text","text":"钥匙","marks":[{"type":"bold"}]},
            {"type":"flagToken","attrs":{"targetId":"f","tokenId":"token","phase":"setup"}},
            {"type":"timeAnchor","attrs":{"stamp":{"id":"clock","timelineId":"main"}}},
            {"type":"storyCue","attrs":{"kind":"point","id":"end"}}
        ]});
        for (id, blocks) in [
            ("f", json!([])),
            ("a", json!([block])),
            (
                "b",
                json!([{"type":"paragraph","content":[{"type":"text","text":"雪夜"}]}]),
            ),
        ] {
            let raw = json!({"type":"doc","attrs":{"routeId":id},"content":blocks}).to_string();
            c.execute(
                "INSERT INTO documents(id,title,kind,content) VALUES(?1,?1,?2,?3)",
                params![id, if id == "f" { "flag" } else { "body" }, raw],
            )
            .unwrap();
            doc::sync_references(&c, id, &raw).unwrap();
        }
        c
    }
    fn change(c: &Connection, id: &str, blocks: Value) -> Chapter {
        Chapter {
            id: id.into(),
            revision: doc::revision(&get(c, id)),
            blocks: serde_json::from_value(blocks).unwrap(),
        }
    }
    fn moving(c: &Connection) -> Vec<Chapter> {
        let boundary =
            doc::parse(&get(c, "a").content)["content"][0]["attrs"]["sceneBoundary"].clone();
        vec![
            change(c, "a", json!([])),
            change(
                c,
                "b",
                json!([
                    {"source":"b","index":0},{"source":"a","index":0,"boundary":boundary}
                ]),
            ),
        ]
    }
    #[test]
    fn moving_preserves_nested_content_and_rolls_back_on_late_failure() {
        let mut c = fixture();
        let original = get(&c, "a");
        let old = get(&c, "b");
        let old_rev = doc::revision(&original);
        let reference = |db: &Connection| {
            db.query_row(
                "SELECT source_document_id FROM document_references WHERE target_document_id='f'",
                [],
                |r| r.get::<_, String>(0),
            )
            .unwrap()
        };
        let mut changes = moving(&c);
        changes[1].revision = "stale".into();
        assert!(apply(&mut c, changes, None).is_err());
        c.execute_batch("CREATE TRIGGER reject BEFORE UPDATE ON documents WHEN NEW.id='b' BEGIN SELECT RAISE(ABORT, 'write failed'); END").unwrap();
        let edits = moving(&c);
        assert!(apply(&mut c, edits, None).is_err());
        assert_eq!(get(&c, "a").content, original.content);
        assert_eq!(reference(&c), "a");
        c.execute_batch("DROP TRIGGER reject").unwrap();
        let edits = moving(&c);
        let saved = apply(&mut c, edits, None).unwrap();
        assert_ne!(saved[0].revision, old_rev);
        assert_eq!(saved[1].revision, doc::revision(&get(&c, "b")));
        assert_eq!(
            doc::parse(&saved[1].content)["content"][1],
            doc::parse(&original.content)["content"][0]
        );
        assert_eq!(
            doc::parse(&saved[1].content)["attrs"],
            doc::parse(&old.content)["attrs"]
        );
        assert_eq!(reference(&c), "b");
    }
    #[test]
    fn placement_checks_plan_snapshot_and_cannot_lose_text() {
        let mut c = fixture();
        let before = get(&c, "b").content;
        let plan = json!({"id":"p","title":"清晨","stage":"idea"});
        let take = || {
            Some(PlanChange {
                before: Some(plan.clone()),
                after: None,
            })
        };
        apply(
            &mut c,
            vec![],
            Some(PlanChange {
                before: None,
                after: Some(plan.clone()),
            }),
        )
        .unwrap();
        let invalid = change(&c, "b", json!([{"boundary":plan}]));
        assert!(apply(&mut c, vec![invalid], take()).is_err());
        assert_eq!(get(&c, "b").content, before);
        assert!(apply(
            &mut c,
            vec![],
            Some(PlanChange {
                before: Some(json!({"id":"p","title":"changed"})),
                after: None
            })
        )
        .is_err());
        let ok = change(&c, "b", json!([{"source":"b","index":0},{"boundary":plan}]));
        apply(&mut c, vec![ok], take()).unwrap();
        assert!(apply(&mut c, vec![], take()).is_err());
        assert_eq!(
            doc::parse(&get(&c, "b").content)["content"][1]["attrs"]["sceneBoundary"],
            plan
        );
    }
}
