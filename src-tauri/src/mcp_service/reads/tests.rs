use super::*;

fn database() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    // A read-only fixture must not initialize shared sync device state.
    store::migrate_documents(&c).unwrap();
    c
}

fn insert(c: &Connection, id: &str, blocks: Value) {
    c.execute(
        "INSERT INTO documents(id,title,kind,content) VALUES(?1,?2,'body',?3)",
        params![
            id,
            format!("标题{id}"),
            json!({"type":"doc","content":blocks}).to_string()
        ],
    )
    .unwrap();
}

#[test]
fn preserves_absolute_offsets_nested_marks_and_empty_blocks() {
    let c = database();
    insert(
        &c,
        "one",
        json!([
            {"type":"paragraph"},
            {"type":"paragraph"},
            {"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"相逢"}]},
            {"type":"blockquote","content":[
                {"type":"paragraph","content":[
                    {"type":"text","text":"阿棠","marks":[{"type":"documentReference","attrs":{"targetId":"a"}}]},
                    {"type":"hardBreak"},
                    {"type":"text","text":"阿棠","marks":[{"type":"manualLink","attrs":{"targetId":"b"}}]},
                    {"type":"text","text":"！","marks":[{"type":"flagReference","attrs":{"targetId":"old"}}]}
                ]},
                {"type":"paragraph","content":[{"type":"flagToken","attrs":{"phase":"payoff","tokenId":"t","title":"灯","targetId":"f"}}]}
            ]},
            {"type":"image","attrs":{"assetId":"im","alt":"餐厅","src":"file:///hidden"}},
            {"type":"paragraph","content":[{"type":"text","text":"@人 [Flag:假/铺垫]"}]}
        ]),
    );
    let one = single(&c, &json!({"documentId":"one","mode":"semantic"})).unwrap();
    assert_eq!(
        one["blocks"],
        json!([
            "",
            "",
            "相逢",
            "阿棠\n阿棠！\n灯",
            "[图片]",
            "@人 [Flag:假/铺垫]"
        ])
    );
    assert_eq!(
        one["refs"],
        json!([
            {"block":3,"targetId":"a"},{"block":3,"targetId":"b"},
            {"block":3,"targetId":"old","phase":"setup","tokenId":null},
            {"block":3,"targetId":"f","phase":"payoff","tokenId":"t"},
            {"block":4,"assetId":"im","alt":"餐厅"}
        ])
    );
    assert!(!one.to_string().contains("hidden"));
    let outline=single(&c,&json!({"documentId":"one","mode":"outline","offset":1,"limit":3,"expectedRevision":one["revision"]})).unwrap();
    assert_eq!(
        outline["headings"],
        json!([{"block":2,"level":2,"title":"相逢"}])
    );
    assert_eq!(outline["nextOffset"], 4);
    let title = search(&c, &json!({"view":"compact","query":"标题ONE"})).unwrap();
    assert_eq!(title["items"][0]["titleOnly"], true);
    assert!(title["items"][0].get("snippet").is_none());
    let hit = search(&c, &json!({"view":"compact","query":"阿棠"})).unwrap();
    let item = &hit["items"][0];
    assert_eq!(item["blockIndex"], 3);
    let fragment=single(&c,&json!({"documentId":item["id"],"mode":"semantic","offset":item["blockIndex"],"limit":1,"expectedRevision":item["revision"]})).unwrap();
    assert_eq!(fragment["refs"][0]["block"], 3);
    assert_eq!(fragment["blocks"][0], one["blocks"][3]);
    assert_eq!(
        list(&c, &json!({"view":"compact","kind":"note"})).unwrap()["total"],
        0
    );
}

#[test]
fn setting_snippets_are_bounded_and_follow_the_hit_even_with_a_body_match() {
    let c = database();
    insert(
        &c,
        "p",
        json!([{"type":"paragraph"},{"type":"paragraph","content":[{"type":"text","text":"听见黄铜哨声。"}]}]),
    );
    c.execute("UPDATE documents SET kind='setting' WHERE id='p'", [])
        .unwrap();
    let data = json!({"base":"character","custom":"Pilot","summary":"船队领航者","aliases":[{"name":"小沈"}],
        "attributes":[{"key":"职位","value":"夜班"},{"key":"随身物","value":format!("{}缺角的黄铜哨{}", "旧".repeat(295),"。".repeat(150))}]});
    let profile = serde_json::from_value(data).unwrap();
    setting::save(&c, "p", "setting", "沈砚", Some(&profile), true).unwrap();
    for (view, max) in [("compact", 96), ("full", 160)] {
        let find = |query: &str| {
            search(&c, &json!({"view":view,"query":query})).unwrap()["items"][0].clone()
        };
        let item = find("黄铜哨");
        let snippet = item["snippet"].as_str().unwrap();
        assert!(snippet.starts_with("随身物：…"));
        assert!(snippet.contains("缺角的黄铜哨"));
        assert!(snippet.chars().count() <= max);
        if view == "compact" {
            assert_eq!(item["blockIndex"], 1);
        }
        assert_eq!(find("职位")["snippet"], "职位：夜班");
        assert_eq!(find("小沈")["snippet"], "别名：小沈");
        assert_eq!(find("船队")["snippet"], "船队领航者");
        assert_eq!(find("PIL")["snippet"], "类型：Pilot（人物）");
    }
}

#[test]
fn unprofiled_settings_match_general_without_matching_other_documents() {
    let c = database();
    insert(&c, "a", json!([]));
    insert(&c, "b", json!([]));
    c.execute("UPDATE documents SET kind='setting' WHERE id='a'", [])
        .unwrap();
    let result = search(&c, &json!({"query":"通用","view":"compact"})).unwrap();
    assert_eq!(result["total"], 1);
    assert_eq!(result["items"][0]["id"], "a");
    assert_eq!(result["items"][0]["snippet"], "类型：通用");
}

#[test]
fn rejects_malformed_requests_and_isolates_errors() {
    let c = database();
    insert(&c, "one", json!([{"type":"paragraph"}]));
    insert(&c, "two", json!([]));
    let tool = super::super::tools()
        .iter()
        .find(|t| t.name == "read_documents")
        .unwrap();
    let schema = Value::Object((*tool.input_schema).clone());
    for bad in [
        json!([]),
        json!(vec![json!({"documentId":"x"}); 11]),
        json!([{"documentId":"a","limit":0}]),
        json!([{"documentId":"a","limit":201}]),
        json!([{"documentId":"a","projectId":"other"}]),
        json!([{"offset":0}]),
    ] {
        assert!(super::super::validate_arguments(
            &schema,
            &json!({"projectId":"p","documents":bad})
        )
        .is_err());
    }
    assert!(batch(
        &c,
        &json!({"documents":[{"documentId":"one"},{"documentId":"one"}]})
    )
    .is_err());
    let reply=batch(&c,&json!({"documents":[{"documentId":"missing"},{"documentId":"one","expectedRevision":"stale"},{"documentId":"two"}]})).unwrap();
    assert_eq!(reply["items"][0]["error"], "NOT_FOUND");
    assert_eq!(reply["items"][1]["error"], "VERSION_CONFLICT");
    assert_eq!(reply["items"][2]["blocks"], json!([]));
    assert_eq!(reply["items"][2]["id"], "two");
}

#[test]
fn byte_budget_counts_escaped_json_and_resumes_without_losing_blocks() {
    let c = database();
    let block = json!({"type":"paragraph","content":[{"type":"text","text":"中\"".repeat(9000)}]});
    insert(&c, "a", json!([block, block]));
    insert(&c, "b", json!([block]));
    insert(
        &c,
        "huge",
        json!([{"type":"paragraph","content":[{"type":"text","text":"文".repeat(30000)}]}]),
    );
    let reply = batch(
        &c,
        &json!({"documents":[{"documentId":"a"},{"documentId":"b"}]}),
    )
    .unwrap();
    assert!(reply.to_string().len() <= MAX_BYTES);
    assert_eq!(reply["nextIndex"], 1);
    let first = &reply["items"][0];
    assert_eq!(first["nextOffset"], 1);
    let next = batch(
        &c,
        &json!({"documents":[{"documentId":"a","offset":1,"expectedRevision":first["revision"]}]}),
    )
    .unwrap();
    assert_eq!(next["items"][0]["blocks"], first["blocks"]);
    assert!(next["items"][0]["nextOffset"].is_null());
    let retry = batch(
        &c,
        &json!({"documents":[{"documentId":"huge"},{"documentId":"b"}]}),
    )
    .unwrap();
    assert_eq!(retry["items"][0]["error"], "BLOCK_TOO_LARGE");
    assert_eq!(retry["items"][1]["id"], "b");
    assert!(retry.to_string().len() <= MAX_BYTES);
}

#[test]
fn time_errors_stay_with_the_requested_document() {
    let c = database();
    for id in [
        "first",
        "past",
        "bad_line",
        "empty_range",
        "profile",
        "last",
    ] {
        insert(
            &c,
            id,
            json!([{"type":"paragraph","content":[{"type":"text","text":"🐦归港"}]}]),
        );
    }
    c.execute("UPDATE documents SET kind='setting' WHERE id='profile'", [])
        .unwrap();
    let response = batch(
        &c,
        &json!({"documents":[
            {"documentId":"first","time":{"offset":1}},
            {"documentId":"past","time":{"offset":4}},
            {"documentId":"bad_line","time":{"timelineId":"missing"}},
            {"documentId":"empty_range","time":{"offset":1,"endOffset":1}},
            {"documentId":"profile","time":{}},
            {"documentId":"missing"},
            {"documentId":"last","time":{"offset":3}}
        ]}),
    )
    .unwrap();
    let rows = response["items"].as_array().unwrap();
    assert_eq!(rows.len(), 7);
    assert_eq!(rows[0]["blocks"][0], "🐦归港");
    for (index, id) in ["past", "bad_line", "empty_range", "profile"]
        .iter()
        .enumerate()
    {
        let row = &rows[index + 1];
        assert_eq!(row["id"], *id);
        assert_eq!(row["error"], "INVALID_ARGUMENT");
        assert!(row["message"].as_str().unwrap().contains("time"));
        assert!(row.get("blocks").is_none());
    }
    assert_eq!(rows[5]["error"], "NOT_FOUND");
    assert_eq!(rows[6]["time"]["segments"][0]["from"], json!([0, 3]));
    assert!(response["nextIndex"].is_null());
}

#[test]
fn time_is_body_only_even_for_setting_mode() {
    let c = database();
    insert(&c, "setting", json!([{"type":"paragraph"}]));
    c.execute("UPDATE documents SET kind='setting' WHERE id='setting'", [])
        .unwrap();
    for mode in ["text", "semantic", "outline", "full", "setting"] {
        let args = json!({"documentId":"setting","mode":mode,"time":{}});
        assert!(single(&c, &args)
            .unwrap_err()
            .starts_with("INVALID_ARGUMENT: time"));
    }
    assert!(single(&c, &json!({"documentId":"setting","mode":"setting"})).is_ok());
}
