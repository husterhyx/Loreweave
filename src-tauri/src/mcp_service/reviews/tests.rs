use super::super::execute;
use super::*;
fn fixture() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    store::migrate_documents(&c).unwrap();
    store::migrate_documents(&c).unwrap();
    let body = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":"阿棠读信","marks":[{"type":"bold"}]},
        {"type":"text","text":"灯下","marks":[{"type":"documentReference","attrs":{"targetId":"b"}}]},
        {"type":"flagToken","attrs":{"targetId":"b","title":"钥匙"}}
    ]},{"type":"image","attrs":{"assetId":"img"}},{"type":"paragraph","content":[{"type":"text","text":"掌柜在门边。"}]}]});
    c.execute("INSERT INTO documents(id,title,kind,content) VALUES('a','夜读','body',?1),('b','阿棠','setting','不识字')",[body.to_string()]).unwrap();
    c
}
fn item(c: &Connection) -> Value {
    json!({"documentId":"a","sourceRevision":Source::load(c,"a").unwrap().unwrap().revision,
        "excerpt":"读信","replacement":"看信","text":"不识字？","evidenceId":"b","evidenceRevision":Source::load(c,"b").unwrap().unwrap().revision})
}
fn queue(c: &Connection, a: Value) -> Value {
    read(c, &a, "get_review_context").unwrap()
}
#[test]
fn coverage_is_typed_scoped_and_follows_evidence() {
    let c = fixture();
    let mut done = json!({"documentId":"a","sourceRevision":item(&c)["sourceRevision"],"completed":true,"excerpt":"读信"});
    submit(&c, &json!({"items":[item(&c),done]})).unwrap();
    let args = json!({"documentId":"a","changedOnly":true});
    assert_eq!(queue(&c, args.clone())["total"], 1);
    assert_eq!(
        queue(
            &c,
            json!({"documentId":"a","excerpt":"读信","changedOnly":true})
        )["total"],
        0
    );
    done.as_object_mut().unwrap().remove("excerpt");
    submit(&c, &json!({"items":[done]})).unwrap();
    assert_eq!(queue(&c, args.clone())["total"], 0);
    assert_eq!(
        queue(
            &c,
            json!({"documentId":"a","check":"用词","changedOnly":true})
        )["total"],
        1
    );
    c.execute("UPDATE documents SET content='其实识字' WHERE id='b'", [])
        .unwrap();
    assert_eq!(queue(&c, args)["documents"][0]["state"], "recheck");
    assert_eq!(
        view(&c, &Board::load(&c).unwrap()).unwrap()["threads"][0]["stale"],
        true
    );
    c.execute("DELETE FROM documents WHERE id='a'", []).unwrap();
    let v = view(&c, &Board::load(&c).unwrap()).unwrap();
    assert_eq!(v["threads"][0]["excerpt"], "读信");
    assert_eq!(v["threads"][0]["located"], false);
}
#[test]
fn replies_and_ignored_finding_survive_reopen_and_invalidate_digest() {
    let c = fixture();
    let r=submit(&c,&json!({"items":[item(&c),{"documentId":"a","sourceRevision":item(&c)["sourceRevision"],"completed":true}]})).unwrap();
    let prev = queue(&c, json!({"documentId":"a","maxTokens":500}));
    assert!(fits(&prev, 500));
    let same = json!({"documentId":"a","maxTokens":500,"knownDigest":prev["digest"]});
    assert_eq!(queue(&c, same.clone())["unchanged"], true);
    let mut b = Board::load(&c).unwrap();
    let reply =
        json!({"reviewId":r[0]["reviewId"],"expectedRevision":r[0]["revision"],"text":"刻意安排"});
    add(&c, &mut b, &reply, "author").unwrap();
    b.threads[0].status = "ignored".into();
    b.save(&c).unwrap();
    assert!(submit(&c, &json!({"items":[reply]})).is_err());
    assert_ne!(queue(&c, same)["unchanged"], true);
    assert_eq!(
        queue(&c, json!({"changedOnly":true,"documentId":"a"}))["total"],
        1
    );
    assert_eq!(
        submit(&c, &json!({"items":[item(&c)]})).unwrap()[0]["duplicate"],
        true
    );
    let out = read(
        &c,
        &json!({"reviewId":r[0]["reviewId"],"replyOffset":1}),
        "list_reviews",
    )
    .unwrap();
    assert_eq!(out["replyCount"], 1);
    assert_eq!(out["replies"], json!([]));
}
#[test]
fn precise_edits_preserve_marks_flags_images_and_undo_only_one_change() {
    let c = fixture();
    let mut other = item(&c);
    other["excerpt"] = json!("门边");
    other["replacement"] = json!("门前");
    submit(&c, &json!({"items":[item(&c),other]})).unwrap();
    let mut b = Board::load(&c).unwrap();
    let args = |to: &str| json!({"replacement":to,"documentRevision":Source::load(&c,"a").unwrap().unwrap().revision});
    let old = args("看信");
    change(&c, &mut b, 0, &old, false).unwrap();
    assert!(change(&c, &mut b, 1, &old, false).is_err());
    change(&c, &mut b, 1, &args("门前"), false).unwrap();
    let d = change(&c, &mut b, 0, &args(""), true).unwrap();
    let doc = doc::parse(d["content"].as_str().unwrap());
    assert_eq!(doc["content"][0]["content"][0]["text"], "阿棠读信");
    assert_eq!(doc["content"][0]["content"][0]["marks"][0]["type"], "bold");
    assert_eq!(
        doc["content"][0]["content"][1]["marks"][0]["attrs"]["targetId"],
        "b"
    );
    assert_eq!(doc["content"][0]["content"][2]["type"], "flagToken");
    assert_eq!(doc["content"][1]["attrs"]["assetId"], "img");
    assert_eq!(doc["content"][2]["content"][0]["text"], "掌柜在门前。");
}
#[test]
fn stale_repeated_linked_and_cross_run_edits_are_blocked() {
    let c = fixture();
    assert_eq!(unique("哈哈哈", "哈哈"), None);
    for q in ["信灯", "灯下"] {
        let mut a = item(&c);
        a["excerpt"] = json!(q);
        let mut b = Board::default();
        add(&c, &mut b, &a, "ai").unwrap();
        assert!(change(
            &c,
            &mut b,
            0,
            &json!({"documentRevision":a["sourceRevision"],"replacement":"甲"}),
            false
        )
        .is_err());
    }
    let mut b = Board::default();
    add(&c, &mut b, &item(&c), "ai").unwrap();
    c.execute(
        "UPDATE documents SET content='作者刚刚修改' WHERE id='a'",
        [],
    )
    .unwrap();
    assert!(change(
        &c,
        &mut b,
        0,
        &json!({"documentRevision":item(&c)["sourceRevision"],"replacement":"甲"}),
        false
    )
    .is_err());
}

pub(crate) fn exercise(id: &str, hidden: &str) {
    let set = |p: &str| {
        crate::mcp::runtime()
            .lock()
            .settings
            .projects
            .insert(id.into(), p.into());
    };
    let op = || uuid::Uuid::new_v4().to_string();
    let a = store::create_document(id.into(), "审阅样例".into(), "body".into(), None).unwrap();
    let foreign =
        store::create_document(hidden.into(), "外部文档".into(), "setting".into(), None).unwrap();
    let request = json!({"projectId":id,"operationId":op(),"items":[{"documentId":a.id,"sourceRevision":a.revision,"text":"请确认"}]});
    set("suggest");
    let mut bad = request.clone();
    bad["items"].as_array_mut().unwrap().push(
        json!({"documentId":foreign.id,"sourceRevision":foreign.revision,"text":"禁止跨项目"}),
    );
    assert!(execute("submit_review", &bad).is_err());
    assert_eq!(
        execute("list_reviews", &json!({"projectId":id})).unwrap()["total"],
        0
    );
    let sent = execute("submit_review", &request).unwrap();
    assert_eq!(sent, execute("submit_review", &request).unwrap());
    let review = &sent["items"][0];
    let reply = json!({"type":"reply","text":"刻意安排","reviewId":review["reviewId"],"expectedRevision":review["revision"]});
    save_review(id.into(), reply).unwrap();
    let draft=execute("propose_memory",&json!({"projectId":id,"operationId":op(),"items":[{"kind":"summary","text":"新摘要","documentId":a.id,"sourceRevision":a.revision}]})).unwrap();
    assert_eq!(draft["items"][0]["status"], "candidate");
    assert!(execute(
        "delete_document",
        &json!({"projectId":id,"operationId":op(),"documentId":a.id,"expectedRevision":a.revision})
    )
    .unwrap_err()
    .starts_with("PERMISSION_DENIED"));
    assert!(execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":op(),"restoreId":request["operationId"]})
    )
    .unwrap_err()
    .starts_with("PERMISSION_DENIED"));
    set("read");
    assert!(execute("submit_review", &request)
        .unwrap_err()
        .starts_with("PERMISSION_DENIED"));
    let backup = store::create_auto_backup(id.into(), 3).unwrap();
    let copy = store::import_project(backup).unwrap();
    assert_eq!(
        project_reviews(id.into()).unwrap(),
        project_reviews(copy.id.clone()).unwrap()
    );
    assert!(execute("list_reviews", &json!({"projectId":copy.id})).is_err());
    set("write");
    exercise_review_deletions(id);
}

fn exercise_review_deletions(id: &str) {
    let revision = || super::super::snapshot_revision(&super::super::snapshot(id).unwrap());
    let stored = || snapshot(&store::open_database(id).unwrap()).unwrap();
    let original = stored();
    let baseline = revision();
    let op = || uuid::Uuid::new_v4().to_string();
    for cascade in [false, true] {
        let dir = cascade.then(|| {
            store::create_directory(id.into(), "临时目录".into(), "body".into())
                .unwrap()
                .id
        });
        let doc = store::create_document(id.into(), "临时测试".into(), "body".into(), dir.clone())
            .unwrap();
        execute(
            "submit_review",
            &json!({"projectId":id,"operationId":op(),"items":[
                {"documentId":doc.id,"sourceRevision":doc.revision,"check":"伏笔","completed":true}
            ]}),
        )
        .unwrap();
        let checked = stored();
        assert_ne!(checked, original);
        let removed = match &dir {
            Some(folder) => execute(
                "delete_directory",
                &json!({"projectId":id,"operationId":op(),
                "directoryId":folder,"cascade":true,"expectedRevision":revision()}),
            )
            .unwrap(),
            None => execute(
                "delete_document",
                &json!({"projectId":id,"operationId":op(),
                "documentId":doc.id,"expectedRevision":doc.revision}),
            )
            .unwrap(),
        };
        assert_eq!(stored(), original);
        assert_eq!(removed["projectRevision"], baseline);
        super::super::restore_from_ui(removed["operationId"].as_str().unwrap(), false).unwrap();
        assert_eq!(stored(), checked);
        match dir {
            Some(folder) => store::delete_directory(id.into(), folder).unwrap(),
            None => store::delete_document(id.into(), doc.id).unwrap(),
        }
        assert_eq!(stored(), original);
        assert_eq!(revision(), baseline);
    }
}

pub(crate) fn benchmark(id: &str) {
    let c = store::open_database(id).unwrap();
    let mut samples = json!({});
    for limit in [500, 2000, 6000] {
        let a = json!({"changedOnly":true,"maxTokens":limit});
        let start = std::time::Instant::now();
        let first = queue(&c, a.clone());
        assert!(fits(&first, limit));
        let mut repeat = a;
        repeat["knownDigest"] = first["digest"].clone();
        let elapsed = start.elapsed().as_micros();
        samples[limit.to_string()] = json!({"first":first,"repeat":queue(&c,repeat),"us":elapsed});
    }
    let mut index = Index::new(&c).unwrap();
    let mut b = Board::default();
    let ids = c
        .prepare("SELECT id FROM documents ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    for id in &ids {
        b.checks.push(Check {
            document_id: id.clone(),
            revision: index.source(id).unwrap().revision.clone(),
            fingerprint: index.signature(&b, id, "").unwrap(),
            check: "consistency".into(),
            excerpt: String::new(),
            at: now(),
        });
    }
    b.save(&c).unwrap();
    c.execute(
        "UPDATE documents SET content='一处变化' WHERE id=?1",
        [&ids[0]],
    )
    .unwrap();
    let delta = queue(&c, json!({"changedOnly":true}));
    assert!(delta["total"].as_u64().unwrap() >= 1);
    println!("MCP_REVIEW={}", json!({"samples":samples,"delta":delta}));
}

#[test]
fn unrelated_author_edits_survive_undo_and_changed_anchors_block_it() {
    let c = fixture();
    c.execute("UPDATE documents SET content=replace(content,'掌柜在门边。','掌柜在门边。接着又慢慢走了回来，推开窗望向远处。') WHERE id='a'",[]).unwrap();
    let mut b = Board::default();
    add(&c, &mut b, &item(&c), "ai").unwrap();
    let args = || json!({"replacement":"看信","documentRevision":Source::load(&c,"a").unwrap().unwrap().revision});
    change(&c, &mut b, 0, &args(), false).unwrap();
    c.execute(
        "UPDATE documents SET content=replace(content,'远处','远方') WHERE id='a'",
        [],
    )
    .unwrap();
    change(&c, &mut b, 0, &args(), true).unwrap();
    let s = Source::load(&c, "a").unwrap().unwrap();
    assert!(s.text.contains("读信") && s.text.contains("远方"));
    change(&c, &mut b, 0, &args(), false).unwrap();
    c.execute(
        "UPDATE documents SET content=replace(content,'阿棠','掌柜') WHERE id='a'",
        [],
    )
    .unwrap();
    assert!(change(&c, &mut b, 0, &args(), true).is_err());
}

#[test]
fn incremental_page_omits_unrelated_tagged_preferences_and_empty_results_skip_rules() {
    let c = fixture();
    for (tag, text) in [(json!(["天气"]), "晴空"), (json!([]), "通用原则")] {
        c.execute("INSERT INTO project_memories(id,data) VALUES (?1,?2)",params![text,json!({"id":text,"text":text,"status":"confirmed","kind":"principle","tags":tag,"author":"author","createdAt":0,"updatedAt":0}).to_string()]).unwrap();
    }
    let first = queue(&c, json!({"documentId":"a"}));
    assert!(first.to_string().contains("通用原则"));
    assert!(!first.to_string().contains("晴空"));
    submit(&c,&json!({"items":[{"documentId":"a","sourceRevision":item(&c)["sourceRevision"],"completed":true}]})).unwrap();
    let out = queue(&c, json!({"documentId":"a","changedOnly":true}));
    assert_eq!(out["total"], 0);
    assert!(out["memories"].is_null());
}

fn decision(c: &Connection, t: &Thread, action: &str) -> Value {
    let version = |id: &str| Source::load(c, id).unwrap().map(|s| s.revision);
    json!({"type":action,"reviewId":t.id,"expectedRevision":t.revision(),
        "reviewed":true,"documentRevision":version(&t.document_id),
        "evidenceRevision":t.evidence_id.as_deref().and_then(version)})
}
#[test]
fn recheck_keeps_accepted_text_and_undo_context_and_rejects_races() {
    let c = fixture();
    submit(&c, &json!({"items":[item(&c)]})).unwrap();
    let mut b = Board::load(&c).unwrap();
    let edit = || json!({"replacement":"看信","documentRevision":Source::load(&c,"a").unwrap().unwrap().revision});
    change(&c, &mut b, 0, &edit(), false).unwrap();
    let old = b.threads[0].source_revision.clone();
    c.execute(
        "UPDATE documents SET content=replace(content,'阿棠看信','她改为看信') WHERE id='a'",
        [],
    )
    .unwrap();
    let outdated = decision(&c, &b.threads[0], "recheck");
    c.execute("UPDATE documents SET content='新的证据' WHERE id='b'", [])
        .unwrap();
    assert!(decide(&c, &mut b, &outdated)
        .unwrap_err()
        .starts_with("VERSION_CONFLICT"));
    let before = edit();
    let a = decision(&c, &b.threads[0], "recheck");
    let row = &view(&c, &b).unwrap()["threads"][0];
    assert_eq!(row["sourceChanged"], true);
    assert_eq!(row["evidenceChanged"], true);
    decide(&c, &mut b, &a).unwrap();
    assert!(decide(&c, &mut b, &a).is_err());
    b.save(&c).unwrap();
    let mut b = Board::load(&c).unwrap();
    let row = &view(&c, &b).unwrap()["threads"][0];
    assert_eq!(row["status"], "accepted");
    assert_eq!(row["applied"], "看信");
    assert_eq!(row["sourceRevision"], old);
    assert_eq!(row["stale"], false);
    assert_eq!(row["replies"][1]["rechecked"], true);
    assert_eq!(
        read(&c, &json!({"reviewId":a["reviewId"]}), "list_reviews").unwrap()["stale"],
        false
    );
    assert_eq!(before, edit());
    assert!(change(&c, &mut b, 0, &edit(), true).is_err());
    c.execute(
        "UPDATE documents SET content='依据再次变化' WHERE id='b'",
        [],
    )
    .unwrap();
    assert_eq!(view(&c, &b).unwrap()["threads"][0]["stale"], true);
}

#[test]
fn manual_resolution_acknowledges_missing_evidence_and_restoring_it_reflags() {
    let c = fixture();
    submit(&c, &json!({"items":[item(&c)]})).unwrap();
    let mut b = Board::load(&c).unwrap();
    c.execute("DELETE FROM documents WHERE id='b'", []).unwrap();
    let mut a = decision(&c, &b.threads[0], "status");
    a["status"] = json!("resolved");
    a["text"] = json!("手动解决");
    decide(&c, &mut b, &a).unwrap();
    assert_eq!(view(&c, &b).unwrap()["threads"][0]["stale"], false);
    c.execute(
        "INSERT INTO documents(id,title,kind,content) VALUES('b','阿棠','setting','不识字')",
        [],
    )
    .unwrap();
    assert_eq!(view(&c, &b).unwrap()["threads"][0]["stale"], true);
    let a = decision(&c, &b.threads[0], "recheck");
    c.execute("DELETE FROM documents WHERE id='a'", []).unwrap();
    assert!(decide(&c, &mut b, &a).is_err());
    let a = decision(&c, &b.threads[0], "recheck");
    decide(&c, &mut b, &a).unwrap();
    let v = view(&c, &b).unwrap();
    assert_eq!(v["threads"][0]["stale"], false);
    assert_eq!(v["threads"][0]["status"], "resolved");
}

#[test]
fn flag_fix_orphans_do_not_affect_review_snapshot_or_erase_discussions() {
    let c = fixture();
    submit(&c, &json!({"items":[item(&c),{"documentId":"b","sourceRevision":item(&c)["evidenceRevision"],"completed":true}]})).unwrap();
    let original = snapshot(&c).unwrap();
    submit(&c, &json!({"items":[
        {"documentId":"a","sourceRevision":item(&c)["sourceRevision"],"completed":true,"check":"伏笔"},
        {"documentId":"a","sourceRevision":item(&c)["sourceRevision"],"completed":true,"excerpt":"读信"}
    ]})).unwrap();
    assert_eq!(snapshot(&c).unwrap()["checks"].as_array().unwrap().len(), 3);
    // Simulate a project containing a stale check from a previous version.
    c.execute("DELETE FROM documents WHERE id='a'", []).unwrap();
    let revision = |reviews: Value| {
        super::super::snapshot_revision(&json!({
            "documents":[{"id":"b"}], "reviews":reviews
        }))
    };
    assert_eq!(revision(snapshot(&c).unwrap()), revision(original.clone()));
    prune_checks(&c).unwrap();
    assert_eq!(snapshot(&c).unwrap(), original);
}

#[test]
fn flag_regression_other_chapter_changes_reopen_only_dependent_reviews() {
    let c = fixture();
    let marker = |fid: &str, key: &str, phase: &str| {
        json!({"type":"flagToken","attrs":{
        "targetId":fid,"tokenId":key,"phase":phase,"title":"旧钥匙"}})
    };
    let chapter = |token: Value| {
        json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":"开门。"},token]}]})
        .to_string()
    };
    let first = chapter(marker("f", "key", "setup"));
    c.execute(
        "INSERT INTO documents(id,title,kind,content,sort_order) VALUES
        ('f','旧钥匙','flag','',0),('g','无关','flag','',1),('ch2','第二章','body',?1,2),
        ('ch3','第三章','body',?2,3),('other','其他','body',?3,4)",
        params![
            first,
            chapter(marker("f", "door", "payoff")),
            chapter(marker("g", "else", "setup"))
        ],
    )
    .unwrap();
    let done = |id: &str| {
        json!({"documentId":id,"sourceRevision":Source::load(&c,id).unwrap().unwrap().revision,
        "check":"伏笔","completed":true})
    };
    submit(&c, &json!({"items":[done("ch3"),done("other")]})).unwrap();
    let q = json!({"check":"伏笔","documentId":"ch3","maxTokens":500});
    let initial = queue(&c, q.clone());
    assert_eq!(initial["documents"][0]["state"], "current");
    let mut cached = q.clone();
    cached["knownDigest"] = initial["digest"].clone();
    let change = |body: &str| {
        c.execute("UPDATE documents SET content=?1 WHERE id='ch2'", [body])
            .unwrap();
    };
    change(&first.replace("开门。", "轻轻开门。"));
    assert_eq!(queue(&c, cached.clone())["unchanged"], true);
    change("删掉铺垫");
    let removed = queue(&c, cached.clone());
    assert_eq!(removed["documents"][0]["state"], "recheck", "{removed}");
    let changed = queue(
        &c,
        json!({"check":"伏笔","changedOnly":true,"documentId":"ch3"}),
    );
    assert_eq!(changed["total"], 1);
    assert_eq!(
        queue(&c, json!({"check":"伏笔","documentId":"other"}))["documents"][0]["state"],
        "current"
    );
    change(&chapter(marker("f", "different", "setup")));
    let again = queue(&c, q.clone());
    assert_eq!(again["documents"][0]["state"], "recheck");
    assert_ne!(removed["digest"], again["digest"]);
    change(&first);
    assert_eq!(queue(&c, cached)["unchanged"], true);
}

#[test]
fn flag_regression_inherited_route_and_project_queue_share_the_same_dependencies() {
    let c = fixture();
    let mut board = json!(super::super::events::Board::default());
    board["branches"] = json!({
        "groups":[{"id":"g","name":"旅店"}],
        "nodes":[{"groupId":"g","id":"guest","kind":"choice","title":"收留",
            "options":[{"id":"yes","label":"留宿"},{"id":"no","label":"送行"}]}],
        "routes":[{"id":"warm","name":"灯火长明","choices":{"guest":"yes"}},
                  {"id":"cold","name":"雪夜归途","choices":{"guest":"no"}}]
    });
    c.execute(
        "INSERT OR REPLACE INTO project_timeline VALUES(1,?1)",
        [board.to_string()],
    )
    .unwrap();
    let token = |key: &str, phase: &str, route: &str| {
        json!({"type":"flagToken","attrs":{"targetId":"f",
        "tokenId":key,"title":"旧钥匙","phase":phase},"marks":[{"type":"storyRoute","attrs":{"routeId":route}}]})
    };
    let setup = json!({"type":"doc","content":[{"type":"paragraph","content":[
            token("warm-key","setup","warm"),token("cold-key","setup","cold")]}]})
    .to_string();
    let finale =
        json!({"type":"doc","attrs":{"routeId":"warm"},"content":[{"type":"paragraph","content":[
            token("door","payoff","warm")]}]})
        .to_string();
    c.execute(
        "INSERT INTO documents(id,title,kind,content,sort_order) VALUES
        ('f','旧钥匙','flag','',0),('shared','两条路','body',?1,2),('fin','灯火长明','body',?2,3)",
        params![setup, finale],
    )
    .unwrap();
    submit(&c,&json!({"items":[{"documentId":"fin","sourceRevision":Source::load(&c,"fin").unwrap().unwrap().revision,
        "check":"foreshadowing","completed":true}]})).unwrap();
    let args = json!({"documentId":"fin","check":"foreshadowing"});
    let initial = queue(&c, args.clone());
    assert_eq!(initial["documents"][0]["state"], "current");
    let in_queue = || {
        queue(&c, json!({"check":"foreshadowing","changedOnly":true}))["documents"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["documentId"] == "fin")
    };
    assert!(!in_queue());
    let rename = |from: &str, to: &str| {
        c.execute(
            "UPDATE documents SET content=?1 WHERE id='shared'",
            [setup.replace(from, to)],
        )
        .unwrap();
        queue(&c, args.clone())
    };
    assert_eq!(rename("cold-key", "else")["digest"], initial["digest"]);
    assert!(!in_queue());
    assert_eq!(
        rename("warm-key", "new")["documents"][0]["state"],
        "recheck"
    );
    assert!(in_queue());
}
