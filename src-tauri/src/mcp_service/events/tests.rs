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
fn preview_rechecks_only_cited_documents_before_applying_an_event() {
    let c = fixture();
    let mut b = Board::default();
    let id = write(&c, &mut b, json!({"title":"告别","people":["甲"]}));
    let rev = b.get(&id).unwrap().revision();
    let mut action = json!({
        "type":"save", "event":{"eventId":id, "expectedRevision":rev, "title":"告别","people":["乙"]},
        "expectedImpactDocuments":{"a":source(&c)["sourceRevision"]}
    });
    let original = json!(b);
    c.execute("UPDATE documents SET content='新的证词' WHERE id='a'", []).unwrap();
    assert!(apply(&c, &mut b, &action).unwrap_err().contains("VERSION_CONFLICT"));
    assert_eq!(json!(b), original);
    action["expectedImpactDocuments"]["a"] = source(&c)["sourceRevision"].clone();
    c.execute("UPDATE documents SET content='无关改动' WHERE id='b'", []).unwrap();
    apply(&c, &mut b, &action).unwrap();
    assert_eq!(b.get(&id).unwrap().people, vec!["乙"]);
    c.execute("DELETE FROM documents WHERE id='a'", []).unwrap();
    action["event"]["expectedRevision"] = json!(b.get(&id).unwrap().revision());
    assert!(apply(&c, &mut b, &action).unwrap_err().contains("预览中的资料"));
}
#[test]
fn preview_rechecks_the_inherited_clock_and_new_links_inside_the_write() {
    let c = fixture();
    let mut b = Board::default();
    let id = write(&c, &mut b, json!({"title":"告知"}));
    let mark = |event: &str| json!({"id":"time","timelineId":"main","eventId":event,"phase":"after"});
    let chapter = |stamp: Value| json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"timeAnchor","attrs":{"stamp":stamp}}, {"type":"text","text":"证词"}
    ]}]}).to_string();
    c.execute("UPDATE documents SET content=?1 WHERE id='a'", [chapter(mark("witness"))]).unwrap();
    c.execute("INSERT INTO documents(id,kind,title,content,sort_order) VALUES('c','body','回忆','昨日',2),('d','body','尾声','今日',3)", []).unwrap();
    let action = json!({
        "type":"save", "event":{"eventId":id, "expectedRevision":b.get(&id).unwrap().revision(), "title":"告知修改"},
        "expectedImpactDocuments":{"a":source(&c)["sourceRevision"]},
        "expectedImpactIndex":{"eventId":id,"lines":["main"],"recalls":["c"],"peers":{"main":["peer"]},
            "allAnchors":false,"flags":[],"links":[],"pages":[
                ["a","continuous",{"kind":"common"},[[mark("witness"),null]]],
                ["c","continuous",{"kind":"common"},[]]
            ]}
    });
    let original = json!(b);
    for content in [
        chapter(mark(&id)),
        chapter(mark("other")),
        json!({"type":"doc","attrs":{"timeMode":"reset"},"content":[]}).to_string(),
    ] {
        c.execute("UPDATE documents SET content=?1 WHERE id='b'", [content]).unwrap();
        assert!(apply(&c, &mut b, &action).unwrap_err().contains("VERSION_CONFLICT"));
        assert_eq!(json!(b), original);
    }
    c.execute("UPDATE documents SET content='普通改稿' WHERE id='b'", []).unwrap();
    c.execute("UPDATE documents SET sort_order=-1 WHERE id='c'", []).unwrap();
    assert!(apply(&c, &mut b, &action).unwrap_err().contains("VERSION_CONFLICT"));
    c.execute("UPDATE documents SET sort_order=2 WHERE id='c'", []).unwrap();
    for event in [&id[..], "peer"] {
        c.execute("UPDATE documents SET content=?1 WHERE id='d'", [chapter(mark(event))]).unwrap();
        assert!(apply(&c, &mut b, &action).unwrap_err().contains("VERSION_CONFLICT"));
    }
    c.execute("UPDATE documents SET content=?1 WHERE id='d'", [chapter(mark("other"))]).unwrap();
    let flag = |event: &str| json!({"type":"doc","content":[{"type":"flagPlan",
        "attrs":{"id":"key","phase":"setup","eventId":event}}]}).to_string();
    c.execute("INSERT INTO documents(id,kind,title,content) VALUES('key','flag','旧钥匙',?1)", [flag(&id)]).unwrap();
    assert!(apply(&c, &mut b, &action).unwrap_err().contains("VERSION_CONFLICT"));
    c.execute("UPDATE documents SET content=?1 WHERE id='key'", [flag("other")]).unwrap();
    apply(&c, &mut b, &action).unwrap();
    assert_eq!(b.get(&id).unwrap().title, "告知修改");
}
#[test]
fn preview_rechecks_scene_plans_and_event_scopes_on_unrelated_chapters() {
    let mut c = fixture();
    let mut b = Board::default();
    let id = write(&c, &mut b, json!({"title":"信号"}));
    b.save(&c).unwrap();
    let mut action = json!({
        "type":"save","event":{"eventId":id,"expectedRevision":b.get(&id).unwrap().revision(),"title":"新信号"},
        "expectedImpactDocuments":{},
        "expectedImpactIndex":{"eventId":id,"lines":["main"],"recalls":[],"peers":{},
            "allAnchors":false,"flags":[],"links":[],"pages":[]}
    });
    let scope = json!({"kind":"event","id":id});
    let block = |n: Value| json!({"type":"doc","content":[n]});
    for tree in [
        block(json!({"type":"paragraph","attrs":{"sceneBoundary":{"id":"s","events":[id]}}})),
        json!({"type":"doc","attrs":{"storyScope":scope},"content":[{"type":"paragraph"}]}),
        block(json!({"type":"paragraph","attrs":{"sceneBoundary":{"id":"s","storyScope":scope}}})),
        block(json!({"type":"paragraph","content":[{"type":"text","text":"灯亮了。",
            "marks":[{"type":"storyRoute","attrs":{"storyScope":scope}}]}]})),
        block(json!({"type":"image","attrs":{"storyScope":scope}})),
        block(json!({"type":"horizontalRule","attrs":{"storyScope":scope}})),
    ] {
        c.execute("UPDATE documents SET content=?1 WHERE id='a'", [tree.to_string()]).unwrap();
        let tx = c.transaction().unwrap();
        let mut current = Board::load(&tx).unwrap();
        assert!(apply(&tx, &mut current, &action).unwrap_err().contains("VERSION_CONFLICT"));
        assert_eq!(current.get(&id).unwrap().title, "信号");
        tx.rollback().unwrap();
    }
    let unrelated = block(json!({"type":"paragraph","attrs":{"sceneBoundary":{"id":"s","events":["other"]}},
        "content":[{"type":"text","text":id}]}));
    c.execute("UPDATE documents SET content=?1 WHERE id='b'", [unrelated.to_string()]).unwrap();
    action["expectedImpactIndex"]["links"] = json!(["a"]);
    action["expectedImpactDocuments"]["a"] = source(&c)["sourceRevision"].clone();
    let tx = c.transaction().unwrap();
    let mut current = Board::load(&tx).unwrap();
    apply(&tx, &mut current, &action).unwrap();
    current.save(&tx).unwrap();
    tx.commit().unwrap();
    assert_eq!(Board::load(&c).unwrap().get(&id).unwrap().title, "新信号");
}
#[test]
fn preview_guards_secondary_anchors_when_detaching_incoming_relations_or_discarding() {
    for detach in [true, false] {
        let mut c = fixture();
        let mut b = Board::default();
        let line = apply(&c, &mut b, &json!({"type":"clock","name":"次线","mode":"day"})).unwrap();
        let signal = write(&c, &mut b, json!({"title":"发出信号","schedules":[
            {"timelineId":"main","start":"早晨"},{"timelineId":line,"start":"2"}]}));
        let light = write(&c, &mut b, json!({"title":"举灯","relations":[{"kind":"same","target":signal}],
            "schedules":[{"timelineId":"main","position":"waiting"},{"timelineId":line,"position":"waiting"}]}));
        b.save(&c).unwrap();
        let times = planning::SimultaneousTimes::new(&b);
        assert_eq!(times.from(b.get(&light).unwrap(), &line), Some(signal.as_str()));
        let main = if detach { json!({"timelineId":"main","position":"waiting"}) }
            else { json!({"timelineId":"main","start":"傍晚"}) };
        let mut action = json!({
            "type":"save","detachSame":detach,
            "event":{"eventId":signal,"expectedRevision":b.get(&signal).unwrap().revision(),
                "progress":if detach {"written"} else {"discarded"},
                "schedules":[main,{"timelineId":line,"start":"2"}]},
            "expectedImpactDocuments":{},
            "expectedImpactIndex":{"eventId":signal,"lines":[],"allAnchors":false,
                "recalls":[],"flags":[],"links":[],"peers":{"main":[light],(line.clone()):[light]},"pages":[]}
        });
        let stamp = json!({"id":"late","timelineId":line,"eventId":if detach {&light} else {&signal}});
        let body = json!({"type":"doc","content":[{"type":"paragraph","content":[
            {"type":"timeAnchor","attrs":{"stamp":stamp}},{"type":"text","text":"灯亮了。"}
        ]}]});
        c.execute("UPDATE documents SET content=?1 WHERE id='a'", [body.to_string()]).unwrap();
        let tx = c.transaction().unwrap();
        let mut current = Board::load(&tx).unwrap();
        assert!(apply(&tx, &mut current, &action).unwrap_err().contains("VERSION_CONFLICT"));
        assert_eq!(json!(current), json!(b));
        tx.rollback().unwrap();

        action["expectedImpactIndex"]["pages"] = json!([["a","continuous",{"kind":"common"},[[stamp,null]]]]);
        action["expectedImpactDocuments"]["a"] = source(&c)["sourceRevision"].clone();
        let tx = c.transaction().unwrap();
        let mut current = Board::load(&tx).unwrap();
        apply(&tx, &mut current, &action).unwrap();
        current.save(&tx).unwrap();
        tx.commit().unwrap();
        let saved = Board::load(&c).unwrap();
        let peer = saved.get(&light).unwrap();
        assert!(planning::SimultaneousTimes::new(&saved).from(peer, &line).is_none());
        assert_eq!(saved.get(&signal).unwrap().active(), detach);
        assert_eq!(peer.relations.is_empty(), detach);
    }
}
#[test]
fn sorting_an_inherited_time_moves_the_group_without_pinning_the_follower() {
    for position in ["first", "last", "before", "after"] {
        let c = fixture();
        let mut b = Board::default();
        let line = apply(&c, &mut b, &json!({"type":"clock","name":"主线","mode":"day"})).unwrap();
        let donor = write(&c, &mut b, json!({"title":"钟响",
            "schedules":[{"timelineId":line,"start":"3","at":"09:30"}]}));
        let follower = write(&c, &mut b, json!({"title":"捡到信",
            "schedules":[{"timelineId":"main","start":"清晨"},{"timelineId":line}],
            "relations":[{"kind":"same","target":donor}]}));
        let other = write(&c, &mut b, json!({"title":"开门",
            "schedules":[{"timelineId":line,"start":"3","at":"09:30"}]}));
        b.save(&c).unwrap();
        let mut slot = json!({"timelineId":line,"start":"","at":"","duration":"一刻钟","position":position});
        if matches!(position, "before" | "after") {
            slot["relativeTo"] = json!(other);
        }
        let draft = json!({"eventId":follower,"expectedRevision":b.get(&follower).unwrap().revision(),
            "schedules":[{"timelineId":"main","start":"清晨"},slot],
            "relations":[{"kind":"same","target":donor}],"progress":"written"});
        let preview = preview_times(&c, &doc::hash(&json!(b)), &draft, false).unwrap();
        assert_eq!(preview[&follower]["schedules"][1]["inheritedFrom"], donor);
        write(&c, &mut b, draft);
        b.save(&c).unwrap();
        b = Board::load(&c).unwrap();
        let raw = b.get(&follower).unwrap().slot(&line).unwrap();
        assert!(raw.waiting(), "{position} must leave the original date and sequence empty");
        assert_eq!(raw.duration, "一刻钟");
        assert_eq!(b.get(&follower).unwrap().start, "清晨");
        let order = titles_on(&b, &line);
        assert_eq!(order.iter().position(|s| s == "开门"), Some(if matches!(position, "before" | "first") { 2 } else { 0 }));
        let rev = b.get(&donor).unwrap().revision();
        write(&c, &mut b, json!({"eventId":donor,"expectedRevision":rev,
            "schedules":[{"timelineId":line,"start":"5","at":"11:20"}]}));
        b.save(&c).unwrap();
        let shown = display(&c, &Board::load(&c).unwrap(), follower.clone()).unwrap();
        let event = shown["events"].as_array().unwrap().iter().find(|e| e["id"] == follower).unwrap();
        assert_eq!(event["schedules"][1]["start"], "5");
        assert_eq!(event["schedules"][1]["at"], "11:20");
        assert_eq!(event["schedules"][1]["inheritedFrom"], donor);
        assert_ne!(event["timeConflict"], true);
    }
}
#[test]
fn inherited_placement_uses_the_draft_group_and_only_the_shared_clock() {
    let c = fixture();
    let mut b = Board::default();
    let date = apply(&c, &mut b, &json!({"type":"clock","name":"日期","mode":"date"})).unwrap();
    let day = apply(&c, &mut b, &json!({"type":"clock","name":"天数","mode":"day"})).unwrap();
    let first = write(&c, &mut b, json!({"title":"第一天","schedules":[{"timelineId":day,"start":"1"}]}));
    let letter = write(&c, &mut b, json!({"title":"信","schedules":[{"timelineId":date,"start":"2026-05-01"}]}));
    let relay = write(&c, &mut b, json!({"title":"传递","schedules":[{"timelineId":date}],
        "relations":[{"kind":"same","target":letter}]}));
    let bell = write(&c, &mut b, json!({"title":"钟","schedules":[{"timelineId":date,"start":"2026-05-01"}],
        "relations":[{"kind":"same","target":relay}]}));
    let rev = b.get(&letter).unwrap().revision();
    let edit = json!({"eventId":letter,"expectedRevision":rev,"schedules":[
        {"timelineId":date,"position":"last"},{"timelineId":day,"position":"before","relativeTo":first}]});
    write(&c, &mut b, edit);
    let raw = b.get(&letter).unwrap();
    assert!(raw.slot(&date).unwrap().waiting());
    assert_eq!(raw.slot(&day).unwrap().start, "1");
    assert_eq!(planning::SimultaneousTimes::new(&b).from(raw, &date), Some(bell.as_str()));
    // A manually entered date stays independent, even with the same relation.
    let rev = raw.revision();
    write(&c, &mut b, json!({"eventId":letter,"expectedRevision":rev,
        "schedules":[{"timelineId":date,"start":"2026-05-01","position":"first"}]}));
    assert_eq!(b.get(&letter).unwrap().start, "2026-05-01");
    let rev = b.get(&relay).unwrap().revision();
    assert!(prepare(&c, &b, &json!({"eventId":relay,"expectedRevision":rev,"relations":[],
        "schedules":[{"timelineId":day,"position":"first"}]}), true).is_err());
}
#[test]
fn preview_times_matches_saved_inheritance_and_conflicts_without_writing() {
    let c = fixture();
    let mut b = Board::default();
    let line = apply(&c, &mut b, &json!({"type":"clock","name":"主线","mode":"day"})).unwrap();
    let bell = write(&c, &mut b, json!({"title":"钟响","schedules":[{"timelineId":line,"start":"3"}]}));
    let same = json!([{"kind":"same","target":bell}]);
    let letter = write(&c, &mut b, json!({"title":"捡到信","relations":same,
        "schedules":[{"timelineId":line,"position":"waiting"}]}));
    b.save(&c).unwrap();
    for (start, linked, inherited, conflict) in [
        ("", false, false, false), ("6", false, false, false), ("3", true, false, false),
        ("", true, true, false), ("4", true, false, true), ("3", true, false, false),
        ("4", true, false, true), ("4", false, false, false),
    ] {
        let event = json!({"eventId":letter,"expectedRevision":b.get(&letter).unwrap().revision(),
            "schedules":[{"timelineId":line,"start":start,"end":"","duration":""}],
            "relations": if linked {same.clone()} else {json!([])}, "progress":"written"});
        let version = doc::hash(&json!(b));
        c.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(preview_times(&c, "stale", &event, false).unwrap_err().contains("VERSION_CONFLICT"));
        let preview = preview_times(&c, &version, &event, false).unwrap();
        assert_eq!(version, doc::hash(&json!(Board::load(&c).unwrap())));
        c.execute_batch("PRAGMA query_only=OFF").unwrap();
        assert_eq!(preview[&letter]["schedules"][0]["start"], if inherited { "3" } else { start });
        assert_eq!(preview[&letter]["schedules"][0]["inheritedFrom"] == bell, inherited);
        assert_eq!(preview[&letter]["timeConflict"] == true, conflict);
        assert_eq!(preview[&bell]["timeConflict"] == true, conflict);
        write(&c, &mut b, event);
        b.save(&c).unwrap();
        let shown = display(&c, &Board::load(&c).unwrap(), letter.clone()).unwrap();
        for actual in shown["events"].as_array().unwrap() {
            let proposed = &preview[actual["id"].as_str().unwrap()];
            for key in ["schedules", "timeConflict", "relations"] {
                assert_eq!(proposed[key], actual[key]);
            }
        }
    }
}
#[test]
fn preview_peer_cases_match_persisted_simultaneous_times() {
    let c = fixture();
    let mut b = Board::default();
    let day = apply(&c, &mut b, &json!({"type":"clock","name":"次线","mode":"day"})).unwrap();
    let signal = write(&c, &mut b, json!({"title":"信号","timelineId":"main","start":"早晨"}));
    let close = write(&c, &mut b, json!({"title":"关门","relations":[{"kind":"same","target":signal}],
        "schedules":[{"timelineId":"main","start":"早晨"},{"timelineId":day,"start":"1"}]}));
    let light = write(&c, &mut b, json!({"title":"举灯","relations":[{"kind":"same","target":close}],
        "schedules":[{"timelineId":day,"position":"waiting"}]}));
    for (start, conflict) in [("4", true), ("1", false), ("4", true)] {
        let rev = b.get(&signal).unwrap().revision();
        write(&c, &mut b, json!({"eventId":signal,"expectedRevision":rev,
            "schedules":[{"timelineId":"main","start":"早晨"},{"timelineId":day,"start":start}]}));
        b.save(&c).unwrap();
        b = Board::load(&c).unwrap();
        let times = planning::SimultaneousTimes::new(&b);
        let e = b.get(&light).unwrap();
        assert_eq!(times.conflict(e), conflict);
        assert_eq!(times.from(e, &day).is_none(), conflict);
    }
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
    assert_eq!(board["direct"], true);
    assert_eq!(board["directAnchors"], true);
    assert_eq!(board["world"]["direct"], true);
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
    let create = json!({"projectId":id,"operationId":uuid(),"expectedRevision":execute("get_project",&json!({"projectId":id})).unwrap()["revision"],"action":"createPlot","name":"守灯人","group":"主线","color":"teal"});
    for access in ["read", "suggest"] {
        set(access);
        assert!(execute("manage_timeline", &create)
            .unwrap_err()
            .starts_with("PERMISSION_DENIED"));
    }
    set("write");
    let created = execute("manage_timeline", &create).unwrap();
    assert_eq!(execute("manage_timeline", &create).unwrap(), created);
    let mut change = json!({"projectId":id,"operationId":uuid(),"action":"updatePlot","plotId":created["plotId"],"name":"灯塔","expectedRevision":create["expectedRevision"]});
    assert!(execute("manage_timeline", &change)
        .unwrap_err()
        .starts_with("VERSION_CONFLICT"));
    change["expectedRevision"] = created["projectRevision"].clone();
    let updated = execute("manage_timeline", &change).unwrap();
    let clock=execute("manage_timeline",&json!({"projectId":id,"operationId":uuid(),"expectedRevision":updated["projectRevision"],"action":"createTimeline","mode":"day","name":"出海","periods":["初更"]})).unwrap();
    let changed=execute("manage_timeline",&json!({"projectId":id,"operationId":uuid(),"expectedRevision":clock["projectRevision"],"action":"updateTimeline","timelineId":clock["timelineId"],"name":"出海天数"})).unwrap();
    for bad in [
        json!({"action":"deletePlot","plotId":created["plotId"]}),
        json!({"action":"createPlot","name":"灯塔"}),
        json!({"action":"updatePlot","plotId":"bad","name":"其他"}),
        json!({"action":"createTimeline","name":"另一线","group":"错误"}),
    ] {
        let mut bad = bad;
        bad["projectId"] = json!(id);
        bad["operationId"] = json!(uuid());
        bad["expectedRevision"] = changed["projectRevision"].clone();
        assert!(execute("manage_timeline", &bad).is_err());
    }
    let selected = b["selected"].clone();
    let b = project_timeline(id.into()).unwrap();
    assert_eq!(b["plots"][0]["color"], "teal");
    assert_eq!(b["plots"][0]["name"], "灯塔");
    assert_eq!(b["clocks"][1]["mode"], "day");
    assert_eq!(b["clocks"][1]["periods"][0], "初更");
    let plotted = save(
        &b,
        json!({"type":"plot","name":"归乡线","color":"teal","group":"主线"}),
    );
    let added = save(
        &plotted,
        json!({"type":"clock","name":"镇历","mode":"date"}),
    );
    let base_event = b["events"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == selected)
        .unwrap();
    let shared = json!({"projectId":id,"operationId":uuid(),"items":[{"eventId":base_event["id"],"expectedRevision":base_event["revision"],"plotIds":[plotted["selected"]],"schedules":[{"timelineId":"main","start":"当晚"},{"timelineId":added["selected"],"start":"2026-10-06","at":"20:00"}]}]});
    let updated = execute("propose_events", &shared).unwrap();
    assert_eq!(updated, execute("propose_events", &shared).unwrap());
    let subset=execute("get_timeline",&json!({"projectId":id,"timelineId":added["selected"],"plotId":plotted["selected"],"includeSchedules":true,"unplanned":false})).unwrap();
    assert_eq!(subset["total"], 1);
    assert_eq!(subset["items"][0]["start"], "2026-10-06");
    assert_eq!(subset["items"][0]["schedules"].as_array().unwrap().len(), 2);
    let refreshed = project_timeline(id.to_string()).unwrap();
    let copy = store::import_project(store::create_auto_backup(id.into(), 3).unwrap()).unwrap();
    assert_eq!(
        project_timeline(copy.id.clone()).unwrap()["events"],
        refreshed["events"]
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
    assert_eq!(row["event"]["eventId"], selected);
    assert_eq!(row["text"], m["text"]);
    assert!(!memory::stale_memories(copy.id.clone(), None)
        .unwrap()
        .iter()
        .any(|x| x["id"] == m["id"]));
    super::branches::acceptance::exercise(id);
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
fn saved_order_warnings_follow_both_endpoints_and_their_own_anchors() {
    for incoming in [true, false] {
        let c = fixture();
        let mut b = Board { direct_anchors: true, ..Board::default() };
        let day = apply(&c, &mut b, &json!({"type":"clock","name":"故事","mode":"day"})).unwrap();
        let alt = apply(&c, &mut b, &json!({"type":"clock","name":"另一时间线","mode":"day"})).unwrap();
        let slots = |start: &str, at: &str| json!([
            {"timelineId":day,"start":start,"at":at}, {"timelineId":alt,"start":"1"}
        ]);
        let letter = write(&c, &mut b, json!({"title":"捡到信","schedules":slots("1","")}));
        let bell = write(&c, &mut b, json!({"title":"钟声响起","schedules":slots("3","09:30")}));
        let (owner, target, kind) = if incoming { (&bell, &letter, "after") } else { (&letter, &bell, "before") };
        let rev = b.get(owner).unwrap().revision();
        write(&c, &mut b, json!({"eventId":owner,"expectedRevision":rev,
            "relations":[{"kind":kind,"target":target}]}));
        b.save(&c).unwrap();
        for (doc_id, id) in [("a", &letter), ("b", &bell)] {
            let revision = Source::load(&c, doc_id).unwrap().unwrap().revision;
            time::propose(&c, &json!({"documentId":doc_id,"expectedRevision":revision,"items":[
                {"timelineId":day,"blockIndex":0,"offset":0,"eventId":id},
                {"timelineId":alt,"blockIndex":0,"offset":1,"eventId":id}
            ]}), true).unwrap();
        }
        let bell_revision = b.get(&bell).unwrap().revision();
        for (start, at, conflict) in [
            ("5", "", true), ("2", "", false), ("3", "10:00", true),
            ("3", "09:30", true), ("3", "", false), ("3", "09:00", false),
        ] {
            let event = json!({"eventId":letter,"expectedRevision":b.get(&letter).unwrap().revision(),
                "schedules":slots(start, at),"relations":b.get(&letter).unwrap().relations,"progress":"written"});
            let preview = preview_times(&c, &doc::hash(&json!(b)), &event, false).unwrap();
            write(&c, &mut b, event);
            b.save(&c).unwrap();
            b = Board::load(&c).unwrap();
            assert_eq!(b.get(&bell).unwrap().revision(), bell_revision);
            let shown = display(&c, &b, letter.clone()).unwrap();
            for (doc_id, id) in [("a", &letter), ("b", &bell)] {
                let row = shown["events"].as_array().unwrap().iter().find(|v| v["id"] == *id).unwrap();
                assert_eq!(row["timeConflict"] == true, conflict, "{id} {start} {at} incoming={incoming}");
                assert_eq!(row["timeConflict"], preview[id]["timeConflict"]);
                assert_eq!(row["timeConflictLines"], if conflict { json!([day]) } else { Value::Null });
                assert_eq!(row["timeConflictLines"], preview[id]["timeConflictLines"]);
                let d = super::super::reads::lookup(&c, doc_id).unwrap().unwrap();
                let view = time::query(&c, doc_id, &doc::parse(&d.content), &json!({"offset":2})).unwrap();
                let anchors = view["segments"][0]["times"].as_array().unwrap();
                assert_eq!(anchors.len(), 2);
                for anchor in anchors {
                    assert_eq!(anchor["eventId"], *id);
                    assert_eq!(anchor["uncertain"] == true, conflict && anchor["timelineId"] == day);
                }
                for line in [&day, &alt] {
                    let list = read(&c, &json!({"eventId":id,"timelineId":line}), "get_timeline").unwrap();
                    assert_eq!(list["items"][0]["timeConflict"] == true, conflict && *line == day);
                }
            }
        }
    }
}
#[test]
fn inherited_order_warning_stops_at_the_broken_edge() {
    let c = fixture();
    let mut b = Board::default();
    let line = apply(&c, &mut b, &json!({"type":"clock","name":"日期","mode":"date"})).unwrap();
    let date = |start: &str| json!([{"timelineId":line,"start":start}]);
    let donor = write(&c, &mut b, json!({"title":"发信","schedules":date("2026-05-05")}));
    let letter = write(&c, &mut b, json!({"title":"收到信","schedules":date(""),
        "relations":[{"kind":"same","target":donor}]}));
    let bell = write(&c, &mut b, json!({"title":"钟响","schedules":date("2026-05-03"),
        "relations":[{"kind":"after","target":letter}]}));
    let gate = write(&c, &mut b, json!({"title":"开门","schedules":date("2026-05-07"),
        "relations":[{"kind":"after","target":bell}]}));
    let check = |b: &Board, expected: bool| {
        let times = planning::SimultaneousTimes::new(b);
        for (id, conflict) in [(&letter, expected), (&bell, expected), (&donor, false), (&gate, false)] {
            assert_eq!(times.conflict_on(b.get(id).unwrap(), &line), conflict);
        }
    };
    check(&b, true);
    let rev = b.get(&bell).unwrap().revision();
    write(&c, &mut b, json!({"eventId":bell,"expectedRevision":rev,"progress":"discarded"}));
    check(&b, false);
    let rev = b.get(&bell).unwrap().revision();
    write(&c, &mut b, json!({"eventId":bell,"expectedRevision":rev,"progress":"written"}));
    check(&b, true);
    let rev = b.get(&donor).unwrap().revision();
    write(&c, &mut b, json!({"eventId":donor,"expectedRevision":rev,"schedules":date("2026-05-01")}));
    check(&b, false);
    assert!(b.get(&letter).unwrap().slot(&line).unwrap().waiting());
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
        let times = planning::SimultaneousTimes::new(&board);
        assert_eq!(times.conflict(board.get(&event).unwrap()), expected);
        assert_eq!(times.conflict_on(board.get(&a).unwrap(), id), expected);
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
    let before = b
        .dependencies(&c, &time::Index::load(&c, &b).unwrap())
        .unwrap();
    c.execute("UPDATE documents SET title='新名' WHERE id='p'", [])
        .unwrap();
    assert_ne!(
        before["g"],
        b.dependencies(&c, &time::Index::load(&c, &b).unwrap())
            .unwrap()["g"]
    );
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
        assert!(b
            .dependencies(&c, &time::Index::load(&c, &b).unwrap())
            .unwrap()
            .contains_key(target));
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
fn cross_chapter_time_follows_the_bound_route_and_common_passages() {
    let c = fixture();
    let board = Board {
        branches: serde_json::from_value(json!({"routes":[
            {"id":"stay","name":"留在渡口","choices":{}},
            {"id":"buy","name":"买票登船","choices":{}},
            {"id":"rush","name":"匆忙登船","choices":{}}
        ]})).unwrap(),
        ..Default::default()
    };
    board.save(&c).unwrap();
    c.execute("DELETE FROM documents", []).unwrap();
    let mark = |id: &str| json!({"type":"timeAnchor","attrs":{"stamp":{
        "id":id,"timelineId":"main","mode":"free","value":id
    }}});
    let body = |attrs: Value, mut nodes: Vec<Value>| {
        nodes.push(json!({"type":"text","text":"这一夜"}));
        json!({"type":"doc","attrs":attrs,"content":[{"type":"paragraph","content":nodes}]})
    };
    let boats = json!({"storyScope":{"kind":"routes","ids":["buy","rush"]}});
    let hall = body(json!({"routeId":"stay"}), vec![]);
    let deck = body(json!({"routeId":"buy"}), vec![]);
    let common = body(json!({}), vec![]);
    for (i, doc) in [
        common.clone(),
        body(boats.clone(), vec![mark("18:59")]),
        hall.clone(),
        deck.clone(),
        common.clone(),
    ].iter().enumerate() {
        c.execute(
            "INSERT INTO documents(id,kind,title,content,sort_order) VALUES(?1,'body',?1,?2,?3)",
            rusqlite::params![i.to_string(), doc.to_string(), i as i64],
        ).unwrap();
    }
    let times = |id: &str, doc: &Value| {
        time::query(&c, id, doc, &json!({})).unwrap()["segments"][0]["times"].clone()
    };
    let update = |id: &str, doc: Value| {
        c.execute("UPDATE documents SET content=?1 WHERE id=?2", rusqlite::params![doc.to_string(), id]).unwrap();
    };
    assert_eq!(times("2", &hall), json!([]));
    assert_eq!(times("3", &deck)[0]["anchorId"], "18:59");
    assert_eq!(times("4", &common), json!([]));
    update("1",json!({"type":"doc","content":[
        {"type":"paragraph","attrs":{"sceneBoundary":{"id":"boat","storyScope":boats["storyScope"]}}},
        {"type":"paragraph","content":[mark("19:01")]}
    ]}));
    assert_eq!(times("2",&hall),json!([]));
    assert_eq!(times("3",&deck)[0]["anchorId"],"19:01");
    assert_eq!(times("4",&common),json!([]));
    update("1", body(boats.clone(),vec![mark("18:59")]));
    update("0", body(json!({}), vec![mark("18:00")]));
    assert_eq!(times("2", &hall)[0]["sourceDocumentId"], "0");
    assert_eq!(times("3", &deck)[0]["sourceDocumentId"], "1");
    let raw = time::Index::load(&c, &board).unwrap();
    for (id, doc) in [("2", &hall), ("3", &deck), ("4", &common)] {
        assert_eq!(raw.query(id, doc, &json!({})).unwrap()["segments"][0]["times"], times(id, doc));
    }
    let mut reset = boats;
    reset["timeMode"] = json!("reset");
    update("1", body(reset, vec![]));
    assert_eq!(times("2", &hall)[0]["anchorId"], "18:00");
    assert_eq!(times("3", &deck), json!([]));
    let mut local = mark("19:00");
    local["marks"] = json!([{"type":"storyRoute","attrs":{"routeId":"stay"}}]);
    update("1", body(json!({}), vec![mark("18:30"), local]));
    assert_eq!(times("2", &hall)[0]["anchorId"], "19:00");
    assert_eq!(times("3", &deck)[0]["anchorId"], "18:30");
    assert_eq!(times("4", &common)[0]["anchorId"], "18:30");

    update("0", body(json!({}), vec![mark("23:58")]));
    update("1", body(json!({"routeId":"buy"}), vec![mark("23:59")]));
    update("2", body(json!({"routeId":"stay"}), vec![mark("00:01")]));
    for intro in [vec![], vec![mark("00:12")]] {
        let mut host = body(json!({"routeId":"stay"}), intro);
        host["content"].as_array_mut().unwrap().push(json!({
            "type":"paragraph","attrs":{"sceneBoundary":{"id":"post","storyScope":{"kind":"routes","ids":["buy"]}}},
            "content":[{"type":"text","text":"寄信"},
                {"type":"text","text":"留下","marks":[{"type":"storyRoute","attrs":{"routeId":"stay"}}]}]
        }));
        update("3", host.clone());
        let at = |offset| time::query(&c, "3", &host, &json!({"blockIndex":1,"offset":offset}))
            .unwrap()["segments"][0]["times"][0].clone();
        assert_eq!(at(0)["anchorId"], "23:59");
        assert_eq!(at(0)["sourceDocumentId"], "1");
        assert_eq!(at(2)["anchorId"], times("3", &host)[0]["anchorId"]);
        let mut shared = host.clone();
        shared["content"][1]["attrs"]["sceneBoundary"]["storyScope"] = json!({"kind":"common"});
        update("3", shared.clone());
        let view = time::query(&c, "3", &shared, &json!({"blockIndex":1,"offset":0})).unwrap();
        assert_eq!(view["segments"][0]["times"][0]["anchorId"], "23:58");
        assert_eq!(times("4", &common)[0]["anchorId"], "23:58");
    }

    // An inline scope overrides its host. Only the named routes matter;
    // a third route at another time cannot affect the answer.
    let mut host = body(json!({"routeId":"stay"}), vec![]);
    host["content"][0]["content"][0]["marks"] = json!([{
        "type":"storyRoute","attrs":{"storyScope":{"kind":"routes","ids":["rush","buy"]}}
    }]);
    update("3", host.clone());
    assert_eq!(times("3", &host)[0]["label"], "时间因路线而异");
    update("1", body(json!({"storyScope":{"kind":"routes","ids":["buy","rush"]}}), vec![mark("23:59")]));
    assert_eq!(times("3", &host)[0]["anchorId"], "23:59");
    assert_eq!(times("4", &common)[0]["anchorId"], "23:58");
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
    // An author can still choose to review anchor insertions on a new project.
    save(json!({"type":"directAnchors","enabled":false})).unwrap();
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
    let day =
        save(json!({"type":"clock","name":"航行天数","mode":"day"})).unwrap()["selected"].clone();
    save(json!({"type":"save","event":{"eventId":event,"expectedRevision":reversed["items"][0]["revision"],"schedules":[{"timelineId":"main","start":"清晨","at":"20:15"},{"timelineId":day,"start":"9","at":"20:27"}]}})).unwrap();
    let mut extra = req();
    extra["items"] = json!([{"timelineId":day,"eventId":event,"blockIndex":0,"offset":2}]);
    assert_eq!(
        execute(tool, &extra).unwrap()["time"]["status"],
        "confirmed"
    );
    let ctx=execute("get_context",&json!({"projectId":id,"time":{"documentId":d.id,"timelineId":day,"blockIndex":0,"offset":3}})).unwrap();
    assert_eq!(ctx["events"][0]["timelineId"], day);
    assert_eq!(ctx["events"][0]["at"], "20:27");
    assert!(ctx["time"]["segments"][0]["times"][0]["label"]
        .as_str()
        .unwrap()
        .contains("20:27"));
    let profile =
        store::create_document(id.into(), "测试动态灯塔".into(), "setting".into(), None).unwrap();
    let read_relations = json!({"projectId":id,"settingId":profile.id,"eventId":event});
    let initial = execute("get_relations", &read_relations).unwrap();
    assert_eq!(initial["total"], 0);
    let change = json!({"id":"running","kind":"attribute","subject":profile.id,"name":"灯光","value":"已点亮","phase":"after"});
    let request = || json!({"projectId":id,"operationId":uuid(),"expectedRevision":execute("get_project",&json!({"projectId":id})).unwrap()["revision"],"eventId":event,"items":[change]});
    let attempt = request();
    set("read");
    assert!(execute("propose_relations", &attempt)
        .unwrap_err()
        .starts_with("PERMISSION_DENIED"));
    set("suggest");
    let proposed = execute("propose_relations", &attempt).unwrap();
    assert_eq!(proposed["relations"]["status"], "candidate");
    assert_eq!(
        execute("get_relations", &read_relations).unwrap()["total"],
        0
    );
    save(json!({"type":"reject","id":proposed["relations"]["proposalId"]})).unwrap();
    set("write");
    save(json!({"type":"world","direct":true})).unwrap();
    save(json!({"type":"direct","enabled":true})).unwrap();
    let baseline = execute("get_changes", &json!({"projectId":id})).unwrap();
    let review = execute(
        "get_review_context",
        &json!({"projectId":id,"documentId":d.id}),
    )
    .unwrap();
    let direct = request();
    let response = execute("propose_relations", &direct).unwrap();
    assert_eq!(response["relations"]["status"], "confirmed");
    assert_eq!(execute("propose_relations", &direct).unwrap(), response);
    assert_eq!(
        execute("get_relations", &read_relations).unwrap()["items"][0]["value"],
        "已点亮"
    );
    let point = json!({"documentId":d.id,"blockIndex":0,"offset":3,"timelineId":"main"});
    assert_eq!(
        execute("get_relations", &json!({"projectId":id,"time":point})).unwrap()["items"][0]
            ["value"],
        "已点亮"
    );
    let ctx = execute(
        "get_context",
        &json!({"projectId":id,"includeRelations":true,"time":point}),
    )
    .unwrap();
    assert_eq!(ctx["relations"][0]["value"], "已点亮");
    for tool in ["get_context", "get_relations"] {
        let error =
            execute(tool, &json!({"projectId":id,"time":point,"eventId":event})).unwrap_err();
        assert!(
            error.starts_with("INVALID_ARGUMENT:")
                && error.contains("time")
                && error.contains("eventId")
        );
    }
    let setting = execute(
        "read_document",
        &json!({"projectId":id,"documentId":profile.id,"mode":"setting","eventId":event}),
    )
    .unwrap();
    assert_eq!(setting["relations"]["items"][0]["id"], "running");
    let out = execute(
        "get_timeline",
        &json!({"projectId":id,"eventId":event,"includeChanges":true}),
    )
    .unwrap();
    assert_eq!(out["items"][0]["changes"][0]["value"], "已点亮");
    let delta = execute(
        "get_changes",
        &json!({"projectId":id,"cursor":baseline["cursor"]}),
    )
    .unwrap();
    for key in [&profile.id, &d.id] {
        assert!(delta["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| v["id"] == *key && v["relationsChanged"] == true))
    }
    assert_ne!(
        execute(
            "get_review_context",
            &json!({"projectId":id,"documentId":d.id,"knownDigest":review["digest"]})
        )
        .unwrap()["unchanged"],
        true
    );
    let copy = store::import_project(store::create_auto_backup(id.into(), 3).unwrap()).unwrap();
    let imported = project_timeline(copy.id).unwrap();
    assert!(imported["events"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["changes"][0]["id"] == "running"));
    execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":uuid(),"restoreId":direct["operationId"]}),
    )
    .unwrap();
    assert_eq!(
        execute("get_relations", &read_relations).unwrap()["total"],
        0
    );

    let facts = (0..36).map(|n| json!({"kind":"attribute","subject":profile.id,"name":format!("属性{n}"),"value":"黄铜哨"})).collect::<Vec<_>>();
    let result = execute("propose_relations", &json!({"projectId":id, "operationId":uuid(), "expectedRevision":execute("get_project",&json!({"projectId":id})).unwrap()["revision"],"items":facts})).unwrap();
    assert_eq!(result["relations"]["status"], "confirmed");
    let ctx = execute(
        "get_context",
        &json!({"projectId":id,"includeRelations":true,"settingId":profile.id,"maxTokens":500}),
    )
    .unwrap();
    assert!(memory::context::fits(&ctx, 500));
    assert!(ctx["omittedRelations"].as_u64().unwrap() > 0);
    assert!(ctx.get("nextMemoryId").is_none());
    let mut args = json!({"projectId":id,"settingId":profile.id,"maxTokens":500});
    let initial_page = execute("get_relations", &args).unwrap();
    let inactive = json!({"documentId":d.id,"timelineId":day,"blockIndex":0,"offset":0});
    let missing = execute(
        "get_relations",
        &json!({"projectId":id,"time":inactive,"knownDigest":initial_page["digest"]}),
    )
    .unwrap();
    assert_eq!(missing["timeResolved"], false, "{missing}");
    assert_eq!(missing["total"], 0);
    assert_ne!(missing["resultDigest"], initial_page["resultDigest"]);
    let resolved = execute("get_relations", &json!({"projectId":id,"time":point})).unwrap();
    assert_eq!(resolved["timeResolved"], true);
    let mut ids = std::collections::BTreeSet::new();
    loop {
        let page = execute("get_relations", &args).unwrap();
        assert_eq!(page["resultDigest"], initial_page["resultDigest"]);
        assert!(memory::context::fits(&page, 500));
        assert_eq!(page["total"], 36);
        for f in page["items"].as_array().unwrap() {
            assert!(ids.insert(f["id"].as_str().unwrap().to_owned()));
        }
        let mut again = args.clone();
        again["knownDigest"] = page["digest"].clone();
        assert_eq!(execute("get_relations", &again).unwrap()["unchanged"], true);
        if page.get("nextOffset").is_none() {
            break;
        }
        args["offset"] = page["nextOffset"].clone();
    }
    assert_eq!(ids.len(), 36);
    let mut again = json!({"projectId":id,"settingId":profile.id,"knownResultDigest":initial_page["resultDigest"]});
    assert_eq!(execute("get_relations", &again).unwrap()["scope"], "result");
    let last = result["relations"]["ids"]
        .as_array()
        .unwrap()
        .iter()
        .position(|i| i == ids.last().unwrap())
        .unwrap();
    let mut updated = facts[last].clone();
    updated["value"] = json!("银哨");
    execute("propose_relations",&json!({"projectId":id, "operationId":uuid(), "expectedRevision":execute("get_project",&json!({"projectId":id})).unwrap()["revision"],"items":[updated]})).unwrap();
    again["knownDigest"] = initial_page["digest"].clone();
    again["maxTokens"] = json!(500);
    let changed = execute("get_relations", &again).unwrap();
    assert_eq!(changed["items"], initial_page["items"]);
    assert_ne!(changed["resultDigest"], initial_page["resultDigest"]);
    assert_ne!(changed["unchanged"], true);
    again.as_object_mut().unwrap().remove("knownResultDigest");
    let same = execute("get_relations", &again).unwrap();
    assert_eq!(same["scope"], "page");
    assert_eq!(same["resultDigest"], changed["resultDigest"]);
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

fn titles_on(b: &Board, id: &str) -> Vec<String> {
    b.line_order(id)
        .unwrap()
        .iter()
        .map(|e| e.title.clone())
        .collect()
}
#[test]
fn library_batch_shared_slots_and_plot_roundtrip() {
    let c = fixture();
    let mut b = Board::default();
    let clock = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"镇历","mode":"date"}),
    )
    .unwrap();
    let plot = apply(
        &c,
        &mut b,
        &json!({"type":"plot","name":"灯塔线","group":"主线","color":"blue","description":"守塔"}),
    )
    .unwrap();
    let id = write(&c, &mut b, json!({"title":"点灯","schedules":[]}));
    let other = write(
        &c,
        &mut b,
        json!({"title":"归航","schedules":[{"timelineId":"main","start":"雾散后"},{"timelineId":clock,"start":"2026-10-07"}]}),
    );
    assert!(b.get(&id).unwrap().slots().is_empty());
    for (kind, target) in [
        ("plot", plot.as_str()),
        ("clock", clock.as_str()),
        ("clock", "main"),
    ] {
        apply(
            &c,
            &mut b,
            &json!({"type":"batch","kind":kind,"target":target,"ids":[id,other]}),
        )
        .unwrap();
    }
    assert_eq!(
        b.get(&other).unwrap().slot(&clock).unwrap().start,
        "2026-10-07"
    );
    assert!(apply(&c, &mut b, &json!({"type":"removeClock","id":clock})).is_err());
    let rev = b.get(&id).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":id,"expectedRevision":rev,"title":"阿禾点灯","schedules":[{"timelineId":clock,"start":"2026-10-06","at":"21:00"},{"timelineId":"main","position":"waiting"}]}),
    );
    b.save(&c).unwrap();
    let backup = snapshot(&c).unwrap();
    let restored = fixture();
    restore(&restored, &backup).unwrap();
    assert_eq!(snapshot(&restored).unwrap(), backup);
    let board = Board::load(&restored).unwrap();
    assert_eq!(titles_on(&board, &clock), ["阿禾点灯", "归航"]);
    let desktop = display(&restored, &board, String::new()).unwrap();
    assert_eq!(desktop["events"].as_array().unwrap().len(), 2);
    assert_eq!(desktop["lineOrder"][&clock], json!([id, other]));
    let all = read(
        &restored,
        &json!({"plotId":plot,"includeSchedules":true}),
        "get_timeline",
    )
    .unwrap();
    assert_eq!(all["total"], 2);
    assert_eq!(all["plots"][0]["name"], "灯塔线");
    assert_eq!(all["items"][0]["schedules"].as_array().unwrap().len(), 2);
    let local = read(
        &restored,
        &json!({"timelineId":"main","unplanned":true}),
        "list_events",
    )
    .unwrap();
    assert_eq!(local["total"], 1);
    assert_eq!(local["items"][0]["eventId"], id);
    assert!(local["items"][0].get("schedules").is_none());
    assert_eq!(
        read(
            &restored,
            &json!({"timelineId":clock,"unplanned":true}),
            "list_events"
        )
        .unwrap()["total"],
        0
    );
    assert!(read(&restored, &json!({"plotId":"bad"}), "get_timeline").is_err());
    apply(&c, &mut b, &json!({"type":"removePlot","id":plot})).unwrap();
    assert!(b.events.iter().all(|e| e.plot_ids.is_empty()));
    assert_eq!(b.events.len(), 2);
}

#[test]
fn insert_and_group_moves_keep_ids_other_clocks_and_story_constraints() {
    let c = fixture();
    let mut b = Board::default();
    let other = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"旧港","mode":"day"}),
    )
    .unwrap();
    let a = write(&c, &mut b, json!({"title":"登塔","rank":1}));
    let bell = write(&c, &mut b, json!({"title":"摇铃","rank":2}));
    let end = write(&c, &mut b, json!({"title":"归港","rank":3}));
    let light = write(
        &c,
        &mut b,
        json!({"title":"点灯","schedules":[{"timelineId":"main","position":"before","relativeTo":bell},{"timelineId":other,"start":"20"}]}),
    );
    assert_eq!(titles_on(&b, "main"), ["登塔", "点灯", "摇铃", "归港"]);
    assert_eq!(b.get(&bell).unwrap().rank, Some(2));
    let flag = write(
        &c,
        &mut b,
        json!({"title":"升旗","schedules":[{"timelineId":"main","start":"清晨"}],"relations":[{"kind":"same","target":light}]}),
    );
    let revision = b.get(&light).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":light,"expectedRevision":revision,"schedules":[{"timelineId":"main","position":"after","relativeTo":end},{"timelineId":other,"start":"20"}]}),
    );
    assert_eq!(
        titles_on(&b, "main"),
        ["登塔", "摇铃", "归港", "点灯", "升旗"]
    );
    assert_eq!(b.get(&light).unwrap().slot(&other).unwrap().start, "20");
    apply(&c, &mut b, &json!({"type":"detachSame","id":light})).unwrap();
    assert!(b.get(&flag).unwrap().relations.is_empty());
    let rev = b.get(&end).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":end,"expectedRevision":rev,"relations":[{"kind":"after","target":a}]}),
    );
    let rev = b.get(&end).unwrap().revision();
    b.direct = true;
    b.save(&c).unwrap();
    let before = snapshot(&c).unwrap();
    assert!(propose(&c,&json!({"items":[{"eventId":end,"expectedRevision":rev,"schedules":[{"timelineId":"main","position":"first"}]}]}),true).is_err());
    assert_eq!(snapshot(&c).unwrap(), before);
}
#[test]
fn local_times_sorted_candidates_and_constraints_do_not_shift_unrelated_events() {
    let c = fixture();
    let mut b = Board::default();
    let _ = write(&c, &mut b, json!({"title":"登塔","rank":1}));
    let bell = write(&c, &mut b, json!({"title":"摇铃","rank":2}));
    let _ = write(&c, &mut b, json!({"title":"归港","rank":3}));
    write(
        &c,
        &mut b,
        json!({"title":"点灯","relations":[{"kind":"before","target":bell}]}),
    );
    assert_eq!(titles_on(&b, "main"), ["登塔", "点灯", "摇铃", "归港"]);
    let day = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"旅店","mode":"day"}),
    )
    .unwrap();
    let late = write(
        &c,
        &mut b,
        json!({"title":"晚餐","schedules":[{"timelineId":day,"start":"1","at":"18:00"}]}),
    );
    write(
        &c,
        &mut b,
        json!({"title":"早餐","schedules":[{"timelineId":day,"start":"1","at":"08:00"}]}),
    );
    write(
        &c,
        &mut b,
        json!({"title":"休息","schedules":[{"timelineId":day,"position":"before","relativeTo":late}]}),
    );
    assert_eq!(titles_on(&b, &day), ["早餐", "休息", "晚餐"]);
    b.save(&c).unwrap();
    let proposals=propose(&c,&json!({"items":[{"title":"较晚","schedules":[{"timelineId":"main","position":"last"}]},{"title":"最早","schedules":[{"timelineId":"main","position":"first"}]}]}),false).unwrap();
    let list = read(
        &c,
        &json!({"status":"candidate","timelineId":"main"}),
        "get_timeline",
    )
    .unwrap();
    assert_eq!(list["items"][0]["title"], "最早");
    let mut b = Board::load(&c).unwrap();
    for p in proposals.as_array().unwrap() {
        apply(&c, &mut b, &json!({"type":"accept","id":p["proposalId"]})).unwrap();
    }
    let names = titles_on(&b, "main");
    assert_eq!(names.first().unwrap(), "最早");
    assert_eq!(names.last().unwrap(), "较晚");
}

#[test]
fn accepts_only_valid_schedules_and_rechecks_existing_secondary_anchors() {
    let c = fixture();
    let mut b = Board::default();
    let second = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"旅店","mode":"day"}),
    )
    .unwrap();
    for slots in [
        json!([{"timelineId":second,"start":"one"}]),
        json!([{"timelineId":"bad"}]),
        json!([{"timelineId":"main"},{"timelineId":"main"}]),
        json!([{"timelineId":"main","position":"after","relativeTo":"missing"}]),
        json!([{"timelineId":second,"start":"5","at":"25:00"}]),
        json!([{"timelineId":second,"start":"5","end":"2"}]),
    ] {
        assert!(prepare(&c, &b, &json!({"title":"错","schedules":slots}), false).is_err());
    }
    let event = write(
        &c,
        &mut b,
        json!({"title":"同步","schedules":[{"timelineId":"main","start":"入夜"},{"timelineId":second,"start":"6","at":"21:30"}]}),
    );
    b.direct_anchors = true;
    b.save(&c).unwrap();
    let rev = Source::load(&c, "a").unwrap().unwrap().revision;
    time::propose(&c,&json!({"documentId":"a","expectedRevision":rev,"items":[{"timelineId":second,"blockIndex":0,"offset":0,"eventId":event}]}),true).unwrap();
    let info = read(
        &c,
        &json!({"timelineId":second,"eventId":event}),
        "get_timeline",
    )
    .unwrap();
    assert_eq!(info["items"][0]["start"], "6");
    assert_eq!(info["items"][0]["at"], "21:30");
    assert_eq!(info["items"][0]["timeAnchors"][0]["timelineId"], second);
    let doc = doc::parse(&Source::load(&c, "a").unwrap().unwrap().text);
    let query = |b: &Board| {
        time::Index::load(&c, b)
            .unwrap()
            .query("a", &doc, &json!({"blockIndex":0,"offset":1}))
            .unwrap()
            .to_string()
    };
    assert!(query(&b).contains("21:30"));
    let digest = |board: &Board| {
        time::Index::load(&c, board)
            .unwrap()
            .document_times()
            .find(|(id, _)| *id == "a")
            .unwrap()
            .1
    };
    let initial = digest(&b);
    b.events[0].sequence = Some(9);
    assert_eq!(initial, digest(&b));
    b.events[0].extra_times[0].sequence = Some(8);
    assert_ne!(initial, digest(&b));
    assert!(!query(&b).contains("_placement"));
    let rev = b.get(&event).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":event,"expectedRevision":rev,"schedules":[{"timelineId":"main","start":"入夜"}]}),
    );
    assert!(query(&b).contains("uncertain"));
}

#[test]
fn detaching_or_deleting_the_center_preserves_other_simultaneous_events() {
    let c = fixture();
    let mut b = Board::default();
    let hub = write(&c, &mut b, json!({"title":"钟响"}));
    for title in ["点灯", "靠岸", "升旗"] {
        write(
            &c,
            &mut b,
            json!({"title":title,"relations":[{"kind":"same","target":hub}]}),
        );
    }
    for action in ["detachSame", "delete"] {
        let mut copy = b.clone();
        apply(&c, &mut copy, &json!({"type":action,"id":hub})).unwrap();
        let rest: Vec<_> = copy.events.iter().filter(|e| e.id != hub).collect();
        assert_eq!(planning::clusters(&rest), [0, 0, 0]);
        assert!(copy
            .events
            .iter()
            .all(|e| e.relations.iter().all(|r| r.target != hub)));
        assert!(copy.get(&hub).is_none_or(|e| e.relations.is_empty()));
    }
}

#[test]
fn contradictory_legacy_groups_can_be_opened_and_repaired() {
    let c = fixture();
    let mut b = Board::default();
    let bell = write(&c, &mut b, json!({"title":"钟响"}));
    write(
        &c,
        &mut b,
        json!({"title":"升旗","relations":[{"kind":"same","target":bell}]}),
    );
    b.events[1].relations.push(Relation {
        kind: "before".into(),
        target: bell.clone(),
    });
    assert!(b.ordered().is_err());
    let old = display(&c, &b, String::new()).unwrap();
    assert!(old["orderWarning"].is_string());
    assert_eq!(old["events"].as_array().unwrap().len(), 2);
    apply(&c, &mut b, &json!({"type":"detachSame","id":bell})).unwrap();
    assert!(display(&c, &b, String::new()).unwrap()["orderWarning"].is_null());
}

#[test]
fn simultaneous_order_only_and_rebalanced_batch_revisions() {
    let c = fixture();
    let mut b = Board::default();
    b.clocks[0].mode = "order".into();
    let first = write(&c, &mut b, json!({"title":"响铃","rank":1}));
    let second = write(&c, &mut b, json!({"title":"归港","rank":2}));
    let shared = write(
        &c,
        &mut b,
        json!({"title":"升旗","relations":[{"kind":"same","target":first}]}),
    );
    let peer = b.get(&shared).unwrap();
    assert!(peer.slots()[0].waiting());
    assert!(!planning::SimultaneousTimes::new(&b).view(peer).slots()[0].waiting());
    b.direct = true;
    b.save(&c).unwrap();
    let results=propose(&c,&json!({"items":[
        {"eventId":first,"expectedRevision":b.get(&first).unwrap().revision(),"title":"钟声"},
        {"title":"扬帆","schedules":[{"timelineId":"main","position":"before","relativeTo":second}]}
    ]}),true).unwrap();
    let final_board = Board::load(&c).unwrap();
    assert_eq!(
        results[0]["revision"],
        final_board.get(&first).unwrap().revision()
    );
    assert_eq!(
        titles_on(&final_board, "main"),
        ["钟声", "升旗", "扬帆", "归港"]
    );
}

#[test]
fn anchor_only_review_and_context_use_local_time_and_invalidate_unchanged() {
    let c = fixture();
    let mut b = Board {
        direct_anchors: true,
        ..Board::default()
    };
    let day = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"出海天数","mode":"day"}),
    )
    .unwrap();
    let event = write(
        &c,
        &mut b,
        json!({"title":"两船交换引航暗号","schedules":[{"timelineId":"main","start":"当晚","at":"20:15"},{"timelineId":day,"start":"9","at":"20:27"}]}),
    );
    b.save(&c).unwrap();
    time::propose(
        &c,
        &json!({"documentId":"a","expectedRevision":source(&c)["sourceRevision"],"items":[
            {"timelineId":day,"blockIndex":0,"offset":0,"eventId":event},
            {"timelineId":day,"blockIndex":0,"offset":1,"eventId":event}
        ]}),
        true,
    )
    .unwrap();
    let get = |args: Value| reviews::read(&c, &args, "get_review_context").unwrap();
    let first = get(json!({"documentId":"a","maxTokens":6000}));
    assert_eq!(first["events"].as_array().unwrap().len(), 1);
    assert_eq!(first["events"][0]["eventId"], event);
    assert_eq!(first["events"][0]["timeAnchor"], true);
    assert_eq!(first["events"][0]["at"], "20:27");
    let query = json!({"documentId":"a","maxTokens":6000,"knownDigest":first["digest"]});
    assert_eq!(get(query.clone())["unchanged"], true);
    assert!(get(json!({"documentId":"b"}))["events"].is_null());
    let rev = b.get(&event).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":event,"expectedRevision":rev,"schedules":[{"timelineId":"main","start":"当晚","at":"20:15"},{"timelineId":day,"start":"9","at":"20:40"}]}),
    );
    b.save(&c).unwrap();
    assert_eq!(get(query)["events"][0]["at"], "20:40");
    reviews::submit(&c,&json!({"items":[{"documentId":"a","sourceRevision":Source::load(&c,"a").unwrap().unwrap().revision,"completed":true}]})).unwrap();
    let changed = json!({"documentId":"a","changedOnly":true});
    assert_eq!(get(changed.clone())["total"], 0);
    let rev = b.get(&event).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":event,"expectedRevision":rev,"outcome":"暗号有误"}),
    );
    b.save(&c).unwrap();
    assert_eq!(get(changed)["documents"][0]["state"], "recheck");
}

#[test]
fn simultaneous_peers_follow_per_line_until_detached() {
    let c = fixture();
    let mut b = Board::default();
    let day = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"出海天数","mode":"day"}),
    )
    .unwrap();
    let light = write(
        &c,
        &mut b,
        json!({"title":"蓝灯","schedules":[{"timelineId":day,"start":"9","at":"20:00"}]}),
    );
    let signal = write(
        &c,
        &mut b,
        json!({"title":"暗号","schedules":[{"timelineId":"main","start":"天亮"},{"timelineId":day,"start":"9","at":"20:00"}],"relations":[{"kind":"same","target":light}]}),
    );
    let rev = b.get(&signal).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":signal,"expectedRevision":rev,"schedules":[{"timelineId":"main","start":"天亮"},{"timelineId":day,"position":"waiting"}]}),
    );
    let waiting = json!({"timelineId":day,"unplanned":true});
    for at in ["20:00", "20:27"] {
        b.events[0].at = at.into();
        b.save(&c).unwrap();
        let shown = display(&c, &b, String::new()).unwrap();
        let item = shown["events"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == signal)
            .unwrap();
        assert_eq!(item["schedules"][1]["inheritedFrom"], light);
        assert_eq!(item["schedules"][1]["at"], at);
        assert_eq!(item["schedules"][0]["start"], "天亮");
        assert!(b.get(&signal).unwrap().slot(&day).unwrap().waiting());
        for tool in ["list_events", "get_timeline"] {
            assert_eq!(read(&c, &waiting, tool).unwrap()["total"], 0);
            let result = read(
                &c,
                &json!({"eventId":signal,"timelineId":day,"unplanned":false}),
                tool,
            )
            .unwrap();
            assert_eq!(result["items"][0]["at"], at);
            assert_eq!(result["items"][0]["inheritedFrom"], light);
        }
    }
    let rev = b.get(&signal).unwrap().revision();
    let readback = read(
        &c,
        &json!({"eventId":signal,"includeSchedules":true}),
        "get_timeline",
    )
    .unwrap();
    let mut update = json!({"eventId":signal,"expectedRevision":rev,"schedules":readback["items"][0]["schedules"]});
    assert!(prepare(&c, &b, &update, false)
        .unwrap()
        .0
        .slot(&day)
        .unwrap()
        .waiting());
    update["schedules"][1]["at"] = json!("20:31");
    assert!(prepare(&c, &b, &update, false).is_err());
    let earlier = write(
        &c,
        &mut b,
        json!({"title":"前奏","schedules":[{"timelineId":day,"position":"before","relativeTo":signal}]}),
    );
    assert_eq!(b.get(&earlier).unwrap().start, "9");
    let light_rev = b.get(&light).unwrap().revision();
    write(
        &c,
        &mut b,
        json!({"eventId":light,"expectedRevision":light_rev,"schedules":[{"timelineId":day,"start":"10","at":"20:27","position":"first"}]}),
    );
    assert!(b.get(&signal).unwrap().slot(&day).unwrap().waiting());
    assert_eq!(
        planning::SimultaneousTimes::new(&b)
            .view(b.get(&signal).unwrap())
            .slot(&day)
            .unwrap()
            .start,
        "10"
    );
    apply(&c,&mut b,&json!({"type":"save","detachSame":true,"event":{"eventId":signal,"expectedRevision":rev,"schedules":[{"timelineId":day,"position":"waiting"}]}})).unwrap();
    b.save(&c).unwrap();
    assert_eq!(read(&c, &waiting, "get_timeline").unwrap()["total"], 1);
}
#[test]
fn catalog_search_and_tiny_budget_prioritize_requested_times() {
    let c = fixture();
    let mut b = Board::default();
    let plot = apply(
        &c,
        &mut b,
        &json!({"type":"plot","name":"守灯人 · 潮汐","group":"铜章之谜"}),
    )
    .unwrap();
    let other = apply(&c, &mut b, &json!({"type":"plot","name":"渔船"})).unwrap();
    let day = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"出海天数","mode":"day"}),
    )
    .unwrap();
    let cal = apply(
        &c,
        &mut b,
        &json!({"type":"clock","name":"港务日历","mode":"date"}),
    )
    .unwrap();
    let event = write(
        &c,
        &mut b,
        json!({"title":"两船交换引航暗号","plotIds":[plot,other],"people":["甲","乙"],"tags":["雾"],"schedules":[{"timelineId":"main","start":"第三声之后"},{"timelineId":cal,"start":"2026-10-06","at":"20:15"},{"timelineId":day,"start":"9","at":"20:27"}]}),
    );
    b.save(&c).unwrap();
    for tool in ["get_timeline", "list_events"] {
        for q in [
            "守灯人 · 潮汐",
            "铜章之谜",
            "第三声之后",
            "港务日历",
            "2026-10-06",
            "第 9 天",
            "20:27",
        ] {
            assert_eq!(
                read(&c, &json!({"query":q}), tool).unwrap()["total"],
                1,
                "{q}"
            );
        }
        let output = read(
            &c,
            &json!({"eventId":event,"maxTokens":500,"includeSchedules":true}),
            tool,
        )
        .unwrap();
        assert_eq!(output["items"][0]["schedules"].as_array().unwrap().len(), 3);
        assert!(memory::context::fits(&output, 500));
    }
}

fn world_fixture() -> (Connection, Board) {
    let c = fixture();
    let mut b = Board::default();
    for id in ["he", "yan"] {
        c.execute(
            "INSERT INTO documents(id,title,kind) VALUES(?1,?1,'setting')",
            [id],
        )
        .unwrap();
        let profile = serde_json::from_value(json!({"base":"character","summary":"简介"})).unwrap();
        crate::setting::save(&c, id, "setting", id, Some(&profile), true).unwrap();
    }
    b.clocks[0].mode = "day".into();
    apply(&c,&mut b,&json!({"type":"world","secret":{"id":"s","title":"身世","content":"兄妹","settingIds":["he"]},"initial":[
        {"id":"friend","kind":"relation","subject":"he","target":"yan","value":"伙伴","reverse":"伙伴"},
        {"id":"kin","kind":"relation","subject":"he","target":"yan","value":"妹妹","reverse":"哥哥","secretId":"s"},
        {"kind":"knowledge","subject":"yan","target":"s","value":"知情"}
    ]})).unwrap();
    b.save(&c).unwrap();
    (c, b)
}
#[test]
fn world_views_follow_event_phases_and_only_explicit_knowledge() {
    let (c, mut b) = world_fixture();
    let id = write(
        &c,
        &mut b,
        json!({"title":"真相","start":"9","people":["阿禾"],"participantIds":["he"],"changes":[
            {"id":"friend","kind":"relation","subject":"he","target":"yan","value":"敌对","reverse":"敌对","previous":"伙伴"},
            {"kind":"attribute","subject":"he","name":"身份","value":"守灯人","phase":"during"},
            {"kind":"knowledge","subject":"he","target":"s","value":"知情"}
        ]}),
    );
    b.save(&c).unwrap();
    let get = |phase: &str| {
        world::read(
            &c,
            &json!({"eventId":id,"phase":phase,"viewerId":"he","includeSecrets":true}),
        )
        .unwrap()
    };
    let before = get("before");
    assert!(!before.to_string().contains("兄妹"));
    assert_eq!(before["total"], 1);
    assert!(get("during").to_string().contains("守灯人"));
    assert!(!get("during").to_string().contains("兄妹"));
    let after = get("after");
    assert!(after.to_string().contains("兄妹") && after.to_string().contains("敌对"));
    let reverse = world::read(&c, &json!({"settingId":"yan","includeSecrets":true})).unwrap();
    assert!(reverse.to_string().contains("哥哥"));
    assert!(
        !world::read(&c, &json!({"eventId":id,"includeHistory":true}))
            .unwrap()
            .to_string()
            .contains("妹妹")
    );
    let p = world::read(&c, &json!({"compareEventId":id})).unwrap();
    assert_eq!(p["total"], 2);
    let before = world::fingerprints(&c, &b, &time::Index::load(&c, &b).unwrap()).unwrap();
    b.events[0].start = "15".into();
    let later = world::fingerprints(&c, &b, &time::Index::load(&c, &b).unwrap()).unwrap();
    assert_ne!(before["he"], later["he"]);
}
#[test]
fn world_approvals_are_atomic_and_invalid_writes_do_not_leak() {
    let (c, mut b) = world_fixture();
    let item = json!({"subject":"he","target":"yan","kind":"relation","value":"信任","level":65});
    let a = json!({"items":[item]});
    let r = world::propose(&c, &a, true).unwrap();
    assert_eq!(r["status"], "candidate");
    assert_eq!(world::read(&c, &json!({})).unwrap()["total"], 1);
    let mut saved = Board::load(&c).unwrap();
    apply(
        &c,
        &mut saved,
        &json!({"type":"world","proposalId":r["proposalId"],"accept":true}),
    )
    .unwrap();
    saved.save(&c).unwrap();
    assert_eq!(world::read(&c, &json!({})).unwrap()["total"], 2);
    assert!(world::propose(
        &c,
        &json!({"items":[item,{"kind":"attribute","subject":"a","name":"身份","value":"人"}]}),
        true
    )
    .is_err());
    b.direct = true;
    b.save(&c).unwrap();
    let proposed = propose(
        &c,
        &json!({"items":[{"title":"信任","start":"2","changes":[item]}]}),
        true,
    )
    .unwrap();
    assert_eq!(proposed[0]["status"], "candidate");
    let mut pending = Board::load(&c).unwrap();
    apply(
        &c,
        &mut pending,
        &json!({"type":"reject","id":proposed[0]["proposalId"]}),
    )
    .unwrap();
    assert!(pending.events.is_empty());
}

#[test]
fn relation_patch_preserves_protected_siblings() {
    let (c, mut b) = world_fixture();
    b.direct = true;
    b.world.direct = true;
    let event = write(
        &c,
        &mut b,
        json!({"title":"身世","start":"5","changes":[
           {"id":"know","kind":"knowledge","subject":"he","target":"s","value":"知情"},
           {"id":"friend","subject":"he","kind":"relation","target":"yan","value":"朋友"}
        ]}),
    );
    b.save(&c).unwrap();
    let output = read(
        &c,
        &json!({"eventId":event,"includeChanges":true}),
        "get_timeline",
    )
    .unwrap();
    assert_eq!(output["items"][0]["changes"].as_array().unwrap().len(), 1);
    let mut f = output["items"][0]["changes"][0].clone();
    f["value"] = json!("敌对");
    propose(&c,&json!({"items":[{"eventId":event,"expectedRevision":output["items"][0]["revision"],"changes":[f]}]}),true).unwrap();
    let private = world::read(
        &c,
        &json!({"eventId":event,"viewerId":"he","includeSecrets":true}),
    )
    .unwrap();
    assert!(private.to_string().contains("兄妹"));
    assert!(private.to_string().contains("敌对"));
    assert!(!world::read(&c, &json!({"eventId":event}))
        .unwrap()
        .to_string()
        .contains("兄妹"));
}

#[test]
fn partial_updates_cannot_remove_secret_guards() {
    let (c, mut b) = world_fixture();
    b.direct = true;
    b.world.direct = true;
    let event = write(
        &c,
        &mut b,
        json!({"title":"家书","start":"2","changes":[
           {"id":"kin","kind":"relation","subject":"he","target":"yan","value":"妹妹","secretId":"s"}
        ]}),
    );
    b.save(&c).unwrap();
    for args in [json!({}), json!({"eventId":event})] {
        let mut patch = args.clone();
        patch["items"] =
            json!([{"id":"kin","kind":"relation","subject":"he","target":"yan","value":"亲妹妹"}]);
        assert_eq!(
            world::propose(&c, &patch, true).unwrap()["status"],
            "confirmed"
        );
        assert!(!world::read(&c, &args)
            .unwrap()
            .to_string()
            .contains("亲妹妹"));
        let mut allowed = args;
        allowed["viewerId"] = json!("yan");
        assert!(world::read(&c, &allowed)
            .unwrap()
            .to_string()
            .contains("亲妹妹"));
    }
}

#[test]
fn feedback_conflicts_are_not_removals_in_either_direction() {
    let (c, mut b) = world_fixture();
    let a = write(
        &c,
        &mut b,
        json!({"title":"怀疑","start":"9","changes":[
        {"id":"friend","kind":"relation","subject":"he","target":"yan","value":"怀疑"}]}),
    );
    let z = write(
        &c,
        &mut b,
        json!({"title":"结束","start":"8","changes":[
        {"id":"friend","kind":"relation","subject":"he","target":"yan","value":"","ended":true}]}),
    );
    write(
        &c,
        &mut b,
        json!({"title":"信任","start":"9","relations":[{"kind":"same","target":a}],"changes":[
        {"id":"friend","kind":"relation","subject":"he","target":"yan","value":"信任"}]}),
    );
    b.save(&c).unwrap();
    let ended = world::read(&c, &json!({"compareEventId":z})).unwrap();
    assert_eq!(ended["items"][0]["before"]["value"], "伙伴");
    assert!(ended["items"][0]["after"].is_null() && ended["items"][0].get("needsReview").is_none());
    for (args, side) in [
        (json!({"compareEventId":a}), "after"),
        (json!({"eventId":a,"compareEventId":z}), "before"),
        (json!({"eventId":a,"compareEventId":a}), "after"),
    ] {
        let out = world::read(&c, &args).unwrap();
        assert_eq!(out["items"][0]["needsReview"], true, "{out}");
        assert_eq!(out["items"][0][side], json!({"needsReview":true}));
        assert!(!out.to_string().contains("怀疑"));
    }
}
#[test]
fn feedback_secrets_follow_changes_across_events_and_candidate_queries() {
    let (c, mut b) = world_fixture();
    apply(&c,&mut b,&json!({"type":"world","initial":[
        {"id":"kin","kind":"relation","subject":"he","target":"yan","value":"妹妹","secretId":"s"},
        {"id":"role","kind":"attribute","subject":"he","name":"真实身份","value":"卧底","secretId":"s"}
    ]})).unwrap();
    let e = write(&c, &mut b, json!({"title":"相遇","start":"2"}));
    b.save(&c).unwrap();
    let changes = json!([
        {"id":"kin","kind":"relation","subject":"he","target":"yan","value":"暗中保护"},
        {"kind":"attribute","subject":"he","name":"真实身份","value":"联络员"}
    ]);
    let p = world::propose(&c, &json!({"eventId":e,"items":changes}), false).unwrap();
    for tool in ["get_timeline", "list_events"] {
        let page = read(
            &c,
            &json!({"status":"candidate","includeChanges":true}),
            tool,
        )
        .unwrap();
        assert_eq!(page["items"][0]["changes"], json!([]), "{tool}");
    }
    let mut saved = Board::load(&c).unwrap();
    apply(
        &c,
        &mut saved,
        &json!({"type":"accept","id":p["proposalId"]}),
    )
    .unwrap();
    saved.save(&c).unwrap();
    assert_eq!(world::read(&c, &json!({"eventId":e})).unwrap()["total"], 0);
    assert!(world::read(&c, &json!({"eventId":e,"includeSecrets":true}))
        .unwrap()
        .to_string()
        .contains("联络员"));
    let mut reveal = changes[0].clone();
    reveal["reveal"] = json!(true);
    assert!(world::propose(&c, &json!({"eventId":e,"items":[reveal]}), true).is_err());
    let id = write(
        &c,
        &mut saved,
        json!({"title":"公开","start":"3","changes":[reveal]}),
    );
    saved.save(&c).unwrap();
    assert_eq!(
        world::read(&c, &json!({"eventId":id})).unwrap()["items"][0]["value"],
        "暗中保护"
    );
    assert_eq!(world::read(&c, &json!({"eventId":e})).unwrap()["total"], 0);
}
#[test]
fn feedback_typed_attributes_inherit_their_definition_before_validation() {
    let (c, mut b) = world_fixture();
    let attrs = json!([
        {"id":"n","kind":"attribute","subject":"he","name":"航次","value":"9","format":"number"},
        {"id":"b","kind":"attribute","subject":"he","name":"持有铜哨","value":"否","format":"boolean"},
        {"id":"c","kind":"attribute","subject":"he","name":"职务","value":"见习","format":"choice","options":["见习","领航"]}
    ]);
    apply(&c, &mut b, &json!({"type":"world","initial":attrs})).unwrap();
    let id = write(&c, &mut b, json!({"title":"登船","start":"1"}));
    b.save(&c).unwrap();
    let mut updates = vec![];
    for (i, bad, ok) in [
        (0, "很多次", "10"),
        (1, "未知", "是"),
        (2, "项目经理", "领航"),
    ] {
        let mut f = attrs[i].clone();
        f["value"] = json!(bad);
        f.as_object_mut().unwrap().remove("format");
        f.as_object_mut().unwrap().remove("options");
        for patch in [
            json!({}),
            json!({"format":"text"}),
            json!({"format":"choice","options":[bad]}),
        ] {
            let mut item = f.clone();
            item.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert!(
                world::propose(&c, &json!({"eventId":id,"items":[item]}), false).is_err(),
                "{item}"
            );
            assert!(propose(
                &c,
                &json!({"items":[{"title":"无效写入","changes":[item]}]}),
                false
            )
            .is_err());
        }
        f["value"] = json!(ok);
        updates.push(f)
    }
    assert!(Board::load(&c).unwrap().pending.is_empty());
    world::propose(&c, &json!({"eventId":id,"items":updates}), false).unwrap();
    let v = read(
        &c,
        &json!({"status":"candidate","includeChanges":true}),
        "list_events",
    )
    .unwrap();
    let changes = &v["items"][0]["changes"];
    for i in 0..3 {
        assert_eq!(changes[i]["format"], attrs[i]["format"]);
    }
    assert_eq!(changes[2]["options"], attrs[2]["options"]);
}

#[test]
fn feedback_existing_candidates_are_filtered_before_any_save() {
    let (c, mut b) = world_fixture();
    let id = write(&c, &mut b, json!({"title":"身份","start":"8"}));
    b.save(&c).unwrap();
    world::propose(
        &c,
        &json!({"eventId":id,"items":[
            {"id":"kin","kind":"relation","subject":"he","target":"yan","value":"暗中保护"}
        ]}),
        false,
    )
    .unwrap();
    // Simulate the old wire format with a missing guard. The query must not
    // require a migration, approval or an edit to start hiding the candidate.
    let mut old = json!(Board::load(&c).unwrap());
    let item = &mut old["pending"][0]["event"]["changes"][0];
    assert_eq!(item["secretId"], "s");
    item.as_object_mut().unwrap().remove("secretId");
    let raw = old.to_string();
    c.execute("UPDATE project_timeline SET data=?1 WHERE id=1", [&raw])
        .unwrap();
    for tool in ["get_timeline", "list_events"] {
        let result = read(
            &c,
            &json!({"includeChanges":true,"status":"candidate"}),
            tool,
        )
        .unwrap();
        assert_eq!(result["items"][0]["changes"], json!([]));
        assert!(!result.to_string().contains("暗中保护"));
    }
    assert_eq!(
        c.query_row("SELECT data FROM project_timeline WHERE id=1", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        raw
    );
}
