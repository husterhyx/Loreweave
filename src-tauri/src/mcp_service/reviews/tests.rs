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
fn crossing(choices: Value) -> Connection {
    let c = fixture();
    let mut board = json!(super::super::events::Board::default());
    board["branches"] = json!({
        "groups":[{"id":"g","name":"渡口"}],
        "nodes":[{"groupId":"g","id":"buy","kind":"choice","title":"是否买票",
            "options":[{"id":"yes","label":"买票"},{"id":"no","label":"离开"}]}],
        "routes":[{"id":"ship","name":"夜航","choices":choices},
                  {"id":"stay","name":"留下","choices":{"buy":"no"}}]
    });
    c.execute(
        "INSERT INTO project_timeline VALUES(1,?1)",
        [board.to_string()],
    )
    .unwrap();
    let doc = |route: &str, text: &str| {
        json!({"type":"doc","attrs":{"routeId":route},
        "content":[{"type":"paragraph","content":[{"type":"text","text":text}]}]})
        .to_string()
    };
    c.execute(
        "UPDATE documents SET content=?1,sort_order=0 WHERE id='a'",
        [doc("", "码头")],
    )
    .unwrap();
    c.execute(
        "INSERT INTO documents(id,title,kind,content,sort_order) VALUES
        ('skip','绕路','body',?1,1),('hall','候船室','body',?2,2),('stay','留在岸边','body',?3,3)",
        params![
            doc("", "走远路"),
            doc("ship", "验票"),
            doc("stay", "还在等")
        ],
    )
    .unwrap();
    c
}

#[test]
fn scene_review_uses_only_visible_references_for_evidence_and_incremental_checks() {
    let c = crossing(json!({"buy":"yes"}));
    let body = json!({"type":"doc","content":[
        {"type":"paragraph","attrs":{"sceneBoundary":{"id":"s","storyScope":{"kind":"routes","ids":["ship"]}}},
         "content":[{"type":"text","text":"寄信"},
            {"type":"flagToken","attrs":{"targetId":"f","phase":"setup","tokenId":"post","title":"海鸥邮戳"}},
            {"type":"text","text":"留下", "marks":[{"type":"storyRoute","attrs":{"routeId":"stay"}},
                {"type":"documentReference","attrs":{"targetId":"b"}}]}]},
        {"type":"paragraph","attrs":{"sceneBoundary":{"end":true}},"content":[{"type":"text","text":"天亮了"}]}
    ]});
    c.execute("UPDATE documents SET content=?1 WHERE id='a'", [body.to_string()]).unwrap();
    c.execute("INSERT INTO documents(id,title,kind,content) VALUES('f','海鸥邮戳','flag','原说明')", []).unwrap();
    let query = |route:&str, changed:bool| queue(&c,json!({"routeId":route,"documentId":"a","changedOnly":changed}));
    for (route, key) in [("ship","f"),("stay","b")] {
        let view=query(route,false);
        assert_eq!(view["evidence"].as_array().unwrap().len(),1, "{view}");
        assert_eq!(view["evidence"][0]["documentId"],key);
        submit(&c,&json!({"items":[{"documentId":"a","routeId":route,
            "sourceRevision":view["documents"][0]["revision"],"completed":true}]})).unwrap();
        assert_eq!(query(route,true)["total"],0);
    }
    let stay = query("stay",false);
    let write = |doc: &Value| {
        c.execute("UPDATE documents SET content=?1 WHERE id='a'", [doc.to_string()]).unwrap();
    };
    let mut sent = body.clone();
    sent["content"][0]["content"][0]["text"] = json!("他把信投入蓝色邮筒。");
    write(&sent);
    assert_eq!(query("ship",true)["documents"][0]["state"], "recheck");
    assert_eq!(query("stay",true)["total"], 0);
    assert_eq!(query("stay",false)["resultDigest"], stay["resultDigest"]);
    assert!(submit(&c,&json!({"items":[{"documentId":"a","routeId":"stay",
        "sourceRevision":stay["documents"][0]["revision"],"completed":true}]})).is_err());
    let mut kept = body.clone();
    kept["content"][0]["content"][2]["text"] = json!("炉里还留着火。");
    write(&kept);
    assert_eq!(query("stay",true)["documents"][0]["state"], "recheck");
    assert_eq!(query("ship",true)["total"], 0);
    let mut common = body.clone();
    common["content"][1]["content"][0]["text"] = json!("天还没亮。");
    write(&common);
    for route in ["stay", "ship"] {
        assert_eq!(query(route,true)["documents"][0]["state"], "recheck");
    }
    write(&body);
    c.execute("UPDATE documents SET content='新说明' WHERE id='f'", []).unwrap();
    assert_eq!(query("ship",true)["documents"][0]["state"],"recheck");
    assert_eq!(query("stay",true)["total"],0);
    assert_eq!(query("stay",false)["resultDigest"],stay["resultDigest"]);
}

#[test]
fn routed_reviews_position_anchors_in_the_visible_text_even_without_references() {
    let c = crossing(json!({"buy":"yes"}));
    let write = |hidden: &str, at: &str| {
        let body = json!({"type":"doc","attrs":{"routeId":"stay"},"content":[
            {"type":"paragraph","attrs":{"sceneBoundary":{"id":"s","storyScope":{"kind":"routes","ids":["ship"]}}},
             "content":[{"type":"text","text":hidden},
                {"type":"timeAnchor","attrs":{"stamp":{"id":"clock","timelineId":"main","mode":"free","value":at}},
                 "marks":[{"type":"storyRoute","attrs":{"routeId":"stay"}}]},
                {"type":"text","text":"留下", "marks":[{"type":"storyRoute","attrs":{"routeId":"stay"}}]}]}
        ]});
        c.execute("UPDATE documents SET content=?1 WHERE id='a'", [body.to_string()]).unwrap();
    };
    let review = || queue(&c, json!({"documentId":"a"}));
    write("投信", "23:59");
    submit(&c,&json!({"items":[{"documentId":"a","sourceRevision":review()["documents"][0]["revision"],
        "completed":true}]})).unwrap();
    write("他走到邮筒旁投信。", "23:59");
    assert_eq!(review()["documents"][0]["state"], "current");
    write("他走到邮筒旁投信。", "00:12");
    assert_eq!(review()["documents"][0]["state"], "recheck");
}
#[test]
fn inherited_scene_clocks_invalidate_only_dependent_reviews_and_change_digests() {
    let c = crossing(json!({"buy":"yes"}));
    let scope = |id: &str| json!({"kind":"routes","ids":[id]});
    let scene = |id: &str| json!({"id":id,"storyScope":scope(id)});
    let mark = |id: &str| {
        json!({"type":"timeAnchor","attrs":{"stamp":{
        "timelineId":"main","id":id,"mode":"free","value":id}}})
    };
    let write = |id: &str, blocks: Value| {
        let body = json!({"type":"doc","content":blocks});
        c.execute(
            "UPDATE documents SET content=?1 WHERE id=?2",
            params![body.to_string(), id],
        )
        .unwrap();
    };
    let switch = |shared: bool| {
        let ids = if shared {
            json!(["ship", "stay"])
        } else {
            json!(["stay"])
        };
        write(
            "a",
            json!([
                {"type":"paragraph","content":[mark("23:58")]},
                {"type":"paragraph","attrs":{"sceneBoundary":scene("ship")},"content":[mark("23:59")]},
                {"type":"paragraph","attrs":{"sceneBoundary":{"id":"late","storyScope":{"kind":"routes","ids":ids}}},
                 "content":[mark("00:12")]}
            ]),
        );
    };
    switch(false);
    write(
        "skip",
        json!([{"type":"paragraph","attrs":{"sceneBoundary":scene("ship")},
        "content":[{"type":"text","text":"邮筒"}]}]),
    );
    write(
        "stay",
        json!([{"type":"paragraph","content":[{"type":"text","text":"寄信",
        "marks":[{"type":"storyRoute","attrs":{"routeId":"ship"}}]}]}]),
    );
    let digest = |id: &str| {
        let b = super::super::events::Board::load(&c).unwrap();
        super::super::events::time::Index::dependencies(&c, &b)
            .unwrap()
            .document_digest(id)
    };
    let docs = ["skip", "hall", "stay"];
    let original = docs.map(digest);
    let status = |id: &str, route: &str, only: bool| {
        let mut args = json!({"documentId":id,"changedOnly":only});
        if !route.is_empty() {
            args["routeId"] = json!(route);
        }
        queue(&c, args)
    };
    for id in ["skip", "stay"] {
        for route in ["", "ship", "stay"] {
            let view = status(id, route, false);
            let mut done = json!({"documentId":id,"sourceRevision":view["documents"][0]["revision"],"completed":true});
            if !route.is_empty() {
                done["routeId"] = json!(route);
            }
            submit(&c, &json!({"items":[done]})).unwrap();
        }
    }
    for shared in [false, true, false] {
        switch(shared);
        for (id, before) in docs.iter().zip(&original) {
            assert_eq!(&digest(id) != before, shared, "{id}");
        }
        for id in ["skip", "stay"] {
            for route in ["", "ship", "stay"] {
                let changed = shared && route != "stay";
                assert_eq!(
                    status(id, route, true)["total"],
                    usize::from(changed),
                    "{id} {route}"
                );
                assert_eq!(
                    status(id, route, false)["documents"][0]["state"],
                    if changed { "recheck" } else { "current" }
                );
            }
        }
    }
}

#[test]
fn inherited_unanswered_route_rejects_completion_and_reopens_legacy_checks() {
    let c = crossing(json!({}));
    let req = json!({"documentId":"hall"});
    let review = queue(&c, req.clone());
    assert_eq!(review["route"]["incomplete"], true);
    let revision = &review["documents"][0]["revision"];
    let item = json!({"documentId":"hall","sourceRevision":revision,"completed":true});
    for route in [json!({}), json!({"routeId":"ship"}), json!({"choices":{}})] {
        let mut done = item.clone();
        done.as_object_mut()
            .unwrap()
            .extend(route.as_object().unwrap().clone());
        let err = submit(&c, &json!({"items":[done]})).unwrap_err();
        assert!(err.contains("补齐路线选择"), "{err}");
    }
    let mut old = Board::load(&c).unwrap();
    assert!(old.checks.is_empty());
    let fp = Index::new(&c)
        .unwrap()
        .for_document("hall")
        .unwrap()
        .scoped_signature(&old, "hall", "")
        .unwrap();
    old.checks.push(Check {
        route: "ship".into(),
        document_id: "hall".into(),
        check: "consistency".into(),
        excerpt: String::new(),
        fingerprint: fp,
        revision: revision.as_str().unwrap().into(),
        at: now(),
    });
    old.save(&c).unwrap();
    for scope in [
        req,
        json!({"documentId":"hall","routeId":"ship"}),
        json!({}),
    ] {
        let mut q = scope;
        q["changedOnly"] = json!(true);
        assert!(queue(&c, q)["documents"]
            .as_array()
            .unwrap()
            .iter()
            .any(|d| d["documentId"] == "hall" && d["state"] == "recheck"));
    }
}

#[test]
fn unknown_ending_blocks_completion() {
    check_unresolved_ending(json!({"kind":"manual","label":"渡船获准离港","value":"unknown"}));
}

#[test]
fn pending_ending_blocks_completion() {
    check_unresolved_ending(json!({"kind":"pending"}));
}

fn check_unresolved_ending(condition: Value) {
    let c = crossing(json!({"buy":"yes"}));
    let mut timeline = json!(super::super::events::Board::load(&c).unwrap());
    timeline["branches"]["nodes"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"night","groupId":"g","title":"夜航","kind":"ending","condition":condition
        }));
    timeline["branches"]["links"] = json!([{"from":"buy","optionId":"yes","to":"night"}]);
    let save = |timeline: &Value| {
        c.execute(
            "UPDATE project_timeline SET data=?1",
            [timeline.to_string()],
        )
        .unwrap();
    };
    save(&timeline);
    let done = |id: &str| {
        json!({"documentId":id,"completed":true,
        "sourceRevision":Source::load(&c,id).unwrap().unwrap().revision})
    };
    let ship = json!({"documentId":"hall"});
    let stay = json!({"documentId":"stay"});
    assert_eq!(
        queue(&c, json!({"inspection":"issues","routeId":"ship"}))["incomplete"],
        true
    );
    assert_eq!(
        queue(&c, json!({"inspection":"flags","routeId":"ship"}))["incomplete"],
        true
    );
    for selector in [
        json!({}),
        json!({"routeId":"ship"}),
        json!({"choices":{"buy":"yes"}}),
    ] {
        let mut item = done("hall");
        item.as_object_mut()
            .unwrap()
            .extend(selector.as_object().unwrap().clone());
        let result = submit(&c, &json!({"items":[done("stay"),item]}));
        assert!(
            result.is_err(),
            "unresolved ending accepted for {selector}: {result:?}"
        );
        assert!(Board::load(&c).unwrap().checks.is_empty());
        let mut scope = ship.clone();
        scope
            .as_object_mut()
            .unwrap()
            .extend(selector.as_object().unwrap().clone());
        assert_eq!(queue(&c, scope)["route"]["incomplete"], true);
    }
    submit(&c, &json!({"items":[done("stay")]})).unwrap();
    assert_eq!(queue(&c, stay.clone())["documents"][0]["state"], "current");

    // Simulate a previously accepted completion, even with a matching fingerprint.
    let mut saved = Board::load(&c).unwrap();
    let fingerprint = Index::new(&c)
        .unwrap()
        .for_document("hall")
        .unwrap()
        .scoped_signature(&saved, "hall", "")
        .unwrap();
    saved.checks.push(Check {
        route: "ship".into(),
        document_id: "hall".into(),
        check: "consistency".into(),
        excerpt: String::new(),
        fingerprint,
        revision: done("hall")["sourceRevision"].as_str().unwrap().into(),
        at: now(),
    });
    saved.save(&c).unwrap();
    assert_eq!(queue(&c, ship.clone())["documents"][0]["state"], "recheck");
    for mut scope in [
        ship.clone(),
        json!({"routeId":"ship","visibleOnly":true}),
        json!({}),
    ] {
        scope["changedOnly"] = json!(true);
        let changed = queue(&c, scope);
        let docs = changed["documents"].as_array().unwrap();
        assert!(docs
            .iter()
            .any(|d| d["documentId"] == "hall" && d["state"] == "recheck"));
        assert!(!docs.iter().any(|d| d["documentId"] == "stay"));
    }
    timeline["branches"]["nodes"][1]["condition"] =
        json!({"kind":"manual","label":"渡船获准离港","value":"yes"});
    save(&timeline);
    submit(&c, &json!({"items":[done("hall")]})).unwrap();
    for scope in [ship, stay] {
        assert_eq!(
            queue(&c, scope.clone())["documents"][0]["state"],
            "current",
            "{scope}"
        );
    }
}

#[test]
fn visible_queue_uses_preview_order_jumps_and_filtered_keyword_matches() {
    let c = crossing(json!({"buy":"yes"}));
    let body = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":"到达码头"},
        {"type":"text","text":"岸边等候","marks":[{"type":"storyRoute","attrs":{"routeId":"stay"}}]},
        {"type":"storyCue","attrs":{"id":"cue","kind":"choice","nodeId":"buy","jumps":{"yes":{"documentId":"hall"}}}}]}]});
    c.execute(
        "UPDATE documents SET content=?1 WHERE id='a'",
        [body.to_string()],
    )
    .unwrap();
    let args = json!({"routeId":"ship","visibleOnly":true,"maxTokens":6000});
    let review = queue(&c, args.clone());
    assert_eq!(
        review["documents"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["documentId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        vec!["a", "hall"]
    );
    assert_eq!(queue(&c, json!({"routeId":"ship"}))["total"], 5);
    let mut filter = args.clone();
    filter["query"] = json!("岸边等候");
    assert_eq!(queue(&c, filter)["total"], 0);
    assert_eq!(
        queue(&c, json!({"choices":{"buy":"yes"},"visibleOnly":true}))["total"],
        2
    );
    let revision = &review["documents"][0]["revision"];
    submit(&c,&json!({"items":[{"documentId":"a","sourceRevision":revision,"routeId":"ship","completed":true}]})).unwrap();
    let mut changed = args;
    changed["changedOnly"] = json!(true);
    let pending = queue(&c, changed);
    assert_eq!(pending["total"], 1);
    assert_eq!(pending["documents"][0]["documentId"], "hall");
    for invalid in [
        json!({"visibleOnly":true}),
        json!({"visibleOnly":true,"routeId":"ship","documentId":"hall"}),
        json!({"visibleOnly":true,"routeId":"ship","inspection":"issues"}),
    ] {
        assert!(read(&c, &invalid, "get_review_context").is_err());
    }
}

#[test]
fn requirement_identity_and_reviews_survive_primary_source_and_time_anchor_changes() {
    let c = crossing(json!({"buy":"yes"}));
    let mut board = json!(super::super::events::Board::load(&c).unwrap());
    let manual = json!({"kind":"manual","label":"已买票","value":"no"});
    board["events"] = json!([{"id":"gate","title":"检票","timelineId":"main","start":"夜晚",
        "sequence":1,"progress":"written","requirement":manual,
        "sources":[{"role":"mention","documentId":"a"}]}]);
    let update = |b: &Value| {
        c.execute(
            "UPDATE project_timeline SET data=?1 WHERE id=1",
            [b.to_string()],
        )
        .unwrap();
    };
    update(&board);
    let args = json!({"inspection":"issues","routeId":"ship"});
    let first = queue(&c, args.clone());
    let issue = &first["items"][0];
    assert_eq!(issue["kind"], "requirement", "{first}");
    let id = &issue["issueId"];
    let rev = Source::load(&c, "a").unwrap().unwrap().revision;
    let new = json!({"documentId":"a","routeId":"ship","sourceRevision":rev,"issueId":id,"text":"船票在哪里？"});
    let old_id = doc::hash(&json!([
        "requirement",
        "a",
        "gate",
        null,
        null,
        null,
        issue["message"]
    ]));
    let mut legacy = new.clone();
    legacy["issueId"] = json!(old_id);
    legacy["text"] = json!("上次检查的批注");
    submit(&c, &json!({"items":[new,legacy]})).unwrap();
    let anchor = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"timeAnchor","attrs":{"stamp":{"id":"mark","timelineId":"main","eventId":"gate","phase":"after"}}},
        {"type":"text","text":"站台"}]}]});
    c.execute(
        "UPDATE documents SET content=?1 WHERE id='skip'",
        [anchor.to_string()],
    )
    .unwrap();
    board["events"][0]["sources"]
        .as_array_mut()
        .unwrap()
        .push(json!({"role":"primary","documentId":"hall"}));
    update(&board);
    let latest = queue(&c, args.clone());
    assert_eq!(latest["issueCount"], 1);
    assert_eq!(latest["total"], 1);
    assert_eq!(latest["items"][0]["documentId"], "hall");
    assert_eq!(
        latest["items"][0]["documentIds"],
        json!(["a", "hall", "skip"])
    );
    for doc in ["a", "skip", "hall"] {
        let scoped = queue(
            &c,
            json!({"inspection":"issues","documentId":doc,"routeId":"ship"}),
        );
        assert_eq!(scoped["items"][0]["issueId"], *id);
        assert_eq!(scoped["total"], 1);
    }
    let by_old = queue(&c, json!({"issueId":old_id,"routeId":"ship"}));
    assert_eq!(by_old["items"][0]["issueId"], *id);
    let list = read(&c, &json!({"issueId":id,"routeId":"ship"}), "list_reviews").unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
}

#[test]
fn audit_leave_edits_the_existing_plan_and_protects_the_document_revision() {
    let c = fixture();
    let mut board = json!(super::super::events::Board::default());
    board["branches"] = json!({
      "groups":[{"id":"inn","name":"旅店"}],
      "nodes":[{"id":"guest","groupId":"inn","title":"旅客","kind":"choice",
      "options":[{"id":"yes","label":"收留"},{"id":"no","label":"离开"}]}],
      "routes":[{"id":"warm","name":"留宿","choices":{"guest":"yes"}},
                {"id":"cold","name":"离开","choices":{"guest":"no"}}]
    });
    c.execute(
        "INSERT OR REPLACE INTO project_timeline VALUES(1,?1)",
        [board.to_string()],
    )
    .unwrap();
    let flag = json!({"type":"doc","content":[{"type":"flagPlan","attrs":{"id":"lock","phase":"setup","title":"钥匙"}}]});
    let raw = json!({"type":"doc","content":[{"type":"paragraph","content":[
      {"type":"text","text":"掌柜收好钥匙。"},
      {"type":"flagToken","attrs":{"targetId":"f","planId":"lock","tokenId":"first","phase":"setup"}}]}]});
    c.execute(
        "INSERT INTO documents(id,title,kind,content) VALUES('f','钥匙','flag',?1)",
        [flag.to_string()],
    )
    .unwrap();
    c.execute(
        "UPDATE documents SET content=?1 WHERE id='a'",
        [raw.to_string()],
    )
    .unwrap();
    let issues = || queue(&c, json!({"inspection":"issues","checkEnding":true}));
    assert_eq!(issues()["total"], 2);
    let mut action = json!({"routeId":"warm","flagId":"f","key":"lock","reason":"留给下一部",
        "documentRevision":reads::lookup(&c,"f").unwrap().unwrap().revision});
    let updated = flag_leave(&c, &action).unwrap();
    assert!(flag_leave(&c, &action).is_err());
    let one = issues();
    assert_eq!(one["total"], 1);
    assert_eq!(one["items"][0]["routeId"], "cold");
    let report = queue(
        &c,
        json!({"inspection":"flags","documentId":"f","compareRoutes":["warm","cold"]}),
    );
    assert_eq!(report["items"][0]["report"]["status"], "deferred");
    assert_eq!(report["items"][1]["report"]["status"], "open");
    let mut proposal = item(&c);
    proposal["excerpt"] = json!("钥匙");
    proposal["issueId"] = one["items"][0]["issueId"].clone();
    proposal["routeId"] = json!("cold");
    submit(&c, &json!({"items":[proposal]})).unwrap();
    let listed = read(
        &c,
        &json!({"issueId":proposal["issueId"],"routeId":"cold"}),
        "list_reviews",
    )
    .unwrap();
    assert_eq!(listed["items"][0]["issueId"], proposal["issueId"]);
    action["documentRevision"] = updated["revision"].clone();
    action["remove"] = json!(true);
    flag_leave(&c, &action).unwrap();
    assert_eq!(issues()["total"], 2);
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
            Some(folder) => store::delete_directory(id.into(), folder, "临时目录".into(),
                std::collections::HashMap::from([(doc.id,doc.revision)])).unwrap(),
            None => store::delete_document(id.into(), doc.id, doc.revision).unwrap(),
        };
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
            route: String::new(),
            document_id: id.clone(),
            revision: index.source(id).unwrap().revision.clone(),
            fingerprint: index
                .for_document(id)
                .unwrap()
                .scoped_signature(&b, id, "")
                .unwrap(),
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
