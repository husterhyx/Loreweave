use super::{err, journal, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};

pub(super) fn prepare(c: &Connection) -> Result<()> {
    c.execute_batch(
        "PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS operation_summaries(
            id TEXT PRIMARY KEY REFERENCES operations(id) ON DELETE CASCADE,
            project_name TEXT NOT NULL, document_count INTEGER NOT NULL, bytes INTEGER NOT NULL);
        CREATE INDEX IF NOT EXISTS operations_by_time ON operations(created_at);
        CREATE INDEX IF NOT EXISTS operations_by_project ON operations(project_id,name);",
    )
    .map_err(err)
}

pub(super) fn summarize(
    c: &Connection,
    id: &str,
    before: &Value,
    fallback: &str,
    bytes: usize,
) -> Result<()> {
    let name = before["project"]["name"].as_str().unwrap_or(fallback);
    let count = before["documents"].as_array().map_or(0, Vec::len);
    c.execute(
        "INSERT OR IGNORE INTO operation_summaries VALUES(?1,?2,?3,?4)",
        params![id, name, count as i64, bytes as i64],
    )
    .map_err(err)?;
    Ok(())
}

pub fn page(
    project: Option<&str>,
    action: Option<&str>,
    offset: usize,
    limit: usize,
    filters: bool,
) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    read(&journal()?, project, action, offset, limit, filters)
}

fn read(
    c: &Connection,
    project: Option<&str>,
    action: Option<&str>,
    offset: usize,
    limit: usize,
    filters: bool,
) -> Result<Value> {
    let limit = limit.clamp(1, 200);
    let total: usize = c.query_row("SELECT count(*) FROM operations WHERE (?1 IS NULL OR project_id=?1) AND (?2 IS NULL OR name=?2)",
        params![project,action],|r|r.get::<_,i64>(0)).map_err(err)? as usize;
    let offset = if filters {
        offset.min(total.saturating_sub(1) / limit * limit)
    } else {
        offset.min(total)
    };
    // Select page IDs before touching large backups. Only legacy rows without a
    // summary need snapshot access, and completed ones are cached after this read.
    let mut stmt=c.prepare("SELECT o.id,o.project_id,o.name,o.state,o.created_at,s.project_name,s.document_count,s.bytes
        FROM operations o LEFT JOIN operation_summaries s ON s.id=o.id
        WHERE (?1 IS NULL OR o.project_id=?1) AND (?2 IS NULL OR o.name=?2)
        ORDER BY o.created_at DESC,o.rowid DESC LIMIT ?3 OFFSET ?4").map_err(err)?;
    let mut items=stmt.query_map(params![project,action,limit as i64,offset as i64],|r|Ok(json!({
        "id":r.get::<_,String>(0)?,"projectId":r.get::<_,String>(1)?,"name":r.get::<_,String>(2)?,
        "state":r.get::<_,String>(3)?,"createdAt":r.get::<_,i64>(4)?,"projectName":r.get::<_,Option<String>>(5)?,
        "documentCount":r.get::<_,Option<i64>>(6)?,"bytes":r.get::<_,Option<i64>>(7)?
    }))).map_err(err)?.collect::<rusqlite::Result<Vec<_>>>().map_err(err)?;
    if items.iter().any(|i| i["bytes"].is_null()) {
        let tx = c.unchecked_transaction().map_err(err)?;
        for item in items.iter_mut().filter(|i| i["bytes"].is_null()) {
            let id = item["id"].as_str().unwrap().to_owned();
            let (raw,after_bytes):(String,i64)=tx.query_row(
                "SELECT before_json,coalesce(length(CAST(after_json AS BLOB)),0) FROM operations WHERE id=?1",
                [&id],|r|Ok((r.get(0)?,r.get(1)?))).map_err(err)?;
            let before: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let bytes = raw.len() + after_bytes as usize;
            item["documentCount"] = json!(before["documents"].as_array().map_or(0, Vec::len));
            item["projectName"] = json!(before["project"]["name"].as_str().unwrap_or(""));
            item["bytes"] = json!(bytes);
            if item["state"] == "completed" {
                summarize(&tx, &id, &before, "", bytes)?;
            }
        }
        tx.commit().map_err(err)?;
    }
    let next = (offset + items.len() < total).then_some(offset + items.len());
    let mut result = json!({"items":items,"total":total,"offset":offset,"limit":limit,"nextOffset":next});
    if filters {
        // Filter options belong only to the local settings window. Never expose
        // other projects through the project-scoped list_recovery MCP tool.
        let mut stmt = c
            .prepare("SELECT DISTINCT project_id,name FROM operations")
            .map_err(err)?;
        let mut projects = std::collections::BTreeSet::new();
        let mut actions = std::collections::BTreeSet::new();
        for row in stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(err)?
        {
            let (p, a) = row.map_err(err)?;
            if !p.is_empty() {
                projects.insert(p);
            }
            actions.insert(a);
        }
        result["projectIds"] = json!(projects);
        result["actions"] = json!(actions);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_pages_cache_only_requested_rows_and_clear_with_operations() {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch("CREATE TABLE operations(id TEXT PRIMARY KEY,project_id TEXT,name TEXT,state TEXT,created_at INTEGER,before_json TEXT,after_json TEXT)").unwrap();
        prepare(&c).unwrap();
        let before = json!({"project":{"name":"旅店"},"documents":[{},{}]}).to_string();
        for i in 0..205 {
            c.execute(
                "INSERT INTO operations VALUES(?1,?2,?3,'completed',1,?4,NULL)",
                params![
                    i.to_string(),
                    if i == 0 { "b" } else { "a" },
                    if i % 2 == 0 { "even" } else { "odd" },
                    before
                ],
            )
            .unwrap();
        }
        let page = read(&c, None, None, 0, 20, true).unwrap();
        assert_eq!(page["total"], 205);
        assert_eq!(page["items"][0]["id"], "204");
        assert_eq!(page["items"][0]["documentCount"], 2);
        assert_eq!(page["items"][0]["bytes"], before.len());
        assert_eq!(page["actions"], json!(["even", "odd"]));
        let cached = || {
            c.query_row("SELECT count(*) FROM operation_summaries", [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
        };
        assert_eq!(cached(), 20);
        let page = read(&c, Some("a"), Some("even"), 480, 20, false).unwrap();
        assert_eq!(page["total"], 102);
        assert_eq!(page["offset"], 102);
        assert_eq!(page["items"], json!([]));
        assert!(page.get("projectIds").is_none());
        let page = read(&c, Some("a"), Some("even"), 480, 20, true).unwrap();
        assert_eq!(page["offset"], 100);
        assert_eq!(page["items"][1]["id"], "2");
        assert_eq!(page["nextOffset"], Value::Null);
        assert_eq!(cached(), 22);
        c.execute("DELETE FROM operations", []).unwrap();
        assert_eq!(cached(), 0);
    }
}
