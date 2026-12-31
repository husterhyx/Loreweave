use super::*;

fn fixture() -> (Connection, Board) {
    let c = Connection::open_in_memory().unwrap();
    c.execute_batch("CREATE TABLE directories(id TEXT,sort_order INTEGER,created_at INTEGER);
 CREATE TABLE documents(id TEXT,title TEXT,content TEXT,kind TEXT,directory_id TEXT,sort_order INTEGER);
 CREATE TABLE project_reviews(id INTEGER PRIMARY KEY,data TEXT);
 INSERT INTO documents VALUES('key','钥匙','{}','flag',NULL,0);").unwrap();
    let b=Board{branches:decode(&json!({"groups":[{"id":"g","name":"雪夜"}],
 "nodes":[{"id":"guest","groupId":"g","kind":"choice","title":"旅客",
 "options":[{"id":"yes","label":"留"},{"id":"no","label":"拒绝"}]}],
 "routes":[{"id":"a","name":"长明","choices":{"guest":"yes"}},{"id":"b","name":"归途","choices":{"guest":"no"}}]})).unwrap(),..Board::default()};
    let tree = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"锈迹"},
 {"type":"flagToken","attrs":{"targetId":"key","phase":"setup","tokenId":"setup"}}]}]});
    c.execute(
        "INSERT INTO documents VALUES('01','来客',?1,'body',NULL,1)",
        [tree.to_string()],
    )
    .unwrap();
    (c, b)
}
#[test]
fn author_controls_endings_and_only_confirmed_routes_can_have_omissions() {
    let (c, mut b) = fixture();
    let normal = inspect(&c, &b, &json!({}), true).unwrap();
    assert_eq!(normal["items"], json!([]));
    assert_eq!(normal["lanes"][0]["flags"]["key"]["pending"], 1);
    let ending = inspect(&c, &b, &json!({"checkEnding":true}), false).unwrap();
    assert_eq!(ending["issueCount"], 1);
    assert_eq!(ending["items"].as_array().unwrap().len(), 2);
    b.branches.routes[1].choices.clear();
    let partial = inspect(&c, &b, &json!({"checkEnding":true}), true).unwrap();
    assert_eq!(partial["incomplete"], json!(["b"]));
    assert!(!partial["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["routeId"] == "b" && r["kind"] == "flag"));
}
#[test]
fn shared_issue_keeps_per_route_decisions_and_invalidates_changed_evidence() {
    let (c, b) = fixture();
    let a = json!({"inspection":"issues","checkEnding":true});
    let before = inspect(&c, &b, &a, true).unwrap();
    let i = &before["items"][0];
    let key = format!("issue:{}:a", i["issueId"].as_str().unwrap());
    let board = json!({"threads":[],"checks":[],"audit":{(key):{"decision":"intentional","fingerprint":i["fingerprint"],"reason":"作者备注"}}});
    c.execute(
        "INSERT INTO project_reviews VALUES(1,?1)",
        [board.to_string()],
    )
    .unwrap();
    let after = inspect(&c, &b, &a, false).unwrap();
    assert_eq!(after["items"][0]["decision"], "intentional");
    assert!(after["items"][1].get("decision").is_none());
    assert!(!after.to_string().contains("作者备注"));
    c.execute(
        "UPDATE documents SET content=replace(content,'锈迹','旧刻痕')",
        [],
    )
    .unwrap();
    let changed = inspect(&c, &b, &a, true).unwrap();
    assert_eq!(changed["items"][0]["issueId"], i["issueId"]);
    assert_eq!(changed["items"][0]["stale"], true);
}
#[test]
fn contradiction_is_not_inferred_from_alternatives() {
    let (c, mut b) = fixture();
    let rule = |kind: &str| {
        decode::<Rule>(&json!({"kind":kind,"items":[{"kind":"choice","nodeId":"guest","optionId":"yes"},{"kind":"choice","nodeId":"guest","optionId":"no"}]})).unwrap()
    };
    assert!(!contradiction(&rule("any")));
    let n: Node = decode(
        &json!({"groupId":"g","id":"end","title":"结局","kind":"ending","condition":rule("all")}),
    )
    .unwrap();
    b.branches.nodes.push(n);
    let q = json!({"findNodeId":"end"});
    assert_eq!(
        explore::explore(&b, &q, true, false).unwrap()["status"],
        "unreachable"
    );
    let found = inspect(&c, &b, &json!({}), true).unwrap();
    assert!(found["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| v["level"] == "error"));
    b.branches.nodes[1].condition = Some(decode(&json!({"kind":"pending"})).unwrap());
    assert_eq!(
        explore::explore(&b, &q, true, false).unwrap()["status"],
        "unknown"
    );
}
#[test]
fn unresolved_ending_suppresses_omissions_only_on_the_affected_path() {
    let (c, mut b) = fixture();
    b.branches.nodes.push(
        decode(
            &json!({"groupId":"g","id":"night","title":"夜航","kind":"ending",
        "condition":{"kind":"manual","label":"渡船获准离港","value":"unknown"}}),
        )
        .unwrap(),
    );
    b.branches
        .links
        .push(decode(&json!({"from":"guest","to":"night","optionId":"yes"})).unwrap());
    let args = json!({"routeId":"a","checkEnding":true});
    let pending = inspect(&c, &b, &args, false).unwrap();
    assert_eq!(pending["incomplete"], true);
    assert_eq!(pending["total"], 1);
    assert_eq!(pending["items"][0]["kind"], "condition");
    assert_eq!(pending["items"][0]["nodeId"], "night");
    let desktop = inspect(&c, &b, &args, true).unwrap();
    assert_eq!(desktop["lanes"][0]["endingUncertain"], true);
    assert_eq!(desktop["lanes"][0]["readingIncomplete"], false);
    let blocked = inspect(&c, &b, &json!({"routeId":"b","checkEnding":true}), false).unwrap();
    assert_eq!(blocked["incomplete"], false);
    assert_eq!(blocked["items"][0]["kind"], "flag");
    b.branches.nodes[1].condition.as_mut().unwrap().value = "yes".into();
    let fixed = inspect(&c, &b, &args, false).unwrap();
    assert_eq!(fixed["incomplete"], false);
    assert_eq!(fixed["items"][0]["kind"], "flag");
}

fn case_routes() -> (Connection, Board) {
    let (c, mut b) = fixture();
    b.clocks[0].mode = "day".into();
    let ids = ["inspect", "retry", "decline", "hear", "outside"];
    let mut choices = vec![];
    let mut routes = vec![];
    let mut nodes = vec![];
    let mut links = vec![];
    for id in ids {
        b.events.push(Event {
            id: id.into(),
            title: id.into(),
            timeline_id: "main".into(),
            start: "2".into(),
            ..Default::default()
        });
        choices.push(json!({"id":id,"label":id}));
        routes.push(json!({"id":id,"name":id,"choices":{"action":id}}));
        nodes.push(json!({"kind":"event","id":id,"eventId":id,"groupId":"g"}));
        links.push(json!({"from":"action","to":id,"optionId":id}));
        if id != "outside" {
            links.push(json!({"from":id,"to":"trial"}));
        }
    }
    b.events.push(Event {
        id: "trial".into(),
        title: "开庭".into(),
        timeline_id: "main".into(),
        start: "4".into(),
        requirement: Some(
            decode(&json!({"kind":"any","items":[
                {"kind":"event","eventId":"inspect"},{"kind":"event","eventId":"retry"},
                {"kind":"event","eventId":"decline"}
            ]}))
            .unwrap(),
        ),
        ..Default::default()
    });
    nodes.push(json!({"kind":"event","id":"trial","eventId":"trial","groupId":"g"}));
    nodes.push(
        json!({"kind":"choice","id":"action","groupId":"g","title":"如何处理","options":choices}),
    );
    routes.push(json!({"id":"unsure","name":"尚未选择","choices":{}}));
    b.branches = decode(
        &json!({"groups":[{"id":"g","name":"案件"}],"nodes":nodes,"links":links,"routes":routes}),
    )
    .unwrap();
    (c, b)
}

#[test]
fn key_story_preserves_alternatives_waivers_scope_and_unknowns() {
    let (c, b) = case_routes();
    let original = json!(b);
    let args = json!({"inspection":"keyStory","eventId":"inspect","alternativeIds":["retry"],
                      "waiverId":"decline","appliesId":"trial"});
    let result = inspect(&c, &b, &args, true).unwrap();
    let statuses: Vec<_> = result["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        statuses,
        [
            "primary",
            "alternative",
            "waived",
            "missing",
            "skipped",
            "unknown"
        ]
    );
    assert_eq!(result["lanes"][1]["matchedId"], "retry");
    assert_eq!(result["lanes"][3]["checks"][0]["status"], "blocked");
    assert_eq!(result["lanes"][5]["incomplete"], true);
    assert_eq!(json!(b), original);
    assert!(inspect(&c, &b, &args, false).is_err());
    let direct = inspect(
        &c,
        &b,
        &json!({"inspection":"keyStory","routeId":"decline","eventId":"inspect"}),
        true,
    )
    .unwrap();
    assert_eq!(direct["lanes"][0]["status"], "missing");
    for bad in ["inspect", "missing"] {
        let mut invalid = args.clone();
        invalid["waiverId"] = json!(bad);
        assert!(inspect(&c, &b, &invalid, true).is_err());
    }
}

#[test]
fn phase_order_key_story_uses_the_last_effective_change_before_the_checkpoint() {
    let (c, mut b) = case_routes();
    let changes = |value: &str| {
        decode(&json!([{
        "id":"report","kind":"attribute","subject":"p","name":"调查状态","value":value,"phase":"after"
    }])).unwrap()
    };
    b.events[0].end = "10".into();
    b.events[0].changes = changes("已结案");
    let trial = b.events.last_mut().unwrap();
    trial.requirement = Some(
        decode(&json!({
            "kind":"fact","factId":"report","op":"eq","value":"已结案"
        }))
        .unwrap(),
    );
    b.events.push(Event {
        id: "report".into(),
        timeline_id: "main".into(),
        start: "3".into(),
        changes: changes("调查中"),
        ..Default::default()
    });
    let args =
        json!({"inspection":"keyStory","eventId":"trial","phase":"before","routeId":"inspect"});
    let status = |b: &Board| inspect(&c, b, &args, true).unwrap()["lanes"][0]["status"].clone();
    assert_eq!(status(&b), "missing");
    b.events.iter_mut().find(|e| e.id == "trial").unwrap().start = "11".into();
    assert_eq!(status(&b), "met");
}

#[test]
fn key_story_respects_occurrence_before_checkpoint_and_route_overrides() {
    let (c, mut b) = case_routes();
    let args = json!({"inspection":"keyStory","eventId":"trial","phase":"before"});
    let result = inspect(&c, &b, &args, true).unwrap();
    let statuses: Vec<_> = result["lanes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|l| l["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        statuses,
        ["met", "met", "met", "missing", "skipped", "unknown"]
    );
    b.branches.overrides =
        decode(&json!([{"routeId":"retry","eventId":"retry","timelineId":"main","start":"6"}]))
            .unwrap();
    let late = inspect(&c, &b, &args, true).unwrap();
    assert_eq!(late["lanes"][1]["status"], "missing");
    assert_eq!(
        late["lanes"][1]["checks"][1]["reason"],
        "在核对时点之前尚未发生"
    );
    let end = inspect(
        &c,
        &b,
        &json!({"inspection":"keyStory","routeId":"retry","eventId":"retry"}),
        true,
    )
    .unwrap();
    assert_eq!(end["lanes"][0]["checks"][0]["time"]["start"], "6");
    b.events[0].start.clear();
    let pending = inspect(&c, &b, &args, true).unwrap();
    assert_eq!(pending["lanes"][0]["status"], "unknown");
}

#[test]
fn key_story_accepts_only_explicit_reached_choices_and_checks_conflicting_times() {
    let (c, mut b) = case_routes();
    let mut a = json!({"inspection":"keyStory","eventId":"inspect","waiverChoice":{"nodeId":"action","optionId":"decline"}});
    let result = inspect(&c, &b, &a, true).unwrap();
    assert_eq!(result["lanes"][2]["status"], "waived");
    assert_eq!(result["lanes"][2]["matchedNodeId"], "action");
    assert_eq!(result["lanes"][3]["status"], "missing");
    assert_eq!(result["lanes"][5]["status"], "unknown");
    a["waiverChoice"]["optionId"] = json!("deleted");
    assert!(inspect(&c, &b, &a, true).is_err());
    b.events[0].relations = decode(&json!([{"kind":"same","target":"trial"}])).unwrap();
    let conflict = inspect(
        &c,
        &b,
        &json!({"inspection":"keyStory","eventId":"inspect","routeId":"inspect"}),
        true,
    )
    .unwrap();
    assert_eq!(conflict["lanes"][0]["status"], "unknown");
    assert_eq!(conflict["lanes"][0]["checks"][0]["reason"], "时间冲突");
}

#[test]
fn key_story_cannot_use_a_later_choice_before_trial() {
    let (c, mut b) = fixture();
    b.clocks[0].mode = "day".into();
    b.events.push(Event {
        id: "trial".into(),
        title: "开庭".into(),
        timeline_id: "main".into(),
        start: "4".into(),
        requirement: Some(
            decode(&json!({"kind":"choice","nodeId":"waive","optionId":"yes"})).unwrap(),
        ),
        ..Default::default()
    });
    b.branches = decode(&json!({
        "groups":[{"id":"g","name":"庭审"}],
        "nodes":[{"id":"session","groupId":"g","kind":"event","eventId":"trial"},
                 {"id":"waive","groupId":"g","kind":"choice","title":"庭后是否放弃验物",
                  "options":[{"id":"yes","label":"放弃"},{"id":"no","label":"坚持"}]}],
        "links":[{"from":"session","to":"waive"}],
        "routes":[{"id":"a","name":"庭后放弃","choices":{"waive":"yes"}}]
    }))
    .unwrap();
    let query = json!({"inspection":"keyStory","eventId":"trial","phase":"before"});
    let result = inspect(&c, &b, &query, true).unwrap();
    let lane = &result["lanes"][0];
    assert_eq!(lane["status"], "missing", "{lane}");
    assert_eq!(lane["checks"][0]["status"], "blocked");
    assert!(lane["checks"][0]["actualId"].is_null());
    let issues = inspect(&c, &b, &json!({"inspection":"issues"}), true).unwrap();
    assert!(issues["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|i| i["kind"] == "requirement"
            && i["eventId"] == "trial"
            && i["status"] == "blocked"));

    // A choice in a parallel plot still has an answer, but no established time.
    b.branches.links.clear();
    let parallel = inspect(&c, &b, &query, true).unwrap();
    assert_eq!(parallel["lanes"][0]["status"], "unknown");
    assert!(parallel["lanes"][0]["checks"][0]["actualId"].is_null());
    b.branches.links = decode(&json!([{"from":"waive","optionId":"yes","to":"session"}])).unwrap();
    let earlier = inspect(&c, &b, &query, true).unwrap();
    assert_eq!(earlier["lanes"][0]["status"], "met");
    assert_eq!(earlier["lanes"][0]["checks"][0]["actualId"], "yes");
}

#[test]
fn key_story_uses_the_reached_occurrence_and_only_selected_links() {
    let (c, mut b) = case_routes();
    b.events.last_mut().unwrap().requirement = Some(
        decode(&json!({
            "kind":"any","items":[{"kind":"choice","nodeId":"action","optionId":"retry"},
                                  {"kind":"event","eventId":"inspect"}]
        }))
        .unwrap(),
    );
    // The west and east nodes share an event. The second route goes east.
    b.branches.nodes.insert(
        0,
        decode(&json!({"id":"west","groupId":"g","kind":"event","eventId":"trial"})).unwrap(),
    );
    b.branches
        .links
        .push(decode(&json!({"from":"action","optionId":"outside","to":"west"})).unwrap());
    let before =
        json!({"inspection":"keyStory","eventId":"trial","phase":"before","routeId":"retry"});
    let end = json!({"inspection":"keyStory","eventId":"trial","routeId":"retry"});
    let lane = &inspect(&c, &b, &before, true).unwrap()["lanes"][0];
    assert_eq!(lane["matchedNodeId"], "trial");
    assert_eq!(lane["status"], "met");
    assert_eq!(
        inspect(&c, &b, &end, true).unwrap()["lanes"][0]["matchedNodeId"],
        "trial"
    );

    // The trial is now reachable independently. Its only incoming link from
    // the choice is inactive, despite both endpoints being reachable.
    b.branches
        .nodes
        .push(decode(&json!({"id":"entry","groupId":"g","kind":"merge","title":"入场"})).unwrap());
    b.branches.links = decode(&json!([{"from":"entry","to":"trial"},
        {"from":"action","optionId":"inspect","to":"trial"},
        {"from":"action","optionId":"outside","to":"west"},
        {"from":"action","optionId":"inspect","to":"inspect"}]))
    .unwrap();
    let parallel = inspect(&c, &b, &before, true).unwrap();
    assert_eq!(parallel["lanes"][0]["status"], "unknown");
    assert!(parallel["lanes"][0]["checks"][0]["actualId"].is_null());
}

#[test]
fn digest_covers_omitted_pages() {
    let mut items = (0..50)
        .map(|n| json!({"n":n,"message":"核对选择与依据"}))
        .collect::<Vec<_>>();
    let first = page(&json!({"maxTokens":500}), json!({"items":items})).unwrap();
    assert!(first["nextOffset"].is_number());
    items[49]["n"] = json!(77);
    let next = page(
        &json!({"maxTokens":500,"knownDigest":first["digest"]}),
        json!({"items":items}),
    )
    .unwrap();
    assert_ne!(next["resultDigest"], first["resultDigest"]);
    assert_ne!(next["unchanged"], true);
}
