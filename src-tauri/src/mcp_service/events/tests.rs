use super::super::execute;
use super::*;
fn fixture() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    store::migrate_documents(&c).unwrap();
    store::migrate_documents(&c).unwrap();
    c.execute("INSERT INTO documents(id,kind,title,content) VALUES('a','body','告别','阿棠离开，后来小禾回忆此事。'),('b','body','故乡','五月初二')",[]).unwrap();
    c
}
fn write(c: &Connection, b: &mut Board, event: Value) -> String {
    apply(c, b, &json!({"type":"save","event":event})).unwrap()
}
fn source(c: &Connection) -> Value {
    json!({"documentId":"a","sourceRevision":Source::load(c,"a").unwrap().unwrap().revision,"excerpt":"阿棠离开","role":"primary"})
}
#[test]
fn dates_hierarchy_and_order_are_independent() {
    let c = fixture();
    let mut b = Board::default();
    let id = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"旅店","mode":"day"}),
    )
    .unwrap();
    let parent = write(&c, &mut b, json!({"title":"现代生活"}));
    let e = write(
        &c,
        &mut b,
        json!({"title":"告别","timelineId":id,"start":"60","parentId":parent}),
    );
    let x = write(
        &c,
        &mut b,
        json!({"title":"入职","timelineId":id,"start":"7","parentId":e}),
    );
    let early = write(
        &c,
        &mut b,
        json!({"title":"穿越","relations":[{"target":x,"kind":"before"}]}),
    );
    let order = b
        .ordered()
        .unwrap()
        .iter()
        .map(|e| e.title.clone())
        .collect::<Vec<_>>();
    assert_eq!(order, ["现代生活", "穿越", "入职", "告别"]);
    let rev = b.get(&parent).unwrap().revision();
    let mut other: Board = serde_json::from_value(json!(b)).unwrap();
    assert!(apply(
        &c,
        &mut other,
        &json!({"type":"save","event":{"eventId":parent,"expectedRevision":rev,"parentId":x}})
    )
    .is_err());
    let rev = b.get(&x).unwrap().revision();
    let mut other: Board = serde_json::from_value(json!(b)).unwrap();
    assert!(apply(&c,&mut other,&json!({"type":"save","event":{"eventId":x,"expectedRevision":rev,"relations":[{"target":early,"kind":"before"}]}})).is_err());
    assert!(prepare(
        &c,
        &b,
        &json!({"title":"反向","timelineId":id,"start":"13","end":"5"}),
        true
    )
    .is_err());
    assert!(valid_date("2024-02-29") && !valid_date("2023-02-29"));
    apply(&c, &mut b, &json!({"type":"delete","id":e})).unwrap();
    assert!(b.get(&x).unwrap().parent_id.is_empty());
    b.save(&c).unwrap();
    assert_eq!(snapshot(&c).unwrap(), json!(b));
}
#[test]
fn multiple_anchors_keep_independent_freshness_and_review_dependencies() {
    let c = fixture();
    let mut b = Board::default();
    let a = source(&c);
    let mut second = a.clone();
    second["excerpt"] = json!("小禾回忆");
    second["role"] = json!("recall");
    let id = write(
        &c,
        &mut b,
        json!({"title":"离开","sources":[a,second],"documentIds":["b"],"people":["阿棠"]}),
    );
    b.save(&c).unwrap();
    let done =
        json!({"items":[{"sourceRevision":a["sourceRevision"],"documentId":"a","completed":true}]});
    reviews::submit(&c, &done).unwrap();
    let queue = || {
        reviews::read(
            &c,
            &json!({"documentId":"a","changedOnly":true}),
            "get_review_context",
        )
        .unwrap()
    };
    apply(
        &c,
        &mut b,
        &json!({"type":"view","name":"经营史","filters":{}}),
    )
    .unwrap();
    b.save(&c).unwrap();
    assert_eq!(queue()["total"], 0);
    let rev = b.get(&id).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":id,"expectedRevision":rev,"start":"第七十天"}),
    );
    b.save(&c).unwrap();
    assert_eq!(queue()["documents"][0]["state"], "recheck");
    assert_eq!(queue()["events"][0]["start"], "第七十天");
    c.execute(
        "UPDATE documents SET content='小禾回忆此事。' WHERE id='a'",
        [],
    )
    .unwrap();
    let v = display(&c, &b, String::new()).unwrap();
    assert_eq!(v["events"][0]["sources"][0]["state"], "stale");
    assert_eq!(v["events"][0]["sources"][1]["state"], "current");
    c.execute("DELETE FROM documents WHERE id='a'", []).unwrap();
    let v = read(&c, &json!({"eventId":id}), "list_events").unwrap();
    assert_eq!(v["items"][0]["sources"][0]["state"], "missing");
    assert_eq!(v["items"][0]["sources"][0]["excerpt"], "阿棠离开");
}
#[test]
fn candidate_edits_do_not_overwrite_newer_events() {
    let c = fixture();
    let mut b = Board {
        direct: true,
        ..Default::default()
    };
    let id = write(&c, &mut b, json!({"title":"原案"}));
    b.save(&c).unwrap();
    let rev = b.get(&id).unwrap().revision();
    let p = propose(
        &c,
        &json!({"items":[{"eventId":id,"expectedRevision":rev,"title":"建议"}]}),
        false,
    )
    .unwrap();
    let mut b = Board::load(&c).unwrap();
    assert_eq!(b.get(&id).unwrap().title, "原案");
    write(
        &c,
        &mut b,
        json!({"eventId":id,"expectedRevision":rev,"title":"新方案"}),
    );
    assert!(apply(
        &c,
        &mut b,
        &json!({"type":"accept","id":p[0]["proposalId"]})
    )
    .is_err());
    assert_eq!(b.get(&id).unwrap().title, "新方案");
    assert!(propose(
        &c,
        &json!({"items":[{"title":"有效"},{"title":"伪造","documentIds":["不存在"]}]}),
        true
    )
    .is_err());
    assert_eq!(Board::load(&c).unwrap().events.len(), 1);
    let mut old = source(&c);
    old["sourceRevision"] = json!("过期");
    assert!(propose(
        &c,
        &json!({"items":[{"title":"过期","sources":[old]}]}),
        true
    )
    .is_err());
}
#[test]
fn pagination_budget_and_known_digest() {
    let c = fixture();
    let mut b = Board::default();
    for i in 0..36 {
        write(
            &c,
            &mut b,
            json!({"title":format!("赶早面{i}"),"people":["小禾"],"progress":"planned"}),
        );
    }
    b.save(&c).unwrap();
    for budget in [500, 2000, 6000] {
        let mut req = json!({"maxTokens":budget,"person":"小禾","progress":"planned","limit":50});
        let v = read(&c, &req, "get_timeline").unwrap();
        assert!(memory::context::fits(&v, budget));
        assert_eq!(v["total"], 36);
        req["knownDigest"] = v["digest"].clone();
        assert_eq!(read(&c, &req, "get_timeline").unwrap()["unchanged"], true);
        if v["nextOffset"].is_number() {
            req["offset"] = v["nextOffset"].clone();
            assert_ne!(
                read(&c, &req, "get_timeline").unwrap()["items"][0]["title"],
                v["items"][0]["title"]
            )
        }
    }
}
pub(crate) fn exercise(id: &str, hidden: &str) {
    let set = |p: &str| {
        crate::mcp::runtime()
            .lock()
            .settings
            .projects
            .insert(id.into(), p.into());
    };
    let a = store::create_document(id.into(), "时间线测试".into(), "body".into(), None).unwrap();
    let foreign =
        store::create_document(hidden.into(), "外部事件".into(), "body".into(), None).unwrap();
    let request = json!({"projectId":id,"operationId":uuid(),"items":[{"title":"离开","sources":[{"documentId":a.id,"sourceRevision":a.revision}]}]});
    set("read");
    assert!(execute("propose_events", &request)
        .unwrap_err()
        .starts_with("PERMISSION_DENIED"));
    set("suggest");
    let mut bad = request.clone();
    bad["items"]
        .as_array_mut()
        .unwrap()
        .push(json!({"title":"禁止","documentIds":[foreign.id]}));
    assert!(execute("propose_events", &bad).is_err());
    let board = project_timeline(id.into()).unwrap();
    assert_eq!(board["pending"], json!([]));
    let save = |board: &Value, action: Value| {
        save_timeline(id.into(), string(board, "revision").unwrap().into(), action).unwrap()
    };
    save(&board, json!({"type":"direct","enabled":true}));
    let sent = execute("propose_events", &request).unwrap();
    assert_eq!(sent, execute("propose_events", &request).unwrap());
    assert_eq!(sent["items"][0]["status"], "candidate");
    let board = project_timeline(id.into()).unwrap();
    let board = save(
        &board,
        json!({"type":"accept","id":sent["items"][0]["proposalId"]}),
    );
    set("write");
    let direct = json!({"projectId":id,"operationId":uuid(),"items":[{"title":"回到故乡"}]});
    assert_eq!(
        execute("propose_events", &direct).unwrap()["items"][0]["status"],
        "confirmed"
    );
    execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":uuid(),"restoreId":direct["operationId"]}),
    )
    .unwrap();
    assert_eq!(
        project_timeline(id.into()).unwrap()["events"],
        board["events"]
    );
    let lib = memory::project_library(id.into()).unwrap();
    let updated=memory::save_library(id.into(),string(&lib,"revision").unwrap().into(),json!({"type":"add","draft":{"kind":"event","text":"离开","tags":[],"documentId":a.id,"sourceRevision":a.revision}})).unwrap();
    let m = updated["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["text"] == "离开")
        .unwrap();
    let action = json!({"type":"save","event":{"title":"归来"},"memoryId":m["id"],"memoryRevision":m["revision"]});
    let b = save(&board, action.clone());
    assert!(save_timeline(id.into(), string(&b, "revision").unwrap().into(), action).is_err());
    let ctx = execute(
        "get_context",
        &json!({"projectId":id,"focusDocumentIds":[a.id],"eventId":b["selected"]}),
    )
    .unwrap();
    assert_eq!(ctx["events"][0]["title"], "归来");
    assert!(!ctx["story"]
        .as_array()
        .is_some_and(|l| l.iter().any(|e| e["id"] == m["id"])));
    let copy = store::import_project(store::create_auto_backup(id.into(), 3).unwrap()).unwrap();
    assert_eq!(
        project_timeline(copy.id.clone()).unwrap()["events"],
        b["events"]
    );
    assert!(execute("list_events", &json!({"projectId":copy.id})).is_err());
}

pub(crate) fn benchmark(id: &str, count: usize) {
    let c = store::open_database(id).unwrap();
    let mut b = Board::default();
    for i in 0..count {
        b.events.push(Event {
            id: uuid(),
            title: format!("旅店日记 {i}"),
            start: format!("第 {i} 天"),
            rank: Some(i as i64),
            people: vec!["阿棠".into(), "小禾".into()],
            importance: "normal".into(),
            timeline_id: "main".into(),
            progress: "written".into(),
            version: 1,
            ..Default::default()
        });
    }
    let t = std::time::Instant::now();
    b.save(&c).unwrap();
    let save = t.elapsed().as_micros();
    let mut report = json!({});
    for budget in [500, 2000, 6000] {
        let mut args = json!({"person":"阿棠","maxTokens":budget,"changesOnly":true});
        let t = std::time::Instant::now();
        let first = read(&c, &args, "get_timeline").unwrap();
        let query = t.elapsed().as_micros();
        args["knownDigest"] = first["digest"].clone();
        let repeat = read(&c, &args, "get_timeline").unwrap();
        b.events[0].title.push('新');
        b.events[0].version += 1;
        let t = std::time::Instant::now();
        b.save(&c).unwrap();
        let change_save = t.elapsed().as_micros();
        let changed = read(&c, &args, "get_timeline").unwrap();
        report[budget.to_string()] = json!({"first":first,"repeat":repeat,"changed":changed,"queryUs":query,"updateUs":change_save});
    }
    println!(
        "MCP_EVENTS={}",
        json!({"count":count,"saveUs":save,"reports":report})
    );
}

#[test]
fn changed_rows_require_the_same_page_and_order() {
    let c = fixture();
    let mut board = Board::default();
    for i in 0..8 {
        write(&c, &mut board, json!({"title":format!("事件{i}"),"rank":i}));
    }
    board.save(&c).unwrap();
    let mut a = json!({"projectId":"page-test","changesOnly":true});
    let first = read(&c, &a, "get_timeline").unwrap();
    a["knownDigest"] = first["digest"].clone();
    board.events[2].title = "新名称".into();
    board.save(&c).unwrap();
    let delta = read(&c, &a, "get_timeline").unwrap();
    assert_eq!(delta["delta"], true);
    assert_eq!(delta["items"].as_array().unwrap().len(), 1);
    assert_eq!(delta["items"][0]["title"], "新名称");
    a["knownDigest"] = delta["digest"].clone();
    assert_eq!(read(&c, &a, "get_timeline").unwrap()["unchanged"], true);
    board.events[2].rank = Some(40);
    board.save(&c).unwrap();
    let sorted = read(&c, &a, "get_timeline").unwrap();
    assert_eq!(sorted["items"].as_array().unwrap().len(), 8);
    assert_eq!(sorted["items"][7]["title"], "新名称");
}

#[test]
fn conflict_hints_only_compare_dates_within_one_clock() {
    let c = fixture();
    let mut board = Board::default();
    let clock = apply(
        &c,
        &mut board,
        &json!({"type":"clock","name":"现代","mode":"day"}),
    )
    .unwrap();
    let other = apply(
        &c,
        &mut board,
        &json!({"type":"clock","name":"过去","mode":"day"}),
    )
    .unwrap();
    let a = write(
        &c,
        &mut board,
        json!({"title":"入职","timelineId":clock,"start":"7"}),
    );
    for (id, expected) in [(&clock, true), (&other, false)] {
        let event = write(
            &c,
            &mut board,
            json!({"title":"离开","timelineId":id,"start":"2","relations":[{"target":a,"kind":"after"}]}),
        );
        assert_eq!(board.get(&event).unwrap().time_conflict(&board), expected);
    }
}

#[test]
fn candidate_order_matches_desktop_and_survives_confirmation_and_pagination() {
    let c = fixture();
    let mut b = Board::default();
    let day = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"旅店","mode":"day"}),
    )
    .unwrap();
    let date = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"日历","mode":"date"}),
    )
    .unwrap();
    let anchor = write(&c, &mut b, json!({"title":"登塔","rank":2}));
    b.save(&c).unwrap();
    let items = json!({"items":[
        {"title":"归港","rank":4},
        {"title":"十天","timelineId":day,"start":"10"},
        {"title":"明年","timelineId":date,"start":"2027-01-01"},
        {"title":"摇铃","rank":1,"relations":[{"kind":"after","target":anchor}]},
        {"title":"约定","rank":3,"relations":[{"kind":"before","target":anchor}]},
        {"title":"二天","timelineId":day,"start":"2"},
        {"title":"今年","timelineId":date,"start":"2026-12-31"}
    ]});
    let sent = propose(&c, &items, false).unwrap();
    let mut b = Board::load(&c).unwrap();
    let before = snapshot(&c).unwrap();
    let view = display(&c, &b, String::new()).unwrap();
    let expected = ["约定", "摇铃", "归港", "二天", "十天", "今年", "明年"];
    for name in ["list_events", "get_timeline"] {
        let response = read(&c, &json!({"status":"candidate","maxTokens":6000}), name).unwrap();
        for (i, t) in expected.iter().enumerate() {
            assert_eq!(response["items"][i]["title"], *t);
            assert_eq!(view["pending"][i]["event"]["title"], *t);
        }
        let page = read(
            &c,
            &json!({"status":"candidate","timelineId":day,"limit":1}),
            name,
        )
        .unwrap();
        assert_eq!(page["items"][0]["title"], "二天");
        assert_eq!(page["nextOffset"], 1);
        assert_eq!(read(&c, &json!({}), name).unwrap()["total"], 1);
    }
    assert_eq!(before, snapshot(&c).unwrap());
    for p in sent.as_array().unwrap() {
        apply(&c, &mut b, &json!({"type":"accept","id":p["proposalId"]})).unwrap();
    }
    let after: Vec<_> = b
        .ordered()
        .unwrap()
        .iter()
        .filter(|e| e.id != anchor)
        .map(|e| e.title.as_str())
        .collect();
    assert_eq!(after, expected);
}

#[test]
fn multiple_proposals_for_one_event_stay_individually_reviewable() {
    let c = fixture();
    let mut b = Board::default();
    let id = write(&c, &mut b, json!({"title":"旧案","rank":1}));
    let rev = b.get(&id).unwrap().revision();
    b.save(&c).unwrap();
    propose(
        &c,
        &json!({"items":[
            {"eventId":id,"expectedRevision":rev,"title":"后案","rank":8},
            {"eventId":id,"expectedRevision":rev,"title":"前案","rank":2}
        ]}),
        false,
    )
    .unwrap();
    let v = display(&c, &Board::load(&c).unwrap(), String::new()).unwrap();
    assert_eq!(v["pending"][0]["event"]["title"], "前案");
    assert_eq!(v["pending"][1]["event"]["title"], "后案");
    assert_ne!(v["pending"][0]["id"], v["pending"][1]["id"]);
    assert_eq!(v["events"][0]["title"], "旧案");
}

#[test]
fn bad_filters_report_the_field_and_allowed_values_before_querying() {
    for name in ["list_events", "get_timeline"] {
        for (field, choices) in [("importance", IMPORTANCE), ("progress", PROGRESS)] {
            let schema = &super::super::tools()
                .iter()
                .find(|t| t.name == name)
                .unwrap()
                .input_schema;
            assert_eq!(schema["properties"][field]["enum"], json!(choices));
            for value in ["", "unknown", "错误值"] {
                let error =
                    execute(name, &json!({"projectId":"unused",(field):value})).unwrap_err();
                assert!(
                    error.starts_with("INVALID_ARGUMENT:") && error.contains(field),
                    "{error}"
                );
                for choice in choices {
                    assert!(error.contains(choice), "{error}");
                }
            }
        }
    }
}

#[test]
fn bound_participants_and_places_validate_and_follow_document_identity() {
    let c = fixture();
    let mut b = Board::default();
    for (id, base) in [("p", "character"), ("g", "group"), ("l", "place")] {
        c.execute(
            "INSERT INTO documents(id,title,kind) VALUES(?1,?1,'setting')",
            [id],
        )
        .unwrap();
        let profile = serde_json::from_value(json!({"base":base,"summary":"简介"})).unwrap();
        crate::setting::save(&c, id, "setting", id, Some(&profile), true).unwrap();
    }
    for ids in [
        json!(["a"]),
        json!(["l"]),
        json!(["unknown"]),
        json!(["g", "p"]),
    ] {
        assert!(prepare(
            &c,
            &b,
            &json!({"title":"抵达","people":["甲"],"participantIds":ids}),
            false
        )
        .is_err());
    }
    let id = write(
        &c,
        &mut b,
        json!({"title":"抵达","people":["父亲","渔民","旅客"],"participantIds":["p","g",""],"place":"海边","placeId":"l"}),
    );
    let old = b.get(&id).unwrap();
    assert!(prepare(
        &c,
        &b,
        &json!({"eventId":id,"expectedRevision":old.revision(),"people":["另一人"]}),
        false
    )
    .is_err());
    b.save(&c).unwrap();
    let before = b.dependencies(&c).unwrap();
    c.execute("UPDATE documents SET title='新名' WHERE id='p'", [])
        .unwrap();
    assert_ne!(before["g"], b.dependencies(&c).unwrap()["g"]);
    for filter in [json!({"participantId":"p"}), json!({"placeId":"l"})] {
        assert_eq!(read(&c, &filter, "get_timeline").unwrap()["total"], 1);
    }
    for name in ["list_events", "get_timeline"] {
        assert_eq!(
            read(&c, &json!({"participantId":"g","placeId":"l"}), name).unwrap()["total"],
            1
        );
        assert_eq!(
            read(&c, &json!({"participantId":"p","person":"未参与"}), name).unwrap()["total"],
            0
        );
        for status in ["confirmed", "candidate"] {
            for (field, value) in [
                ("participantId", "l"),
                ("participantId", "missing"),
                ("participantId", ""),
                ("participantId", "a"),
                ("placeId", "p"),
                ("placeId", "g"),
                ("placeId", "missing"),
                ("placeId", " "),
                ("documentId", "unknown"),
                ("eventId", "unknown"),
                ("timelineId", "unknown"),
                ("parentId", "unknown"),
            ] {
                let error = read(
                    &c,
                    &json!({(field):value,"status":status,"offset":99}),
                    name,
                )
                .unwrap_err();
                assert!(
                    error.starts_with("INVALID_ARGUMENT:") && error.contains(field),
                    "{error}"
                );
            }
        }
    }
    for target in ["p", "g", "l"] {
        let out = read(&c, &json!({"documentId":target}), "get_timeline").unwrap();
        assert_eq!(out["items"][0]["participantIds"], json!(["p", "g", ""]));
        assert_eq!(out["items"][0]["people"][0], "父亲");
        assert_eq!(out["items"][0]["placeId"], "l");
        assert!(b.dependencies(&c).unwrap().contains_key(target));
    }
}

#[test]
fn timeline_ids_are_checked_against_the_project_before_status_and_paging() {
    let c = fixture();
    let mut b = Board::default();
    let parent = write(&c, &mut b, json!({"title":"起航"}));
    b.save(&c).unwrap();
    let candidates = propose(
        &c,
        &json!({"items":[{"title":"登船","parentId":parent}]}),
        false,
    )
    .unwrap();
    let event = &candidates[0]["eventId"];
    for name in ["get_timeline", "list_events"] {
        let filters =
            json!({"eventId":event,"status":"candidate","parentId":parent,"timelineId":"main"});
        assert_eq!(read(&c, &filters, name).unwrap()["total"], 1);
        assert_eq!(
            read(&c, &json!({"eventId":event}), name).unwrap()["total"],
            0
        );
        assert_eq!(read(&c, &json!({"parentId":""}), name).unwrap()["total"], 1);
        assert_eq!(
            read(&c, &json!({"documentId":"a"}), name).unwrap()["total"],
            0
        );
        assert!(
            read(&c, &json!({"eventId":candidates[0]["proposalId"]}), name)
                .unwrap_err()
                .contains("eventId")
        );
    }
}
