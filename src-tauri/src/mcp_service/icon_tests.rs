use super::*;

pub(super) fn exercise(id: &str, op: &impl Fn(&str, Value) -> Value) {
    let user = op(
        "create_document",
        json!({"kind":"setting","title":"图标测试人物","setting":{"base":"character","summary":"主角"}}),
    );
    let place = op(
        "create_document",
        json!({"kind":"setting","title":"图标测试地点","setting":{"base":"place","summary":"小镇"}}),
    );
    let note = op(
        "create_document",
        json!({"kind":"note","title":"图标测试笔记","icon":"gem","iconColor":"gold"}),
    );
    assert_eq!(user["document"]["icon"], "user");
    assert_eq!(place["document"]["icon"], "map-pin");
    assert_eq!(note["document"]["iconColor"], "#f2d56b");
    let ids = [
        &user["documentId"],
        &place["documentId"],
        &note["documentId"],
    ];
    let get = |i: usize| document(id, ids[i].as_str().unwrap()).unwrap();
    let orig = get(0);
    let revision = || snapshot_revision(&snapshot(id).unwrap());
    let history = || execute("list_recovery", &json!({"projectId":id,"limit":1})).unwrap();
    let previous = history();
    let name = "update_document_icons";
    let mut args = json!({"projectId":id,"expectedRevision":revision(),"preview":true,
        "items":[{"documentId":ids[0],"icon":"crown","iconColor":"violet"},
        {"documentId":ids[1],"icon":"castle"},{"documentId":ids[2],"icon":"book-open"}]});
    let preview = execute(name, &args).unwrap();
    assert_eq!(preview["changed"], 2);
    assert_eq!(preview["items"][2]["status"], "skippedCustom");
    assert_eq!(get(0).icon, "user");
    assert_eq!(history(), previous);
    for access in ["read", "suggest"] {
        crate::mcp::runtime()
            .lock()
            .settings
            .projects
            .insert(id.into(), access.into());
        assert!(execute(name, &args)
            .unwrap_err()
            .contains("PERMISSION_DENIED"));
        assert_eq!(
            execute("list_icons", &json!({"query":"王冠"})).unwrap()["items"][0]["id"],
            "crown"
        );
    }
    crate::mcp::runtime()
        .lock()
        .settings
        .projects
        .insert(id.into(), "write".into());
    args["operationId"] = json!(uuid::Uuid::new_v4().to_string());
    args["preview"] = json!(false);
    let mut invalid = args.clone();
    invalid["items"][1]["icon"] = json!("not-an-icon");
    assert!(execute(name, &invalid)
        .unwrap_err()
        .contains("INVALID_ARGUMENT"));
    assert_eq!(history(), previous);
    assert_eq!(get(0).revision, orig.revision);
    let applied = execute(name, &args).unwrap();
    assert_eq!(execute(name, &args).unwrap(), applied);
    assert_eq!(applied["items"], preview["items"]);
    assert_eq!(get(0).icon, "crown");
    assert_eq!(get(0).content, orig.content);
    assert_eq!(get(1).icon, "castle");
    assert_eq!(get(2).icon, "gem");
    assert_eq!(
        history()["total"].as_u64().unwrap(),
        previous["total"].as_u64().unwrap() + 1
    );
    args["operationId"] = json!(uuid::Uuid::new_v4().to_string());
    assert!(execute(name, &args)
        .unwrap_err()
        .contains("VERSION_CONFLICT"));
    restore_from_ui(applied["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(get(0).revision, orig.revision);
    assert_eq!(get(1).icon, "map-pin");
    let reset = op(
        "update_document",
        json!({"documentId":ids[2],"icon":"default","iconColor":"default"}),
    );
    assert_eq!(reset["document"]["icon"], "scroll-text");
    assert_eq!(reset["document"]["iconColor"], "#d7d4dc");
}
