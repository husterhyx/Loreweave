//! Local, immutable checkpoints. The project database remains the source of truth.
//! All callers hold DATA_LOCK, including authorization and deletion hooks.
use super::{doc, err, events, store, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

const RESET: &str = "CURSOR_INVALID: establish a new baseline and review current state";
const TABLE: &str = "CREATE TABLE IF NOT EXISTS checkpoints(
    cursor TEXT PRIMARY KEY, project TEXT NOT NULL, manifest TEXT NOT NULL,
    origin TEXT, page_key TEXT NOT NULL UNIQUE,
    touched INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE INDEX IF NOT EXISTS checkpoints_project ON checkpoints(project,touched);";

#[derive(Serialize, Deserialize, PartialEq, Eq)]
struct Entry {
    digest: String,
    directory: Option<String>,
    order: i64,
    // Older checkpoints have no time hash. Keep their shape for untimed documents.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    time: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    relations: Option<String>,
}
type Manifest = BTreeMap<String, Entry>;

fn capture(id: &str) -> Result<Manifest> {
    let name =
        std::fs::read_to_string(store::project_path(id)?.join("project.json")).map_err(err)?;
    let mut entries = BTreeMap::new();
    entries.insert(
        format!("project:{id}"),
        Entry {
            digest: doc::hash(&json!(name)),
            directory: None,
            order: 0,
            time: None,
            relations: None,
        },
    );
    let mut c = store::open_database(id)?;
    let tx = c.transaction().map_err(err)?;
    let mut dirs = tx
        .prepare("SELECT id,title,kind,sort_order FROM directories")
        .map_err(err)?;
    let mut rows = dirs.query([]).map_err(err)?;
    while let Some(r) = rows.next().map_err(err)? {
        let key: String = r.get(0).map_err(err)?;
        let title: String = r.get(1).map_err(err)?;
        let kind: String = r.get(2).map_err(err)?;
        entries.insert(
            format!("directory:{key}"),
            Entry {
                digest: doc::hash(&json!([title, kind])),
                directory: None,
                order: r.get(3).map_err(err)?,
                time: None,
                relations: None,
            },
        );
    }
    let mut docs = tx
        .prepare(&format!(
            "SELECT {} FROM documents",
            store::DOCUMENT_COLUMNS
        ))
        .map_err(err)?;
    let mut timed = false;
    for row in docs.query_map([], store::document_row).map_err(err)? {
        let mut d = row.map_err(err)?;
        timed |= d.kind == "body" && d.content.contains("\"timeAnchor\"");
        // Position is compared separately, so a move alone doesn't count as rewriting.
        let directory = d.directory_id.take();
        let order = std::mem::take(&mut d.sort_order);
        entries.insert(
            format!("document:{}", d.id),
            Entry {
                digest: doc::revision(&d),
                directory,
                order,
                time: None,
                relations: None,
            },
        );
    }
    let board = events::Board::load(&tx)?;
    if let Some(digest) = board.branch_digest() {
        entries.insert(
            format!("branches:{id}"),
            Entry {
                digest,
                directory: None,
                order: 0,
                time: None,
                relations: None,
            },
        );
    }
    if timed || board.has_changes() {
        let times = events::time::Index::dependencies(&tx, &board)?;
        for (id, hash) in events::world::fingerprints(&tx, &board, &times)? {
            if let Some(entry) = entries.get_mut(&format!("document:{id}")) {
                entry.relations = Some(hash)
            }
        }
        for (id, hash) in times.document_times() {
            if let Some(entry) = entries.get_mut(&format!("document:{id}")) {
                entry.time = Some(hash)
            }
        }
    }
    Ok(entries)
}

fn diff(before: &Manifest, after: &Manifest) -> Vec<Value> {
    let mut items = vec![];
    for key in before.keys().chain(after.keys()).collect::<BTreeSet<_>>() {
        let mut kinds = vec![];
        match (before.get(key), after.get(key)) {
            (None, Some(_)) => kinds.push("added"),
            (Some(_), None) => kinds.push("deleted"),
            (Some(old), Some(new)) => {
                if old.digest != new.digest {
                    kinds.push("updated");
                }
                if old.directory != new.directory {
                    kinds.push("moved");
                }
                if old.order != new.order {
                    kinds.push("reordered");
                }
                if old.relations != new.relations {
                    kinds.push("relationsChanged");
                }
                if old.time != new.time {
                    kinds.push("timeContextChanged");
                }
            }
            _ => continue,
        }
        if !kinds.is_empty() {
            let Some((entity, id)) = key.split_once(':') else {
                continue;
            };
            let mut item = json!({"type":entity,"id":id,"changes":kinds});
            if kinds.contains(&"relationsChanged") {
                item["relationsChanged"] = json!(true);
            }
            if kinds.contains(&"timeContextChanged") {
                item["timeContextChanged"] = json!(true);
            }
            if kinds.contains(&"moved") {
                item["directoryId"] = json!(after[key].directory);
            }
            if kinds.contains(&"reordered") {
                item["sortOrder"] = json!(after[key].order);
            }
            items.push(item);
        }
    }
    items
}

fn path() -> Result<std::path::PathBuf> {
    Ok(crate::mcp::root()?.join("changes.sqlite"))
}

pub(crate) fn forget(id: &str) -> Result<()> {
    let file = path()?;
    if file.exists() {
        let c = Connection::open(file).map_err(err)?;
        c.execute_batch(TABLE).map_err(err)?;
        c.execute("DELETE FROM checkpoints WHERE project=?1", [id])
            .map_err(err)?;
    }
    Ok(())
}

fn load(c: &Connection, project: &str, token: &str) -> Result<Manifest> {
    let raw: String = c
        .query_row(
            "SELECT manifest FROM checkpoints WHERE project=?1 AND cursor=?2",
            params![project, token],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
        .ok_or(RESET)?;
    serde_json::from_str(&raw).map_err(|_| RESET.into())
}

fn save(c: &Connection, id: &str, state: &Manifest, keep: Option<&str>) -> Result<String> {
    let manifest = serde_json::to_string(state).map_err(err)?;
    // A retry of a given comparison can reuse the same frozen endpoint.
    if let Some(token) = c.query_row(
        "SELECT cursor FROM checkpoints WHERE project=?1 AND origin IS ?2 AND manifest=?3 LIMIT 1",
        params![id,keep,manifest],|row| row.get::<_,String>(0)
    ).optional().map_err(err)? {
        c.execute("UPDATE checkpoints SET touched=unixepoch() WHERE cursor=?1",[&token]).map_err(err)?;
        return Ok(token);
    }
    let cursor = Uuid::new_v4().simple().to_string();
    c.execute(
        "INSERT INTO checkpoints(cursor,project,manifest,origin,page_key) VALUES(?1,?2,?3,?4,?5)",
        params![
            cursor,
            id,
            manifest,
            keep,
            Uuid::new_v4().simple().to_string()
        ],
    )
    .map_err(err)?;
    // Keep at most 64 per project, including both ends of the current comparison.
    c.execute(
        "DELETE FROM checkpoints WHERE cursor IN (
        SELECT cursor FROM checkpoints WHERE project=?1
        ORDER BY (cursor IN (?2,?3)) DESC,touched DESC,rowid DESC LIMIT -1 OFFSET 64)",
        params![id, keep, cursor],
    )
    .map_err(err)?;
    Ok(cursor)
}

pub(super) fn query(id: &str, args: &Value) -> Result<Value> {
    let limit = args["limit"].as_u64().unwrap_or(50) as usize;
    let mut db = Connection::open(path()?).map_err(err)?;
    db.execute_batch(TABLE).map_err(err)?;
    db.execute(
        "DELETE FROM checkpoints WHERE touched<=unixepoch()-30*86400",
        [],
    )
    .map_err(err)?;
    let c = db.transaction().map_err(err)?;
    let (start, end, offset) = if let Some(page) = args["pageToken"].as_str() {
        if args.get("cursor").is_some() {
            return Err("INVALID_ARGUMENT: use pageToken alone".into());
        }
        let (key, offset) = page.split_once('.').ok_or(RESET)?;
        let offset = offset.parse::<usize>().map_err(|_| RESET)?;
        if offset == 0 {
            return Err(RESET.into());
        }
        let (from,to)=c.query_row(
            "SELECT origin,cursor FROM checkpoints WHERE project=?1 AND page_key=?2 AND origin IS NOT NULL",
            params![id,key],|row| Ok((row.get::<_,String>(0)?,row.get::<_,String>(1)?))
        ).optional().map_err(err)?.ok_or(RESET)?;
        (from, Some(to), offset)
    } else if let Some(cursor) = args["cursor"].as_str() {
        (cursor.to_owned(), None, 0)
    } else {
        let cursor = save(&c, id, &capture(id)?, None)?;
        c.commit().map_err(err)?;
        return Ok(json!({"baseline":true,"cursor":cursor}));
    };
    let before = load(&c, id, &start)?;
    let after = match &end {
        Some(token) => load(&c, id, token)?,
        None => capture(id)?,
    };
    c.execute(
        "UPDATE checkpoints SET touched=unixepoch() WHERE project=?1 AND cursor IN (?2,?3)",
        params![id, start, end],
    )
    .map_err(err)?;
    let finish = match end {
        Some(token) => token.to_owned(),
        None if before == after => start.clone(),
        None => save(&c, id, &after, Some(&start))?,
    };
    let items = if finish == start {
        Vec::new()
    } else {
        diff(&before, &after)
    };
    let total = items.len();
    if offset != 0 && offset >= total {
        return Err(RESET.into());
    }
    let next = offset.saturating_add(limit).min(total);
    let mut result = json!({"items":&items[offset..next],"total":total});
    if next < total {
        let key: String = c
            .query_row(
                "SELECT page_key FROM checkpoints WHERE cursor=?1",
                [&finish],
                |r| r.get(0),
            )
            .map_err(err)?;
        result["pageToken"] = json!(format!("{key}.{next}"));
    } else {
        result["cursor"] = json!(finish);
    }
    c.commit().map_err(err)?;
    Ok(result)
}

#[test]
fn retention_keeps_the_active_pair_and_isolates_projects() {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch(TABLE).unwrap();
    let manifest = Manifest::new();
    let start = save(&db, "fixture", &manifest, None).unwrap();
    let other = save(&db, "another", &manifest, None).unwrap();
    for i in 0..63 {
        save(&db, "fixture", &manifest, Some(&i.to_string())).unwrap();
    }
    let end = save(&db, "fixture", &manifest, Some(&start)).unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM checkpoints", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        65
    );
    assert!(load(&db, "fixture", &start).is_ok());
    assert!(load(&db, "fixture", &end).is_ok());
    assert!(load(&db, "another", &other).is_ok());
    assert!(load(&db, "fixture", &other).is_err());
}

#[cfg(test)]
pub(super) fn check_paging(id: &str, other: &str, did: &str) {
    use super::execute;
    let changes = |args: Value| {
        let mut a = args;
        a["projectId"] = json!(id);
        execute("get_changes", &a)
    };
    let cursor = changes(json!({})).unwrap()["cursor"].clone();
    let base = json!({"cursor":cursor,"limit":1});
    let mut settings = crate::mcp::runtime().lock().settings.clone();
    settings.projects.insert(other.into(), "read".into());
    crate::mcp::save_settings(settings.clone()).unwrap();
    let wrong = execute("get_changes", &json!({"projectId":other,"cursor":cursor})).unwrap_err();
    assert!(wrong.starts_with("CURSOR_INVALID"));
    let c = store::open_database(id).unwrap();
    c.execute(
        "INSERT INTO directories(id,title,kind,sort_order) VALUES('test-dir','目录','body',1)",
        [],
    )
    .unwrap();
    c.execute(
        "UPDATE documents SET sort_order=sort_order+1,directory_id='test-dir' WHERE id=?1",
        [did],
    )
    .unwrap();
    let first = changes(base.clone()).unwrap();
    assert_eq!(first["total"], 2);
    assert_eq!(first["items"][0]["changes"], json!(["added"]));
    assert!(first.get("cursor").is_none());
    assert_eq!(first, changes(base.clone()).unwrap());
    let next = json!({"pageToken":first["pageToken"]});
    c.execute("UPDATE documents SET title='分页中修改' WHERE id=?1", [did])
        .unwrap();
    let second = changes(next.clone()).unwrap();
    assert_eq!(second, changes(next.clone()).unwrap());
    assert_eq!(second["items"][0]["changes"], json!(["moved", "reordered"]));
    assert_eq!(second["items"][0]["directoryId"], "test-dir");
    let after = changes(json!({"cursor":second["cursor"]})).unwrap();
    assert_eq!(after["items"][0]["changes"], json!(["updated"]));
    c.execute("UPDATE documents SET directory_id=NULL WHERE id=?1", [did])
        .unwrap();
    c.execute("DELETE FROM directories WHERE id='test-dir'", [])
        .unwrap();
    let deleted = changes(json!({"cursor":after["cursor"]})).unwrap();
    assert_eq!(deleted["items"][0]["changes"], json!(["deleted"]));
    assert_eq!(deleted["items"][1]["changes"], json!(["moved"]));
    let db = Connection::open(path().unwrap()).unwrap();
    let raw: String = db
        .query_row(
            "SELECT manifest FROM checkpoints WHERE cursor=?1",
            [after["cursor"].as_str().unwrap()],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!raw.contains("分页中修改") && !raw.contains("中文故事"));
    db.execute(
        "UPDATE checkpoints SET touched=0 WHERE cursor=?1",
        [cursor.as_str().unwrap()],
    )
    .unwrap();
    assert!(changes(base).unwrap_err().starts_with("CURSOR_INVALID"));
    assert!(changes(next).unwrap_err().starts_with("CURSOR_INVALID"));
    let mut revoked = settings.clone();
    revoked.projects.remove(id);
    crate::mcp::save_settings(revoked).unwrap();
    assert!(changes(json!({}))
        .unwrap_err()
        .starts_with("PERMISSION_DENIED"));
    crate::mcp::save_settings(settings).unwrap();
    assert!(changes(json!({"cursor":after["cursor"]}))
        .unwrap_err()
        .starts_with("CURSOR_INVALID"));
}

#[cfg(test)]
pub(super) fn check_time_changes(id: &str) {
    use super::execute;
    let changes = |mut args: Value| {
        args["projectId"] = json!(id);
        execute("get_changes", &args).unwrap()
    };
    let directory = store::create_directory(id.into(), "时间增量测试".into(), "body".into())
        .unwrap()
        .id;
    let mut ids = vec![];
    for (i, mode) in [
        "reset",
        "reset",
        "continuous",
        "independent",
        "reset",
        "continuous",
    ]
    .iter()
    .enumerate()
    {
        let mut d = store::create_document(
            id.into(),
            format!("增量第{i}章"),
            "body".into(),
            Some(directory.clone()),
        )
        .unwrap();
        let mut content = vec![];
        if i < 2 {
            content.push(json!({"type":"timeAnchor","attrs":{"stamp":{"id":format!("t{i}"),"timelineId":"main","mode":"free","name":"故事时间","value":format!("日期{i}")}}}));
        }
        content.push(json!({"type":"text","text":"潮起潮落"}));
        d.content=json!({"type":"doc","attrs":{"timeMode":mode},"content":[{"type":"paragraph","content":content}]}).to_string();
        ids.push(d.id.clone());
        store::save_document(id.into(), d).unwrap();
    }
    let sort = |order: &[String]| {
        store::reorder_documents(
            id.into(),
            "body".into(),
            Some(directory.clone()),
            order.to_vec(),
            store::list_documents(id.into()).unwrap().into_iter()
                .filter(|d| order.contains(&d.id)).map(|d| (d.id, d.revision)).collect(),
        )
        .unwrap()
    };
    sort(&ids);
    let revision = || {
        execute(
            "read_document",
            &json!({"projectId":id,"documentId":ids[2],"mode":"text","time":{}}),
        )
        .unwrap()
    };
    let original = revision();
    let base = changes(json!({}))["cursor"].clone();
    let mut swapped = ids.clone();
    swapped.swap(0, 1);
    sort(&swapped);
    let next = revision();
    assert_ne!(original["time"], next["time"]);
    assert_eq!(original["revision"], next["revision"]);
    let delta = changes(json!({"cursor":base}));
    assert_eq!(delta["total"], 3);
    let rows = delta["items"].as_array().unwrap();
    for doc in &ids[0..2] {
        let moved = rows.iter().find(|row| row["id"] == *doc).unwrap();
        assert_eq!(moved["changes"], json!(["reordered"]));
        assert!(moved.get("timeContextChanged").is_none());
    }
    let inherited = rows.iter().find(|item| item["id"] == ids[2]).unwrap();
    assert_eq!(inherited["timeContextChanged"], true);
    assert_eq!(inherited["changes"], json!(["timeContextChanged"]));
    let unchanged = changes(json!({"cursor":delta["cursor"]}));
    assert_eq!(unchanged["total"], 0);
    assert_eq!(unchanged["cursor"], delta["cursor"]);
    let page = changes(json!({"cursor":base,"limit":1}));
    sort(&ids);
    let rest = changes(json!({"pageToken":page["pageToken"]}));
    assert_eq!(rest["items"], json!(&rows[1..]));
    assert_eq!(rest["cursor"], delta["cursor"]);
    assert_eq!(changes(json!({"cursor":base}))["total"], 0);
    assert_eq!(changes(json!({"cursor":rest["cursor"]}))["total"], 3);
}
