use super::*;
use crate::mcp_service::execute;

#[test]
fn choice_and_local_jump_keep_business_ids_only() {
    let mut tree = json!({"type":"doc","attrs":{"routeId":"warm"},"content":[
        {"type":"storyCue","attrs":{"kind":"choice","nodeId":"inn","id":"a","jumps":{
            "yes":{"documentId":"old","pointId":"z"},"no":{"documentId":"next","pointId":"z"}
        }}},
        {"type":"storyCue","attrs":{"kind":"point","id":"z"}},
        {"type":"text","text":"a","marks":[{"type":"storyRoute","attrs":{"routeId":"cold"}}]}
    ]});
    publish::rekey(&mut tree, "old", "new").unwrap();
    let choice = &tree["content"][0]["attrs"];
    let point = &tree["content"][1]["attrs"]["id"];
    assert_ne!(choice["id"], "a");
    assert_ne!(*point, "z");
    assert_eq!(choice["nodeId"], "inn");
    assert_eq!(
        choice["jumps"]["yes"],
        json!({"documentId":"new","pointId":point})
    );
    assert_eq!(
        choice["jumps"]["no"],
        json!({"documentId":"next","pointId":"z"})
    );
    assert_eq!(tree["content"][2]["marks"][0]["attrs"]["routeId"], "cold");
    assert_eq!(tree["attrs"]["routeId"], "warm");
    assert_eq!(tree["content"][2]["text"], "a");
}

#[test]
fn validates_published_choices_scopes_and_time_ranges_at_destination() {
    let c = Connection::open_in_memory().unwrap();
    migrate_documents(&c).unwrap();
    let board = json!({
        "clocks":[{"id":"main","name":"故事时间","mode":"free"}],"events":[],"views":[],"pending":[],"direct":false,
        "branches":{"groups":[{"id":"g","name":"旅店"}],"nodes":[
            {"id":"inn","groupId":"g","title":"收留","kind":"choice","options":[{"id":"yes","label":"是"},{"id":"no","label":"否"}]}
        ],"routes":[{"id":"warm","name":"留宿","choices":{"inn":"yes"}}]}
    });
    c.execute(
        "INSERT INTO project_timeline VALUES(1,?1)",
        [board.to_string()],
    )
    .unwrap();
    let mut tree = json!({"type":"doc","attrs":{"routeId":"warm"},"content":[{"type":"paragraph","content":[
        {"type":"storyCue","attrs":{"kind":"choice","nodeId":"inn","id":"a","jumps":{"yes":{"documentId":"old","pointId":"z"}}}},
        {"type":"text","text":"雪夜","marks":[{"type":"storyRoute","attrs":{"routeId":"warm"}}]},
        {"type":"storyCue","attrs":{"kind":"point","id":"z"}}
    ]}]});
    publish::rekey(&mut tree, "old", "new").unwrap();
    c.execute(
        "INSERT INTO documents(id,title,kind,content) VALUES('new','雪夜','body',?1)",
        [tree.to_string()],
    )
    .unwrap();
    let check = |tree: &Value| {
        c.execute(
            "UPDATE documents SET content=?1 WHERE id='new'",
            [tree.to_string()],
        )
        .unwrap();
        crate::mcp_service::events::branches::validate_recovered(&c, &[], "new", "body", tree)
    };
    check(&tree).unwrap();
    let mut bad = tree.clone();
    bad["content"][0]["content"][1]["marks"][0]["attrs"]["routeId"] = json!("missing");
    assert!(check(&bad).is_err());
    let mut bad = tree.clone();
    bad["content"][0]["content"][0]["attrs"]["jumps"]["yes"]["pointId"] = json!("lost");
    assert!(check(&bad).unwrap_err().contains("pointId"));
    tree["content"][0]["content"][1] = json!({"type":"timeAnchor","attrs":{"stamp":{"id":"t2","timelineId":"main","endOf":"absent"}}});
    assert!(check(&tree).unwrap_err().contains("起止锚点"));
}

// Shares the isolated project root and the MCP dispatcher of the store test.
pub(crate) fn exercise(root: &Path) {
    let pid = create_project("恢复测试".into()).unwrap().id;
    let old = crate::mcp::runtime().lock().settings.clone();
    {
        let mut runtime = crate::mcp::runtime().lock();
        runtime.settings.enabled = true;
        runtime.settings.projects.insert(pid.clone(), "read".into());
    }
    let mut flag = create_document(pid.clone(), "钥匙".into(), "flag".into(), None).unwrap();
    let mut body = create_document(pid.clone(), "第一章".into(), "body".into(), None).unwrap();
    flag.title = "旧钥匙".into();
    let renamed = save_document_versioned(pid.clone(), flag.clone(), None).unwrap();
    assert!(renamed.renamed_links.is_empty());
    let png = include_bytes!("../../../icons/32x32.png");
    let image = import_image_bytes(pid.clone(), png.to_vec(), "png".into()).unwrap();
    body.content=json!({"type":"doc","content":[{"type":"paragraph","content":[
        {"type":"timeAnchor","attrs":{"stamp":{"id":"t1","timelineId":"main","mode":"free","value":"雪夜"}}},
        {"type":"text","text":"雪夜来客","marks":[{"type":"bold"},{"type":"storyRoute","attrs":{"routeId":""}}]},
        {"type":"flagToken","attrs":{"phase":"setup","title":"钥匙","tokenId":"token1","targetId":flag.id}},
        {"type":"flagToken","attrs":{"phase":"payoff","title":"钥匙","tokenId":"token2","setupIds":["token1"],"targetId":flag.id}},
        {"type":"timeAnchor","attrs":{"stamp":{"id":"t2","timelineId":"main","endOf":"t1"}}}
    ]},{"type":"image","attrs":{"assetId":image.id,"src":"asset://original"}}]}).to_string();
    let body = save_document_versioned(pid.clone(), body, None)
        .unwrap()
        .document;
    assert_eq!(
        doc::parse(&body.content)["content"][0]["content"][2]["attrs"]["title"],
        "旧钥匙"
    );
    let read = |name: &str, mut args: Value| {
        args["projectId"] = json!(pid);
        execute(name, &args).unwrap_or_else(|e| panic!("{name}: {e}"))
    };
    let snapshot = || {
        json!([
            read("get_project", json!({}))["revision"],
            read("get_branches", json!({"reading":{"mode":"trial"}})),
            read(
                "get_references",
                json!({"documentId":flag.id,"flagReport":true})
            ),
            read("get_review_context", json!({"documentId":body.id})),
            read("get_review_context", json!({"inspection":"issues"})),
            read(
                "get_context",
                json!({"time":{"documentId":body.id,"blockIndex":0,"timelineId":"main","offset":2}})
            )
        ])
    };
    let before = snapshot();
    assert_eq!(before[1]["total"], 1);
    let mut draft = body.clone();
    draft.title = "草稿甲".into();
    draft.content = draft.content.replace("雪夜来客", "副本独有文字");
    let copy = || create_recovery_copy(pid.clone(), draft.clone(), 7, None).unwrap();
    assert_eq!(copy(), pid);
    assert_eq!(copy(), pid);
    let mut copies = list_recovery_drafts(pid.clone()).unwrap();
    assert_eq!(copies.len(), 1);
    let record = copies.pop().unwrap();
    assert_eq!(record.recovery.kind, "body");
    assert_eq!(record.document.content, draft.content);
    assert_eq!(list_documents(pid.clone()).unwrap().len(), 2);
    assert_eq!(
        list_backlinks(pid.clone(), flag.id.clone()).unwrap().len(),
        1
    );
    assert_eq!(
        read("search_documents", json!({"query":"副本独有文字"}))["items"],
        json!([])
    );
    assert_eq!(snapshot(), before);
    let mut edit = record.document.clone();
    edit.content = edit.content.replace("副本独有文字", "作者续写的内容");
    let latest = save_recovery_draft(pid.clone(), edit.clone())
        .unwrap()
        .document;
    assert!(save_recovery_draft(pid.clone(), edit.clone())
        .unwrap_err()
        .contains("VERSION_CONFLICT"));
    assert!(delete_recovery_draft(pid.clone(), edit.id.clone(), edit.revision.clone()).is_err());
    assert!(
        promote_recovery_draft(pid.clone(), edit.id.clone(), edit.revision, false, None).is_err()
    );
    // Retrying A after a content-only edit to B preserves B and creates A once.
    let db = open_database(&pid).unwrap();
    db.execute_batch("CREATE TRIGGER fail_copy BEFORE INSERT ON recovery_drafts BEGIN SELECT RAISE(ABORT,'retry failed'); END;").unwrap();
    assert!(create_recovery_copy(pid.clone(), draft.clone(), 7, None).is_err());
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM recovery_drafts WHERE copy_key LIKE 'edited:%'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    db.execute_batch("DROP TRIGGER fail_copy;").unwrap();
    drop(db);
    assert_eq!(copy(), pid);
    assert_eq!(copy(), pid);
    let copies = list_recovery_drafts(pid.clone()).unwrap();
    assert_eq!(copies.len(), 2);
    let restored_a = &copies[0].document;
    assert_eq!(restored_a.content, draft.content);
    assert_ne!(restored_a.id, latest.id);
    assert_eq!(copies[1].document.id, latest.id);
    assert!(copies[1].document.content.contains("作者续写的内容"));
    delete_recovery_draft(
        pid.clone(),
        restored_a.id.clone(),
        restored_a.revision.clone(),
    )
    .unwrap();
    let archive = root
        .join("recovery.loreweave")
        .to_string_lossy()
        .to_string();
    export_project(pid.clone(), archive.clone()).unwrap();
    let restored = import_project(archive).unwrap();
    let backup = list_recovery_drafts(restored.id.clone())
        .unwrap()
        .pop()
        .unwrap()
        .document;
    assert_eq!(backup.content, latest.content);
    assert_eq!(backup.title, latest.title);
    assert_eq!(list_image_assets(restored.id.clone()).unwrap().len(), 1);
    delete_project(restored.id).unwrap();
    let publish = || {
        promote_recovery_draft(
            pid.clone(),
            latest.id.clone(),
            latest.revision.clone(),
            false,
            None,
        )
    };
    let db = open_database(&pid).unwrap();
    db.execute_batch("CREATE TRIGGER fail_promote BEFORE DELETE ON recovery_drafts BEGIN SELECT RAISE(ABORT,'promotion failed'); END;").unwrap();
    assert!(publish().unwrap_err().contains("promotion failed"));
    assert_eq!(list_documents(pid.clone()).unwrap().len(), 2);
    assert_eq!(list_recovery_drafts(pid.clone()).unwrap().len(), 1);
    db.execute_batch("DROP TRIGGER fail_promote;").unwrap();
    drop(db);
    let promoted = publish().unwrap().document;
    assert_ne!(promoted.id, body.id);
    assert_eq!(promoted.kind, "body");
    let tree = doc::parse(&promoted.content);
    let inset = &tree["content"][0]["content"];
    let start = &inset[0]["attrs"]["stamp"]["id"];
    let token = &inset[2]["attrs"]["tokenId"];
    assert_ne!(*start, "t1");
    assert_eq!(inset[4]["attrs"]["stamp"]["endOf"], *start);
    assert_ne!(*token, "token1");
    assert_eq!(inset[3]["attrs"]["setupIds"][0], *token);
    assert_eq!(
        list_backlinks(pid.clone(), flag.id.clone()).unwrap().len(),
        2
    );
    assert!(list_recovery_drafts(pid.clone()).unwrap().is_empty());
    assert_eq!(
        read_project_document(pid.clone(), body.id.clone())
            .unwrap()
            .unwrap()
            .revision,
        body.revision
    );
    assert_eq!(
        read("get_branches", json!({"reading":{"mode":"trial"}}))["total"],
        2
    );
    let mut legacy = draft.clone();
    legacy.kind = "setting".into();
    legacy.title = "旧版设定".into();
    legacy.content = doc::parse("守灯人原稿").to_string();
    legacy.setting = None;
    create_recovery_copy(pid.clone(), legacy, 10, None).unwrap();
    let stored = list_recovery_drafts(pid.clone())
        .unwrap()
        .pop()
        .unwrap()
        .document;
    let publish_setting = |plain, profile| {
        promote_recovery_draft(
            pid.clone(),
            stored.id.clone(),
            stored.revision.clone(),
            plain,
            profile,
        )
    };
    let form = |title: &str, summary: &str| {
        Some(serde_json::from_value(json!({
        "title":title, "setting":{"base":"character","summary":summary,"aliases":[{"name":format!("{title}别名"),"auto":true}]}
    })).unwrap())
    };
    assert!(publish_setting(false, None).is_err());
    assert!(publish_setting(true, form("林照", "")).is_err());
    assert_eq!(list_recovery_drafts(pid.clone()).unwrap().len(), 1);
    let clean = publish_setting(true, form("林照", "守灯人")).unwrap().document;
    assert_eq!(clean.kind, "setting");
    assert_eq!(clean.setting.unwrap().summary, "守灯人");
    assert!(clean.content.contains("守灯人原稿"));
    assert!(publish_setting(false, form("林照", "重名")).is_err());
    let full = publish_setting(false, form("阿禾", "引航员")).unwrap().document;
    assert_eq!(full.title, "阿禾");
    assert_eq!(full.setting.unwrap().aliases[0].name, "阿禾别名");
    assert!(full.content.contains("守灯人原稿"));
    assert!(list_recovery_drafts(pid.clone()).unwrap().is_empty());
    crate::mcp::runtime().lock().settings = old;

    delete_project(pid.clone()).unwrap();
    let other = create_project("恢复草稿".into()).unwrap();
    let count = list_projects().unwrap().len();
    let mut bad = draft.clone();
    bad.title = "".into();
    assert!(create_recovery_copy(pid.clone(), bad, 8, None).is_err());
    assert_eq!(list_projects().unwrap().len(), count);
    let target = copy();
    assert_ne!(target, other.id);
    assert_ne!(target, pid);
    assert_eq!(target, copy());
    let d = list_recovery_drafts(target.clone()).unwrap().pop().unwrap();
    assert!(d.recovery.detached);
    assert_eq!(d.recovery.missing_images, 0);
    let moved = list_image_assets(target.clone()).unwrap().pop().unwrap();
    assert_ne!(moved.id, image.id);
    assert_eq!(fs::read(&moved.path).unwrap(), png);
    assert_eq!(
        doc::parse(&d.document.content)["content"][1]["attrs"]["assetId"],
        moved.id
    );
    assert!(!d.document.content.contains("asset://original"));
    assert!(promote_recovery_draft(
        target.clone(),
        d.document.id.clone(),
        d.document.revision.clone(),
        false,
        None
    )
    .is_err());
    let clean = promote_recovery_draft(
        target.clone(),
        d.document.id,
        d.document.revision,
        true,
        None,
    )
    .unwrap().document;
    assert!(
        clean.content.contains("副本独有文字")
            && clean.content.contains("bold")
            && clean.content.contains(&moved.id)
    );
    for forbidden in ["flagToken", "storyRoute", "timeAnchor", "targetId"] {
        assert!(!clean.content.contains(forbidden));
    }
    let mut missing = draft.clone();
    missing.title = "缺图".into();
    missing.content = missing.content.replace(&image.id, "absent");
    assert_eq!(
        create_recovery_copy(pid.clone(), missing, 9, None).unwrap(),
        target
    );
    let all = list_recovery_drafts(target.clone()).unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].recovery.missing_images, 1);
    let file = root.join("missing.loreweave").to_string_lossy().to_string();
    export_project(target.clone(), file.clone()).unwrap();
    let report = health::verify_backup(file).unwrap();
    assert_eq!(report["total"], 1, "{report}");
    assert!(report["issues"][0]
        .as_str()
        .unwrap()
        .contains("恢复草稿《缺图》缺少图片"));
    assert_eq!(report["indexDiff"], 0);
    let missing = &all[0].document;
    delete_recovery_draft(target.clone(), missing.id.clone(), missing.revision.clone()).unwrap();
    assert_eq!(list_recovery_drafts(target.clone()).unwrap().len(), 1);
    detached_images(&pid, &target, draft.clone());
    detached_setting(&pid, &target, draft, png);
    assert_eq!(list_projects().unwrap().len(), count + 1);
    delete_project(other.id).unwrap();
    delete_project(target).unwrap();
}

fn detached_images(source: &str, target: &str, mut doc: Document) {
    let https = "https://example.invalid/%E9%9B%AA.png?t=A%2Bb&size=2#p";
    let http = "http://example.invalid/photo.jpg";
    doc.title = "未下载的图片".into();
    doc.content = json!({"type":"doc","content":[
        {"type":"image","attrs":{"assetId":null,"src":https,"alt":"雪景"}},
        {"type":"image","attrs":{"src":http}},
        {"type":"image","attrs":{"src":"file:///D:/old-secret/image.png"}},
        {"type":"image","attrs":{"src":"https://asset.localhost/old-secret.png"}},
        {"type":"image","attrs":{"src":"D:/old-secret/image.png"}},
        {"type":"image","attrs":{"src":"https://example.invalid/old-secret","assetId":"missing-id"}}
    ]})
    .to_string();
    let count = list_image_assets(target.into()).unwrap().len();
    assert_eq!(
        create_recovery_copy(source.into(), doc, 10, None).unwrap(),
        target
    );
    let draft = list_recovery_drafts(target.into())
        .unwrap()
        .into_iter()
        .find(|d| d.document.title == "未下载的图片")
        .unwrap();
    assert_eq!(draft.recovery.missing_images, 4);
    assert_eq!(list_image_assets(target.into()).unwrap().len(), count);
    let check = |content: &str| {
        let tree = doc::parse(content);
        for (i, url) in [https, http].iter().enumerate() {
            assert_eq!(tree["content"][i]["type"], "paragraph");
            assert!(tree["content"][i]["content"][0]["text"]
                .as_str()
                .unwrap()
                .ends_with(url));
        }
        assert!(content.contains("雪景"));
        assert!(!content.contains("old-secret"));
    };
    check(&draft.document.content);
    let saved = save_recovery_draft(target.into(), draft.document)
        .unwrap()
        .document;
    let published =
        promote_recovery_draft(target.into(), saved.id, saved.revision, true, None).unwrap().document;
    check(&published.content);
    assert_eq!(published.content.matches("[图片缺失]").count(), 4);
}

// The UI flushes the copy in the destination, then retries the source request.
// Check both snapshots and promote the edited version with a new local cover.
fn detached_setting(source: &str, target: &str, mut draft: Document, png: &[u8]) {
    draft.kind = "setting".into();
    draft.title = "引航员草稿".into();
    draft.content = doc::parse("原始草稿").to_string();
    draft.setting = Some(
        serde_json::from_value(json!({
            "base": "character", "custom": "引航员", "summary": "引导渔船归港"
        }))
        .unwrap(),
    );
    let retry = || create_recovery_copy(source.into(), draft.clone(), 11, None).unwrap();
    let copies = || {
        list_recovery_drafts(target.into())
            .unwrap()
            .into_iter()
            .filter(|d| d.recovery.kind == "setting")
            .map(|d| d.document)
            .collect::<Vec<_>>()
    };
    assert_eq!(retry(), target);
    let mut edit = copies().pop().unwrap();
    let image = import_image_bytes(target.into(), png.to_vec(), "png".into()).unwrap();
    edit.content = json!({"type":"doc","content":[
        {"type":"paragraph","content":[{"type":"text","text":"作者改稿"}]},
        {"type":"image","attrs":{"assetId":image.id,"src":"asset://portrait"}}
    ]})
    .to_string();
    let edited = save_recovery_draft(target.into(), edit).unwrap().document;
    assert_eq!(retry(), target);
    assert_eq!(retry(), target);
    let current = copies();
    assert_eq!(current.len(), 2);
    assert!(current
        .iter()
        .any(|d| d.id != edited.id && d.content == draft.content));
    assert!(current
        .iter()
        .any(|d| d.id == edited.id && d.content == edited.content));

    let types = || crate::setting::list_setting_types(target.into()).unwrap();
    assert!(!types().contains_key("引航员"));
    let mut setting = edited.setting.unwrap();
    setting.cover_asset_id = Some(image.id);
    let form = PromotionSetting {
        title: "沈砚".into(),
        setting: setting.clone(),
        type_color: None,
    };
    let published =
        promote_recovery_draft(target.into(), edited.id, edited.revision, true, Some(form))
            .unwrap().document;
    let saved = read_project_document(target.into(), published.id)
        .unwrap()
        .unwrap();
    assert_eq!(saved.setting, Some(setting));
    assert!(saved.content.contains("作者改稿"));
    assert_eq!(types()["引航员"], "character");
    assert_eq!(copies().len(), 2);
}
