//! Storage checks never rewrite documents. Only the derived backlink table can be rebuilt.
use super::*;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn check_database(c: &Connection) -> Result<(), String> {
    let result: String = c
        .query_row("PRAGMA integrity_check", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if result != "ok" {
        return Err(format!("数据库完整性检查未通过 · {result}"));
    }
    c.prepare("SELECT id,title,kind,content FROM documents LIMIT 0")
        .map_err(|_| "备份缺少有效的文档表".to_owned())?;
    Ok(())
}

fn scan(c: &Connection, path: &Path, rebuild: bool) -> Result<Value, String> {
    let err = |e: rusqlite::Error| e.to_string();
    let tx = c.unchecked_transaction().map_err(err)?;
    check_database(&tx)?;
    let mut issues = Vec::new();
    let mut total = 0;
    let mut warn = |s: String| {
        total += 1;
        if issues.len() < 100 {
            issues.push(s)
        }
    };
    if tx
        .prepare("PRAGMA foreign_key_check")
        .map_err(err)?
        .exists([])
        .map_err(err)?
    {
        warn("数据库存在无效外键".into());
    }
    if let Err(e) = crate::mcp_service::check_project_data(&tx) {
        warn(format!("时间线、记忆或审阅资料读取失败 · {e}"));
    }
    let mut files = HashSet::new();
    if path.join("assets").is_dir() {
        for entry in fs::read_dir(path.join("assets")).map_err(|e| e.to_string())? {
            let file = entry.map_err(|e| e.to_string())?.path();
            if file.is_file()
                && image_extension(&file).is_ok()
                && fs::metadata(&file).is_ok_and(|m| m.len() > 0)
            {
                if let Some(id) = file.file_stem().and_then(|s| s.to_str()) {
                    files.insert(id.to_owned());
                }
            }
        }
    }
    let titles = tx
        .prepare("SELECT id,title FROM documents")
        .map_err(err)?
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?
        .collect::<Result<BTreeMap<_, _>, _>>()
        .map_err(err)?;
    let mut expected = BTreeSet::new();
    let mut assets = HashSet::new();
    let mut stmt = tx
        .prepare(&format!(
            "SELECT {DOCUMENT_COLUMNS} FROM documents ORDER BY id"
        ))
        .map_err(err)?;
    for d in stmt.query_map([], document_row).map_err(err)? {
        let d = d.map_err(err)?;
        if d.content.trim_start().starts_with('{')
            && serde_json::from_str::<Value>(&d.content).is_err()
        {
            if rebuild {
                return Err(format!("《{}》的富文本损坏，已停止重建", d.title));
            }
            warn(format!("《{}》的富文本可能损坏", d.title));
        }
        let mut images = image_asset_ids_from_content(&d.content);
        if let Some(id) = d.setting.and_then(|s| s.cover_asset_id) {
            images.insert(id);
        }
        for id in images {
            if !files.contains(&id) {
                warn(format!("《{}》缺少图片 · {id}", d.title));
            }
            assets.insert(id);
        }
        for id in crate::document_service::references(&d.content) {
            if titles.contains_key(&id) {
                expected.insert((d.id.clone(), id));
            } else {
                warn(format!("《{}》引用的文档已失效 · {id}", d.title));
            }
        }
    }
    drop(stmt);
    // A complete backup also contains local recovery material. Check its
    // images without adding draft links to the published reference index.
    for draft in recovery::snapshots(&tx)? {
        for id in recovery::assets(&draft.document) {
            if !files.contains(&id) {
                warn(format!("恢复草稿《{}》缺少图片 · {id}", draft.document.title));
            }
            assets.insert(id);
        }
    }
    // Migration history can outlive the derived table. A scan must stay
    // read-only, including when there are no links to repopulate.
    let (has_table, has_index): (bool, bool) = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='document_references'),
                    EXISTS(SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_document_references_target' AND tbl_name='document_references')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(err)?;
    if !has_table || !has_index {
        if rebuild {
            tx.execute_batch(include_str!("../../migrations/005_document_references.sql"))
                .map_err(err)?;
        } else if !has_table {
            warn("引用索引表缺失，可重建索引".into());
        } else {
            warn("缺少反向引用查询索引，可重建索引".into());
        }
    }
    let actual = if has_table {
        tx.prepare("SELECT source_document_id,target_document_id FROM document_references")
            .map_err(err)?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .map_err(err)?
            .collect::<Result<BTreeSet<_>, _>>()
            .map_err(err)?
    } else {
        BTreeSet::new()
    };
    let diff = actual.symmetric_difference(&expected).count();
    if diff > 0 {
        if rebuild {
            tx.execute("DELETE FROM document_references", [])
                .map_err(err)?;
            let mut insert = tx
                .prepare("INSERT INTO document_references(source_document_id,target_document_id) VALUES(?1,?2)")
                .map_err(err)?;
            for (from, to) in &expected {
                insert.execute([from, to]).map_err(err)?;
            }
        } else if has_table {
            warn(format!("有 {diff} 条引用索引与文档不一致，可重建索引"));
        }
    }
    tx.commit().map_err(err)?;
    Ok(
        json!({"documents":titles.len(),"references":expected.len(),"images":assets.len(),"issues":issues,"total":total,"indexDiff":if rebuild{0}else{diff}}),
    )
}

#[tauri::command(async)]
pub fn project_health(project_id: String, rebuild: bool) -> Result<Value, String> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    if crate::cloud_sync::project_deleted(&project_id)? {
        return Err("项目已删除".into());
    }
    scan(
        &open_database(&project_id)?,
        &project_path(&project_id)?,
        rebuild,
    )
}

#[tauri::command(async)]
pub fn verify_backup(source_path: String) -> Result<Value, String> {
    let folder = tempfile::tempdir().map_err(|e| e.to_string())?;
    let name = extract_backup(Path::new(&source_path), folder.path())?;
    let db = Connection::open(folder.path().join("loreweave.sqlite")).map_err(|e| e.to_string())?;
    migrate_documents(&db)?;
    let mut result = scan(&db, folder.path(), false)?;
    result["backup"] = json!(name);
    Ok(result)
}

#[cfg(test)]
#[test]
fn rebuild_missing_reference_schema_without_touching_documents() {
    let db = Connection::open_in_memory().unwrap();
    let folder = tempfile::tempdir().unwrap();
    migrate_documents(&db).unwrap();
    let check = |rebuild| scan(&db, folder.path(), rebuild).unwrap();
    let exists = || db.prepare("SELECT * FROM document_references").is_ok();
    db.execute_batch("DROP TABLE document_references").unwrap();
    migrate_documents(&db).unwrap();
    assert_eq!(check(false)["total"], 1);
    assert!(!exists());
    assert_eq!(check(true)["total"], 0);
    assert!(exists());

    let content = json!({
        "type": "doc",
        "content": [{"type":"documentReference","attrs":{"targetId":"target"}}]
    })
    .to_string();
    db.execute(
        "INSERT INTO documents (id,title,kind,content)
         VALUES ('source','海边','body',?1),('target','灯塔','setting','')",
        [&content],
    )
    .unwrap();
    db.execute_batch("DROP TABLE document_references").unwrap();
    let report = check(false);
    assert_eq!(report["total"], 1);
    assert_eq!(report["indexDiff"], 1);
    assert!(!exists());
    assert_eq!(check(true)["indexDiff"], 0);
    assert_eq!(check(false)["total"], 0);
    let mut links = db
        .prepare(
            "SELECT 1 FROM document_references INDEXED BY idx_document_references_target
         WHERE source_document_id='source' AND target_document_id='target'",
        )
        .unwrap();
    assert!(links.exists([]).unwrap());
    drop(links);
    db.execute_batch("DROP INDEX idx_document_references_target")
        .unwrap();
    assert_eq!(check(false)["total"], 1);
    assert_eq!(check(true)["total"], 0);
    assert_eq!(check(false)["total"], 0);
    assert_eq!(
        db.query_row("SELECT content FROM documents WHERE id='source'", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        content
    );
}

#[cfg(test)]
pub(super) fn exercise(id: &str, archive: &Path) {
    let original = fs::read(archive).unwrap();
    let checked = verify_backup(archive.to_string_lossy().to_string()).unwrap();
    assert_eq!(checked["documents"], 4);
    assert_eq!(original, fs::read(archive).unwrap());
    let folder = tempfile::tempdir().unwrap();
    let broken = folder.path().join("interrupted.loreweave");
    fs::write(&broken, &original[..original.len() / 2]).unwrap();
    let count = list_projects().unwrap().len();
    assert!(verify_backup(broken.to_string_lossy().to_string()).is_err());
    assert!(import_project(broken.to_string_lossy().to_string()).is_err());
    assert_eq!(list_projects().unwrap().len(), count);
    let db = open_database(id).unwrap();
    let before = list_documents(id.into()).unwrap();
    db.execute(
        "INSERT INTO document_references VALUES ('missing','wrong')",
        [],
    )
    .unwrap();
    assert_ne!(project_health(id.into(), false).unwrap()["indexDiff"], 0);
    db.execute_batch("CREATE TRIGGER fail_rebuild BEFORE DELETE ON document_references BEGIN SELECT RAISE(ABORT,'disk full'); END;").unwrap();
    assert!(project_health(id.into(), true).is_err());
    assert_ne!(project_health(id.into(), false).unwrap()["indexDiff"], 0);
    db.execute_batch("DROP TRIGGER fail_rebuild").unwrap();
    project_health(id.into(), true).unwrap();
    assert_eq!(project_health(id.into(), false).unwrap()["indexDiff"], 0);
    assert_eq!(json!(before), json!(list_documents(id.into()).unwrap()));
    // Reopening through the desktop command runs migrations and installs
    // the sync journal. Neither should hide a missing derived table.
    db.execute_batch("DROP TABLE document_references").unwrap();
    let missing = project_health(id.into(), false).unwrap();
    assert!(missing["issues"].to_string().contains("引用索引表缺失"));
    assert!(db.prepare("SELECT 1 FROM document_references").is_err());
    project_health(id.into(), true).unwrap();
    assert!(db.prepare("SELECT 1 FROM document_references").is_ok());
    assert_eq!(project_health(id.into(), false).unwrap()["indexDiff"], 0);
    assert_eq!(json!(before), json!(list_documents(id.into()).unwrap()));
    // Hold another SQLite writer across a real save. A failed attempt must
    // not partially update the document or its references.
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    let mut edit = before[0].clone();
    edit.content = "不应写入".into();
    let error = save_document_versioned(id.into(), edit, None).unwrap_err();
    db.execute_batch("ROLLBACK").unwrap();
    assert!(error.contains("locked"), "{error}");
    assert_eq!(json!(before), json!(list_documents(id.into()).unwrap()));
    let mut stale = before[0].clone();
    stale.revision = "obsolete".into();
    assert!(save_document_versioned(id.into(), stale, None)
        .unwrap_err()
        .starts_with("VERSION_CONFLICT"));
    assert_eq!(json!(before), json!(list_documents(id.into()).unwrap()));
}
