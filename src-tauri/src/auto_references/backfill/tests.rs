use super::*;

fn body(text: &str) -> String {
    json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":text}
    ]}]})
    .to_string()
}

fn add(db: &Connection, id: &str, kind: &str, content: &str) {
    db.execute(
        "INSERT INTO documents(id,title,kind,content) VALUES(?1,?1,?2,?3)",
        params![id, kind, content],
    )
    .unwrap();
}

fn setting(id: &str) -> Document {
    Document {
        id: id.into(),
        title: id.into(),
        kind: "setting".into(),
        ..Default::default()
    }
}

fn index(db: &Connection, target: &str) -> i64 {
    db.query_row(
        "SELECT COUNT(*) FROM document_references WHERE target_document_id=?1",
        [target],
        |r| r.get(0),
    )
    .unwrap()
}

#[test]
fn only_exact_automatic_transitions_can_be_rebased() {
    let db = Connection::open_in_memory().unwrap();
    store::migrate_documents(&db).unwrap();
    add(&db, "chapter", "body", &body("林舟和小禾在海港"));
    let load = || {
        db.query_row(
            &format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id='chapter'"),
            [],
            store::document_row,
        )
        .unwrap()
    };
    let base = doc::revision(&load());
    for name in ["林舟", "小禾"] {
        add(&db, name, "setting", "");
        apply(&db, &setting(name), None, None).unwrap().unwrap();
    }
    let plan = rebase(&db, "project", "chapter", &base).unwrap().unwrap();
    assert_eq!(plan.revision, doc::revision(&load()));
    assert_eq!(plan.allowed.len(), 2);
    assert!(plan.allowed["小禾"].contains("小禾"));
    assert!(rebase(&db, "project", "chapter", "stale")
        .unwrap()
        .is_none());
    assert!(rebase(&db, "project", "chapter", &plan.revision)
        .unwrap()
        .is_none());
    let old = load().content;
    for text in [
        old.replace("海港", "城里"),
        old.replace("documentReference", "manualLink"),
        old.replace("paragraph", "heading"),
    ] {
        db.execute("UPDATE documents SET content=?1 WHERE id='chapter'", [text])
            .unwrap();
        assert!(rebase(&db, "project", "chapter", &base).unwrap().is_none());
    }
    add(&db, "海港", "setting", "");
    apply(&db, &setting("海港"), None, None).unwrap().unwrap();
    assert!(rebase(&db, "project", "chapter", &base).unwrap().is_none());
    db.execute("DELETE FROM documents WHERE id='chapter'", [])
        .unwrap();
    assert!(rebase(&db, "project", "chapter", &base).unwrap().is_none());
}

#[test]
fn only_eligible_body_text_is_linked_and_undo_is_atomic() {
    let mut db = Connection::open_in_memory().unwrap();
    store::migrate_documents(&db).unwrap();
    let target = setting("阿禾");
    add(&db, "阿禾", "setting", "");
    add(&db, "阿禾先生", "setting", "");
    add(&db, "随笔", "note", &body("阿禾"));
    add(&db, "旧格式", "body", "<p>阿禾</p>");
    add(&db, "未命中", "body", &body("阿禾先生"));
    add(
        &db,
        "乙",
        "body",
        &body("阿禾").replace("阿禾", r"\u963f\u79be"),
    );
    let first = json!({"type":"doc","content":[
        {"type":"paragraph","content":[
            {"type":"text","text":"阿禾先生和阿禾","marks":[{"type":"bold"}]},
            {"type":"text","text":"禾儿","marks":[{"type":"documentReference","attrs":{"targetId":target.id}}]},
            {"type":"text","text":"阿禾","marks":[{"type":"ignoreReference"}]},
            {"type":"text","text":"阿禾","marks":[{"type":"manualLink","attrs":{"targetId":"阿禾先生"}}]},
            {"type":"text","text":"阿禾"}
        ]},
        {"type":"codeBlock","content":[{"type":"text","text":"阿禾"}]}
    ]});
    add(&db, "甲", "body", &first.to_string());
    doc::sync_references(&db, "甲", &first.to_string()).unwrap();
    let batch = apply(&db, &target, None, None).unwrap().unwrap();
    assert_eq!((batch.document_count, batch.occurrences), (2, 3));
    assert_eq!(index(&db, &target.id), 2);
    let read = |db: &Connection, id: &str| {
        db.query_row("SELECT content FROM documents WHERE id=?1", [id], |r| {
            r.get::<_, String>(0)
        })
        .unwrap()
    };
    assert_eq!(read(&db, "未命中"), body("阿禾先生"));
    assert_eq!(read(&db, "旧格式"), "<p>阿禾</p>");
    let linked = read(&db, "甲");
    assert_eq!(doc::text(&doc::parse(&linked)), doc::text(&first));
    assert_eq!(
        doc::parse(&linked)["content"][0]["content"][1]["marks"][0]["type"],
        "bold"
    );
    let meta: String = db
        .query_row("SELECT entries FROM setting_link_undo", [], |r| r.get(0))
        .unwrap();
    assert!(!meta.contains("禾儿"));
    let last = &batch.updates.last().unwrap().document;
    // A later edit to the last chapter must roll back undo of all earlier chapters.
    db.execute(
        "UPDATE documents SET content=?1 WHERE id=?2",
        params![body("新稿"), last.id],
    )
    .unwrap();
    {
        let tx = db.transaction().unwrap();
        assert!(undo(&tx, &target.id, &batch.batch_id, true)
            .err()
            .unwrap()
            .contains("VERSION_CONFLICT"));
    }
    assert_eq!(
        read(&db, &batch.updates[0].document.id),
        batch.updates[0].document.content
    );
    assert_eq!(read(&db, &last.id), body("新稿"));
    db.execute(
        "UPDATE documents SET content=?1 WHERE id=?2",
        params![last.content, last.id],
    )
    .unwrap();
    let changes = undo(&db, &target.id, &batch.batch_id, true).unwrap();
    assert_eq!(changes.len(), 2);
    assert_eq!(index(&db, &target.id), 1);
    assert_eq!(index(&db, "阿禾先生"), 1);
    assert!(undo(&db, &target.id, &batch.batch_id, true).is_err());
    let reverted = doc::parse(&read(&db, "甲"));
    let nodes = &reverted["content"][0]["content"];
    assert_eq!(nodes[2]["text"], "禾儿");
    assert!(has_reference(&nodes[2], &target.id));
    assert_eq!(nodes[1]["marks"][1]["type"], "ignoreReference");
    assert_eq!(doc::text(&reverted), doc::text(&first));
    let mut later = doc::parse(&read(&db, "乙"));
    super::super::apply(&[target], "乙", &mut later, None).unwrap();
    assert!(doc::references(&later.to_string()).is_empty());
}

// The integration harness owns the temporary app data directory.
pub(crate) fn exercise_desktop() {
    let pid = store::create_project("先写正文".into()).unwrap().id;
    let folder = store::create_directory(pid.clone(), "人物".into(), "setting".into()).unwrap();
    let old = store::create_document_with_profile(
        pid.clone(),
        "正文".into(),
        "body".into(),
        None,
        None,
        None,
        Some(body("林舟与小舟、林晚和海港。")),
    )
    .unwrap()
    .document;
    let port = store::create_document(pid.clone(), "海港".into(), "setting".into(), None).unwrap();
    let profile = serde_json::from_value(
        json!({"base":"character","summary":"旅人","aliases":[{"name":"小舟","auto":false}]}),
    )
    .unwrap();
    let saved = store::create_document_with_profile(
        pid.clone(),
        "林舟".into(),
        "setting".into(),
        Some(folder.id.clone()),
        Some(profile),
        None,
        None,
    )
    .unwrap();
    let batch = saved.auto_links.unwrap();
    assert_eq!(batch.occurrences, 1);
    assert_eq!(batch.updates[0].document.id, old.id);
    let mut d = saved.document;
    d.setting.as_mut().unwrap().aliases[0].auto = true;
    let saved = store::save_document_versioned(pid.clone(), d, None).unwrap();
    let batch = saved.auto_links.unwrap();
    assert_eq!(batch.occurrences, 1);
    let changes =
        undo_setting_links(pid.clone(), saved.document.id.clone(), batch.batch_id).unwrap();
    assert_eq!(
        changes[0].previous_revision,
        batch.updates[0].document.revision
    );
    assert!(changes[0].document.content.contains("ignoreReference"));
    let mut d = saved.document;
    d.setting.as_mut().unwrap().aliases[0].auto = false;
    let saved = store::save_document_versioned(pid.clone(), d, None).unwrap();
    assert!(saved.auto_links.is_none());
    let mut d = saved.document;
    d.title = "林晚".into();
    let saved = store::save_document_versioned(pid.clone(), d, None).unwrap();
    let batch = saved.auto_links.unwrap();
    assert_eq!(batch.occurrences, 1);
    assert_eq!(
        batch.updates[0]
            .document
            .content
            .matches("documentReference")
            .count(),
        3
    );
    let d = saved.document;
    let deleted = store::delete_directory(
        pid.clone(),
        folder.id,
        folder.title,
        [(d.id.clone(), d.revision)].into(),
    )
    .unwrap();
    assert_eq!(deleted.updated.len(), 1);
    assert_eq!(
        doc::references(&deleted.updated[0].content),
        BTreeSet::from([port.id.clone()])
    );
    assert!(undo_setting_links(pid.clone(), d.id.clone(), batch.batch_id).is_err());
    let deleted = store::delete_document(pid.clone(), port.id.clone(), port.revision).unwrap();
    assert!(doc::references(&deleted.updated[0].content).is_empty());
    assert_eq!(
        doc::text(&doc::parse(&deleted.updated[0].content)),
        doc::text(&doc::parse(&old.content))
    );
    {
        let db = store::open_database(&pid).unwrap();
        assert_eq!(index(&db, &port.id) + index(&db, &d.id), 0);
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM setting_link_undo", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    store::delete_project(pid).unwrap();
}

pub(crate) fn long_manuscript() {
    for chapters in [200, 1] {
        let mut db = Connection::open_in_memory().unwrap();
        store::migrate(&db).unwrap();
        let pid = store::create_project(format!("百万字 {chapters} 章"))
            .unwrap()
            .id;
        let mut disk = store::open_database(&pid).unwrap();
        let seed = disk.transaction().unwrap();
        let paragraphs = 10_000 / chapters;
        for i in 0..chapters {
            let blocks: Vec<_> = (0..paragraphs)
                .map(|j| {
                    let n = i * paragraphs + j;
                    let word = if n == 0 || n == 9999 {
                        "稀月"
                    } else {
                        "山风"
                    };
                    let line = format!("{}{}青栀", "山林吹过微风".repeat(16), word);
                    assert_eq!(line.chars().count(), 100);
                    json!({"type":"paragraph","content":[{"type":"text","text":line}]})
                })
                .collect();
            let text = json!({"type":"doc","content":blocks}).to_string();
            add(&db, &format!("chapter-{i}"), "body", &text);
            add(&seed, &format!("chapter-{i}"), "body", &text);
        }
        seed.commit().unwrap();
        drop(disk);
        let cases = [("未曾出现", 0), ("稀月", 2), ("青栀", 10_000)];
        for (name, expected) in cases {
            let tx = db.transaction().unwrap();
            add(&tx, name, "setting", "");
            let start = std::time::Instant::now();
            let batch = apply(&tx, &setting(name), None, None).unwrap();
            let elapsed = start.elapsed();
            let bytes = serde_json::to_vec(&batch).unwrap().len();
            let total = start.elapsed();
            assert_eq!(batch.as_ref().map_or(0, |b| b.occurrences), expected);
            assert_eq!(
                batch.as_ref().map_or(0, |b| b.document_count),
                chapters.min(expected)
            );
            eprintln!("chapters={chapters} hits={expected} linking={elapsed:.2?} with_response={total:.2?} bytes={bytes}");
        }
        use crate::mcp_service::execute;
        let mut settings = crate::mcp::Settings {
            enabled: true,
            ..Default::default()
        };
        settings.projects.insert(pid.clone(), "write".into());
        crate::mcp::save_settings(settings).unwrap();
        let mut revision =
            execute("get_project", &json!({"projectId":pid})).unwrap()["revision"].clone();
        for (name, expected) in cases {
            let args = json!({"projectId":pid,"operationId":uuid::Uuid::new_v4().to_string(),
                "expectedRevision":revision,"kind":"setting","title":name,
                "setting":{"base":"character","summary":"长篇测试"}});
            let start = std::time::Instant::now();
            let mut delta = None;
            let result =
                crate::mcp_service::execute_with_delta("create_document", &args, &mut delta)
                    .unwrap();
            let total = start.elapsed();
            assert_eq!(
                result["autoLinks"]["occurrences"].as_u64().unwrap_or(0),
                expected as u64
            );
            revision = result["projectRevision"].clone();
            let ids: Vec<String> =
                serde_json::from_value(json!(delta)["documentIds"].take()).unwrap();
            assert_eq!(ids.len(), chapters.min(expected) + 1);
            let start = std::time::Instant::now();
            let docs =
                crate::mcp_service::desktop::read_changed_documents(pid.clone(), ids).unwrap();
            let bytes = serde_json::to_vec(&docs).unwrap().len();
            let refresh = start.elapsed();
            let start = std::time::Instant::now();
            let full = store::list_documents(pid.clone()).unwrap();
            let full_bytes = serde_json::to_vec(&full).unwrap().len();
            let reload = start.elapsed();
            for d in &docs {
                let row = full.iter().find(|r| r.id == d.id).unwrap();
                assert_eq!(d.revision, row.revision);
            }
            eprintln!("chapters={chapters} hits={expected} MCP_with_history={total:.2?} incremental={refresh:.2?}/{bytes}B full={reload:.2?}/{full_bytes}B");
        }
    }
}
