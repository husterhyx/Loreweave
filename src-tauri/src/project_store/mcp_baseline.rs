//! Runs inside the storage integration test, which owns the process-wide test root.
use crate::{mcp, mcp_service};
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn check_example_reads() {
    const ID: &str = "mcp-read-fixture";
    let root = super::TEST_PROJECTS_ROOT.get().expect("isolated test root");
    let example = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/example-project");
    super::copy_directory_recursively(&example, &root.join(ID)).unwrap();
    let previous = {
        let mut runtime = mcp::runtime().lock();
        std::mem::replace(
            &mut runtime.settings,
            mcp::Settings {
                enabled: true,
                projects: [(ID.into(), "read".into())].into(),
                ..Default::default()
            },
        )
    };
    let list = mcp_service::execute("list_documents", &json!({"projectId": ID})).unwrap();
    let docs = list["items"].as_array().unwrap();
    assert_eq!(docs.len(), 14);
    assert_eq!(list["total"], docs.len());
    assert!(list["nextOffset"].is_null());
    assert!(docs.iter().all(|d| d.get("content").is_none()));
    let mut bodies = vec![];
    let mut references = vec![];
    for doc in docs.iter().filter(|d| d["kind"] == "body") {
        let args = json!({"projectId": ID, "documentId": doc["id"]});
        let body = mcp_service::execute("read_document", &args).unwrap();
        let links = mcp_service::execute("get_references", &args).unwrap();
        assert_eq!(body["document"], *doc);
        assert_eq!(body["revision"], doc["revision"]);
        assert_eq!(links["revision"], doc["revision"]);
        assert!(body["nextOffset"].is_null());
        assert_eq!(body["total"], body["items"].as_array().unwrap().len());
        assert!(!body["text"].as_str().unwrap().is_empty());
        let outgoing = links["outgoing"].as_array().unwrap();
        assert!(outgoing
            .iter()
            .all(|id| docs.iter().any(|d| d["id"] == *id)));
        bodies.push(body);
        references.push(links);
    }
    assert_eq!(bodies.len(), 5);
    let counts: Vec<_> = references
        .iter()
        .map(|links| links["outgoing"].as_array().unwrap().len())
        .collect();
    assert_eq!(counts, [4, 4, 3, 2, 6]);
    let flags: Vec<&Value> = references
        .iter()
        .flat_map(|links| links["flags"].as_array().unwrap())
        .collect();
    assert_eq!(flags.len(), 4);
    for flag in docs.iter().filter(|d| d["kind"] == "flag") {
        for phase in ["setup", "payoff"] {
            let mut matches = flags
                .iter()
                .filter(|f| f["targetId"] == flag["id"] && f["phase"] == phase);
            assert!(matches.next().unwrap()["tokenId"].is_string());
            assert!(matches.next().is_none());
        }
    }

    // A page boundary must not skip a block or allow mixing two revisions.
    let first = &bodies[0];
    let mut args = json!({"projectId":ID,"documentId":first["document"]["id"],"limit":2});
    let page = mcp_service::execute("read_document", &args).unwrap();
    assert_eq!(page["nextOffset"], 2);
    args["offset"] = page["nextOffset"].clone();
    let error = mcp_service::execute("read_document", &args).unwrap_err();
    assert!(error.starts_with("VERSION_CONFLICT"));
    args["expectedRevision"] = json!("stale");
    let error = mcp_service::execute("read_document", &args).unwrap_err();
    assert!(error.starts_with("VERSION_CONFLICT"));
    args["expectedRevision"] = first["revision"].clone();
    args["limit"] = json!(200);
    let rest = mcp_service::execute("read_document", &args).unwrap();
    let mut blocks = page["items"].as_array().unwrap().clone();
    blocks.extend_from_slice(rest["items"].as_array().unwrap());
    assert_eq!(first["items"], Value::Array(blocks));
    assert_eq!(
        first["text"],
        page["text"].as_str().unwrap().to_owned() + rest["text"].as_str().unwrap()
    );
    let projects = mcp_service::execute("list_projects", &json!({"view":"compact"})).unwrap();
    assert_eq!(projects["total"], 1);
    assert_eq!(projects["items"][0]["id"], ID);
    assert!(projects["items"][0].get("revision").is_none());
    let compact =
        mcp_service::execute("list_documents", &json!({"projectId":ID,"view":"compact"})).unwrap();
    let expected: Vec<_> = docs
        .iter()
        .map(|d| json!({"id":d["id"],"title":d["title"],"kind":d["kind"]}))
        .collect();
    assert_eq!(compact["items"], Value::Array(expected));
    let mut texts = vec![];
    let mut semantic = vec![];
    let mut requests = vec![];
    for (body, links) in bodies.iter().zip(&references) {
        let id = &body["document"]["id"];
        requests.push(json!({"documentId":id}));
        let read = |mode: &str| {
            mcp_service::execute(
                "read_document",
                &json!({"projectId":ID,"mode":mode,"documentId":id}),
            )
            .unwrap()
        };
        assert_eq!(&read("full"), body);
        let plain = read("text");
        let annotated = read("semantic");
        assert_eq!(plain["revision"], body["revision"]);
        assert_eq!(plain["blocks"], annotated["blocks"]);
        assert!(plain.get("refs").is_none());
        let lines: Vec<_> = plain["blocks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(lines.len(), body["items"].as_array().unwrap().len());
        assert_eq!(
            lines.join("\n"),
            body["text"].as_str().unwrap().strip_suffix('\n').unwrap()
        );
        let refs = annotated["refs"].as_array().unwrap();
        let ids: std::collections::BTreeSet<_> =
            refs.iter().filter_map(|v| v["targetId"].as_str()).collect();
        assert_eq!(json!(ids), links["outgoing"]);
        for f in links["flags"].as_array().unwrap() {
            assert!(refs.iter().any(|v| v["phase"] == f["phase"]
                && v["targetId"] == f["targetId"]
                && v["tokenId"] == f["tokenId"]));
        }
        texts.push(plain);
        semantic.push(annotated);
    }
    let batch_args = json!({"projectId":ID,"documents":requests});
    let batch = mcp_service::execute("read_documents", &batch_args).unwrap();
    assert_eq!(batch["items"].as_array().unwrap(), &semantic);
    assert!(batch["nextIndex"].is_null());
    let baseline = mcp_service::execute("get_changes", &json!({"projectId":ID})).unwrap();
    let unchanged = mcp_service::execute(
        "get_changes",
        &json!({"projectId":ID,"cursor":baseline["cursor"]}),
    )
    .unwrap();
    assert_eq!(unchanged["total"], 0);
    assert_eq!(unchanged["cursor"], baseline["cursor"]);

    // Emit only bundled sample data to the local benchmark process, never user data.
    if std::env::var_os("LOREWEAVE_MCP_BENCH").is_some() {
        let contexts =
            mcp_service::memory::benchmark(ID, first["document"]["id"].as_str().unwrap(), 12);
        println!("MCP_CONTEXT={contexts}");
        mcp_service::reviews::tests::benchmark(ID);
    mcp_service::events::tests::benchmark(ID, if ID == "mcp-scale-fixture" {1000} else {12});
        let report = json!({
            "tools": [mcp_service::tools()],
            "list_documents": [list],
            "read_document": bodies,
            "get_references": references,
            "compact":[compact],
            "text":texts,
            "semantic":semantic,
            "read_documents":[batch],
            "batch_args":[batch_args],
            "get_changes_unchanged":[unchanged],
        });
        println!("\nMCP_SAMPLE={report}");
        benchmark_lookup();
    }
    mcp::runtime().lock().settings = previous;
}

// Compare the same local DB work on warm caches. No wall-clock assertion on shared CI.
fn benchmark_lookup() {
    const ID: &str = "mcp-scale-fixture";
    let folder = super::TEST_PROJECTS_ROOT.get().unwrap().join(ID);
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(folder.join("project.json"), "性能基准").unwrap();
    let mut db = rusqlite::Connection::open(folder.join("loreweave.sqlite")).unwrap();
    super::migrate(&db).unwrap();
    let tx = db.transaction().unwrap();
    tx.execute("UPDATE sync_context SET enabled=0 WHERE id=1", [])
        .unwrap();
    let content=json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"测试资料".repeat(40)}]}]}).to_string();
    for i in 0..1000 {
        tx.execute(
            "INSERT INTO documents(id,title,kind,content) VALUES(?1,?1,'body',?2)",
            rusqlite::params![format!("doc-{i:04}"), content],
        )
        .unwrap();
    }
    tx.commit().unwrap();
    mcp::runtime()
        .lock()
        .settings
        .projects
        .insert(ID.into(), "read".into());
    let contexts = mcp_service::memory::benchmark(ID, "doc-0999", 1000);
    println!("MCP_CONTEXT={contexts}");
    mcp_service::reviews::tests::benchmark(ID);
    mcp_service::events::tests::benchmark(ID, if ID == "mcp-scale-fixture" {1000} else {12});
    let args = json!({"projectId":ID,"documentId":"doc-0999","mode":"text"});
    let measure = |f: &dyn Fn()| {
        f();
        let mut us = vec![];
        for _ in 0..20 {
            let start = std::time::Instant::now();
            f();
            us.push(start.elapsed().as_micros());
        }
        us.sort_unstable();
        json!({"p50_us":us[9],"p95_us":us[18]})
    };
    // Reproduce 1.2's snapshot and second table read, without transport or rendering.
    let scan = measure(&|| {
        std::hint::black_box(mcp_service::snapshot(ID).unwrap());
        assert!(super::list_documents(ID.into())
            .unwrap()
            .iter()
            .any(|d| d.id == "doc-0999"));
    });
    let single = measure(&|| {
        let value = mcp_service::execute("read_document", &args).unwrap();
        assert_eq!(value["id"], "doc-0999");
    });
    // Synthetic data only. The benchmark runner counts tokens in memory and
    // prints aggregate measurements, never request or response text.
    let mut calls = Vec::new();
    let mut timed = |name, input: &serde_json::Value| {
        let start = std::time::Instant::now();
        let result = mcp_service::execute(name, input).unwrap();
        let us = start.elapsed().as_micros();
        calls.push(json!({"name":name,"input":input,"output":result,"us":us}));
        result
    };
    let review = json!({"projectId":ID,"changedOnly":true,"maxTokens":500});
    let first = timed("get_review_context", &review);
    let repeat = json!({"knownDigest":first["digest"],"projectId":ID,"changedOnly":true,"maxTokens":500});
    timed("read_document", &args);
    assert_eq!(timed("get_review_context", &repeat)["unchanged"], true);
    db.execute("UPDATE documents SET content='风雪渐歇' WHERE id='doc-0999'", []).unwrap();
    let changed = timed("get_review_context", &repeat);
    assert_ne!(changed["resultDigest"], first["resultDigest"]);
    let repeat = json!({"knownDigest":changed["digest"],"projectId":ID,"changedOnly":true,"maxTokens":500});
    assert_eq!(timed("get_review_context", &repeat)["unchanged"], true);
    println!("MCP_WORKFLOW={}", json!(calls));
    let review_repeat = measure(&|| {
        let result = mcp_service::execute("get_review_context", &repeat).unwrap();
        assert_eq!(result["unchanged"], true);
        assert_eq!(result["resultDigest"], changed["resultDigest"]);
    });
    let context = measure(&|| {
        let value = mcp_service::execute(
            "get_context",
            &json!({"projectId":ID,"query":"员工结局","focusDocumentIds":["doc-0999"]}),
        )
        .unwrap();
        assert!(value["rules"].is_array());
    });
    println!(
        "\nMCP_TIMING={}",
        json!({"legacy_scan":scan,"single":single,"context":context,"review_repeat":review_repeat})
    );
}
