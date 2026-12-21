//! Runs inside the isolated MCP integration test. Write through the public
//! tool dispatcher, then rewind the operations before testing other features.
use crate::mcp_service::{events, execute, memory::context::fits};
use crate::project_store as store;
use serde_json::{json, Value};
mod writes;

fn node<'a>(result: &'a Value, id: &str) -> &'a Value {
    result["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["id"] == id)
        .unwrap_or_else(|| panic!("missing node {id} in {result}"))
}

fn graph(events: &[Value], line: &Value) -> Value {
    let key = &events[0]["eventId"];
    let clue = &events[1]["eventId"];
    let storm = &events[2]["eventId"];
    let choices = json!({"guest":"yes","investigate":"search","land":"protect","staff":"stay"});
    let mut refused = choices.clone();
    refused["guest"] = json!("no");
    // Keep the dependent answer in both routes. It must have no effect if
    // the guest was never admitted.
    let nodes = json!([
        {"id":"guest","groupId":"inn","kind":"choice","title":"神秘旅客",
         "options":[{"id":"yes","label":"收留"},{"id":"no","label":"拒绝"}]},
        {"id":"key","groupId":"inn","kind":"event","title":"收到钥匙","eventId":key},
        {"id":"investigate","groupId":"inn","kind":"choice","title":"调查身份",
         "options":[{"id":"search","label":"调查"},{"id":"skip","label":"作罢"}]},
        {"id":"clue","groupId":"inn","kind":"event","title":"发现线索","eventId":clue},
        {"id":"join","groupId":"inn","kind":"merge","title":"天色渐暗"},
        {"id":"storm","groupId":"inn","kind":"event","title":"暴风雪来临","eventId":storm},
        {"id":"unlock","groupId":"inn","kind":"condition","title":"能打开地窖",
         "condition":{"kind":"fact","factId":"has-key","op":"eq","value":"是"}},
        {"id":"known","groupId":"inn","kind":"ending","title":"身世揭晓",
         "condition":{"kind":"event","eventId":clue}},
        {"id":"land","groupId":"village","kind":"choice","title":"村庄发展",
         "options":[{"id":"protect","label":"保护自然"},{"id":"develop","label":"商业开发"}]},
        {"id":"staff","groupId":"team","kind":"choice","title":"店员去留",
         "options":[{"id":"stay","label":"留下"},{"id":"leave","label":"离开"}]},
        {"id":"lights","groupId":"inn","kind":"ending","title":"灯火长明",
         "condition":{"kind":"all","items":[
           {"kind":"choice","nodeId":"guest","optionId":"yes"},
           {"kind":"choice","nodeId":"land","optionId":"protect"},
           {"kind":"not","items":[{"kind":"choice","nodeId":"staff","optionId":"leave"}]}
         ]}},
        {"id":"draft","groupId":"team","kind":"ending","title":"来年","condition":{"kind":"pending"}},
        {"id":"secret","groupId":"team","kind":"ending","title":"隐约的身影",
         "condition":{"kind":"fact","factId":"hidden-clue","op":"eq","value":"知情"}},
        {"id":"unknown","groupId":"team","kind":"condition","title":"雪停",
         "condition":{"kind":"manual","label":"风雪已停","value":"unknown"}}
    ]);
    json!({
        "groups":[{"id":"inn","name":"旅店"},{"id":"village","name":"村庄"},{"id":"team","name":"店员"}],
        "nodes":nodes,
        "links":[
            {"from":"guest","to":"key","optionId":"yes"},
            {"from":"key","to":"investigate"},
            {"from":"investigate","to":"clue","optionId":"search"},
            {"from":"investigate","to":"join","optionId":"skip"},
            {"from":"clue","to":"join"},
            {"from":"guest","to":"join","optionId":"no"},
            {"from":"join","to":"storm"},
            {"from":"storm","to":"unlock"},
            {"from":"storm","to":"known"},
            {"from":"storm","to":"secret"},
            {"from":"storm","to":"lights"}
        ],
        "routes":[
            {"id":"welcome","name":"留宿","choices":choices},
            {"id":"refuse","name":"谢绝","choices":refused}
        ],
        "overrides":[{"routeId":"refuse","eventId":storm,"timelineId":line,"start":"5","at":"21:30"}]
    })
}

fn check_passage(id: &str, clock: &Value, storm: &Value, subject: &Value) {
    // Add markup around an existing anchor without replacing the paragraph.
    let mut body = store::create_document(id.into(), "雪夜".into(), "body".into(), None).unwrap();
    body.content = json!({"type":"doc","attrs":{"timeMode":"independent"},
        "content":[{"type":"paragraph","content":[
            {"type":"timeAnchor","attrs":{"stamp":{"id":"snow","timelineId":clock,"eventId":storm,"phase":"after"}}},
            {"type":"text","text":"🌨️门已锁天将明"}
        ]}]}).to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let rev = execute(
        "read_document",
        &json!({"projectId":id,"documentId":body.id,"mode":"semantic"}),
    )
    .unwrap();
    execute(
        "edit_document",
        &json!({"projectId":id,"documentId":body.id,"operationId":events::uuid(),
        "expectedRevision":rev["revision"],"passages":[{"scope":"welcome"},
            {"blockIndex":0,"offset":2,"endOffset":5,"scope":"refuse"}]}),
    )
    .unwrap();
    for (route, visible) in [("refuse", "门已锁"), ("welcome", "🌨️天将明")] {
        let view = execute(
            "get_branches",
            &json!({"projectId":id,"routeId":route,
            "reading":{"mode":"preview","documentId":body.id},"maxTokens":500}),
        )
        .unwrap();
        assert_eq!(view["text"].as_str().unwrap().trim(), visible);
    }
    let mixed = json!({"projectId":id,"time":{"documentId":body.id,"offset":0,"endOffset":6}});
    assert!(execute("get_context", &mixed).unwrap_err().contains("跨越"));
    // This independent chapter has no previous clock for the opposite
    // route. Only a shared marker can provide both versions of the storm.
    let hidden = execute("get_relations", &json!({"projectId":id,"settingId":subject,
        "time":{"documentId":body.id,"offset":2,"timelineId":clock}})).unwrap();
    assert_eq!(hidden["timeResolved"], false);
    assert_eq!(hidden["items"], json!([]));
    let mut marked = store::read_project_document(id.into(), body.id.clone()).unwrap().unwrap();
    let mut shared: Value = serde_json::from_str(&marked.content).unwrap();
    shared["content"][0]["content"][0]["marks"] = json!([{"type":"storyRoute","attrs":{"routeId":""}}]);
    marked.content = shared.to_string();
    store::save_document(id.into(), marked).unwrap();
    for (offset, route, key, at) in [
        (0, "welcome", "是", "20:00"),
        (2, "refuse", "否", "21:30"),
        (5, "welcome", "是", "20:00"),
    ] {
        let time = json!({"documentId":body.id,"offset":offset,"timelineId":clock});
        let state = execute(
            "get_relations",
            &json!({"projectId":id,"settingId":subject,"time":time}),
        )
        .unwrap();
        assert_eq!(state["items"][0]["value"], key);
        let ctx = execute(
            "get_context",
            &json!({"projectId":id,"time":time,
            "includeRelations":true,"settingId":subject}),
        )
        .unwrap();
        assert_eq!(ctx["relations"], state["items"]);
        assert_eq!(ctx["events"][0]["at"], at);
        let doc = execute(
            "read_document",
            &json!({"projectId":id,"documentId":body.id,
            "time":{"offset":offset},"mode":"semantic"}),
        )
        .unwrap();
        assert_eq!(doc["time"]["route"]["routeId"], route);
        assert!(doc["time"]["segments"][0]["times"][0]["label"]
            .as_str()
            .unwrap()
            .contains(at));
    }
    assert!(execute(
        "get_context",
        &json!({"projectId":id,"routeId":"welcome",
        "time":{"documentId":body.id,"offset":2}})
    )
    .is_err());
    let review = |route: &str| {
        execute(
            "get_review_context",
            &json!({"projectId":id,
        "documentId":body.id,"routeId":route,"maxTokens":6000}),
        )
        .unwrap()
    };
    let a = review("welcome");
    let b = review("refuse");
    assert_eq!(a["events"][0]["at"], "20:00");
    assert_eq!(b["events"][0]["at"], "21:30");
    assert_ne!(a["digest"], b["digest"]);
    let args = json!({"projectId":id,"documentId":body.id,"maxTokens":6000});
    let automatic = execute("get_review_context", &args).unwrap();
    assert_eq!(automatic, a);
    let preview = execute("get_branches", &json!({"projectId":id,"routeId":"welcome",
        "reading":{"mode":"preview"},"maxTokens":6000})).unwrap();
    let visible = execute("get_review_context", &json!({"projectId":id,"routeId":"welcome",
        "visibleOnly":true,"maxTokens":6000})).unwrap();
    assert_eq!(visible["total"],preview["total"]);
    assert_eq!(visible["documents"][0]["documentId"], preview["items"][0]["id"]);
    let mut custom = args.clone();
    custom["choices"] = json!({"guest":"no"});
    assert_eq!(
        execute("get_review_context", &custom).unwrap()["route"]["routeId"],
        Value::Null
    );
    let mut cached = args.clone();
    cached["knownDigest"] = a["digest"].clone();
    assert_eq!(
        execute("get_review_context", &cached).unwrap()["unchanged"],
        true
    );
    let complete = || execute("submit_review", &json!({"projectId":id,"operationId":events::uuid(),
        "items":[{"documentId":body.id,"sourceRevision":a["documents"][0]["revision"],"completed":true}]}));
    // This fixture has both a pending ending and an ending with a guarded condition.
    // Authorize the review only after resolving both. The unrelated standalone
    // "雪停" condition remains unknown and must not block completion.
    assert_eq!(automatic["route"]["incomplete"], true);
    assert!(complete().unwrap_err().starts_with("INVALID_ARGUMENT"));
    let revision = execute("get_project", &json!({"projectId":id})).unwrap();
    let resolved = execute("manage_branches", &json!({"projectId":id,"operationId":events::uuid(),
        "expectedRevision":revision["revision"],"patch":{"nodes":[
            {"id":"draft","groupId":"team","kind":"ending","title":"来年",
             "condition":{"kind":"choice","nodeId":"staff","optionId":"leave"}},
            {"id":"secret","groupId":"team","kind":"ending","title":"隐约的身影",
             "condition":{"kind":"choice","nodeId":"guest","optionId":"yes"}}
        ]}})).unwrap();
    assert_ne!(review("welcome")["route"]["incomplete"], true);
    let completion = complete().unwrap();
    assert_eq!(
        execute("get_review_context", &args).unwrap()["documents"][0]["state"],
        "current"
    );
    assert_eq!(review("refuse")["documents"][0]["state"], "recheck");
    let second=execute("submit_review",&json!({"projectId":id,"operationId":events::uuid(),"items":[{"routeId":"refuse","documentId":body.id,"sourceRevision":a["documents"][0]["revision"],"completed":true}]})).unwrap();
    assert_eq!(review("refuse")["documents"][0]["state"], "current");
    assert_eq!(review("welcome")["documents"][0]["state"], "current");
    execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":events::uuid(),"restoreId":second["operationId"]}),
    )
    .unwrap();
    let queue = execute(
        "get_review_context",
        &json!({"projectId":id, "changedOnly":true,"maxTokens":6000}),
    )
    .unwrap();
    assert!(queue["documents"]
        .as_array()
        .unwrap()
        .iter()
        .all(|d| d["documentId"] != body.id));
    execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":events::uuid(),
        "restoreId":completion["operationId"]}),
    )
    .unwrap();
    execute(
        "restore_operation",
        &json!({"projectId":id,"operationId":events::uuid(),"restoreId":resolved["operationId"]}),
    ).unwrap();
    let latest = store::read_project_document(id.into(), body.id).unwrap().unwrap();
    store::delete_document(id.into(), latest.id, latest.revision).unwrap();
}

fn check_shared_anchors(id: &str, clock: &Value, key: &Value, storm: &Value) {
    let mut body =
        store::create_document(id.into(), "共用场景".into(), "body".into(), None).unwrap();
    let mark = |event: &Value, name: &str| {
        json!({"type":"paragraph","content":[
        {"type":"timeAnchor","attrs":{"stamp":{"id":name,"timelineId":clock,"eventId":event,
            "value":"旧时间","phase":"during"}}},{"type":"text","text":"下雪了"}]})
    };
    body.content = json!({"type":"doc","attrs":{"timeMode":"independent"},"content":[
        mark(key, "key"), mark(storm, "storm"), mark(&json!("missing"), "gone")
    ]})
    .to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let query = |tool: &str, block: i32, route: Option<&str>| {
        let mut args =
            json!({"projectId":id, "time":{"documentId":body.id,"blockIndex":block,"offset":0}});
        if let Some(route) = route {
            args["routeId"] = json!(route);
        }
        execute(tool, &args).unwrap()
    };
    let point = |block, route| {
        query("get_context", block, route)["time"]["segments"][0]["times"][0].clone()
    };
    assert_eq!(point(0, None)["label"], "第 1 天 · 收到钥匙 · 进行中");
    assert_eq!(query("get_relations", 0, None)["timeResolved"], true);
    // An override on the only applicable route wins. When both paths
    // agree on a new time, the unused base schedule must not break consensus.
    let mut sample = events::Board::load(&store::open_database(id).unwrap()).unwrap();
    let mut extra = sample.branches.overrides[0].clone();
    extra.route_id = "welcome".into();
    sample.branches.overrides.push(extra.clone());
    extra.event_id = key.as_str().unwrap().to_owned();
    extra.start = "2".into();
    sample.branches.overrides.push(extra);
    let run = sample.simulate(&json!({}), false).unwrap();
    let shared = sample.shared_anchor_times(&run, false).unwrap();
    let line = clock.as_str().unwrap();
    let snow = &shared[storm.as_str().unwrap()][line];
    assert!(!snow.varies);
    assert_eq!(snow.slot.at, "21:30");
    let gift = &shared[key.as_str().unwrap()][line];
    assert!(!gift.varies);
    assert_eq!(gift.slot.start, "2");
    for (block, route, reason) in [
        (0, Some("refuse"), "当前路线不经过此事件"),
        (1, None, "时间因路线而异"),
        (2, None, "关联事件已失效"),
    ] {
        let p = point(block, route);
        assert_eq!(p["label"], reason);
        assert_eq!(p["uncertain"], true);
        let state = query("get_relations", block, route);
        assert_eq!(state["timeResolved"], false);
        assert_eq!(state["items"], json!([]));
    }
    assert!(point(1, Some("refuse"))["label"]
        .as_str()
        .unwrap()
        .contains("21:30"));
    assert!(point(1, Some("welcome"))["label"]
        .as_str()
        .unwrap()
        .contains("20:00"));
    let trial =
        events::branches::preview_route(id.into(), json!({"reading":{"mode":"trial"},"trail":[]}))
            .unwrap();
    assert_eq!(
        trial["board"]["anchorTimes"][key.as_str().unwrap()][line]["slot"]["start"],
        "1"
    );
    let mut scoped = mark(key, "visible");
    scoped["attrs"] = json!({"storyScope":{"kind":"event","id":key}});
    body.content = json!({"type":"doc","content":[scoped]}).to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    for (route, visible) in [("refuse", false), ("welcome", true)] {
        let view = execute(
            "get_branches",
            &json!({"projectId":id,"routeId":route,
            "reading":{"mode":"preview","documentId":body.id}}),
        )
        .unwrap();
        assert_eq!(view["visible"], visible);
    }
    // A scene on an otherwise hidden page resumes the same route's last
    // event, including when an intervening paragraph has a different clock.
    let mut blue = mark(key, "blue");
    blue["content"][0]["attrs"]["stamp"]["phase"] = json!("after");
    blue["attrs"] = json!({"sceneBoundary":{"id":"post","storyScope":{"kind":"routes","ids":["welcome"]}}});
    let mut fire = mark(storm, "fire");
    fire["attrs"] = json!({"sceneBoundary":{"end":true}});
    body.content = json!({"type":"doc","attrs":{"routeId":"refuse"},"content":[blue,fire,
        {"type":"paragraph","attrs":{"sceneBoundary":{"id":"mail","storyScope":{"kind":"routes","ids":["welcome"]}}},
         "content":[{"type":"text","text":"投信"}]}
    ]}).to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    for route in [None, Some("welcome")] {
        assert_eq!(point(2, route)["anchorId"], "blue");
        assert_eq!(point(2, route)["eventId"], *key);
        let state = query("get_relations", 2, route);
        assert_eq!(state["timeResolved"], true);
        assert!(state["items"].as_array().unwrap().iter().any(|f|
            f["id"] == "has-key" && f["value"] == "是" && f["eventId"] == *key
        ), "{state}");
    }
    assert_eq!(point(1, None)["anchorId"], "fire");
    // In a common chapter the only route hint may be on the scene itself.
    body.content = json!({"type":"doc","content":[blue]}).to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let batch = execute("read_documents", &json!({"projectId":id,"mode":"semantic",
        "documents":[{"documentId":body.id,"time":{"blockIndex":0,"offset":0}}]})).unwrap();
    let first = &batch["items"][0]["time"];
    assert_eq!(first["route"]["routeId"], "welcome", "{batch}");
    assert_eq!(first["segments"][0]["times"][0]["anchorId"], "blue");

    // A common clock is older than both route-specific ones. The scene must
    // compare its actual routes, including the time of day within a single day.
    let scene = |name: &str, ids: Value, detail: &str| {
        let mut block = json!({"type":"paragraph","attrs":{"sceneBoundary":{
            "id":name,"storyScope":{"kind":"routes","ids":ids}}},
            "content":[{"type":"text","text":"回信"}]});
        if !detail.is_empty() {
            block["content"].as_array_mut().unwrap().insert(0, json!({"type":"timeAnchor",
                "attrs":{"stamp":{"id":name,"timelineId":clock,"mode":"day","value":"1","detail":detail}}}));
        }
        block
    };
    let both = json!(["welcome", "refuse"]);
    let mut common = scene("earlier", both.clone(), "23:58");
    common["attrs"] = json!({});
    let mut tree = json!({"type":"doc","attrs":{"timeMode":"reset"},"content":[common,
        scene("mail",json!(["welcome"]),"23:59"),scene("stove",json!(["refuse"]),"00:12"),
        scene("together",both.clone(),"")]});
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    assert_eq!(point(3, Some("welcome"))["detail"], "23:59");
    assert_eq!(point(3, Some("refuse"))["detail"], "00:12");
    assert_eq!(point(3, None)["label"], "时间因路线而异");
    let state = query("get_relations", 3, None);
    assert_eq!(state["timeResolved"], false);
    assert_eq!(state["items"], json!([]));
    tree["content"][3] = scene("together", both.clone(), "00:12");
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    assert_eq!(point(3, None)["anchorId"], "together");
    assert_eq!(query("get_relations", 3, None)["timeResolved"], true);
    let read = execute(
        "read_document",
        &json!({"projectId":id,"documentId":body.id,
        "time":{"blockIndex":3,"offset":0}}),
    )
    .unwrap();
    assert_eq!(
        read["time"]["segments"][0]["times"][0]["detail"], "00:12",
        "{read}"
    );
    tree["content"][3] = scene("together", both.clone(), "");
    tree["content"][1] = scene("mail", json!(["welcome"]), "00:12");
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let same = point(3, None);
    assert_eq!(same["detail"], "00:12");
    assert!(same.get("anchorId").is_none());
    tree["content"][0] = json!({"type":"paragraph"});
    tree["content"][1] = scene("mail", json!(["welcome"]), "");
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    assert_eq!(point(3, None)["label"], "时间待确定");
    assert_eq!(query("get_relations", 3, None)["timeResolved"], false);
    tree["content"][2] = scene("stove", json!(["refuse"]), "");
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let empty = query("get_context", 3, None);
    assert_eq!(empty["time"]["segments"][0]["reason"], "时间待确定");
    assert_eq!(query("get_relations", 3, None)["items"], json!([]));

    // A single physical event can have different schedules on the two routes.
    tree["content"][3]["content"] = mark(storm, "wind")["content"].clone();
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let varies = point(3, None);
    assert_eq!(varies["label"], "时间因路线而异");
    assert_eq!(varies["anchorId"], "wind");
    assert_eq!(query("get_relations", 3, None)["timeResolved"], false);
    let batch = execute(
        "read_documents",
        &json!({"projectId":id,"mode":"semantic",
        "documents":[{"documentId":body.id,"time":{"blockIndex":3,"offset":0}}]}),
    )
    .unwrap();
    assert_eq!(batch["items"][0]["time"]["segments"][0]["times"][0], varies);

    // The next chapter has no marker and no whole-document route. Only
    // the scope of the upstream scene changes, then changes back.
    tree["content"][1] = scene("mail", json!(["welcome"]), "23:59");
    tree["content"][2] = scene("stove", json!(["refuse"]), "00:12");
    tree["content"][3] = scene("together", both.clone(), "");
    body.content = tree.to_string();
    store::save_document(id.into(), body.clone()).unwrap();
    let mut next =
        store::create_document(id.into(), "寄信回访".into(), "body".into(), None).unwrap();
    next.content =
        json!({"type":"doc","content":[scene("reply",json!(["welcome"]),"")]}).to_string();
    store::save_document(id.into(), next.clone()).unwrap();
    let mut cursor = execute("get_changes", &json!({"projectId":id})).unwrap()["cursor"].clone();
    for routes in [both, json!(["refuse"])] {
        tree["content"][2] = scene("stove", routes, "00:12");
        body.content = tree.to_string();
        store::save_document(id.into(), body.clone()).unwrap();
        let delta = execute("get_changes", &json!({"projectId":id,"cursor":cursor})).unwrap();
        assert!(
            delta["items"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row["id"] == next.id && row["changes"] == json!(["timeContextChanged"])),
            "{delta}"
        );
        cursor = delta["cursor"].clone();
    }
    let latest = store::read_project_document(id.into(), next.id)
        .unwrap()
        .unwrap();
    store::delete_document(id.into(), latest.id, latest.revision).unwrap();
    let latest = store::read_project_document(id.into(), body.id).unwrap().unwrap();
    store::delete_document(id.into(), latest.id, latest.revision).unwrap();
}

pub(crate) fn exercise(id: &str) {
    let access = |permission: &str| {
        crate::mcp::runtime()
            .lock()
            .settings
            .projects
            .insert(id.into(), permission.into());
    };
    let read = |tool: &str, mut args: Value| {
        args["projectId"] = json!(id);
        execute(tool, &args).unwrap_or_else(|e| panic!("{tool} {args}: {e}"))
    };
    let revision = || read("get_project", json!({}))["revision"].clone();
    let request = |patch: Value| json!({"projectId":id,"operationId":events::uuid(),"expectedRevision":revision(),"patch":patch});
    let initial = revision();
    let initial_direct = events::project_timeline(id.into()).unwrap()["world"]["direct"]
        .as_bool()
        .unwrap();
    let toggle = |enabled: bool| {
        let b = events::project_timeline(id.into()).unwrap();
        events::save_timeline(
            id.into(),
            b["revision"].as_str().unwrap().into(),
            if enabled {
                json!({"type":"world","direct":true,"secret":{"id":"guest-identity","title":"旅客身份","content":"故乡的来客"}})
            } else {
                json!({"type":"world","direct":initial_direct,"removeSecret":"guest-identity"})
            },
        )
        .unwrap();
    };
    // Dynamic attributes use a separate switch from direct event writes.
    toggle(true);
    let line = read(
        "manage_timeline",
        json!({"operationId":events::uuid(),
        "expectedRevision":revision(),"action":"createTimeline","name":"旅店营业天数","mode":"day"}),
    );
    let clock = &line["timelineId"];
    let owner = read(
        "create_document",
        json!({"operationId":events::uuid(),
        "expectedRevision":revision(),"kind":"setting","title":"旅店店主",
        "setting":{"base":"character","summary":"负责保管地窖钥匙。"}}),
    );
    let subject = &owner["documentId"];
    let mut fact = json!({"id":"has-key","kind":"attribute","subject":subject,
        "name":"持有钥匙","format":"boolean","value":"否"});
    let original = read(
        "propose_relations",
        json!({"operationId":events::uuid(),
        "expectedRevision":revision(),"items":[fact]}),
    );
    assert_eq!(original["relations"]["status"], "confirmed");
    fact["value"] = json!("是");
    let events = read(
        "propose_events",
        json!({"operationId":events::uuid(),"items":[
            {"title":"收到钥匙","timelineId":clock,"start":"1","changes":[fact]},
            {"title":"发现线索","timelineId":clock,"start":"2","changes":[{"id":"hidden-clue",
                "kind":"knowledge","target":"guest-identity","subject":subject,"value":"知情"}]},
            {"title":"暴风雪来临","requirement":{"kind":"fact","factId":"has-key","op":"eq","value":"是"},"schedules":[{"timelineId":clock,"start":"3","at":"20:00"}]}
        ]}),
    );
    let saved = events["items"].as_array().unwrap();
    assert!(saved.iter().all(|e| e["status"] == "confirmed"));
    let storm = &saved[2]["eventId"];
    let create = request(graph(saved, clock));
    for role in ["read", "suggest"] {
        access(role);
        assert!(read("get_branches", json!({}))["items"]
            .as_array()
            .unwrap()
            .is_empty());
        assert!(execute("manage_branches", &create)
            .unwrap_err()
            .starts_with("PERMISSION_DENIED"));
    }
    access("write");
    let cursor = read("get_changes", json!({}))["cursor"].clone();
    let built = execute("manage_branches", &create).unwrap();
    assert_eq!(built, execute("manage_branches", &create).unwrap());
    assert_eq!(built["projectRevision"], revision());
    let changed = read("get_changes", json!({"cursor":cursor}));
    assert!(changed["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["type"] == "branches"));
    let mut stale = create.clone();
    stale["operationId"] = json!(events::uuid());
    assert!(execute("manage_branches", &stale)
        .unwrap_err()
        .starts_with("VERSION_CONFLICT"));
    // The valid rename must roll back with the invalid cycle.
    for bad in [
        json!({"groups":[{"id":"inn","name":"错误改名"}],"links":[{"from":"storm","to":"guest"}]}),
        json!({"nodes":[{"id":"ghost","groupId":"inn","title":"不存在","kind":"event","eventId":"missing"}]}),
        json!({"routes":[{"id":"bad","name":"错误路线","choices":{"guest":"missing"}}]}),
        json!({"overrides":[{"routeId":"refuse","eventId":storm,"timelineId":clock,"start":"明天"}]}),
    ] {
        assert!(
            execute("manage_branches", &request(bad.clone())).is_err(),
            "{bad}"
        );
        assert_eq!(revision(), built["projectRevision"]);
    }

    access("read");
    let preview = |route: &str| read("get_branches", json!({"routeId":route,"maxTokens":6000}));
    let welcome = preview("welcome");
    let refuse = preview("refuse");
    let solution = read(
        "get_branches",
        json!({"findNodeId":"lights","maxTokens":500}),
    );
    assert_eq!(solution["status"], "found");
    assert_eq!(solution["choices"]["guest"], "yes");
    let deep = read(
        "get_branches",
        json!({"explore":true,"maxPaths":1,"maxTokens":500}),
    );
    assert_eq!(deep["truncated"], true);
    assert!(!deep.to_string().contains("unreachable"));
    let problems = read(
        "get_review_context",
        json!({"inspection":"issues","maxTokens":6000}),
    );
    let hits = problems["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["kind"] == "requirement" && i["eventId"] == *storm)
        .collect::<Vec<_>>();
    assert_eq!(hits.len(), 1, "{problems}");
    assert_eq!(hits[0]["routeId"], "refuse");
    let item = read(
        "get_review_context",
        json!({"issueId":hits[0]["issueId"],"routeId":"refuse"}),
    );
    assert_eq!(item["items"][0]["requirement"]["factId"], "has-key");
    let key = &saved[0]["eventId"];
    let mut at_key = json!({"eventId":key,"compareRoutes":["welcome"],"maxTokens":6000});
    let after = read("get_relations", at_key.clone());
    at_key["phase"] = json!("after");
    assert_eq!(after, read("get_relations", at_key.clone()));
    let held = |result: &Value| result["items"].as_array().unwrap().iter()
        .find(|v| v["id"] == "has-key").unwrap()["value"].clone();
    let one = read("get_relations", json!({"routeId":"welcome","eventId":key,"maxTokens":6000}));
    assert_eq!(held(&after), held(&one));
    assert_eq!(held(&after),"是");
    at_key["phase"] = json!("before");
    assert_eq!(held(&read("get_relations", at_key)), "否");
    let diff = read(
        "get_relations",
        json!({"eventId":storm,"phase":"before","compareRoutes":["welcome","refuse"],"maxTokens":6000}),
    );
    assert!(!diff.to_string().contains("hidden-clue"));
    assert!(diff["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["routeId"] == "welcome" && v["id"] == "has-key" && v["value"] == "是"));
    let compact = read(
        "get_relations",
        json!({"eventId":storm,"phase":"before","compareRoutes":["welcome","refuse"],"maxTokens":500}),
    );
    assert_eq!(diff["resultDigest"], compact["resultDigest"]);
    assert!(fits(&compact, 500));
    assert!(!welcome.to_string().contains("hidden-clue"));
    assert_eq!(node(&welcome, "secret")["status"], "unknown");
    let author = read(
        "get_branches",
        json!({"routeId":"welcome","includeSecrets":true,"maxTokens":6000}),
    );
    assert_eq!(node(&author, "secret")["status"], "reached");
    assert!(welcome["digest"].is_string());
    assert_ne!(welcome["digest"], refuse["digest"]);
    assert_eq!(
        read(
            "get_branches",
            json!({"routeId":"welcome","knownDigest":welcome["digest"],
        "maxTokens":6000})
        )["unchanged"],
        true
    );
    for n in ["investigate", "key", "clue", "unlock", "known", "lights"] {
        assert_eq!(node(&welcome, n)["status"], "reached", "{n}");
        assert_eq!(node(&refuse, n)["status"], "blocked", "{n}");
    }
    for route in [&welcome, &refuse] {
        assert_eq!(node(route, "storm")["status"], "reached");
        assert_eq!(node(route, "draft")["status"], "pending");
        assert_eq!(node(route, "unknown")["status"], "unknown");
    }
    let leave = read(
        "get_branches",
        json!({"routeId":"welcome","choices":{"staff":"leave"},"maxTokens":6000}),
    );
    assert_eq!(node(&leave, "lights")["status"], "blocked");
    assert_eq!(node(&leave, "known")["status"], "reached");
    let restored = read(
        "get_branches",
        json!({"routeId":"refuse","choices":{"guest":"yes"},"maxTokens":6000}),
    );
    assert_eq!(node(&restored, "known")["status"], "reached");
    let no_clue = read(
        "get_branches",
        json!({"choices":{"guest":"yes","investigate":"skip"},"maxTokens":6000}),
    );
    assert_eq!(node(&no_clue, "known")["status"], "blocked");
    assert_eq!(node(&no_clue, "unlock")["status"], "reached");
    assert_eq!(node(&no_clue, "lights")["status"], "unknown");
    assert_eq!(preview("welcome"), welcome);
    for tool in [
        "get_branches",
        "get_timeline",
        "list_events",
        "get_relations",
        "get_context",
        "get_review_context",
    ] {
        assert!(
            execute(tool, &json!({"projectId":id,"routeId":"missing"})).is_err(),
            "{tool}"
        );
    }

    for (route, count, day, time, key) in [
        ("welcome", 3, "3", "20:00", "是"),
        ("refuse", 1, "5", "21:30", "否"),
    ] {
        for tool in ["get_timeline", "list_events"] {
            let data = read(
                tool,
                json!({"timelineId":clock,"routeId":route,"includeSchedules":true}),
            );
            assert_eq!(data["total"], count);
            let event = &data["items"][count - 1];
            assert_eq!(event["eventId"], *storm);
            assert_eq!(event["revision"], saved[2]["revision"]);
            assert_eq!(event["start"], day);
            assert_eq!(event["schedules"][0]["at"], time);
        }
        let state = read(
            "get_relations",
            json!({"eventId":storm,"settingId":subject,"routeId":route}),
        );
        assert_eq!(state["items"][0]["value"], key);
        let context = read(
            "get_context",
            json!({"eventId":storm,"settingId":subject,"routeId":route,
            "includeRelations":true,"query":"钥匙"}),
        );
        assert_eq!(context["relations"], state["items"]);
        assert_eq!(context["events"][0]["eventId"], *storm);
        assert_eq!(context["events"][0]["at"], time);
        if route == "refuse" {
            assert!(!context["events"].to_string().contains("收到钥匙"));
        }
    }
    let undecided = read(
        "get_relations",
        json!({"eventId":storm,"settingId":subject}),
    );
    assert_eq!(undecided["route"]["routeRequired"], true);
    assert_eq!(undecided["items"], json!([]));
    let canonical = read("get_timeline", json!({"eventId":storm}));
    assert_eq!(canonical["items"][0]["start"], "3");
    assert_eq!(canonical["items"][0]["at"], "20:00");
    assert_eq!(revision(), built["projectRevision"]);

    let mut ids = std::collections::BTreeSet::new();
    let mut offset = 0;
    loop {
        let page = read(
            "get_branches",
            json!({"routeId":"welcome","groupId":"inn",
            "offset":offset,"maxTokens":500}),
        );
        assert!(fits(&page, 500));
        for n in page["items"].as_array().unwrap() {
            assert_eq!(n["groupId"], "inn");
            assert!(ids.insert(n["id"].as_str().unwrap().to_owned()));
        }
        let Some(next) = page["nextOffset"].as_u64() else {
            break;
        };
        assert!(next > offset);
        offset = next;
    }
    assert_eq!(ids.len(), 9);
    access("write");
    writes::exercise(id, subject, storm);
    check_passage(id, clock, storm, subject);
    check_shared_anchors(id, clock, &saved[0]["eventId"], storm);
    // Convergence preserves earlier facts until a shared event explicitly
    // supersedes one of them. The conditional clue still depends on the guest.
    fact["value"] = json!("否");
    let shared = read(
        "propose_relations",
        json!({"operationId":events::uuid(),"eventId":storm,
        "expectedRevision":revision(),"items":[fact]}),
    );
    assert_eq!(shared["relations"]["status"], "confirmed");
    for route in ["welcome", "refuse"] {
        let state = read(
            "get_relations",
            json!({"eventId":storm,"settingId":subject,"routeId":route}),
        );
        assert_eq!(state["items"][0]["value"], "否");
        assert_eq!(node(&preview(route), "unlock")["status"], "blocked");
    }
    assert_eq!(node(&preview("welcome"), "known")["status"], "reached");
    let backup = store::create_auto_backup(id.into(), 3).unwrap();
    let copy = store::import_project(backup).unwrap();
    {
        let original = store::open_database(id).unwrap();
        let restored = store::open_database(&copy.id).unwrap();
        use crate::mcp_service::{memory, reviews};
        assert_eq!(events::snapshot(&original).unwrap(), events::snapshot(&restored).unwrap());
        assert_eq!(reviews::snapshot(&original).unwrap(), reviews::snapshot(&restored).unwrap());
        assert_eq!(memory::snapshot(&original).unwrap(), memory::snapshot(&restored).unwrap());
    }
    let b = events::project_timeline(id.into()).unwrap();
    assert_eq!(
        events::project_timeline(copy.id).unwrap()["branches"],
        b["branches"]
    );

    for op in [&shared, &built, &events, &original, &owner, &line] {
        read(
            "restore_operation",
            json!({"operationId":events::uuid(),"restoreId":op["operationId"]}),
        );
    }
    toggle(false);
    assert_eq!(revision(), initial);
}
