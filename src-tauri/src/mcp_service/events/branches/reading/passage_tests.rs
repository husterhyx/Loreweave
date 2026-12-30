use super::*;

// The same five saved routes are used to check the ordinary reader and the
// selection inspector. The quick route meets the condition but jumps past it.
fn expedition() -> (Connection, Board, Value) {
    let db = Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE directories(id TEXT,sort_order INTEGER,created_at INTEGER);
        CREATE TABLE documents(id TEXT,title TEXT,content TEXT,kind TEXT,directory_id TEXT,sort_order INTEGER);").unwrap();
    let board = Board {
        events: vec![Event {
            id: "trip".into(),
            title: "共同进入遗迹".into(),
            ..Event::default()
        }],
        branches: decode(&json!({
            "groups":[{"id":"g","name":"远行"}],
            "nodes":[
                {"groupId":"g","id":"go","kind":"choice","title":"如何探索",
                 "options":[{"id":"both","label":"结伴"},{"id":"alone","label":"独自前往"},{"id":"hear","label":"听人转述"}]},
                {"groupId":"g","id":"together","kind":"event","eventId":"trip"},
                {"groupId":"g","id":"talk","kind":"choice","title":"是否叙旧",
                 "options":[{"id":"stay","label":"留下"},{"id":"skip","label":"赶路"}]}
            ],
            "links":[{"from":"go","optionId":"both","to":"together"}],
            "routes":[
                {"id":"friends","name":"同行","choices":{"go":"both","talk":"stay"}},
                {"id":"alone","name":"独行","choices":{"go":"alone","talk":"stay"}},
                {"id":"heard","name":"转述","choices":{"go":"hear","talk":"stay"}},
                {"id":"open","name":"未决定","choices":{"talk":"stay"}},
                {"id":"quick","name":"匆匆赶路","choices":{"go":"both","talk":"skip"}}
            ]
        })).unwrap(),
        ..Board::default()
    };
    let start = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"storyCue","attrs":{"id":"question","kind":"choice","nodeId":"go"}},
        {"type":"storyCue","attrs":{"id":"next","kind":"choice","nodeId":"talk",
            "jumps":{"skip":{"documentId":"b","pointId":"end"}}}}
    ]}]});
    let body = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":"还记得我们一起走进遗迹吗？","marks":[
            {"type":"storyRoute","attrs":{"storyScope":{"kind":"event","id":"trip"}}}
        ]},
        {"type":"storyCue","attrs":{"kind":"point","id":"end","label":"途中"}},
        {"type":"text","text":"前方就是渡口。"}
    ]}]});
    for (id, doc) in [("a", &start), ("b", &body)] {
        db.execute(
            "INSERT INTO documents VALUES(?1,?1,?2,'body',NULL,0)",
            [id, &doc.to_string()],
        )
        .unwrap();
    }
    (db, board, body)
}

#[test]
fn expedition_conditions_and_reader_path_are_distinct() {
    let (db, board, _) = expedition();
    let graph = Graph::new(&board, true).unwrap();
    let scope = json!({"kind":"event","id":"trip"});
    assert_eq!(
        graph.match_scope(&scope).unwrap(),
        json!({"matched":["friends","quick"],"uncertain":["open"]})
    );
    for id in ["friends", "alone", "heard", "open", "quick", "friends"] {
        let args = json!({"routeId":id,"reading":{"mode":"preview"}});
        let (_, _, reading) = project(&db, &board, &args, true).unwrap();
        let page = reading.pages.iter().find(|p| p.id == "b").unwrap();
        assert_eq!(page.text.contains("一起走进"), id == "friends", "{id}");
        assert!(page.text.contains("前方就是渡口"));
        assert_eq!(!reading.warnings.is_empty(), id == "open");
    }
    let (_, _, trial) = project(&db, &board, &json!({"reading":{"mode":"trial"}}), true).unwrap();
    assert_eq!(trial.prompt.unwrap()["nodeId"], "go");
}

fn request(board: &Board, draft: &Value, first: usize) -> Value {
    json!({"documentId":"b","revision":doc::hash(&json!(board)), "draft":draft,"first":first,"last":first})
}

#[test]
fn saved_routes_report_the_rule_and_the_jump_separately_without_writing() {
    let (db, board, draft) = expedition();
    db.execute_batch("PRAGMA query_only=ON;").unwrap();
    let query = request(&board, &draft, 0);
    let out = inspect::compare(&db, &board, &query).unwrap();
    assert_eq!(out["source"], "local");
    assert_eq!(out["scope"]["id"], "trip");
    let rows = &out["rows"];
    for (i, (status, read)) in [
        ("reached", "visible"),
        ("blocked", "hidden"),
        ("blocked", "hidden"),
        ("unknown", "unknown"),
        ("reached", "jump"),
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(rows[i]["status"], *status);
        assert_eq!(rows[i]["reading"], *read);
        assert_eq!(rows[i]["routeId"], board.branches.routes[i].id);
    }
    let choice = rows[2]["evidence"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["kind"] == "choice")
        .unwrap();
    assert_eq!(choice["optionId"], "both");
    assert_eq!(choice["actualId"], "hear");
    assert_eq!(rows[4]["jump"]["nodeId"], "talk");
    assert_eq!(rows[4]["jump"]["pointId"], "end");
    let later = inspect::compare(&db, &board, &request(&board, &draft, 1)).unwrap();
    assert_eq!(later["rows"][4]["reading"], "visible");
    assert_eq!(later["source"], "document");
    assert_eq!(out, inspect::compare(&db, &board, &query).unwrap());
    let mut stale = query;
    stale["revision"] = json!("old");
    assert!(inspect::compare(&db, &board, &stale)
        .unwrap_err()
        .contains("VERSION_CONFLICT"));
}

#[test]
fn duplicate_text_and_inline_marks_use_the_live_tree_and_exact_jump_position() {
    let (db, board, mut draft) = expedition();
    let line = json!({"type":"text","text":"相同的句子。"});
    let nodes = &mut draft["content"][0]["content"];
    nodes[0] = line.clone();
    nodes[2] = line;
    for (i, expected) in ["jump", "visible"].iter().enumerate() {
        let out = inspect::compare(&db, &board, &request(&board, &draft, i)).unwrap();
        assert_eq!(out["rows"][4]["reading"], *expected);
    }
    let mut range = request(&board, &draft, 0);
    range["last"] = json!(1);
    assert!(inspect::compare(&db, &board, &range)
        .unwrap_err()
        .contains("分段核对"));
    draft["content"][0]["content"][1]["attrs"]["id"] = json!("changed");
    let broken = inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap();
    assert_eq!(broken["rows"][4]["reading"], "unknown");
    assert!(broken["rows"][4]["warning"]
        .as_str()
        .unwrap()
        .contains("定位点"));
    let saved: String = db
        .query_row("SELECT content FROM documents WHERE id='b'", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert!(!saved.contains("相同的句子"));
}

#[test]
fn inheritance_local_overrides_unanswered_and_invalid_conditions_stay_distinct() {
    let (db, mut board, _) = expedition();
    board.branches.routes.push(
        decode(&json!({"id":"missing","name":"未选择去留","choices":{"go":"both"}})).unwrap(),
    );
    let draft = json!({"type":"doc","attrs":{"routeId":"alone"},"content":[
        {"type":"paragraph","attrs":{"sceneBoundary":{"id":"first","storyScope":{"kind":"node","id":"go","optionId":"both"}}},
            "content":[{"type":"text","text":"第一句"},{"type":"text","marks":[{"type":"bold"}],"text":"加粗"}]},
        {"type":"image","attrs":{"storyScope":{"kind":"common"}}},
        {"type":"paragraph","attrs":{"sceneBoundary":{"end":true}},"content":[
            {"type":"text","text":"沿用整篇"},
            {"type":"text","text":"待定","marks":[{"type":"storyRoute","attrs":{"routeId":"?"}}]},
            {"type":"text","text":"失效","marks":[{"type":"storyRoute","attrs":{"storyScope":{"kind":"node","id":"go","optionId":"lost"}}}]}
        ]}
    ]});
    let check = |i| inspect::compare(&db, &board, &request(&board, &draft, i)).unwrap();
    let mut range = request(&board, &draft, 0);
    range["last"] = json!(1);
    let scene = inspect::compare(&db, &board, &range).unwrap();
    assert_eq!(scene["source"], "scene");
    assert_eq!(scene["rows"][1]["reading"], "hidden");
    assert_eq!(scene["rows"][3]["status"], "unknown");
    assert_eq!(scene["rows"][5]["reading"], "unknown");
    assert_eq!(scene["rows"][5]["unanswered"], "talk");
    range["last"] = json!(2);
    assert!(inspect::compare(&db, &board, &range)
        .unwrap_err()
        .contains("不同的剧情范围"));
    let local = check(2);
    assert_eq!(local["source"], "local");
    assert_eq!(local["rows"][1]["reading"], "visible");
    let whole = check(3);
    assert_eq!(whole["source"], "document");
    assert_eq!(whole["rows"][1]["reading"], "visible");
    assert_eq!(whole["rows"][0]["reading"], "hidden");
    assert_eq!(check(4)["rows"][0]["status"], "pending");
    assert_eq!(check(5)["rows"][0]["reading"], "unknown");
}

#[test]
fn rule_evidence_uses_the_last_change_on_the_active_path() {
    let (db, mut board, mut draft) = expedition();
    let change = |value: &str| {
        decode::<world::Change>(
            &json!({"id":"clue","kind":"knowledge","subject":"p","target":"s","value":value}),
        )
        .unwrap()
    };
    board.world.initial.push(change("线索"));
    board.events[0].changes.push(change("知情"));
    board
        .branches
        .nodes
        .push(decode(&json!({"groupId":"g","id":"merge","kind":"merge","title":"叙旧"})).unwrap());
    board.branches.nodes.push(
        decode(
            &json!({"groupId":"g","id":"check","kind":"condition","title":"了解秘密",
        "condition":{"kind":"all","items":[{"kind":"fact","factId":"clue","op":"eq","value":"知情"},
            {"kind":"not","items":[{"kind":"choice","nodeId":"go","optionId":"alone"}]}]}}),
        )
        .unwrap(),
    );
    for link in [
        json!({"from":"together","to":"merge"}),
        json!({"from":"go","optionId":"alone","to":"merge"}),
        json!({"from":"go","optionId":"hear","to":"merge"}),
        json!({"from":"merge","to":"check"}),
    ] {
        board.branches.links.push(decode(&link).unwrap());
    }
    draft["content"][0]["content"][0]["marks"][0]["attrs"]["storyScope"] =
        json!({"kind":"node","id":"check"});
    let out = inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap();
    let rows = &out["rows"];
    for (i, source, value, status) in [
        (0, json!("trip"), "知情", "reached"),
        (2, Value::Null, "线索", "blocked"),
    ] {
        let facts = &rows[i]["evidence"][1];
        assert_eq!(facts["expected"], "知情");
        assert_eq!(facts["values"][0]["eventId"], source);
        assert_eq!(facts["values"][0]["value"], value);
        assert_eq!(rows[i]["status"], status);
    }
    assert_eq!(rows[3]["status"], "unknown");
    assert_eq!(rows[4]["reading"], "jump");
}

#[test]
fn a_whole_chapter_can_be_skipped_only_if_the_destination_exists() {
    let (db, board, draft) = expedition();
    let raw: String = db
        .query_row("SELECT content FROM documents WHERE id='a'", [], |r| {
            r.get(0)
        })
        .unwrap();
    let mut a = doc::parse(&raw);
    a["content"][0]["content"][1]["attrs"]["jumps"]["skip"] = json!({"documentId":"c"});
    db.execute(
        "UPDATE documents SET content=?1 WHERE id='a'",
        [a.to_string()],
    )
    .unwrap();
    let query = request(&board, &draft, 0);
    let check = || inspect::compare(&db, &board, &query).unwrap()["rows"][4].clone();
    assert_eq!(check()["reading"], "unknown");
    db.execute(
        "INSERT INTO documents VALUES('c','c',?1,'body',NULL,0)",
        [draft.to_string()],
    )
    .unwrap();
    assert_eq!(check()["reading"], "jump");
    assert_eq!(check()["jump"]["targetId"], "c");
    db.execute(
        "UPDATE documents SET content=?1 WHERE id='c'",
        [json!({"type":"doc","content":[]}).to_string()],
    )
    .unwrap();
    assert_eq!(check()["reading"], "unknown");
}

#[test]
fn later_jumps_do_not_invalidate_a_known_result_and_unreadable_landings_are_reported() {
    let (db, board, mut draft) = expedition();
    let after = json!({"type":"storyCue","attrs":{"kind":"choice","nodeId":"talk",
        "jumps":{"stay":{"documentId":"missing"},"skip":{"documentId":"missing"}}}});
    draft["content"][0]["content"]
        .as_array_mut()
        .unwrap()
        .push(after);
    let rows = &inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap()["rows"];
    assert_eq!(rows[0]["reading"], "visible");
    assert_eq!(rows[4]["reading"], "jump");
    // Jumping to an empty route projection fails even if the anchor is present.
    draft["content"][0]["content"]
        .as_array_mut()
        .unwrap()
        .truncate(2);
    let rows = &inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap()["rows"];
    assert_eq!(rows[4]["reading"], "unknown");
    assert!(rows[4]["warning"].as_str().unwrap().contains("目标"));
    let a = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"storyCue","attrs":{"kind":"choice","nodeId":"go","jumps":{"alone":{"documentId":"b"}}}}
    ]}]});
    db.execute(
        "UPDATE documents SET content=?1 WHERE id='a'",
        [a.to_string()],
    )
    .unwrap();
    let rows = &inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap()["rows"];
    assert_eq!(rows[1]["status"], "blocked");
    assert_eq!(rows[1]["reading"], "unknown");
    assert!(rows[1]["warning"].as_str().unwrap().contains("不可见"));
}

#[test]
fn invalid_route_and_dormant_saved_choice_do_not_supply_an_active_answer() {
    let (db, mut board, mut draft) = expedition();
    board
        .branches
        .routes
        .push(decode(&json!({"id":"bad","name":"旧稿","choices":{"go":"gone"}})).unwrap());
    board
        .branches
        .links
        .push(decode(&json!({"from":"together","to":"talk"})).unwrap());
    draft["content"][0]["content"][0]["marks"][0]["attrs"]["storyScope"] =
        json!({"kind":"node","id":"talk","optionId":"stay"});
    let rows = &inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap()["rows"];
    assert_eq!(rows[0]["status"], "reached");
    assert_eq!(rows[1]["status"], "blocked");
    assert_eq!(rows[1]["evidence"][0]["active"], false);
    assert!(rows[1]["evidence"][0]["actualId"].is_null());
    assert_eq!(rows[3]["reading"], "unknown");
    assert_eq!(rows[5]["reading"], "unknown");
    assert!(rows[5]["warning"].as_str().unwrap().contains("选择已失效"));
}

#[test]
fn unanswered_jump_stops_at_its_visible_join_before_the_next_chapter() {
    let (db, mut board, _) = expedition();
    board.branches.nodes[0].title = "是否购买纪念品".into();
    board.branches.nodes[0].options[0].label = "购买".into();
    board.branches.nodes[0].options[1].label = "放弃".into();
    let shop = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"storyCue","attrs":{"kind":"choice","nodeId":"go",
            "jumps":{"alone":{"documentId":"a","pointId":"exit"}}}},
        {"type":"text","text":"购买纪念品。"},
        {"type":"storyCue","attrs":{"kind":"point","id":"exit","label":"离开商店"}},
        {"type":"text","text":"走出商店。"}
    ]}]});
    let station = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":"所有人抵达车站。"}
    ]}]});
    for (id, doc) in [("a", &shop), ("b", &station)] {
        db.execute(
            "UPDATE documents SET content=?1 WHERE id=?2",
            [doc.to_string(), id.into()],
        )
        .unwrap();
    }
    // Both fully answered paths reach the station, only one reads the purchase.
    for (id, buys) in [("friends", true), ("alone", false)] {
        let (_, _, reading) = project(
            &db,
            &board,
            &json!({"routeId":id,"reading":{"mode":"preview"}}),
            true,
        )
        .unwrap();
        assert!(reading
            .pages
            .iter()
            .any(|p| p.text.contains("所有人抵达车站")));
        assert_eq!(
            reading
                .pages
                .iter()
                .any(|p| p.text.contains("购买纪念品。")),
            buys
        );
    }
    let mut before = request(&board, &shop, 0);
    before["documentId"] = json!("a");
    let inside = &inspect::compare(&db, &board, &before).unwrap()["rows"][3];
    assert_eq!(inside["reading"], "unknown");
    assert_eq!(inside["unanswered"], "go");
    let after = &inspect::compare(&db, &board, &request(&board, &station, 0)).unwrap()["rows"][3];
    assert_eq!(after["reading"], "visible");
    assert!(after.get("unanswered").is_none());
    before["first"] = json!(1);
    before["last"] = json!(1);
    assert_eq!(
        inspect::compare(&db, &board, &before).unwrap()["rows"][3]["reading"],
        "visible"
    );
}

#[test]
fn node_drill_down_uses_the_selected_route_when_identical_choices_have_different_dates() {
    let (db, mut board, draft) = expedition();
    board.clocks = decode(&json!([{"id":"main","name":"故事时间","mode":"day"}])).unwrap();
    board.events[0].timeline_id = "main".into();
    board.events[0].start = "3".into();
    board.events.push(decode(&json!({"id":"notice","title":"得知去向","timelineId":"main","start":"5",
        "changes":[{"id":"key","kind":"knowledge","subject":"guest","target":"clue","value":"知情"}]})).unwrap());
    let mut late = board.branches.routes[0].clone();
    late.id = "late".into();
    late.name = "延后同行".into();
    board.branches.routes.push(late);
    board.branches.overrides.push(
        decode(&json!({"routeId":"late","eventId":"trip","timelineId":"main","start":"8"}))
            .unwrap(),
    );
    let report = inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap();
    for (i, date, known) in [(0, "3", false), (5, "8", true)] {
        let args = json!({"routeId":report["rows"][i]["routeId"], "choices":board.branches.routes[0].choices});
        let mut projected = board.clone();
        let run = projected.simulate(&args, true).unwrap();
        projected.project(&run, args["routeId"].as_str()).unwrap();
        assert_eq!(projected.get("trip").unwrap().start, date);
        let facts = world::rows(
            &db,
            &projected,
            &json!({"eventId":"trip","phase":"after","includeSecrets":true}),
            &Value::Null,
        )
        .unwrap();
        assert_eq!(
            facts
                .iter()
                .any(|f| f["id"] == "key" && f["value"] == "知情"),
            known
        );
    }
}

#[test]
fn ordinary_blank_lines_do_not_inherit_a_conflicting_route_inside_a_selection() {
    let (db, board, _) = expedition();
    let line = |text: &str| {
        json!({"type":"paragraph","content":[{"type":"text","text":text,
        "marks":[{"type":"storyRoute","attrs":{"routeId":"friends"}}]}]})
    };
    let check = |between: Vec<Value>| {
        let mut blocks = vec![line("旅人点头。")];
        blocks.extend(between);
        blocks.push(line("她留了下来。"));
        let draft = json!({"type":"doc","attrs":{"routeId":"quick"},"content":blocks});
        let mut q = request(&board, &draft, 0);
        q["last"] = json!(if draft["content"][1]["type"] == "image" {
            2
        } else {
            1
        });
        inspect::compare(&db, &board, &q)
    };
    for blank in [
        vec![json!({"type":"paragraph"})],
        vec![
            json!({"type":"paragraph","attrs":{"sceneBoundary":null}}),
            json!({"type":"paragraph","content":[]}),
        ],
        vec![json!({"type":"blockquote","content":[{"type":"paragraph"}]})],
    ] {
        let report = check(blank).unwrap();
        assert_eq!(report["source"], "local");
        assert_eq!(report["rows"][0]["reading"], "visible");
        assert_eq!(report["rows"][1]["reading"], "hidden");
    }
    for boundary in [
        json!({"type":"image","attrs":{"src":"x"}}),
        json!({"type":"horizontalRule"}),
        json!({"type":"paragraph","content":[{"type":"timeAnchor","attrs":{"stamp":{"id":"a"}}}]}),
        json!({"type":"paragraph","attrs":{"sceneBoundary":{"id":"new"}}}),
        json!({"type":"paragraph","attrs":{"sceneBoundary":{"id":"new"}},"content":[]}),
    ] {
        assert!(check(vec![boundary])
            .unwrap_err()
            .contains("不同的剧情范围"));
    }
}

#[test]
fn soft_breaks_do_not_change_the_selected_route_or_hide_a_switch_in_the_text() {
    let (db, board, _) = expedition();
    let word = |text: &str, id: &str| json!({"type":"text","text":text,"marks":[{"type":"storyRoute","attrs":{"routeId":id}}]});
    let check = |id: &str| {
        let draft = json!({"type":"doc","attrs":{"routeId":"quick"},"content":[
            {"type":"paragraph","content":[{"type":"hardBreak"},word("晚安。","friends"),
                {"type":"hardBreak"},{"type":"hardBreak"},word("明天见。",id),{"type":"hardBreak"}]}
        ]});
        let mut q = request(&board, &draft, 0);
        q["last"] = json!(1);
        inspect::compare(&db, &board, &q)
    };
    let report = check("friends").unwrap();
    assert_eq!(report["source"], "local");
    assert_eq!(report["rows"][0]["reading"], "visible");
    assert_eq!(report["rows"][1]["reading"], "hidden");
    assert!(check("alone").unwrap_err().contains("不同的剧情范围"));
}

#[test]
fn route_set_order_does_not_split_a_selection_or_rewrite_the_draft() {
    let (db, board, _) = expedition();
    let part = |ids: Value| {
        json!({"type":"paragraph","content":[{"type":"text","text":"雪还在下。",
        "marks":[{"type":"storyRoute","attrs":{"storyScope":{"kind":"routes","ids":ids}}}]}]})
    };
    let draft = json!({"type":"doc","content":[part(json!(["friends","alone"])),part(json!(["alone","friends"]))]});
    let mut q = request(&board, &draft, 0);
    q["last"] = json!(1);
    let out = inspect::compare(&db, &board, &q).unwrap();
    assert_eq!(out["rows"][0]["reading"], "visible");
    assert_eq!(out["rows"][1]["reading"], "visible");
    assert_eq!(out["rows"][2]["reading"], "hidden");
    assert_eq!(q["draft"], draft);
    q["draft"]["content"][1] = part(json!(["alone", "heard"]));
    assert!(inspect::compare(&db, &board, &q)
        .unwrap_err()
        .contains("不同的剧情范围"));
}

#[test]
fn a_confirmed_jump_reports_the_landing_label_from_the_live_draft() {
    let (db, board, mut draft) = expedition();
    draft["content"][0]["content"][1]["attrs"]["label"] = json!("山顶");
    draft["content"][0]["content"]
        .as_array_mut()
        .unwrap()
        .insert(
            1,
            json!({"type":"storyCue","attrs":{"kind":"point","id":"mid","label":"山腰"}}),
        );
    let out = inspect::compare(&db, &board, &request(&board, &draft, 0)).unwrap();
    let jump = &out["rows"][4]["jump"];
    assert_eq!(jump["pointId"], "end");
    assert_eq!(jump["pointLabel"], "山顶");
}

#[test]
fn unanswered_paths_must_pass_every_visible_destination_before_the_selection() {
    let (db, board, _) = expedition();
    let mut draft = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"storyCue","attrs":{"kind":"choice","nodeId":"go","jumps":{
            "alone":{"documentId":"b","pointId":"mid"},"hear":{"documentId":"b","pointId":"top"}}}},
        {"type":"text","text":"山脚"},
        {"type":"storyCue","attrs":{"kind":"point","id":"mid","label":"山腰"}},
        {"type":"text","text":"山腰小路"},
        {"type":"storyCue","attrs":{"kind":"point","id":"top","label":"山顶"}},
        {"type":"text","text":"一起看日出。"}
    ]}]});
    let check = |body: &Value, i| {
        inspect::compare(&db, &board, &request(&board, body, i)).unwrap()["rows"].clone()
    };
    let base = check(&draft, 0);
    assert_eq!(base[1]["jump"]["pointLabel"], "山腰");
    assert_eq!(base[2]["jump"]["pointLabel"], "山顶");
    assert_eq!(base[3]["reading"], "unknown");
    assert_eq!(check(&draft, 1)[3]["reading"], "unknown");
    assert_eq!(check(&draft, 2)[3]["reading"], "visible");
    draft["content"][0]["content"][4]["attrs"]["storyScope"] =
        json!({"kind":"routes","ids":["heard"]});
    assert_eq!(check(&draft, 2)[3]["reading"], "unknown");
    draft["content"][0]["content"][4]["attrs"] = json!({"kind":"point","id":"gone"});
    assert_eq!(check(&draft, 2)[3]["reading"], "unknown");
}

#[test]
fn cross_chapter_unanswered_jump_requires_the_right_chapter_and_readable_landing() {
    let (db, board, _) = expedition();
    let mut a = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"storyCue","attrs":{"kind":"choice","nodeId":"go",
            "jumps":{"alone":{"documentId":"b","pointId":"join"}}}},
        {"type":"storyCue","attrs":{"kind":"point","id":"join","label":"同名旧位置"}}
    ]}]});
    let mut b = json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"text","text":"之前"},
        {"type":"storyCue","attrs":{"kind":"point","id":"join","label":"候车厅"}},
        {"type":"text","text":"之后"}
    ]}]});
    let c = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"结尾"}]}]});
    db.execute(
        "INSERT INTO documents VALUES('c','c',?1,'body',NULL,0)",
        [c.to_string()],
    )
    .unwrap();
    let set = |doc: &Value, id: &str| {
        db.execute(
            "UPDATE documents SET content=?1 WHERE id=?2",
            [doc.to_string(), id.into()],
        )
        .unwrap()
    };
    set(&a, "a");
    let before = inspect::compare(&db, &board, &request(&board, &b, 0)).unwrap();
    assert_eq!(before["rows"][3]["reading"], "unknown");
    assert_eq!(before["rows"][1]["jump"]["pointLabel"], "候车厅");
    assert_eq!(
        inspect::compare(&db, &board, &request(&board, &b, 1)).unwrap()["rows"][3]["reading"],
        "visible"
    );
    let mut last = request(&board, &c, 0);
    last["documentId"] = json!("c");
    let check = || inspect::compare(&db, &board, &last).unwrap()["rows"][3]["reading"].clone();
    b["content"][0]["content"].as_array_mut().unwrap().pop();
    set(&b, "b");
    assert_eq!(check(), "unknown");
    a["content"][0]["content"][0]["attrs"]["jumps"]["alone"] = json!({"documentId":"b"});
    set(&a, "a");
    set(&json!({"type":"doc","content":[]}), "b");
    assert_eq!(check(), "unknown");
    set(&c, "b");
    assert_eq!(check(), "visible");
    assert_eq!(
        inspect::compare(&db, &board, &request(&board, &c, 0)).unwrap()["rows"][3]["reading"],
        "visible"
    );
}
