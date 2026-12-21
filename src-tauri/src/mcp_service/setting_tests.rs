use super::*;

pub(super) fn exercise(id: &str, operation: &impl Fn(&str, Value) -> Value) {
    let data = json!({"base":"character","custom":"神明","summary":"灯塔守护者","aliases":[{"name":"小禾","auto":true},{"name":"父亲"}],"attributes":[{"key":"职业","value":"守灯人"}]});
    let created = operation(
        "create_document",
        json!({"title":"阿禾","kind":"setting","setting":data}),
    );
    let doc = &created["documentId"];
    let read = || {
        execute(
            "read_document",
            &json!({"projectId":id,"documentId":doc,"mode":"setting"}),
        )
        .unwrap()
    };
    assert_eq!(read()["hasCover"], false);
    let mut desktop_doc = document(id, doc.as_str().unwrap()).unwrap();
    let image = store::import_image_bytes(id.into(), include_bytes!("../../icons/64x64.png").to_vec(), "png".into()).unwrap();
    let profile = desktop_doc.setting.as_mut().unwrap();
    profile.cover_asset_id = Some(image.id.clone());
    profile.attributes[0].show_on_hover = true;
    store::save_document_versioned(id.into(), desktop_doc, Some("teal".into())).unwrap();
    let first = read();
    assert_eq!(first["hasCover"], true);
    assert!(!first.to_string().contains(&image.id));
    assert!(!first.to_string().contains("showOnHover"));
    assert!(!first.to_string().contains("teal"));
    assert_eq!(first["setting"]["aliases"][1]["auto"], false);
    assert!(first.get("text").is_none());
    for name in ["character", "神明"] {
        let list = execute(
            "list_documents",
            &json!({"projectId":id,"settingType":name,"view":"compact","includeSummary":true}),
        )
        .unwrap();
        assert_eq!(list["items"][0]["id"], *doc);
        assert_eq!(list["items"][0]["summary"], data["summary"]);
    }
    assert!(execute(
        "list_documents",
        &json!({"projectId":id,"settingType":"bad"})
    )
    .unwrap_err()
    .contains("INVALID_ARGUMENT"));
    let result = execute(
        "search_documents",
        &json!({"projectId":id,"query":"小禾","view":"compact","settingType":"character"}),
    )
    .unwrap();
    assert_eq!(result["items"][0]["settingMatch"], "alias");
    assert!(result["items"][0].get("blockIndex").is_none());
    let ctx = execute(
        "get_context",
        &json!({"projectId":id,"focusDocumentIds":[doc],"maxTokens":500}),
    )
    .unwrap();
    assert_eq!(ctx["settings"][0]["summary"], data["summary"]);
    assert!(ctx["estimatedTokens"].as_u64().unwrap() <= 500);
    let cursor = execute("get_changes", &json!({"projectId":id})).unwrap();
    let changed = operation(
        "update_document",
        json!({"documentId":doc,"setting":{"base":"character","summary":"新介绍","attributes":[{"key":"职业","value":"船长"}]}}),
    );
    let after = document(id, doc.as_str().unwrap())
        .unwrap()
        .setting
        .unwrap();
    assert_eq!(after.cover_asset_id.as_ref(), Some(&image.id));
    assert!(after.attributes[0].show_on_hover);
    assert_eq!(after.attributes[0].value, "船长");
    assert_ne!(read()["revision"], first["revision"]);
    let changes = execute(
        "get_changes",
        &json!({"projectId":id,"cursor":cursor["cursor"]}),
    )
    .unwrap();
    assert_eq!(changes["items"][0]["id"], *doc);
    restore_from_ui(changed["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(read()["setting"], first["setting"]);
    assert_eq!(read()["hasCover"], true);
    assert_eq!(
        crate::setting::list_setting_type_colors(id.into()).unwrap()["神明"],
        "teal"
    );
    exercise_discovery(id, operation);
    operation("delete_document", json!({"documentId":doc}));
}

fn exercise_discovery(id: &str, operation: &impl Fn(&str, Value) -> Value) {
    let pilot = operation(
        "create_document",
        json!({
            "title":"沈砚","kind":"setting","setting":{
                "base":"character","custom":"引航员","summary":"常驻港口。",
                "attributes":[{"key":"随身物","value":"缺角的黄铜哨"}]
            }
        }),
    );
    let doc = &pilot["documentId"];
    let query = |name: &str, mut args: Value| {
        args["projectId"] = json!(id);
        execute(name, &args).unwrap()
    };
    for view in ["full", "compact"] {
        let result = query(
            "search_documents",
            json!({"query":"引航员","kind":"setting","view":view}),
        );
        assert_eq!(result["total"], 1);
        assert_eq!(result["items"][0]["id"], *doc);
        assert_eq!(result["items"][0]["settingMatch"], "type");
        assert_eq!(result["items"][0]["snippet"], "类型：引航员（人物）");
        let result = query("search_documents", json!({"query":"黄铜哨","view":view}));
        let item = &result["items"][0];
        assert_eq!(item["settingMatch"], "attribute");
        assert_eq!(item["snippet"], "随身物：缺角的黄铜哨");
        assert!(item.get("blockIndex").is_none());
    }
    for q in ["人物", "character"] {
        let result = query(
            "search_documents",
            json!({"query":q,"kind":"setting","view":"compact"}),
        );
        assert_eq!(result["total"], 2);
    }
    let context = query("get_context", json!({"query":"引航员","maxTokens":500}));
    assert_eq!(context["settings"][0]["documentId"], *doc);
    assert_eq!(context["settings"][0]["type"], "引航员");
    assert_eq!(context["settings"][0]["match"], "search");
    assert!(context["estimatedTokens"].as_u64().unwrap() <= 500);
    let again = query(
        "get_context",
        json!({"query":"引航员","maxTokens":500,"knownDigest":context["digest"]}),
    );
    assert_eq!(again["unchanged"], true);
    let project = query("get_project", json!({}));
    assert!(project.get("settingTypes").is_none());
    let detailed = query("get_project", json!({"includeSettingTypes":true}));
    assert_eq!(project["revision"], detailed["revision"]);
    assert_eq!(detailed["settingTypes"]["引航员"], "character");
    for name in ["get_timeline", "list_events"] {
        assert_eq!(query(name, json!({"participantId":doc}))["total"], 0);
        for filter in [json!({"placeId":doc}), json!({"participantId":"missing"})] {
            let mut args = filter.clone();
            args["projectId"] = json!(id);
            let error = execute(name, &args).unwrap_err();
            assert!(
                error.starts_with("INVALID_ARGUMENT:")
                    && error.contains(filter.as_object().unwrap().keys().next().unwrap()),
                "{error}"
            );
        }
    }
    operation("delete_document", json!({"documentId":doc}));
}

#[test]
fn desktop_only_display_fields_do_not_change_old_json_or_accept_mcp_overrides() {
    use crate::setting::Profile;
    let legacy = json!({"base":"general","custom":"","summary":"简介","aliases":[],"attributes":[{"key":"属性","value":"值"}]});
    let p = Profile::from_mcp(&legacy, None).unwrap();
    assert_eq!(json!(p), legacy);
    assert_eq!(p.for_mcp(), legacy);
    let mut injected = legacy.clone();
    injected["coverAssetId"] = json!("a");
    assert!(Profile::from_mcp(&injected, None).is_err());
    let mut injected = legacy;
    injected["attributes"][0]["showOnHover"] = json!(true);
    assert!(Profile::from_mcp(&injected, None).is_err());
}

#[test]
fn titles_auto_aliases_and_legacy_documents_share_a_project_namespace() {
    let c = Connection::open_in_memory().unwrap();
    store::migrate(&c).unwrap();
    store::migrate_documents(&c).unwrap();
    c.execute("INSERT INTO documents(id,kind,title) VALUES('old','setting','旧资料'),('a','setting','阿禾'),('b','setting','林远')",[]).unwrap();
    let save = |id, title, p| {
        crate::setting::save(
            &c,
            id,
            "setting",
            title,
            Some(&serde_json::from_value(p).unwrap()),
            false,
        )
    };
    assert!(save("a", "阿禾", json!({"base":"character","summary":" "})).is_err());
    let attrs: Vec<_> = (0..5)
        .map(|i| json!({"key":i.to_string(),"value":"资料","showOnHover":true}))
        .collect();
    assert!(save(
        "a",
        "阿禾",
        json!({"base":"character","summary":"简介","attributes":attrs})
    )
    .unwrap_err()
    .contains("4 项"));
    assert!(save(
        "a",
        "阿禾",
        json!({"base":"character","summary":"简介","aliases":[{"name":"旧资料","auto":true}]})
    )
    .is_err());
    save("a","阿禾",json!({"base":"character","summary":"简介","aliases":[{"name":"父亲"},{"name":"小禾","auto":true}]})).unwrap();
    assert!(save("b", "小禾", json!({"base":"group","summary":"简介"})).is_err());
    assert!(save(
        "b",
        "林远",
        json!({"base":"character","summary":"简介","aliases":[{"name":"父亲","auto":true}]})
    )
    .is_err());
    save(
        "b",
        "林远",
        json!({"base":"character","summary":"简介","aliases":[{"name":"父亲"}]}),
    )
    .unwrap();
    assert!(reads::lookup(&c, "old").unwrap().unwrap().setting.is_none());
}
