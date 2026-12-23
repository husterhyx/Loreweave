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
    let image = store::import_image_bytes(
        id.into(),
        include_bytes!("../../icons/64x64.png").to_vec(),
        "png".into(),
    )
    .unwrap();
    let profile = desktop_doc.setting.as_mut().unwrap();
    profile.cover_asset_id = Some(image.id.clone());
    profile.attributes[0].show_on_hover = true;
    store::save_document_versioned(id.into(), desktop_doc, Some("teal".into())).unwrap();
    let first = read();
    assert_eq!(first["hasCover"], true);
    assert!(!first.to_string().contains(&image.id));
    assert_eq!(first["setting"]["attributes"][0]["showOnHover"], true);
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
    // A checkbox-only edit must keep the private cover, aliases, body and other metadata.
    let before = document(id, doc.as_str().unwrap()).unwrap();
    let unchecked = operation(
        "update_document",
        json!({
            "documentId":doc,"hoverAttributes":[{"key":"职业","showOnHover":false}]
        }),
    );
    let mut expected = first["setting"].clone();
    expected["attributes"][0]["showOnHover"] = json!(false);
    assert_eq!(read()["setting"], expected);
    let after = document(id, doc.as_str().unwrap()).unwrap();
    assert_eq!(before.content, after.content);
    assert_eq!(before.icon, after.icon);
    assert_eq!(before.icon_color, after.icon_color);
    assert_eq!(
        after.setting.unwrap().cover_asset_id,
        Some(image.id.clone())
    );
    assert_ne!(after.revision, before.revision);
    restore_from_ui(unchecked["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(read()["setting"], first["setting"]);
    exercise_discovery(id, operation);
    exercise_hover(id, operation);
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

fn exercise_hover(id: &str, operation: &impl Fn(&str, Value) -> Value) {
    let attrs: Vec<_> = (0..5)
        .map(|i| {
            json!({
                "key":i.to_string(),"value":"资料","showOnHover":i<4
            })
        })
        .collect();
    let profile = json!({"base":"place","summary":"港口","attributes":attrs});
    let doc = operation(
        "create_document",
        json!({
            "kind":"setting","title":"悬浮测试","setting":profile
        }),
    )["documentId"]
        .clone();
    let read = || {
        execute(
            "read_document",
            &json!({
                "projectId":id,"documentId":doc,"mode":"setting"
            }),
        )
        .unwrap()
    };
    let first = read();
    assert_eq!(first["setting"]["attributes"], profile["attributes"]);
    let submit = |mut params: Value| {
        params["projectId"] = json!(id);
        params["documentId"] = doc.clone();
        params["operationId"] = json!(uuid::Uuid::new_v4().to_string());
        params["expectedRevision"] = first["revision"].clone();
        execute("update_document", &params)
    };
    let off = json!({"key":"0","showOnHover":false});
    let on = json!({"key":"4","showOnHover":true});
    for bad in [
        json!({"hoverAttributes":[]}),
        json!({"hoverAttributes":[on]}),
        json!({"hoverAttributes":[off,off]}),
        json!({"hoverAttributes":[off,{"key":"missing","showOnHover":true}]}),
        json!({"hoverAttributes":[{"key":"0"}]}),
        json!({"hoverAttributes":[{"key":"0","showOnHover":"false"}]}),
        json!({"hoverAttributes":[{"key":"0","showOnHover":false,"value":"误改"}]}),
        json!({"setting":profile,"hoverAttributes":[off]}),
    ] {
        assert!(submit(bad).unwrap_err().starts_with("INVALID_ARGUMENT:"));
    }
    assert_eq!(read(), first);
    // Adding before removing is valid if the final selection fits.
    submit(json!({"hoverAttributes":[on,off]})).unwrap();
    let mut expected = Value::Array(attrs);
    expected[0]["showOnHover"] = json!(false);
    expected[4]["showOnHover"] = json!(true);
    assert_eq!(read()["setting"]["attributes"], expected);
    assert!(submit(json!({"hoverAttributes":[off]}))
        .unwrap_err()
        .starts_with("VERSION_CONFLICT:"));
    operation("delete_document", json!({"documentId":doc}));
}

#[test]
fn hover_preserves_legacy_storage_and_explicit_choices_by_key_but_never_exposes_cover() {
    use crate::setting::Profile;
    let legacy = json!({"base":"general","custom":"","summary":"简介","aliases":[],"attributes":[{"key":"属性","value":"值"}]});
    let p = Profile::from_mcp(&legacy, None).unwrap();
    assert_eq!(json!(p), legacy);
    assert_eq!(p.for_mcp()["attributes"][0]["showOnHover"], false);
    let mut injected = legacy.clone();
    injected["coverAssetId"] = json!("a");
    assert!(Profile::from_mcp(&injected, None).is_err());

    let mut old = Profile::from_mcp(
        &json!({"base":"general","summary":"简介","attributes":[
            {"key":"甲","value":"1","showOnHover":true},{"key":"乙","value":"2","showOnHover":true}
        ]}),
        None,
    )
    .unwrap();
    old.cover_asset_id = Some("private".into());
    let updated = Profile::from_mcp(
        &json!({"base":"general","summary":"简介","attributes":[
            {"key":"乙","value":"新值"},{"key":"甲","value":"1","showOnHover":false},
            {"key":"丙","value":"3","showOnHover":true},{"key":"丁","value":"4"}
        ]}),
        Some(&old),
    )
    .unwrap();
    assert_eq!(
        updated
            .attributes
            .iter()
            .map(|a| a.show_on_hover)
            .collect::<Vec<_>>(),
        [true, false, true, false]
    );
    assert_eq!(updated.cover_asset_id, old.cover_asset_id);
    assert!(updated.for_mcp().get("coverAssetId").is_none());
    assert_eq!(
        Profile::from_mcp(&updated.for_mcp(), Some(&updated)).unwrap(),
        updated
    );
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
