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

    // Rechecking a linked memory must preserve the ID used by the timeline.
    let c = store::open_database(&copy.id).unwrap();
    c.execute("UPDATE documents SET title='离开之后' WHERE id=?1", [&a.id])
        .unwrap();
    let stale = memory::stale_memories(copy.id.clone(), Some(vec![a.id.clone()])).unwrap();
    assert!(stale
        .iter()
        .any(|x| x["id"] == m["id"] && x["kind"] == "event"));
    let lib = memory::project_library(copy.id.clone()).unwrap();
    let confirm = |rev: &str| {
        memory::save_library(
            copy.id.clone(),
            string(&lib, "revision").unwrap().into(),
            json!({"type":"confirmSource","id":m["id"],"sourceRevision":rev}),
        )
    };
    assert!(confirm("old").is_err());
    let checked = confirm(&Source::load(&c, &a.id).unwrap().unwrap().revision).unwrap();
    let row = checked["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["id"] == m["id"])
        .unwrap();
    assert_eq!(row["sourceState"], "current");
    assert_eq!(row["event"]["eventId"], b["selected"]);
    assert_eq!(row["text"], m["text"]);
    assert!(!memory::stale_memories(copy.id.clone(), None)
        .unwrap()
        .iter()
        .any(|x| x["id"] == m["id"]));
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

#[test]
fn time_switches_are_per_clock_and_cross_only_continuous_chapters() {
    let c = fixture();
    let mut board = Board {
        direct_anchors: true,
        ..Default::default()
    };
    apply(&c,&mut board,&json!({"type":"clock","id":"main","name":"旅店","mode":"day","periods":["清晨","午后"],"color":"green"})).unwrap();
    let line = apply(
        &c,
        &mut board,
        &json!({"type":"clock","name":"故乡","mode":"day"}),
    )
    .unwrap();
    board.save(&c).unwrap();
    let doc = |mode: &str| json!({"type":"doc","attrs":{"timeMode":mode},"content":[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"bold"}],"text":"🐦故事发生在这里"}]}]});
    c.execute("DELETE FROM documents", []).unwrap();
    for (i, (id, mode)) in [
        ("3", "continuous"),
        ("side", "independent"),
        ("4", "continuous"),
        ("5", "continuous"),
        ("6", "reset"),
        ("7", "continuous"),
    ]
    .iter()
    .enumerate()
    {
        c.execute(
            "INSERT INTO documents(id,kind,title,content,sort_order) VALUES(?1,'body',?1,?2,?3)",
            rusqlite::params![id, doc(mode).to_string(), i as i64],
        )
        .unwrap();
    }
    let request = |id: &str, items: Value| json!({"documentId":id,"expectedRevision":Source::load(&c,id).unwrap().unwrap().revision,"items":items});
    let submit = |id: &str, items: Value| time::propose(&c, &request(id, items), true);
    let result=submit("3",json!([{"timelineId":"main","value":"60","offset":0},{"timelineId":line,"value":"1","offset":0},{"timelineId":"main","value":"5","offset":1,"detail":"清晨"}])).unwrap();
    let start = &result["anchorIds"][2];
    submit("side", json!([{"timelineId":"main","value":"99"}])).unwrap();
    submit("4",json!([{"timelineId":line,"value":"2","offset":2},{"timelineId":"main","endOf":start,"offset":4}])).unwrap();
    let query = |id: &str, a: Value| time::query(&c, id, &doc("continuous"), &a).unwrap();
    let result = query("4", json!({"endOffset":6}));
    let rows = result["segments"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    let label = |r: &Value, id: &str| {
        r["times"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["timelineId"] == id)
            .unwrap()["label"]
            .clone()
    };
    assert_eq!(label(&rows[0], "main"), "第 5 天 · 清晨");
    assert_eq!(label(&rows[0], &line), "第 1 天");
    assert_eq!(label(&rows[1], &line), "第 2 天");
    assert_eq!(label(&rows[2], "main"), "第 60 天");
    assert_eq!(label(&rows[2], &line), "第 2 天");
    assert_eq!(
        rows[2]["times"],
        query("5", json!({}))["segments"][0]["times"]
    );
    assert_eq!(query("7", json!({}))["segments"][0]["times"], json!([]));
    assert_eq!(
        query("4", json!({"timelineId":line,"endOffset":6}))["segments"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert!(submit("4", json!([{"timelineId":"main","value":"8","offset":1}])).is_err());
    assert!(submit("4", json!([{"timelineId":line,"endOf":start,"offset":6}])).is_err());
    assert!(submit(
        "5",
        json!([{"timelineId":"main","value":"4","detail":"24:61"}])
    )
    .is_err());
    assert!(submit(
        "5",
        json!([{"timelineId":"main","value":"4","detail":"凌晨"}])
    )
    .is_err());
    assert!(submit("5", json!([{"timelineId":"main","value":"4","offset":77}])).is_err());
    for id in ["4", "5", "6", "7", "side"] {
        reviews::submit(&c,&json!({"items":[{"documentId":id,"sourceRevision":Source::load(&c,id).unwrap().unwrap().revision,"completed":true}]})).unwrap();
    }
    let state = |id: &str| {
        reviews::read(&c, &json!({"documentId":id}), "get_review_context").unwrap()["documents"][0]
            ["state"]
            .clone()
    };
    assert_eq!(state("4"), "current");
    for excerpt in ["故事", "这里"] {
        reviews::submit(&c,&json!({"items":[{"documentId":"4","sourceRevision":Source::load(&c,"4").unwrap().unwrap().revision,"completed":true,"excerpt":excerpt}]})).unwrap();
    }
    let selection = |q: &str| {
        reviews::read(
            &c,
            &json!({"documentId":"4","excerpt":q}),
            "get_review_context",
        )
        .unwrap()["documents"][0]["state"]
            .clone()
    };
    // Editing the source of the flashback changes chapter 4 but not chapter 5 after restoration.
    let d = super::super::reads::lookup(&c, "3").unwrap().unwrap();
    let mut content = doc::parse(&d.content);
    let nodes = content["content"][0]["content"].as_array_mut().unwrap();
    nodes
        .iter_mut()
        .find(|n| n["attrs"]["stamp"]["id"] == *start)
        .unwrap()["attrs"]["stamp"]["value"] = json!("6");
    c.execute(
        "UPDATE documents SET content=?1 WHERE id='3'",
        [content.to_string()],
    )
    .unwrap();
    assert_eq!(state("4"), "recheck");
    assert_eq!(selection("故事"), "recheck");
    assert_eq!(selection("这里"), "current");
    for id in ["5", "6", "7", "side"] {
        assert_eq!(state(id), "current")
    }
}

pub(crate) fn exercise_time(id: &str) {
    let set = |p: &str| {
        crate::mcp::runtime()
            .lock()
            .settings
            .projects
            .insert(id.into(), p.into());
    };
    let mut d = store::create_document(id.into(), "时间节点".into(), "body".into(), None).unwrap();
    d.content=json!({"type":"doc","attrs":{"timeMode":"reset"},"content":[{"type":"paragraph","content":[{"type":"text","marks":[{"type":"bold"}],"text":"🐦他们再次见面。"}]}]}).to_string();
    store::save_document(id.into(), d.clone()).unwrap();
    let saved = || {
        super::super::reads::lookup(&store::open_database(id).unwrap(), &d.id)
            .unwrap()
            .unwrap()
    };
    let save = |action: Value| {
        let board = project_timeline(id.into()).unwrap();
        save_timeline(
            id.into(),
            string(&board, "revision").unwrap().into(),
            action,
        )
    };
    let event = save(json!({"type":"save","event":{"title":"初见","start":"清晨"}})).unwrap()
        ["selected"]
        .clone();
    let req = || json!({"projectId":id,"documentId":d.id,"operationId":uuid(),"expectedRevision":saved().revision,"items":[{"timelineId":"main","eventId":event,"blockIndex":0,"offset":1,"endOffset":5,"phase":"after","detail":"08:30"}]});
    let tool = "propose_time_anchors";
    set("read");
    assert!(execute(tool, &req())
        .unwrap_err()
        .starts_with("PERMISSION_DENIED"));
    set("write");
    let rejected = execute(tool, &req()).unwrap();
    assert_eq!(rejected["time"]["status"], "candidate");
    save(json!({"type":"rejectAnchors","id":rejected["time"]["proposalId"]})).unwrap();
    save(json!({"type":"directAnchors","enabled":true})).unwrap();
    set("suggest");
    let a = req();
    let sent = execute(tool, &a).unwrap();
    assert_eq!(sent["time"]["status"], "candidate");
    assert_eq!(execute(tool, &a).unwrap(), sent);
    assert!(!saved().content.contains("timeAnchor"));
    let pending = execute(tool, &req()).unwrap();
    save(json!({"type":"acceptAnchors","id":sent["time"]["proposalId"]})).unwrap();
    assert!(
        save(json!({"type":"acceptAnchors","id":pending["time"]["proposalId"]}))
            .unwrap_err()
            .contains("VERSION_CONFLICT")
    );
    save(json!({"type":"rejectAnchors","id":pending["time"]["proposalId"]})).unwrap();
    set("write");
    let body = execute(
        "read_document",
        &json!({"projectId":id,"documentId":d.id,"mode":"semantic","time":{"endOffset":8}}),
    )
    .unwrap();
    assert_eq!(body["blocks"][0], "🐦他们再次见面。");
    assert_eq!(body["timeMode"], "reset");
    assert_eq!(body["refs"][0]["offset"], 1);
    assert_eq!(body["refs"][1]["endOf"], body["refs"][0]["anchorId"]);
    assert_eq!(
        body["time"]["segments"][1]["times"][0]["label"],
        "清晨 · 初见 · 发生后 · 08:30"
    );
    assert_eq!(body["time"]["segments"][2]["times"], json!([]));
    let ctx = execute(
        "get_context",
        &json!({"projectId":id,"time":{"documentId":d.id,"endOffset":8}}),
    )
    .unwrap();
    assert_eq!(ctx["time"], body["time"]);
    let batch = execute(
        "read_documents",
        &json!({"projectId":id,"documents":[{"documentId":d.id,"time":{"endOffset":8}}]}),
    )
    .unwrap();
    assert_eq!(batch["items"][0]["refs"], body["refs"]);
    assert_eq!(batch["items"][0]["time"], body["time"]);
    let reversed = execute("get_timeline", &json!({"projectId":id,"eventId":event})).unwrap();
    assert_eq!(reversed["items"][0]["timeAnchors"][0]["documentId"], d.id);
    for tool in ["get_timeline", "list_events"] {
        let by_doc = execute(tool, &json!({"projectId":id,"documentId":d.id})).unwrap();
        assert_eq!(by_doc["total"], 1);
        assert_eq!(by_doc["items"][0]["eventId"], event);
        assert_eq!(by_doc["items"][0]["timeAnchorsCount"], 1);
        assert!(by_doc["items"][0].get("sourcesCount").is_none());
    }
    let before = saved();
    let attempt = json!({"projectId":id,"documentId":d.id,"operationId":uuid(),"expectedRevision":before.revision,"edits":[{"index":0,"deleteCount":1,"blocks":[{"type":"paragraph"}]}]});
    assert!(execute("edit_document", &attempt)
        .unwrap_err()
        .contains("protected time anchor"));
    let mut direct = req();
    direct["items"] = json!([{"timelineId":"main","value":"傍晚","blockIndex":0,"offset":6}]);
    assert_eq!(
        execute(tool, &direct).unwrap()["time"]["status"],
        "confirmed"
    );
    assert_ne!(before.revision, saved().revision);
    execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":uuid(),"restoreId":direct["operationId"]}),
    )
    .unwrap();
    assert_eq!(before.content, saved().content);
    let copy = store::import_project(store::create_auto_backup(id.into(), 3).unwrap()).unwrap();
    let restored = store::list_documents(copy.id)
        .unwrap()
        .into_iter()
        .find(|x| x.id == d.id)
        .unwrap();
    assert_eq!(restored.content, before.content);
    let cursor = execute("get_changes", &json!({"projectId":id})).unwrap()["cursor"].clone();
    save(json!({"type":"delete","id":event})).unwrap();
    let delta = execute("get_changes", &json!({"projectId":id,"cursor":cursor})).unwrap();
    let changed = delta["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == d.id)
        .unwrap();
    assert_eq!(changed["changes"], json!(["timeContextChanged"]));
    assert_eq!(changed["timeContextChanged"], true);
    let stale = execute(
        "get_context",
        &json!({"projectId":id,"time":{"documentId":d.id,"offset":3}}),
    )
    .unwrap();
    assert_eq!(stale["time"]["segments"][0]["times"][0]["uncertain"], true);
    save(json!({"type":"directAnchors","enabled":false})).unwrap();

    let next = store::create_document(id.into(), "后文".into(), "body".into(), None).unwrap();
    for bad in [
        json!({"offset":-1}),
        json!({"offset":100}),
        json!({"unknown":1}),
        json!(null),
    ] {
        let request = json!({"projectId":id,"documents":[{"documentId":d.id,"time":bad},{"documentId":next.id}]});
        let result = execute("read_documents", &request).unwrap();
        assert_eq!(result["items"][0]["error"], "INVALID_ARGUMENT");
        assert_eq!(result["items"][1]["id"], next.id);
        assert!(result["items"][1].get("error").is_none());
        assert!(execute(
            "read_document",
            &json!({"projectId":id,"documentId":d.id,"time":bad})
        )
        .unwrap_err()
        .starts_with("INVALID_ARGUMENT"));
    }
    for bad_request in [
        json!({"documentId":d.id,"time":{},"offset":-1}),
        json!({"documentId":d.id,"time":{},"unexpected":true}),
    ] {
        assert!(execute(
            "read_documents",
            &json!({"projectId":id,"documents":[bad_request]})
        )
        .unwrap_err()
        .starts_with("INVALID_ARGUMENT"));
    }
}

#[test]
fn document_filter_includes_only_explicit_time_references_and_keeps_sources_distinct() {
    let c = fixture();
    let mut b = Board {
        direct_anchors: true,
        ..Board::default()
    };
    let event = write(
        &c,
        &mut b,
        json!({"title":"第三声钟响，渔船归港","sources":[source(&c)]}),
    );
    b.save(&c).unwrap();
    for id in ["a", "b"] {
        let revision = Source::load(&c, id).unwrap().unwrap().revision;
        time::propose(
            &c,
            &json!({"documentId":id,"expectedRevision":revision,"items":[
                {"timelineId":"main","blockIndex":0,"offset":0,"eventId":event},
                {"timelineId":"main","blockIndex":0,"offset":2,"eventId":event,"phase":"after"}
            ]}),
            true,
        )
        .unwrap();
    }
    c.execute("INSERT INTO documents(id,kind,title,content,sort_order) VALUES('c','body','后文','此处只有继承时间',3)",[]).unwrap();
    for name in ["get_timeline", "list_events"] {
        for arg in [
            json!({"documentId":"b"}),
            json!({"documentId":"b","eventId":event}),
            json!({"documentId":"a"}),
        ] {
            let reply = read(&c, &arg, name).unwrap();
            assert_eq!(reply["total"], 1);
            let item = &reply["items"][0];
            assert_eq!(item["eventId"], event);
            assert_eq!(item["timeAnchorsCount"], 2);
            assert_eq!(item["sourcesCount"], 1);
            if name == "get_timeline" {
                let anchors = item["timeAnchors"].as_array().unwrap();
                assert_eq!(anchors.len(), 2);
                assert!(anchors.iter().all(|a| a["documentId"] == arg["documentId"]));
            }
        }
        assert_eq!(
            read(&c, &json!({"documentId":"c"}), name).unwrap()["total"],
            0
        );
        assert_eq!(
            read(&c, &json!({"documentId":"b","person":"其他人"}), name).unwrap()["total"],
            0
        );
    }
    assert_eq!(
        read(&c, &json!({"eventId":event}), "get_timeline").unwrap()["items"][0]["timeAnchors"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
}

#[test]
fn restored_clock_can_end_in_the_next_chapter_without_affecting_another_clock() {
    let c = fixture();
    let mut board = Board {
        direct_anchors: true,
        ..Default::default()
    };
    let home = apply(
        &c,
        &mut board,
        &json!({"type":"clock","name":"测试","mode":"free"}),
    )
    .unwrap();
    board.save(&c).unwrap();
    c.execute("UPDATE documents SET sort_order=2 WHERE id='b'", [])
        .unwrap();
    let submit = |id: &str, items: Value| {
        time::propose(
            &c,
            &json!({
                "documentId":id,"expectedRevision":Source::load(&c,id).unwrap().unwrap().revision,"items":items
            }),
            true,
        )
    };
    let result = submit(
        "a",
        json!([
            {"timelineId":"main","value":"旅店第60天","detail":"21:30"},
            {"timelineId":home,"value":"故乡第1天","detail":"06:00"},
            {"timelineId":home,"value":"回忆","offset":1,"endOffset":4}
        ]),
    )
    .unwrap();
    assert!(submit(
        "a",
        json!([{"timelineId":home,"value":"嵌套","offset":2,"endOffset":3}])
    )
    .is_err());
    let origin = &result["anchorIds"][1];
    let at = |offset: usize| {
        let d = super::super::reads::lookup(&c, "b").unwrap().unwrap();
        time::query(&c, "b", &doc::parse(&d.content), &json!({"offset":offset})).unwrap()
            ["segments"][0]["times"]
            .clone()
    };
    let before = at(0);
    assert_eq!(before.as_array().unwrap().len(), 2);
    assert!(before
        .as_array()
        .unwrap()
        .iter()
        .any(|t| t["anchorId"] == *origin && t["sourceDocumentId"] == "a"));
    submit("b", json!([{"timelineId":home,"endOf":origin,"offset":1}])).unwrap();
    assert_eq!(at(0), before);
    let after = at(1);
    assert_eq!(after.as_array().unwrap().len(), 1);
    assert_eq!(after[0]["label"], "旅店第60天 · 21:30");
    assert!(submit("b", json!([{"timelineId":home,"endOf":origin,"offset":2}])).is_err());
    assert_eq!(at(2), after);
}
