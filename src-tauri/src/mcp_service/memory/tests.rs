use super::*;

#[test]
fn typed_creation_checks_custom_names_and_briefs() {
    let mut args = json!({"projectType":"custom"});
    assert!(Profile::from_mcp(&args).is_err());
    for name in ["", "  ", &"字".repeat(33)] {
        args["customName"] = json!(name);
        assert!(Profile::from_mcp(&args).is_err());
    }
    args["customName"] = json!("字".repeat(32));
    args["brief"] = json!("文".repeat(500));
    assert!(Profile::from_mcp(&args).is_ok());
    args["brief"] = json!("文".repeat(501));
    assert!(Profile::from_mcp(&args).is_err());
}

#[test]
fn local_schema_is_repeatable() {
    let c = Connection::open_in_memory().unwrap();
    store::migrate_documents(&c).unwrap();
    Profile::default().save(&c).unwrap();
    store::migrate_documents(&c).unwrap();
    assert_eq!(snapshot(&c).unwrap()["profile"]["projectType"], "general");
}

#[test]
fn new_collaboration_defaults_are_project_local_and_suggestions_stay_pending() {
    use crate::mcp_service::events;
    let c = Connection::open_in_memory().unwrap();
    store::migrate_documents(&c).unwrap();
    // Legacy projects can have neither row, even after migration.
    assert!(Profile::load(&c).unwrap().auto_accept.is_empty());
    let legacy = events::snapshot(&c).unwrap();
    assert_eq!(legacy["direct"], false);
    assert_ne!(legacy["directAnchors"], true);
    assert_ne!(legacy["world"]["direct"], true);

    Profile::for_new_project().validated().unwrap().save(&c).unwrap();
    events::initialize_new_project(&c).unwrap();
    let profile = Profile::load(&c).unwrap();
    assert_eq!(json!(profile.auto_accept), json!(["event","question","summary"]));
    let board = events::snapshot(&c).unwrap();
    assert_eq!(board["direct"], true);
    assert_eq!(board["directAnchors"], true);
    assert_eq!(board["world"]["direct"], true);
    let request = |text: &str| json!({"items":[{"kind":"question","text":text}]});
    assert_eq!(propose(&c, &request("候选问题"), true).unwrap()[0]["status"], "candidate");
    assert_eq!(propose(&c, &request("已知问题"), false).unwrap()[0]["status"], "confirmed");

    Profile::default().save(&c).unwrap();
    events::restore(&c, &legacy).unwrap();
    store::migrate_documents(&c).unwrap();
    assert!(Profile::load(&c).unwrap().auto_accept.is_empty());
    assert_eq!(events::snapshot(&c).unwrap(), legacy);
}

fn fixture() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    store::migrate_documents(&c).unwrap();
    c.execute("INSERT INTO documents(id,title,kind,content) VALUES ('a','员工结局','body','旅店仍然营业'),('b','食谱','setting','清汤面')",[]).unwrap();
    c
}
fn put(c: &Connection, lib: &mut Library, v: Value, ai: bool) -> Result<Value> {
    insert(c, lib, serde_json::from_value(v).unwrap(), ai)
}

#[test]
fn confirmed_rules_survive_pending_replacements_and_cannot_be_auto_accepted() {
    let c = fixture();
    let mut lib = Library::load(&c).unwrap();
    lib.profile.auto_accept.insert("decision".into());
    assert!(lib.profile.clone().validated().is_err());
    let old = put(
        &c,
        &mut lib,
        json!({"kind":"decision","text":"旧规则"}),
        false,
    )
    .unwrap();
    let draft = json!({"kind":"decision","text":"新规则","replaces":old["id"],"replacesRevision":old["revision"]});
    let new = put(&c, &mut lib, draft.clone(), true).unwrap();
    assert_eq!(new["status"], "candidate");
    assert_eq!(
        context::build(&c, &lib, &json!({})).unwrap()["rules"][0]["text"],
        "旧规则"
    );
    let mut proposed = lib.entries[1].clone();
    confirm(&c, &mut lib, &mut proposed).unwrap();
    assert!(put(&c, &mut lib, draft, true).is_err());
    let lib = Library::load(&c).unwrap();
    assert_eq!(
        context::build(&c, &lib, &json!({})).unwrap()["rules"][0]["text"],
        "新规则"
    );
    assert_eq!(
        lib.entries[lib.find(old["id"].as_str().unwrap()).unwrap()].status,
        "superseded"
    );
}

#[test]
fn summary_tracks_semantic_source_not_placement() {
    let c = fixture();
    let mut lib = Library::load(&c).unwrap();
    lib.profile.auto_accept.insert("summary".into());
    let rev = Source::load(&c, "a").unwrap().unwrap().revision;
    let v = json!({"kind":"summary","text":"结局摘要","documentId":"a","sourceRevision":rev,"excerpt":"旅店"});
    let e = put(&c, &mut lib, v.clone(), true).unwrap();
    assert_eq!(e["status"], "confirmed");
    let args = json!({"focusDocumentIds":["a"]});
    c.execute(
        "UPDATE documents SET sort_order=42,icon='other' WHERE id='a'",
        [],
    )
    .unwrap();
    assert!(put(&c, &mut lib, v, true).is_err());
    assert_eq!(
        context::build(&c, &lib, &args).unwrap()["story"][0]["id"],
        e["id"]
    );
    c.execute("UPDATE documents SET content='停业' WHERE id='a'", [])
        .unwrap();
    let out = context::build(&c, &lib, &args).unwrap();
    assert_eq!(out["stale"], 1);
    assert!(out["story"].is_null());
    c.execute("DELETE FROM documents WHERE id='a'", []).unwrap();
    assert_eq!(
        lib.view(&c).unwrap()["entries"][0]["sourceState"],
        "missing"
    );
    c.execute("INSERT INTO documents(id,title,kind,content) VALUES ('a','员工结局','body','旅店仍然营业')",[]).unwrap();
    assert_eq!(
        lib.view(&c).unwrap()["entries"][0]["sourceState"],
        "current"
    );
}

#[test]
fn relevance_budget_and_digest() {
    let c = fixture();
    let mut lib = Library::load(&c).unwrap();
    for _ in 0..2 {
        put(
            &c,
            &mut lib,
            json!({"kind":"decision","text":"员工可以留下","tags":["员工"]}),
            false,
        )
        .unwrap();
    }
    put(
        &c,
        &mut lib,
        json!({"kind":"question","text":"员工离别比例待定"}),
        false,
    )
    .unwrap();
    put(
        &c,
        &mut lib,
        json!({"kind":"rejected","text":"员工必须离开"}),
        false,
    )
    .unwrap();
    put(
        &c,
        &mut lib,
        json!({"kind":"principle","text":"员工".repeat(550)+"不能离开","tags":["员工"]}),
        false,
    )
    .unwrap();
    let food = context::build(&c, &lib, &json!({"focusDocumentIds":["b"]})).unwrap();
    assert!(food["rules"].is_null());
    assert!(context::build(&c, &lib, &json!({"focusDocumentIds":["foreign"]})).is_err());
    let mut args = json!({"focusDocumentIds":["a"],"maxTokens":500});
    let out = context::build(&c, &lib, &args).unwrap();
    assert_eq!(out["rules"].as_array().unwrap().len(), 1);
    assert_eq!(out["rules"][0]["text"], "员工可以留下");
    assert_eq!(out["openQuestions"][0]["kind"], "question");
    assert_eq!(out["rejected"][0]["kind"], "rejected");
    assert_eq!(out["omitted"], 1);
    assert!(out["nextMemoryId"].is_string());
    args["knownDigest"] = out["digest"].clone();
    assert_eq!(context::build(&c, &lib, &args).unwrap()["unchanged"], true);
    lib.profile.project_type = "game".into();
    assert_eq!(
        context::build(&c, &lib, &args).unwrap()["projectType"],
        "game"
    );
}

#[test]
fn flagged_links_and_conflicts() {
    let c = fixture();
    c.execute("UPDATE documents SET content=?1 WHERE id='b'",[json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"flagToken","attrs":{"targetId":"a"}}]}]}).to_string()]).unwrap();
    let mut lib = Library::load(&c).unwrap();
    let rev = Source::load(&c, "a").unwrap().unwrap().revision;
    for kind in ["decision", "rejected"] {
        put(
            &c,
            &mut lib,
            json!({"kind":kind,"text":"离开","documentId":"a","sourceRevision":rev}),
            false,
        )
        .unwrap();
    }
    let out = context::build(&c, &lib, &json!({"focusDocumentIds":["b"]})).unwrap();
    assert_eq!(out["conflictCount"], 1);
    assert_eq!(out["conflicts"][0].as_array().unwrap().len(), 2);
}

// Called within the existing integration test owning TEST_PROJECTS_ROOT.
pub(crate) fn exercise(id: &str, did: &str, hidden: &str) {
    use super::super::{execute, restore_from_ui};
    let library = || project_library(id.to_string()).unwrap();
    let save = |a: Value| {
        save_library(id.into(), library()["revision"].as_str().unwrap().into(), a).unwrap()
    };
    let old = library();
    assert_eq!(old["profile"]["autoAccept"], json!(["event", "question", "summary"]));
    save(
        json!({"type":"profile","profile":{"projectType":"custom","customName":"广播剧","brief":"用声音交代动作","autoAccept":["summary"]}}),
    );
    assert!(save_library(
        id.into(),
        old["revision"].as_str().unwrap().into(),
        json!({"type":"add"})
    )
    .unwrap_err()
    .starts_with("VERSION_CONFLICT"));
    let rev = super::super::document(id, did).unwrap().revision;
    let op = uuid::Uuid::new_v4().to_string();
    let request = json!({"projectId":id,"operationId":op,"items":[
        {"kind":"summary","text":"本章摘要","documentId":did,"sourceRevision":rev},
        {"kind":"decision","text":"不接受强制离别","tags":["员工"]}]});
    let mut bad = request.clone();
    bad["items"][1]["status"] = json!("confirmed");
    assert!(execute("propose_memory", &bad).is_err());
    let foreign =
        store::create_document(hidden.into(), "同名人物".into(), "setting".into(), None).unwrap();
    bad["items"][1] = json!({"kind":"summary","text":"越权","documentId":foreign.id,"sourceRevision":foreign.revision});
    assert!(execute("propose_memory", &bad).is_err());
    assert_eq!(library()["entries"], json!([]));
    assert!(execute("get_context", &json!({"projectId":hidden})).is_err());
    assert!(execute(
        "get_context",
        &json!({"projectId":id,"focusDocumentIds":[foreign.id]})
    )
    .is_err());
    let res = execute("propose_memory", &request).unwrap();
    assert_eq!(execute("propose_memory", &request).unwrap(), res);
    assert_eq!(res["items"][0]["status"], "confirmed");
    assert_eq!(res["items"][1]["status"], "candidate");
    let list = execute(
        "list_memories",
        &json!({"projectId":id,"status":"candidate","query":"员工"}),
    )
    .unwrap();
    assert_eq!(list["total"], 1);
    let copy = restore_from_ui(&op, true).unwrap();
    let copy_id = copy["project"]["id"].as_str().unwrap();
    assert_eq!(
        project_library(copy_id.into()).unwrap()["entries"],
        json!([])
    );
    assert!(execute("list_memories", &json!({"projectId":copy_id})).is_err());
    let context = || {
        execute(
            "get_context",
            &json!({"projectId":id,"query":"员工","focusDocumentIds":[did]}),
        )
        .unwrap()
    };
    assert_eq!(context()["customName"], "广播剧");
    assert!(context()["rules"].is_null());
    let memory = &res["items"][1]["id"];
    save(json!({"type":"accept","id":memory}));
    assert_eq!(context()["rules"][0]["id"], *memory);
    assert!(super::super::restore(&op, false)
        .unwrap_err()
        .starts_with("RECOVERY_CONFLICT"));
    let backup = store::create_auto_backup(id.into(), 3).unwrap();
    let imported = store::import_project(backup).unwrap();
    assert_eq!(library(), project_library(imported.id.clone()).unwrap());
    assert!(execute("get_context", &json!({"projectId":imported.id})).is_err());
    save(json!({"type":"archive","id":memory}));
    assert!(context()["rules"].is_null());
    save(json!({"type":"delete","id":memory}));
    assert_eq!(library()["entries"].as_array().unwrap().len(), 1);
    let mut new = json!({"projectId":id,"operationId":uuid::Uuid::new_v4().to_string(),"items":[{"kind":"question","text":"去留？"}]});
    let pending = execute("propose_memory", &new).unwrap();
    restore_from_ui(pending["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(library()["entries"].as_array().unwrap().len(), 1);
    // Old snapshots lack a library. They may only restore documents.
    new["operationId"] = json!(uuid::Uuid::new_v4().to_string());
    let legacy = execute("propose_memory", &new).unwrap();
    let existing = library();
    super::super::journal().unwrap().execute("UPDATE operations SET before_json=json_remove(before_json,'$.library'), after_json=json_remove(after_json,'$.library') WHERE id=?1",[legacy["operationId"].as_str().unwrap()]).unwrap();
    restore_from_ui(legacy["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(library(), existing);
}

pub(crate) fn benchmark(id: &str, did: &str, count: usize) -> Value {
    let mut c = database(id).unwrap();
    let tx = c.transaction().unwrap();
    let mut lib = Library::load(&tx).unwrap();
    let rev = Source::load(&tx, did).unwrap().unwrap().revision;
    put(&tx,&mut lib,json!({"kind":"decision","tags":["员工"],"text":"多数员工在完成个人故事后仍可留在旅店工作。"}),false).unwrap();
    put(
        &tx,
        &mut lib,
        json!({"kind":"question","tags":["员工"],"text":"员工离别的具体比例仍待讨论。"}),
        false,
    )
    .unwrap();
    put(
        &tx,
        &mut lib,
        json!({"kind":"summary","text":"前情摘要。","documentId":did,"sourceRevision":rev}),
        false,
    )
    .unwrap();
    for i in 0..count {
        let tags = if i < 45 { "员工" } else { "食谱" };
        put(&tx,&mut lib,json!({"kind":"preference","tags":[tags],"text":format!("第{i}段资料。{}","用人物动作带出情绪，保留对话之间的停顿。".repeat(4))}),false).unwrap();
    }
    tx.commit().unwrap();
    let mut samples = json!({});
    for limit in [500, 2000, 6000] {
        let mut args =
            json!({"projectId":id,"focusDocumentIds":[did],"query":"员工结局","maxTokens":limit});
        let result = super::super::execute("get_context", &args).unwrap();
        assert!(result.to_string().contains("多数员工"), "{result}");
        assert!(result["openQuestions"].is_array(), "{result}");
        assert!(result["omitted"].as_u64().unwrap() <= 45, "{result}");
        assert!(result["estimatedTokens"].as_u64().unwrap() <= limit);
        args["knownDigest"] = result["digest"].clone();
        let repeat = super::super::execute("get_context", &args).unwrap();
        assert_eq!(repeat["unchanged"], true);
        samples[limit.to_string()] = result;
        samples["repeat"] = repeat;
    }
    samples
}

#[test]
fn guidance_has_priority_and_never_silently_disappears_at_low_budget() {
    use crate::mcp_service::events;
    let c = fixture();
    let mut board = events::snapshot(&c).unwrap();
    board["world"]["initial"] = json!((0..27).map(|i| json!({
        "id":format!("trait{i}"),"kind":"attribute","subject":"b",
        "name":format!("公开属性{i}"),"value":"普通参考资料".repeat(6)
    })).collect::<Vec<_>>());
    events::restore(&c, &board).unwrap();
    let mut lib = Library::load(&c).unwrap();
    lib.profile.brief = "结尾由作者亲自创作，请只提建议。".repeat(2);
    let args = json!({"includeRelations":true,"maxTokens":2000});
    let full = context::build(&c, &lib, &args).unwrap();
    assert!(full["relations"].as_array().is_some_and(|r| !r.is_empty()));
    assert!(full["omittedRelations"].as_u64().is_some_and(|n| n > 0));
    assert_eq!(full["guidance"], json!([lib.profile.brief]));
    assert!(full.get("guidanceOmitted").is_none());
    assert!(context::fits(&full, 2000));
    lib.profile.brief = "禁止代写结局".repeat(50);
    let mut small = json!({"maxTokens":500});
    let short = context::build(&c, &lib, &small).unwrap();
    assert!(short.get("guidance").is_none());
    assert_eq!(short["guidanceOmitted"], true);
    assert!(short["guidanceHint"].as_str().unwrap().contains("maxTokens"));
    assert!(context::fits(&short, 500));
    small["knownDigest"] = short["digest"].clone();
    let repeat = context::build(&c, &lib, &small).unwrap();
    assert_eq!(repeat["unchanged"], true);
    assert_eq!(repeat["guidanceOmitted"], true);
    small["maxTokens"] = json!(2000);
    let recovered = context::build(&c, &lib, &small).unwrap();
    assert_eq!(recovered["guidance"], json!([lib.profile.brief]));
    assert!(recovered.get("guidanceOmitted").is_none());
}

#[test]
fn phase_order_context_and_relations_show_the_same_effective_change() {
    use crate::mcp_service::events;
    let c = fixture();
    let mut board = events::snapshot(&c).unwrap();
    board["clocks"][0]["mode"] = json!("day");
    board["direct"] = json!(true);
    board["world"] = json!({"direct":true});
    events::restore(&c, &board).unwrap();
    let change = |phase: &str, value: &str| {
        json!({
            "kind":"attribute","subject":"b","name":"航程状态","phase":phase,"value":value
        })
    };
    let saved = events::propose(&c, &json!({"items":[
        {"title":"航行","start":"1","end":"10","changes":[change("during","在途"),change("after","归港")]},
        {"title":"途中停靠","start":"3","changes":[change("after","停靠")]},
        {"title":"返乡","start":"11"}
    ]}), true).unwrap();
    let lib = Library::load(&c).unwrap();
    for (i, expected, source) in [(1, "停靠", 1), (0, "归港", 0), (2, "归港", 0)] {
        let args = json!({"eventId":saved[i]["eventId"],"includeRelations":true});
        let ctx = context::build(&c, &lib, &args).unwrap();
        let result = events::world::read(
            &c,
            &json!({
                "eventId":saved[i]["eventId"],"includeHistory":true
            }),
        )
        .unwrap();
        assert_eq!(ctx["relations"][0]["value"], expected);
        assert_eq!(ctx["relations"][0]["eventId"], saved[source]["eventId"]);
        assert_eq!(ctx["relations"][0], result["items"][0]);
        assert_eq!(result["items"][1]["history"]["value"], "在途");
        assert_eq!(result["items"][2]["history"]["value"], "停靠");
        if i != 1 {
            assert_eq!(result["items"][3]["history"]["value"], "归港");
        }
    }
}

#[test]
fn context_uses_one_time_selector_for_events_and_relations() {
    use crate::mcp_service::events;
    let c = fixture();
    let mut board = events::snapshot(&c).unwrap();
    board["clocks"][0]["mode"] = json!("day");
    board["direct"] = json!(true);
    board["directAnchors"] = json!(true);
    board["world"] = json!({"direct":true});
    events::restore(&c, &board).unwrap();
    let event = |day: &str, status: &str| {
        json!({
            "title":status,"start":day,"changes":[
                {"kind":"attribute","subject":"b","name":"供应状态","value":status}
            ]
        })
    };
    let saved = events::propose(
        &c,
        &json!({"items":[event("2","试做"),event("5","供应")]}),
        true,
    )
    .unwrap();
    let day2 = &saved[0]["eventId"];
    let day5 = &saved[1]["eventId"];
    let rev = Source::load(&c, "a").unwrap().unwrap().revision;
    events::time::propose(
        &c,
        &json!({
            "documentId":"a","expectedRevision":rev,
            "items":[{"eventId":day2,"phase":"after","timelineId":"main","blockIndex":0,"offset":0}]
        }),
        true,
    )
    .unwrap();
    let lib = Library::load(&c).unwrap();
    let get = |args: Value| context::build(&c, &lib, &args);
    let time = json!({"documentId":"a","timelineId":"main","blockIndex":0,"offset":1});
    let at_text = get(json!({"time":time,"includeRelations":true})).unwrap();
    assert_eq!(at_text["events"][0]["eventId"], *day2);
    assert_eq!(at_text["relations"][0]["value"], "试做");
    let at_event = get(json!({"eventId":day5,"includeRelations":true})).unwrap();
    assert_eq!(at_event["events"][0]["eventId"], *day5);
    assert_eq!(at_event["relations"][0]["value"], "供应");
    let comparison = events::world::read(&c, &json!({"time":time,"compareEventId":day5})).unwrap();
    assert_eq!(comparison["items"][0]["before"]["value"], "试做");
    assert_eq!(comparison["items"][0]["after"]["value"], "供应");
    for id in [day5, day2] {
        for include in [true, false] {
            let mixed = json!({"time":time,"eventId":id,"includeRelations":include});
            let error = get(mixed).unwrap_err();
            assert!(
                error.starts_with("INVALID_ARGUMENT:")
                    && error.contains("time")
                    && error.contains("eventId")
            );
            let other = events::world::read(&c, &json!({"time":time,"eventId":id})).unwrap_err();
            assert_eq!(error, other);
        }
    }
}
