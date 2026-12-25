//! The reader decides which markers are visible. Only their encounter order
//! matters here: story dates and the order of plans in the notebook do not.
use super::*;
use rusqlite::params;
pub(super) mod hover;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", default)]
pub(super) struct Hit {
    document_id: String,
    pub(super) target_id: String,
    token_id: String,
    phase: String,
    plan_id: String,
    setup_ids: Option<Vec<String>>,
    stage: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    stage_explicit: bool,
    #[serde(skip)]
    excerpt: String,
}

pub(super) fn collect(n: &Value, document: &str, out: &mut Vec<Hit>) {
    for m in std::iter::once(n).chain(n["marks"].as_array().into_iter().flatten()) {
        if !matches!(m["type"].as_str(), Some("flagToken" | "flagReference")) {
            continue;
        }
        let a = &m["attrs"];
        let s = |k: &str| a[k].as_str().unwrap_or_default().to_owned();
        out.push(Hit {
            document_id: document.to_owned(),
            target_id: s("targetId"),
            token_id: s("tokenId"),
            phase: if a["phase"] == "payoff" {
                "payoff"
            } else {
                "setup"
            }
            .to_owned(),
            plan_id: s("planId"),
            setup_ids: serde_json::from_value(a["setupIds"].clone()).ok(),
            stage: a["stage"] == true,
            stage_explicit: a["stageExplicit"] == true,
            excerpt: String::new(),
        });
    }
}
fn walk(n: &Value, doc: &str, out: &mut Vec<Hit>) {
    collect(n, doc, out);
    for child in array(&n["content"]) {
        walk(child, doc, out)
    }
}
// Only inspect the projected tree, never a raw sibling from a hidden route.
pub(super) fn excerpts(node: &Value, hits: &mut [Hit], index: &mut usize) {
    let children = array(&node["content"]);
    if children.iter().any(|n| {
        n["type"] == "flagToken"
            || array(&n["marks"])
                .iter()
                .any(|m| m["type"] == "flagReference")
    }) {
        let mut text = String::new();
        for n in children {
            let marked = n["type"] == "flagToken"
                || array(&n["marks"])
                    .iter()
                    .any(|m| m["type"] == "flagReference");
            if marked {
                if let Some(hit) = hits.get_mut(*index) {
                    let from = text.char_indices().rev().nth(47).map_or(0, |(i, _)| i);
                    hit.excerpt = text[from..].to_owned();
                }
                *index += 1;
            }
            if let Some(s) = n["text"].as_str() {
                text.push_str(s)
            }
        }
    } else {
        for child in children {
            excerpts(child, hits, index)
        }
    }
}
fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn plans(tree: &Value) -> impl Iterator<Item = &Value> {
    array(&tree["content"])
        .iter()
        .filter(|x| x["type"] == "flagPlan")
        .map(|x| &x["attrs"])
}
fn id(v: &Value) -> &str {
    v["id"].as_str().unwrap_or_default()
}
pub(in crate::mcp_service::events) fn linked_notebooks(c: &Connection, event: &str) -> Result<BTreeSet<String>> {
    let mut stmt = c.prepare(
        "SELECT id,content FROM documents WHERE kind='flag' AND instr(content,'\"flagPlan\"')",
    ).map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    let mut ids = BTreeSet::new();
    while let Some(row) = rows.next().map_err(err)? {
        let content: String = row.get(1).map_err(err)?;
        let tree = doc::parse(&content);
        if plans(&tree).any(|p| !id(p).is_empty() && p["eventId"] == event) {
            ids.insert(row.get(0).map_err(err)?);
        }
    }
    Ok(ids)
}
fn on_route(p: &Value, route: &str) -> bool {
    let ids = array(&p["routeIds"]);
    ids.is_empty() || ids.iter().any(|v| v == route)
}
fn protected(p: &Value) -> bool {
    p["secretId"].as_str().is_some_and(|s| !s.is_empty())
}

// A payoff's authored setup list can itself expose a protected plan ID.
// Share the same visibility boundary with document reads and includePlans.
pub(in crate::mcp_service) fn hidden_plans(tree: &Value) -> BTreeSet<String> {
    let mut hidden: BTreeSet<_> = plans(tree)
        .filter(|p| protected(p))
        .map(|p| id(p).to_owned())
        .collect();
    for p in plans(tree).filter(|p| p["phase"] == "payoff") {
        if references_hidden(&p["setupIds"], &hidden) {
            hidden.insert(id(p).to_owned());
        }
    }
    hidden
}
fn references_hidden(keys: &Value, hidden: &BTreeSet<String>) -> bool {
    array(keys)
        .iter()
        .filter_map(Value::as_str)
        .any(|k| hidden.contains(k))
}

// Redact before extracting ANY public text, including search hits and the
// text surrounding them. Keep block slots so offsets still refer to the draft.
pub(in crate::mcp_service) fn public_tree(raw: &str) -> Value {
    let mut tree = doc::parse(raw);
    if !raw.contains("flagPlan") {
        return tree;
    }
    let hidden = hidden_plans(&tree);
    for block in tree
        .get_mut("content")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if block["type"] == "flagPlan" && hidden.contains(id(&block["attrs"])) {
            *block = json!({"type":"flagPlan","protected":true});
        }
    }
    tree
}

// Only full/semantic reads expose the bindings on body markers. Plain-text
// search does not have to load every notebook referenced by every chapter.
pub(in crate::mcp_service) fn for_read(
    c: &Connection,
    raw: &str,
    include_secrets: bool,
) -> Result<Value> {
    if include_secrets {
        return Ok(doc::parse(raw));
    }
    let mut tree = public_tree(raw);
    fn redact(
        n: &mut Value,
        c: &Connection,
        cache: &mut BTreeMap<String, BTreeSet<String>>,
    ) -> Result<()> {
        if matches!(n["type"].as_str(), Some("flagToken" | "flagReference")) {
            let Some(a) = n.get_mut("attrs") else {
                return Ok(());
            };
            if a["planId"].is_string() || !array(&a["setupIds"]).is_empty() {
                let target = a["targetId"].as_str().unwrap_or_default();
                if !cache.contains_key(target) {
                    let raw: Option<String> = c
                        .query_row(
                            "SELECT content FROM documents WHERE id=?1 AND kind='flag'",
                            [target],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(err)?;
                    let hidden = raw
                        .filter(|v| v.contains("secretId"))
                        .map(|v| hidden_plans(&doc::parse(&v)))
                        .unwrap_or_default();
                    cache.insert(target.to_owned(), hidden);
                }
                let hidden = &cache[target];
                if a["planId"].as_str().is_some_and(|v| hidden.contains(v))
                    || references_hidden(&a["setupIds"], hidden)
                {
                    if let Some(m) = a.as_object_mut() {
                        for k in ["planId", "setupIds", "stage", "stageExplicit"] {
                            m.remove(k);
                        }
                    }
                }
            }
        }
        for field in ["marks", "content"] {
            if let Some(children) = n.get_mut(field).and_then(Value::as_array_mut) {
                for child in children {
                    redact(child, c, cache)?;
                }
            }
        }
        Ok(())
    }
    if raw.contains("flagToken") || raw.contains("flagReference") {
        redact(&mut tree, c, &mut BTreeMap::new())?;
    }
    Ok(tree)
}

#[derive(Default)]
struct State {
    final_seen: bool,
    stage: bool,
    review: bool,
    at: Vec<usize>,
}

struct Binding {
    targets: Vec<String>,
    issue: Option<&'static str>,
}

pub(super) fn evaluate(tree: &Value, hits: &[&Hit], route: &str, incomplete: bool, author: bool) -> Value {
    let mut defs = BTreeMap::new();
    let mut duplicates = BTreeSet::new();
    for p in plans(tree) {
        if defs.insert(id(p), p).is_some() {
            duplicates.insert(id(p));
        }
    }
    let mut seen = BTreeSet::new();
    let mut repeated = BTreeSet::new();
    for h in hits {
        if !seen.insert(&h.token_id) {
            repeated.insert(&h.token_id);
        }
    }
    // Visibility affects the explanation and returned rows only.
    let hidden = if author {
        BTreeSet::new()
    } else {
        hidden_plans(tree)
    };
    let mut opened: BTreeMap<String, State> = BTreeMap::new();
    let mut items = vec![];
    // Keep authored intent even when an earlier chapter no longer supplies
    // the target. A one-off override should never rewrite the default.
    let mut first_targets = BTreeMap::<String, Binding>::new();
    let mut private_rows = BTreeSet::new();
    for h in hits {
        let key = if h.plan_id.is_empty() {
            &h.token_id
        } else {
            &h.plan_id
        };
        let plan = defs.get(key.as_str()).copied();
        let mut item =
            json!({"documentId":h.document_id,"tokenId":h.token_id,"phase":h.phase,"key":key});
        if !h.excerpt.is_empty() {
            item["excerpt"] = json!(h.excerpt);
        }
        let mut problem = if h.token_id.is_empty()
            || repeated.contains(&h.token_id)
            || duplicates.contains(key.as_str())
        {
            Some("标记缺少唯一编号")
        } else if !h.plan_id.is_empty() && plan.is_none()
            || plan.is_some_and(|p| p["phase"] != h.phase)
        {
            Some("原计划已移除或类型改变")
        } else if !(incomplete && route.is_empty()) && plan.is_some_and(|p| !on_route(p, route)) {
            Some("原文与计划的路线不一致")
        } else {
            None
        };
        if h.phase == "setup" {
            let state = opened.entry(key.clone()).or_default();
            state.review |= problem.is_some();
            state.at.push(items.len());
        } else {
            let planned = plan.and_then(|p| p["setupIds"].as_array()).map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect::<Vec<_>>()
            });
            let previous = first_targets.get(key);
            let explicit = h
                .setup_ids
                .as_ref()
                .or_else(|| previous.map(|b| &b.targets))
                .or(planned.as_ref());
            if let Some(binding) = previous {
                item["repeat"] = json!(true);
                if h.setup_ids.is_none() {
                    item["automatic"] = json!(true);
                    problem = problem.or(binding.issue);
                }
            }
            // Raw false without stageExplicit is the legacy editor's inherit value.
            let stage = h.stage || (!h.stage_explicit && plan.is_some_and(|p| p["stage"] == true));
            item["stage"] = json!(stage);
            let mut matched = Vec::new();
            if let Some(ids) = explicit {
                if ids.iter().any(|k| hidden.contains(k)) {
                    private_rows.insert(items.len());
                }
                for k in ids {
                    if opened.contains_key(k) {
                        matched.push(k.clone())
                    } else if defs.get(k.as_str()).is_none_or(|p| on_route(p, route)) {
                        problem = Some("对应的铺垫尚未出现或已失效");
                    }
                }
                if ids.is_empty() {
                    problem = Some("待指定铺垫")
                }
            } else {
                let candidates = opened
                    .iter()
                    .filter(|(_, v)| !v.review && !v.final_seen)
                    .map(|(k, _)| k);
                matched = candidates.clone().take(2).cloned().collect();
                if matched.len() > 1 {
                    matched.clear();
                    problem = Some(
                        if hidden.is_empty()
                            || candidates.filter(|k| !hidden.contains(*k)).nth(1).is_some()
                        {
                            "多处铺垫待指定"
                        } else {
                            "对应关系待核对"
                        },
                    );
                }
                if matched.len() == 1 {
                    item["automatic"] = json!(true)
                }
            }
            if matched.is_empty() && problem.is_none() {
                problem = Some("此前没有可对应的铺垫")
            }
            if plan.is_some() && previous.is_none() {
                // An empty list deliberately defers the choice. Automatic
                // matches establish a binding only after a successful match.
                let targets = explicit.or_else(|| problem.is_none().then_some(&matched));
                if let Some(ids) = targets.filter(|ids| !ids.is_empty()) {
                    first_targets.insert(
                        key.clone(),
                        Binding {
                            targets: ids.clone(),
                            issue: problem,
                        },
                    );
                }
            }
            for k in &matched {
                if let Some(st) = opened.get_mut(k) {
                    if problem.is_some() {
                        st.review = true
                    } else if stage {
                        st.stage = true
                    } else {
                        st.final_seen = true
                    }
                }
            }
            item["setupIds"] = json!(matched);
        }
        if let Some(msg) = problem {
            item["issue"] = json!(msg);
        }
        items.push(item);
    }
    for (k, st) in &opened {
        let leaves = defs
            .get(k.as_str())
            .map(|p| array(&p["leaves"]))
            .unwrap_or_default();
        let leave = leaves
            .iter()
            .find(|v| !route.is_empty() && v["routeId"] == route)
            .or_else(|| leaves.iter().find(|v| v["routeId"] == "*"))
            .filter(|_| !incomplete);
        let status = if st.review || (leave.is_some() && st.final_seen) {
            "review"
        } else if st.final_seen {
            "resolved"
        } else if leave.is_some() {
            "deferred"
        } else {
            if st.stage {
                "stage"
            } else {
                "open"
            }
        };
        for (i, pos) in st.at.iter().enumerate() {
            let item = &mut items[*pos];
            item["status"] = json!(status);
            if i > 0 {
                item["repeat"] = json!(true)
            }
            if let Some(v) = leave {
                if st.final_seen {
                    item["issue"] = json!("留白后又出现最终回收")
                }
                if let Some(reason) = v.get("reason") {
                    item["reason"] = reason.clone()
                }
            }
        }
    }
    // Never change the candidate set, even for public queries. Redact only
    // after resolving the full sequence, then count distinct visible setups.
    if !hidden.is_empty() {
        items = items
            .into_iter()
            .enumerate()
            .filter_map(|(i, item)| {
                if hidden.contains(item["key"].as_str().unwrap_or_default())
                    || references_hidden(&item["setupIds"], &hidden)
                    || private_rows.contains(&i)
                {
                    return None;
                }
                Some(item)
            })
            .collect();
    }
    let (mut pending, mut resolved, mut deferred) = (0, 0, 0);
    let mut review = false;
    for item in &items {
        review |= item.get("issue").is_some() || item["status"] == "review";
        if item["repeat"] == true {
            continue;
        }
        match item["status"].as_str() {
            Some("resolved") => resolved += 1,
            Some("deferred") => deferred += 1,
            Some("stage" | "open") => pending += 1,
            _ => {}
        }
    }
    let status = if review {
        "review"
    } else if incomplete {
        "incomplete"
    } else if items.is_empty() {
        "absent"
    } else if pending > 0 {
        "open"
    } else if deferred > 0 {
        "deferred"
    } else {
        "resolved"
    };
    json!({"status":status,"pending":pending,"resolved":resolved,"deferred":deferred,"items":items})
}

#[derive(PartialEq)]
enum Purpose {
    Desktop,
    Query,
    Review,
}

fn reports(c: &Connection, b: &Board, a: &Value, purpose: Purpose) -> Result<Value> {
    let desktop = purpose == Purpose::Desktop;
    let author = desktop || a["includeSecrets"] == true;
    let mut args = a.clone();
    if a.get("reading").is_none() {
        args["reading"] = json!({"mode":"preview"})
    }
    let (route, hits, partial) = if desktop && a.get("prefix").is_some() {
        (
            a["routeId"].as_str().map(str::to_owned),
            decode::<Vec<Hit>>(&a["prefix"])?,
            a["complete"] != true,
        )
    } else {
        let (run, route, r) = reading::project(c, b, &args, author)?;
        let partial = r.incomplete(&run) || run.incomplete(&b.branches);
        (route, r.flags, partial)
    };
    let selected = a["documentId"].as_str();
    let mut stmt=c.prepare("SELECT id,content FROM documents WHERE kind='flag' AND (?1 IS NULL OR id=?1) ORDER BY id").map_err(err)?;
    let mut entries = serde_json::Map::new();
    let mut by_flag: BTreeMap<String, Vec<&Hit>> = BTreeMap::new();
    for h in &hits {
        by_flag.entry(h.target_id.clone()).or_default().push(h);
    }
    for row in stmt
        .query_map(params![selected], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })
        .map_err(err)?
    {
        let (fid, raw) = row.map_err(err)?;
        let tree = if desktop && selected.is_some() && a["draft"].is_string() {
            doc::parse(a["draft"].as_str().unwrap())
        } else {
            doc::parse(&raw)
        };
        let visible = by_flag.remove(&fid).unwrap_or_default();
        if desktop && a.get("prefix").is_some() && visible.is_empty() {
            continue;
        }
        let mut report = evaluate(
            &tree,
            &visible,
            route.as_deref().unwrap_or_default(),
            partial,
            author || purpose == Purpose::Review,
        );
        if purpose == Purpose::Review {
            // Only a digest leaves this branch. Include the ordered bindings as
            // well as their effective states, never excerpts or unrelated prose.
            entries.insert(
                fid,
                json!(doc::hash(&json!([route, partial, visible, report]))),
            );
            continue;
        }
        if !desktop && a["reading"]["mode"] == "trial" {
            for item in report["items"].as_array_mut().unwrap() {
                item.as_object_mut().unwrap().remove("reason");
            }
        }
        if !desktop && a["reading"]["mode"] != "trial" && a["includePlans"] == true {
            let hidden = if author {
                BTreeSet::new()
            } else {
                hidden_plans(&tree)
            };
            report["plans"] = json!(plans(&tree)
                .filter(|p| !hidden.contains(id(p)))
                .collect::<Vec<_>>());
        }
        entries.insert(fid, report);
    }
    if selected.is_some() && entries.is_empty() {
        return invalid("documentId must identify a Flag");
    }
    Ok(json!({"routeId":route,"incomplete":partial,"reports":entries}))
}

// One projected traversal per review scope, shared by every chapter in it.
// Keep the reviewer's branch visibility, including for secret-backed conditions.
pub(in crate::mcp_service) fn review_dependencies(
    c: &Connection,
    selector: &Value,
) -> Result<Value> {
    let b = Board::load(c)?;
    Ok(reports(c, &b, selector, Purpose::Review)?["reports"].take())
}

#[tauri::command(async)]
pub(crate) fn flag_report(project_id: String, request: Value) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = store::open_database(&project_id)?;
    let b = Board::load(&c)?;
    if let Some(hover) = request.get("hover") {
        return hover::read(&c, &b, string(&request, "documentId")?, hover);
    }
    reports(&c, &b, &request, Purpose::Desktop)
}

pub(in crate::mcp_service) fn query(c: &Connection, a: &Value, revision: &str) -> Result<Value> {
    let b = Board::load(c)?;
    let out = reports(c, &b, a, Purpose::Query)?;
    let fid = string(a, "documentId")?;
    let mut report = out["reports"][fid].clone();
    let digest = doc::hash(&json!([
        revision,
        out,
        a["routeId"],
        a["choices"],
        a["includeSecrets"],
        a["includeExcerpts"],
        a["includePlans"],
        a["reading"]
    ]));
    if a["knownDigest"] == digest {
        return Ok(json!({"unchanged":true,"digest":digest}));
    }
    let mut list = report["items"]
        .take()
        .as_array()
        .cloned()
        .unwrap_or_default();
    for p in array(&report["plans"]) {
        list.push(json!({"plan":p}))
    }
    report.as_object_mut().unwrap().remove("plans");
    let cap = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let start = a["offset"].as_u64().unwrap_or_default() as usize;
    if start > list.len() {
        return invalid("offset");
    }
    let mut page = json!({"routeId":out["routeId"],"incomplete":out["incomplete"],"digest":digest,"revision":revision,"total":list.len(),"offset":start,"items":[],"estimatedTokens":9999});
    page.as_object_mut()
        .unwrap()
        .extend(report.as_object().unwrap().clone());
    page["items"] = json!([]);
    let mut end = start;
    for entry in list.iter().skip(start).take(100) {
        page["items"].as_array_mut().unwrap().push(entry.clone());
        if !fits(&page, cap.saturating_sub(18)) {
            page["items"].as_array_mut().unwrap().pop();
            break;
        }
        end += 1
    }
    if end < list.len() {
        if end == start {
            return invalid("increase maxTokens");
        }
        page["nextOffset"] = json!(end)
    }
    page["estimatedTokens"] = json!(tokens(&page.to_string()));
    Ok(page)
}

fn valid_id(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 160 && !s.contains(char::is_control) && s != "*"
}
fn ids(a: &Value, field: &str) -> Result<Vec<String>> {
    if a[field].is_null() {
        return Ok(vec![]);
    }
    let xs = decode::<Vec<String>>(&a[field])?;
    if xs.len() > 256
        || xs.iter().any(|k| !valid_id(k))
        || xs.iter().collect::<BTreeSet<_>>().len() != xs.len()
    {
        return invalid(field);
    }
    Ok(xs)
}
fn nodes<'a>(tree: &'a Value, out: &mut Vec<&'a Value>) {
    if matches!(tree["type"].as_str(), Some("flagPlan" | "flagToken")) {
        out.push(tree)
    }
    for child in array(&tree["content"]) {
        nodes(child, out)
    }
}
fn check_plan(c: &Connection, b: &Board, p: &Value) -> Result<()> {
    if !valid_id(id(p)) || !matches!(p["phase"].as_str(), Some("setup" | "payoff")) {
        return invalid("flagPlan requires id and phase");
    }
    for (k, max) in [
        ("title", 100),
        ("note", 2000),
        ("eventId", 160),
        ("secretId", 160),
        ("settingId", 160),
    ] {
        if !p[k].is_null() && p[k].as_str().is_none_or(|s| s.chars().count() > max) {
            return invalid(k);
        }
    }
    for r in ids(p, "routeIds")? {
        b.branches.route(&r)?;
    }
    if !p["leaves"].is_null() {
        let leaves = p["leaves"].as_array().ok_or("INVALID_ARGUMENT: leaves")?;
        let mut known = BTreeSet::new();
        for leave in leaves {
            let route = string(leave, "routeId")?;
            if route != "*" {
                b.branches.route(route)?;
            }
            if p["phase"] != "setup"
                || !known.insert(route)
                || leave
                    .get("reason")
                    .is_some_and(|x| x.as_str().is_none_or(|s| s.chars().count() > 500))
            {
                return invalid("leave route or reason");
            }
        }
        if known.contains("*") && known.len() > 1 {
            return invalid("all-route leave must be exclusive");
        }
    }
    if let Some(k) = p["eventId"].as_str().filter(|v| !v.is_empty()) {
        if !b.events.iter().any(|e| e.id == k && e.active()) {
            return invalid("eventId");
        }
    }
    if let Some(k) = p["secretId"].as_str().filter(|v| !v.is_empty()) {
        if !b.world.has_secret(k) {
            return invalid("secretId");
        }
    }
    if let Some(k) = p["settingId"].as_str().filter(|v| !v.is_empty()) {
        if !c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1 AND kind='setting')",
                [k],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        {
            return invalid("settingId");
        }
    }
    Ok(())
}

// Validate changed structures only. Orphaned historic markers stay editable and
// deleting one occurrence never triggers a write to a second chapter.
pub(in crate::mcp_service) fn validate(
    c: &Connection,
    docs: &[store::Document],
    did: &str,
    kind: &str,
    tree: &Value,
) -> Result<()> {
    let mut entries = vec![];
    nodes(tree, &mut entries);
    if entries.is_empty() {
        return Ok(());
    }
    let old = docs
        .iter()
        .find(|d| d.id == did)
        .map(|d| doc::parse(&d.content))
        .unwrap_or_default();
    let mut previous = vec![];
    nodes(&old, &mut previous);
    let mut plan_keys = BTreeMap::new();
    let mut setup_keys = BTreeSet::new();
    let mut tokens = BTreeSet::new();
    for doc in docs.iter().filter(|d| {
        d.id != did && (d.content.contains("\"flagPlan\"") || d.content.contains("\"flagToken\""))
    }) {
        let raw = doc::parse(&doc.content);
        if doc.kind == "flag" {
            for p in plans(&raw) {
                plan_keys.insert((doc.id.clone(), id(p).to_owned()), p["phase"].clone());
            }
        } else if doc.kind == "body" {
            let mut hits = vec![];
            walk(&raw, &doc.id, &mut hits);
            for hit in hits {
                tokens.insert(hit.token_id.clone());
                if hit.phase == "setup" && hit.plan_id.is_empty() {
                    setup_keys.insert((hit.target_id, hit.token_id));
                }
            }
        }
    }
    for p in plans(tree) {
        if plan_keys
            .insert((did.to_owned(), id(p).to_owned()), p["phase"].clone())
            .is_some()
        {
            return invalid("duplicate flagPlan id");
        }
    }
    for n in &entries {
        let a = &n["attrs"];
        if n["type"] == "flagToken"
            && a["phase"] == "setup"
            && a["planId"].as_str().unwrap_or_default().is_empty()
        {
            setup_keys.insert((
                a["targetId"].as_str().unwrap_or_default().to_owned(),
                a["tokenId"].as_str().unwrap_or_default().to_owned(),
            ));
        }
    }
    // A second copy of the same unchanged marker is a new, conflicting ID.
    let mut remaining = previous.clone();
    let mut board = None;
    for node in entries {
        let a = &node["attrs"];
        let same = remaining
            .iter()
            .position(|n| n["type"] == node["type"] && n["attrs"] == *a)
            .map(|pos| remaining.swap_remove(pos))
            .is_some();
        let fid = if node["type"] == "flagPlan" {
            if kind != "flag"
                || !array(&tree["content"]).contains(node)
                || node.get("content").is_some()
            {
                return invalid("flagPlan must be a top-level Flag block");
            }
            if same {
                continue;
            }
            if previous.iter().any(|n| {
                n["type"] == "flagPlan"
                    && id(&n["attrs"]) == id(a)
                    && protected(&n["attrs"])
                    && n["attrs"]["secretId"] != a["secretId"]
            }) {
                return invalid("keep existing secretId");
            }
            if board.is_none() {
                board = Some(Board::load(c)?)
            }
            check_plan(c, board.as_ref().unwrap(), a)?;
            did
        } else {
            let token = a["tokenId"].as_str().unwrap_or_default();
            if (!valid_id(token) || !tokens.insert(token.to_string())) && !same {
                return invalid("duplicate or invalid tokenId");
            }
            if same {
                continue;
            }
            let fid = string(a, "targetId")?;
            if let Some(plan) = a.get("planId").filter(|v| !v.is_null()) {
                if kind != "body"
                    || plan_keys
                        .get(&(fid.to_owned(), plan.as_str().unwrap_or_default().to_owned()))
                        != Some(&a["phase"])
                {
                    return invalid("planId does not match Flag or phase");
                }
            }
            fid
        };
        if !a["stage"].is_null() && !a["stage"].is_boolean() {
            return invalid("stage");
        }
        if !a["stageExplicit"].is_null() && !a["stageExplicit"].is_boolean() {
            return invalid("stageExplicit");
        }
        if a["stageExplicit"] == true && (node["type"] == "flagPlan" || !a["stage"].is_boolean()) {
            return invalid("stageExplicit requires a marker stage");
        }
        if a["phase"] != "payoff" && (a["stage"] == true || a["stageExplicit"] == true || !a["setupIds"].is_null()) {
            return invalid("only payoff can have stage or setupIds");
        }
        for k in ids(a, "setupIds")? {
            let key = (fid.to_owned(), k);
            if !setup_keys.contains(&key) && plan_keys.get(&key) != Some(&json!("setup")) {
                return invalid("setupIds must refer to setups in the same Flag");
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn hit(token: &str, plan: &str, phase: &str) -> Hit {
        Hit {
            token_id: token.into(),
            plan_id: plan.into(),
            phase: phase.into(),
            ..Default::default()
        }
    }
    fn book(attrs: Value) -> Value {
        json!({"content":array(&attrs).iter().map(|p|json!({"type":"flagPlan","attrs":p})).collect::<Vec<_>>()})
    }
    #[test]
    fn legacy_false_inherits_but_explicit_final_can_close_a_staged_plan() {
        let tree = book(json!([{"id":"a","phase":"setup"},{"id":"p","phase":"payoff","stage":true}]));
        let a = hit("1", "a", "setup");
        let old: Hit = serde_json::from_value(json!({"phase":"payoff","planId":"p","tokenId":"2","stage":false})).unwrap();
        let mut end = hit("3", "p", "payoff");
        end.stage_explicit = true;
        let result = evaluate(&tree, &[&a, &old, &end], "", false, true);
        assert_eq!(result["items"][1]["stage"], true);
        assert_eq!(result["items"][2]["stage"], false);
        assert_eq!(result["resolved"], 1);
    }
    #[test]
    fn repeated_setups_stage_final_and_explicit_many_to_many() {
        let tree = book(
            json!([{"id":"a","phase":"setup"},{"id":"b","phase":"setup"},
            {"id":"door","phase":"payoff","setupIds":["a","b"]}]),
        );
        let a = hit("1", "a", "setup");
        let echo = hit("2", "a", "setup");
        let b = hit("3", "b", "setup");
        let mut partial = hit("4", "", "payoff");
        partial.stage = true;
        let end = hit("5", "door", "payoff");
        let s = evaluate(&tree, &[&a, &echo, &partial], "", false, true);
        assert_eq!(s["pending"], 1);
        assert_eq!(s["items"][0]["status"], "stage");
        assert_eq!(s["items"][1]["repeat"], true);
        let complete = evaluate(&tree, &[&a, &echo, &partial, &b, &end], "", false, true);
        assert_eq!(complete["resolved"], 2);
        assert_eq!(complete["status"], "resolved");
        let ambiguous = evaluate(&tree, &[&a, &b, &partial], "", false, true);
        assert_eq!(ambiguous["status"], "review");
        assert_eq!(ambiguous["pending"], 2);
        assert_eq!(
            evaluate(&tree, &[&end, &a, &b], "", false, true)["resolved"],
            0
        );
        assert_eq!(
            evaluate(&tree, &[&a, &end], "", false, true)["status"],
            "review"
        );
    }
    #[test]
    fn repeated_reveal_reuses_the_first_match_even_after_a_new_setup() {
        let tree = book(json!([{"id":"door","phase":"payoff"}]));
        let a = hit("a", "", "setup");
        let b = hit("b", "", "setup");
        let reveal = hit("c", "door", "payoff");
        let repeat = hit("d", "door", "payoff");
        let out = evaluate(&tree, &[&a, &reveal, &b, &repeat], "", false, true);
        assert_eq!(out["items"][3]["setupIds"], json!(["a"]));
        assert_eq!(out["pending"], 1);
        let many = (0..2000)
            .map(|i| hit(&i.to_string(), "", "setup"))
            .collect::<Vec<_>>();
        assert_eq!(
            evaluate(
                &Value::Null,
                &many.iter().collect::<Vec<_>>(),
                "",
                false,
                true
            )["pending"],
            2000
        );
    }
    #[test]
    fn leave_is_scoped_and_reversible_and_never_overrides_a_final_payoff() {
        let mut tree = book(
            json!([{"id":"a","phase":"setup","leaves":[{"routeId":"cold","reason":"留给读者"}]}]),
        );
        let a = hit("1", "a", "setup");
        let end = hit("2", "", "payoff");
        assert_eq!(
            evaluate(&tree, &[&a], "cold", false, true)["status"],
            "deferred"
        );
        assert_eq!(
            evaluate(&tree, &[&a], "warm", false, true)["status"],
            "open"
        );
        assert_eq!(
            evaluate(&tree, &[&a, &end], "cold", false, true)["status"],
            "review"
        );
        assert_eq!(
            evaluate(&tree, &[], "cold", false, true)["status"],
            "absent"
        );
        tree["content"][0]["attrs"]["leaves"] = json!([{"routeId":"*"}]);
        assert_eq!(evaluate(&tree, &[&a], "new", false, true)["deferred"], 1);
        tree["content"][0]["attrs"]["leaves"] = json!([]);
        assert_eq!(
            evaluate(&tree, &[&a, &end], "cold", false, true)["status"],
            "resolved"
        );
        assert_eq!(
            evaluate(&tree, &[&a, &end], "", true, true)["status"],
            "incomplete"
        );
    }
    #[test]
    fn secret_plans_legacy_duplicates_missing_and_removed_plans() {
        let tree = book(
            json!([{"id":"protected","phase":"setup","secretId":"secret","note":"隐藏"},
           {"id":"reveal","phase":"payoff","setupIds":["protected"]}]),
        );
        let a = hit("1", "protected", "setup");
        let end = hit("2", "reveal", "payoff");
        assert_eq!(
            evaluate(&tree, &[&a, &end], "", false, false)["items"],
            json!([])
        );
        assert_eq!(evaluate(&tree, &[&a, &end], "", false, true)["resolved"], 1);
        let old = hit("", "", "setup");
        for rows in [vec![&old], vec![&a, &a], vec![&end], vec![&a]] {
            assert_eq!(
                evaluate(&Value::Null, &rows, "", false, true)["status"],
                "review"
            );
        }
        let legacy = hit("1", "", "setup");
        let payoff = hit("2", "", "payoff");
        assert_eq!(
            evaluate(&Value::Null, &[&legacy, &payoff], "", false, true)["resolved"],
            1
        );
    }

    #[test]
    fn flag_regression_public_matches_before_redacting() {
        let tree = book(
            json!([{"id":"protected","phase":"setup","secretId":"hidden","title":"真正身世"},
            {"id":"b","phase":"setup"},{"id":"c","phase":"payoff"}]),
        );
        let a = hit("secret-token", "protected", "setup");
        let b = hit("2", "b", "setup");
        let pay = hit("3", "c", "payoff");
        let all = evaluate(&tree, &[&a, &b, &pay], "", false, true);
        assert_eq!(all["status"], "review");
        assert_eq!(all["pending"], 2);
        let public = evaluate(&tree, &[&a, &b, &pay], "", false, false);
        assert_eq!(public["status"], "review", "{public}");
        assert_eq!(public["resolved"], 0);
        assert_eq!(public["pending"], 1);
        assert_eq!(public["items"][1]["issue"], "对应关系待核对");
        assert_eq!(public["items"].as_array().unwrap().len(), 2);
        for term in ["protected", "secret-token", "真正身世", "多处", "hidden"] {
            assert!(!public.to_string().contains(term));
        }
        // An unrelated secret must not obscure a choice between public setups.
        let other = hit("4", "", "setup");
        let public_choice = evaluate(&tree, &[&a, &b, &other, &pay], "", false, false);
        assert_eq!(public_choice["items"][2]["issue"], "多处铺垫待指定");
        let only_secret = evaluate(&tree, &[&a, &pay], "", false, false);
        assert_eq!(only_secret["items"], json!([]));
        assert_eq!(only_secret["resolved"], 0);
    }

    #[test]
    fn flag_fix_invalid_manual_payoff_never_retargets_a_new_setup() {
        let tree = book(json!([{"id":"a","phase":"setup"},{"id":"c","phase":"payoff"}]));
        let a = hit("lamp", "a", "setup");
        let b = hit("bell", "", "setup");
        let mut first = hit("1", "c", "payoff");
        first.setup_ids = Some(vec!["a".into()]);
        let again = hit("2", "c", "payoff");
        let mut other = hit("3", "c", "payoff");
        other.setup_ids = Some(vec!["bell".into()]);
        for author in [false, true] {
            let result = evaluate(&tree, &[&first, &b, &again], "", false, author);
            assert_eq!(result["pending"], 1, "{result}");
            assert_eq!(result["resolved"], 0);
            assert_eq!(result["items"][1]["status"], "open");
            assert_eq!(result["items"][2]["repeat"], true);
            assert_eq!(result["items"][2]["issue"], "对应的铺垫尚未出现或已失效");
            assert_eq!(result["items"][2]["setupIds"], json!([]));
            let manual = evaluate(&tree, &[&first, &b, &other, &again], "", false, author);
            assert_eq!(manual["items"][2]["setupIds"], json!(["bell"]));
            assert!(manual["items"][3]["issue"].is_string());
            let restored = evaluate(&tree, &[&a, &first, &b, &again], "", false, author);
            assert_eq!(restored["items"][3]["setupIds"], json!(["a"]));
            assert_eq!(restored["pending"], 1);
            let moved = evaluate(&tree, &[&first, &a, &b, &again], "", false, author);
            assert_eq!(moved["items"][3]["issue"], "对应的铺垫尚未出现或已失效");
            assert_eq!(moved["resolved"], 0);
        }
        let secret = book(
            json!([{"id":"a","phase":"setup","secretId":"missing-lamp"},{"id":"c","phase":"payoff"}]),
        );
        let hidden = evaluate(&secret, &[&first, &b, &again], "", false, false);
        assert_eq!(hidden["items"].as_array().unwrap().len(), 1);
        assert_eq!(hidden["items"][0]["status"], "open");
        first.setup_ids = Some(vec!["a".into(), "bell".into()]);
        let partial = evaluate(&tree, &[&b, &first, &again], "", false, true);
        assert_eq!(partial["resolved"], 0);
        assert_eq!(partial["items"][2]["issue"], "对应的铺垫尚未出现或已失效");
    }

    #[test]
    fn flag_regression_repeated_payoff_keeps_first_manual_targets() {
        let tree = book(json!([{"id":"c","phase":"payoff"}]));
        let a = hit("a", "", "setup");
        let b = hit("b", "", "setup");
        let mut first = hit("1", "c", "payoff");
        first.setup_ids = Some(vec!["a".into()]);
        let repeat = hit("2", "c", "payoff");
        let out = evaluate(&tree, &[&a, &first, &b, &repeat], "", false, true);
        assert_eq!(out["items"][3]["setupIds"], json!(["a"]));
        assert_eq!(out["pending"], 1);
        let d = hit("d", "", "setup");
        first.setup_ids = Some(vec!["a".into(), "d".into()]);
        let mut other = hit("3", "c", "payoff");
        other.setup_ids = Some(vec!["b".into()]);
        let out = evaluate(
            &tree,
            &[&a, &d, &first, &b, &other, &repeat],
            "",
            false,
            true,
        );
        assert_eq!(out["items"][4]["setupIds"], json!(["b"]));
        assert_eq!(out["items"][5]["setupIds"], json!(["a", "d"]));
        other.setup_ids = Some(vec![]);
        let out = evaluate(
            &tree,
            &[&a, &d, &first, &b, &other, &repeat],
            "",
            false,
            true,
        );
        assert_eq!(out["items"][4]["issue"], "待指定铺垫");
        assert_eq!(out["pending"], 1);
        assert_eq!(out["items"][5]["setupIds"], json!(["a", "d"]));
    }
}
