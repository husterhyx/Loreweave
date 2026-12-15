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
