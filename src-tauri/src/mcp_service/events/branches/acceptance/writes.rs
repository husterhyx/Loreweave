use super::*;

pub(super) fn exercise(id: &str, subject: &Value, event: &Value) {
    let get = |name: &str, mut args: Value| {
        args["projectId"] = json!(id);
        execute(name, &args).unwrap_or_else(|e| panic!("{name} {args}: {e}"))
    };
    let undo = |op: &Value| {
        get(
            "restore_operation",
            json!({"restoreId":op["operationId"],"operationId":events::uuid()}),
        );
    };
    let before = get("get_project", json!({}))["revision"].clone();
    let create = json!({"projectId":id,"title":"两声敲门","kind":"body","operationId":events::uuid(),
        "expectedRevision":before,"content":{"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"🌲谁？开","marks":[{"type":"bold"}]},
                {"type":"text","text":"门","marks":[{"type":"manualLink","attrs":{"targetId":subject}}]},
                {"type":"text","text":"锁门天亮"}]}
        ]},"passages":[
            {"quote":"开门","scope":{"kind":"node","id":"guest","optionId":"yes"}},
            {"blockIndex":0,"offset":5,"endOffset":7,"scope":"refuse"},
            {"blockIndex":0,"offset":3,"choice":"guest","jumps":{"no":{"pointId":"night"}}},
            {"blockIndex":0,"offset":5,"point":"门边","cueId":"night"}
        ]
    });
    let created = execute("create_document", &create).unwrap();
    assert_eq!(execute("create_document", &create).unwrap(), created);
    let body = &created["documentId"];
    let first = &created["document"]["revision"];
    let cue = &created["cueIds"]["2"];
    assert!(cue.is_string());
    assert_eq!(created["cueIds"].as_object().unwrap().len(), 1);
    let read = || {
        get(
            "read_document",
            json!({"documentId":body,"mode":"semantic"}),
        )
    };
    let semantic = read();
    assert_eq!(semantic["blocks"][0], "🌲谁？开门锁门天亮");
    let refs = semantic["refs"].as_array().unwrap();
    assert!(refs.iter().any(|x| x["targetId"] == *subject));
    assert!(refs
        .iter()
        .any(|x| x["offset"] == 3 && x["length"] == 2 && x["storyScope"]["id"] == "guest"));
    assert!(refs
        .iter()
        .any(|x| x["offset"] == 3 && x["storyCue"]["id"] == *cue));
    assert!(refs
        .iter()
        .any(|x| x["offset"] == 5 && x["routeId"] == "refuse"));
    let preview = |route: &str| {
        get(
            "get_branches",
            json!({"routeId":route,"reading":{"mode":"preview","documentId":body},"maxTokens":500}),
        )
    };
    for (route, yes, no) in [("welcome", "开门", "锁门"), ("refuse", "锁门", "开门")] {
        let page = preview(route);
        assert!(page["problem"].is_null(), "{page}");
        let text = page["text"].as_str().unwrap();
        assert!(
            text.contains(yes) && !text.contains(no) && text.ends_with("天亮"),
            "{text}"
        );
    }
    let trial = get(
        "get_branches",
        json!({"reading":{"mode":"trial","documentId":body},"maxTokens":500}),
    );
    assert_eq!(trial["prompt"]["nodeId"], "guest");
    assert_eq!(trial["text"], "🌲谁？");
    let edit = |rev: &Value, ops: Value| {
        json!({"projectId":id,"documentId":body,
        "expectedRevision":rev,"operationId":events::uuid(),"passages":ops})
    };
    let update = edit(
        first,
        json!([
            {"cueId":"night","point":"松林"},
            {"cueId":cue,"jumps":{}},
            {"blockIndex":0,"offset":7,"choice":"investigate","scope":{"kind":"node","id":"guest","optionId":"yes"}},
            {"quote":"锁门","scope":null},
            {"quote":"天亮","scope":{"kind":"routes","ids":["welcome","refuse"]}},
            {"scope":{"kind":"event","id":event}}
        ]),
    );
    for access in ["suggest", "read", "write"] {
        crate::mcp::runtime()
            .lock()
            .settings
            .projects
            .insert(id.into(), access.into());
        if access != "write" {
            assert!(execute("edit_document", &update)
                .unwrap_err()
                .starts_with("PERMISSION_DENIED"));
        }
    }
    for bad in [
        json!({"scope":"not-a-route"}),
        json!({"scope":{"kind":"routes","ids":[]}}),
        json!({"scope":{"kind":"event","id":"unknown"}}),
        json!({"scope":{"kind":"node","id":"guest"}}),
        json!({"scope":{"kind":"node","id":"guest","optionId":"ghost"}}),
        json!({"blockIndex":0,"choice":"join"}),
        json!({"blockIndex":0,"point":"x","cueId":"night"}),
        json!({"blockIndex":0,"offset":14,"choice":"guest"}),
        json!({"quote":"门","scope":"welcome"}),
        json!({"quote":"失效","scope":null}),
        json!({"blockIndex":0,"offset":0,"endOffset":12,"scope":"?"}),
        json!({"cueId":"night","remove":true}),
        json!({"cueId":"missing","remove":true}),
        json!({"cueId":cue,"jumps":{"ghost":{"pointId":"night"}}}),
        json!({"cueId":cue,"jumps":{"yes":{"documentId":subject}}}),
        json!({"cueId":cue,"jumps":{"yes":{"pointId":"missing"}}}),
        json!({"blockIndex":0,"choice":"guest","jumps":{"no":{"pointId":"night"}}}),
        json!({"scope":null,"block":1}),
    ] {
        let args = edit(first, json!([{"scope":"welcome"},bad]));
        let error = execute("edit_document", &args).unwrap_err();
        assert!(
            error.starts_with("INVALID_ARGUMENT: passages[1]"),
            "{bad} -> {error}"
        );
    }
    assert_eq!(read(), semantic);
    let changed = execute("edit_document", &update).unwrap();
    assert_eq!(execute("edit_document", &update).unwrap(), changed);
    let updated = read();
    assert_eq!(updated["storyScope"]["id"], *event);
    assert!(updated["refs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["storyCue"]["label"] == "松林"));
    assert!(
        execute("edit_document", &edit(first, json!([{"scope":null}])))
            .unwrap_err()
            .starts_with("VERSION_CONFLICT")
    );
    let mut append = edit(
        &updated["revision"],
        json!([
            {"cueId":"night","remove":true},{"cueId":cue,"remove":true},
            {"blockIndex":1,"scope":{"kind":"node","id":"unlock"}}
        ]),
    );
    append["edits"] = json!([{"index":1,"deleteCount":0,"blocks":[{"type":"paragraph","content":[{"type":"text","text":"新段"}]}]}]);
    let edited = execute("edit_document", &append).unwrap();
    let final_doc = read();
    assert_eq!(final_doc["blocks"][1], "新段");
    assert!(!final_doc["refs"].to_string().contains("松林"));
    undo(&edited);
    undo(&changed);
    assert_eq!(read(), semantic);

    let other = get(
        "create_document",
        json!({"title":"下山","kind":"body","operationId":events::uuid(),
        "expectedRevision":created["projectRevision"],"passages":[{"point":"路口","blockIndex":0,"cueId":"road"}]}),
    );
    let dest = &other["documentId"];
    let mut backward = edit(
        &other["document"]["revision"],
        json!([{"blockIndex":0,"choice":"guest","jumps":{"no":{"documentId":body}}}]),
    );
    backward["documentId"] = dest.clone();
    assert!(execute("edit_document", &backward)
        .unwrap_err()
        .contains("backward"));
    let jump = execute(
        "edit_document",
        &edit(
            first,
            json!([{"cueId":cue,"jumps":{"no":{"documentId":dest,"pointId":"road"}}}]),
        ),
    )
    .unwrap();
    backward["passages"] = json!([{"cueId":"road","remove":true}]);
    assert!(execute("edit_document", &backward)
        .unwrap_err()
        .contains("pointId"));
    undo(&jump);
    undo(&other);
    undo(&created);
    assert_eq!(get("get_project", json!({}))["revision"], before);
}
