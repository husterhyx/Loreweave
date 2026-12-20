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
