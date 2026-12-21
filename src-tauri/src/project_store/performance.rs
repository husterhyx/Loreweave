//! Run separately so this test owns the process-wide temporary projects root.
use super::*;
use std::time::Instant;

#[test]
#[ignore = "npm run bench:storage"]
fn profile_workspace() {
    let root = tempfile::tempdir().unwrap();
    TEST_PROJECTS_ROOT.set(root.path().into()).unwrap();
    let p = create_project("基准".into()).unwrap().id;
    let mut c = open_database(&p).unwrap();
    let tx = c.transaction().unwrap();
    tx.execute("UPDATE sync_context SET enabled=0", []).unwrap();
    let para = serde_json::json!({"type":"paragraph","content":[{"type":"text","text":"旅店窗外又下起了大雪".repeat(10)}]});
    let content = serde_json::json!({"type":"doc","content":vec![para;30]}).to_string();
    for i in 0..1000 {
        tx.execute(
            "INSERT INTO documents(id,title,kind,content) VALUES(?1,?1,'body',?2)",
            params![format!("body{i}"), content],
        )
        .unwrap();
    }
    tx.execute("UPDATE sync_context SET enabled=1", []).unwrap();
    tx.commit().unwrap();
    let now = Instant::now();
    let mut doc = list_documents(p.clone()).unwrap().pop().unwrap();
    println!(
        "1000 × 3000 chars, full list + revisions: {:?} (previously twice per save)",
        now.elapsed()
    );
    let mut times = vec![];
    for i in 0..21 {
        doc.content = content.replacen("旅店", &format!("旅店{i}"), 1);
        let t = Instant::now();
        doc = save_document_versioned(p.clone(), doc, None).unwrap().document;
        if i > 0 {
            times.push(t.elapsed())
        }
    }
    times.sort();
    println!("Versioned save P50 {:?} P95 {:?}", times[9], times[18]);
    let latest = c
        .query_row(
            &format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id=?1"),
            [&doc.id],
            document_row,
        )
        .unwrap();
    assert_eq!(latest.content, doc.content);
    assert_eq!(crate::document_service::revision(&latest), doc.revision);
    let single = read_project_document(p.clone(), doc.id.clone())
        .unwrap()
        .unwrap();
    assert_eq!(single.revision, doc.revision);
    assert!(read_project_document(p.clone(), "missing".into())
        .unwrap()
        .is_none());
    // Keep the writer open so a plain copy of the main file would miss this row.
    c.execute_batch("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;")
        .unwrap();
    let content = serde_json::json!({"type":"doc","content":[
        {"type":"image","attrs":{"assetId":"missing-cover"}},
        {"type":"paragraph","content":[{"type":"flagToken","attrs":{"targetId":"missing-flag"}}]}
    ]})
    .to_string();
    c.execute(
        "UPDATE documents SET content=?1 WHERE id=?2",
        params![content, doc.id],
    )
    .unwrap();
    assert!(database_path(&p)
        .unwrap()
        .with_extension("sqlite-wal")
        .is_file());
    let live = create_auto_backup(p, 2).unwrap();
    let checked = health::verify_backup(live.clone()).unwrap();
    assert!(checked["issues"].to_string().contains("missing-cover"));
    assert!(checked["issues"].to_string().contains("missing-flag"));
    let copy = import_project(live).unwrap();
    assert_eq!(
        read_project_document(copy.id, doc.id)
            .unwrap()
            .unwrap()
            .content,
        content
    );
    println!("Live WAL backup verified, missing image and broken link detected");
    drop(c);
    for rev in [
        "v1.0.0", "v1.2.0", "cc55c58", "7cbb2cc", "v1.10.1", "6d9ae9c", "fb8683a", "9d87b46",
    ] {
        verify_edition(rev, root.path());
    }
}

// Historical bundled projects are reproducible fixtures without private writing.
fn verify_edition(rev: &str, root: &Path) {
    let output = std::process::Command::new("git")
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap())
        .args([
            "archive",
            "--format=zip",
            &format!("{rev}:src-tauri/resources/help-project"),
        ])
        .output()
        .unwrap();
    assert!(output.status.success(), "Need full history for {rev}");
    let id = Uuid::new_v4().to_string();
    let dir = root.join(&id);
    ZipArchive::new(std::io::Cursor::new(output.stdout))
        .unwrap()
        .extract(&dir)
        .unwrap();
    let original = list_documents(id.clone()).unwrap();
    let mut first = original[0].clone();
    first.content=serde_json::json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"兼容性验证"}]}]}).to_string();
    let saved = save_document_versioned(id.clone(), first, None).unwrap().document;
    let backup = root
        .join(format!("{rev}.loreweave"))
        .to_string_lossy()
        .to_string();
    export_project(id.clone(), backup.clone()).unwrap();
    let checked = health::verify_backup(backup.clone()).unwrap();
    assert_eq!(checked["documents"], original.len());
    let copy = import_project(backup).unwrap();
    let restored = list_documents(copy.id.clone()).unwrap();
    assert_eq!(
        serde_json::json!(restored),
        serde_json::json!(list_documents(id.clone()).unwrap())
    );
    assert_eq!(restored[0].revision, saved.revision);
    let images = list_image_assets(id).unwrap();
    assert!(!images.is_empty());
    assert_eq!(
        images.len(),
        list_image_assets(copy.id.clone()).unwrap().len()
    );
    for asset in images {
        let file = Path::new(&asset.path);
        assert_eq!(
            fs::read(
                root.join(&copy.id)
                    .join("assets")
                    .join(file.file_name().unwrap())
            )
            .unwrap(),
            fs::read(file).unwrap()
        );
    }
    println!("Verified {rev} · {} documents", restored.len());
}
