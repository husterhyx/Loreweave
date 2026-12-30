use super::*;
use engine::Status::{self, Blocked, Pending, Reached, Unknown};
mod explore;
mod key_story;
mod states;
#[cfg(test)]
mod tests;
pub(in crate::mcp_service::events) use states::{private, validate_requirement};

type Records = BTreeMap<String, Value>;

fn scope_ids(b: &Board, a: &Value) -> Result<Vec<String>> {
    let ids = if let Some(v) = a.get("compareRoutes") {
        if a.get("routeId").is_some() || a.get("choices").is_some() {
            return invalid("compareRoutes 不能和 routeId 或 choices 混用");
        }
        let ids: Vec<String> = decode(v)?;
        if ids.is_empty()
            || ids.len() > 64
            || ids.iter().collect::<BTreeSet<_>>().len() != ids.len()
        {
            return invalid("请指定 1 至 64 条不重复的路线");
        }
        ids
    } else if let Some(v) = a.get("routeId") {
        vec![decode(v)?]
    } else if b.branches.routes.is_empty() {
        return Ok(vec![String::new()]);
    } else {
        b.branches.routes.iter().map(|r| r.id.clone()).collect()
    };
    for id in &ids {
        b.branches.route(id)?;
    }
    Ok(ids)
}
fn requirement_id(event: &str) -> String {
    doc::hash(&json!(["requirement", event]))
}

// Early 1.13 builds hashed the current source location and the diagnostic text.
// Resolve those keys on read, without rewriting a thread or changing its revision.
fn legacy_ids<'a>(
    event: &'a str,
    documents: impl Iterator<Item = &'a str> + 'a,
) -> impl Iterator<Item = String> + 'a {
    std::iter::once(None)
        .chain(documents.map(Some))
        .flat_map(move |id| {
            ["发生前的状态要求未满足", "发生前的时间或条件依据不足"]
                .into_iter()
                .map(move |message| {
                    doc::hash(&json!([
                        "requirement",
                        id,
                        event,
                        null,
                        null,
                        null,
                        message
                    ]))
                })
        })
}

pub(in crate::mcp_service) fn prior_issue_keys(
    c: &Connection,
    id: &str,
    linked_docs: BTreeSet<&str>,
) -> Result<BTreeSet<String>> {
    let b = Board::load(c)?;
    let Some(event) = b.events.iter().find(|e| requirement_id(&e.id) == id) else {
        return Ok(BTreeSet::new());
    };
    let docs = event
        .sources
        .iter()
        .map(|s| s.document_id.as_str())
        .chain(linked_docs);
    let keys = legacy_ids(&event.id, docs).collect();
    Ok(keys)
}

fn issues_push(
    rows: &mut Vec<Value>,
    mut row: Value,
    route: &str,
    records: &Records,
    desktop: bool,
) {
    let id = if row["kind"] == "requirement" {
        requirement_id(row["eventId"].as_str().unwrap())
    } else {
        doc::hash(&json!([
            row["kind"],
            row["documentId"],
            row["eventId"],
            row["nodeId"],
            row["flagId"],
            row["tokenId"],
            row["message"]
        ]))
    };
    row["issueId"] = json!(id);
    row["routeId"] = json!(route);
    let fp = doc::hash(&row);
    row.as_object_mut().unwrap().remove("basis");
    row["fingerprint"] = json!(fp);
    if let Some(record) = records.get(&format!("issue:{id}:{route}")) {
        if record["fingerprint"] == fp {
            row["decision"] = record["decision"].clone();
            if desktop {
                row["reason"] = record["reason"].clone()
            }
        } else {
            row["stale"] = json!(true)
        }
    }
    rows.push(row);
}

fn plans(c: &Connection, a: &Value) -> Result<Vec<(String, Value)>> {
    let mut stmt = c
        .prepare("SELECT id,content FROM documents WHERE kind='flag' ORDER BY id")
        .map_err(err)?;
    let mut result = vec![];
    for row in stmt
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(err)?
    {
        let (id, raw) = row.map_err(err)?;
        if a.get("flagId").is_none() || a["flagId"] == id {
            result.push((id, doc::parse(&raw)))
        }
    }
    if a.get("flagId").is_some() && result.is_empty() {
        return invalid("flagId");
    }
    Ok(result)
}

// A single choice cannot have two different answers in the same conjunction.
// Do not infer a contradiction across alternatives or negated predicates.
fn contradiction(r: &Rule) -> bool {
    fn collect<'a>(r: &'a Rule, seen: &mut BTreeMap<&'a str, &'a str>) -> bool {
        match r.kind.as_str() {
            "all" => r.items.iter().any(|n| collect(n, seen)),
            "choice" => seen
                .insert(&r.node_id, &r.option_id)
                .is_some_and(|first| first != r.option_id),
            "any" => !r.items.is_empty() && r.items.iter().all(contradiction),
            _ => false,
        }
    }
    collect(r, &mut BTreeMap::new())
}
fn inspect(c: &Connection, b: &Board, a: &Value, desktop: bool) -> Result<Value> {
    let mode = a["inspection"]
        .as_str()
        .unwrap_or(if a.get("compareRoutes").is_some() {
            "compare"
        } else {
            "issues"
        });
    let key_story = desktop && mode == "keyStory";
    if !key_story && !matches!(mode, "compare" | "flags" | "issues" | "coverage") {
        return invalid("inspection");
    }
    if a.get("phase").is_some() && a.get("eventId").is_none() && !desktop {
        return invalid("phase requires eventId");
    }
    if let Some(id) = a["settingId"].as_str() {
        world::setting(c, id)?;
    }
    let author = desktop || a["includeSecrets"] == true;
    if a.get("issueId").is_some() && mode != "issues" {
        return invalid("issueId requires issues");
    }
    if let Some(id) = a["documentId"].as_str() {
        if crate::mcp_service::reads::lookup(c, id)?.is_none() {
            return invalid("documentId");
        }
    }
    if !desktop
        && [
            "query",
            "check",
            "excerpt",
            "changedOnly",
            "reading",
            "includeExcerpts",
            "includePlans",
        ]
        .iter()
        .any(|k| a.get(k).is_some_and(|v| v != false))
    {
        return invalid("请将综合检查和单篇审阅或伏笔详情分开读取");
    }
    let routes = scope_ids(b, a)?;
    if a.get("choices").is_some() {
        return invalid("综合检查使用已保存路线，请传 routeId 或 compareRoutes");
    }
    let records = reviews::audit_state(c)?;
    let mut rows = vec![];
    let mut lanes = vec![];
    let mut coverage = BTreeSet::new();
    let mut partial = BTreeSet::new();
    let mut ended = BTreeSet::new();
    let mut warnings = BTreeSet::new();
    let graph = Graph::new(b, false)?;
    let mut visible_ids = BTreeSet::new();
    let event_id = a["eventId"].as_str();
    if let Some(id) = event_id {
        if !b.get(id).is_some_and(Event::active) {
            return invalid("eventId");
        }
    }
    let phase = a["phase"].as_str().unwrap_or("after");
    if !matches!(phase, "before" | "during" | "after") {
        return invalid("phase");
    }
    if let Some(id) = a["timelineId"].as_str() {
        if !b.clocks.iter().any(|l| l.id == id) {
            return invalid("timelineId");
        }
    }
    let documents = if mode != "coverage" && !key_story {
        plans(c, a)?
    } else {
        vec![]
    };
    let check = mode == "issues" || desktop && mode == "compare";
    for rid in &routes {
        let mut request = json!({"reading":{"mode":"preview"}});
        let choices = if rid.is_empty() {
            Choices::new()
        } else {
            request["routeId"] = json!(rid);
            b.branches.route(rid)?.choices.clone()
        };
        let run = graph.run(choices, author);
        for (id, status) in &run.status {
            if *status == Reached {
                coverage.insert(id.clone());
            } else if *status != Blocked {
                warnings.insert(id.clone());
            }
        }
        if mode == "coverage" {
            continue;
        }
        let (_, _, reading) = reading::project(c, b, &request, author)?;
        let unresolved: Vec<_> = run.unresolved_endings(&b.branches).collect();
        let reading_incomplete = reading.incomplete(&run);
        let incomplete = reading_incomplete || run.incomplete(&b.branches);
        if incomplete {
            partial.insert(rid.clone());
        }
        if key_story {
            let mut projected = b.clone();
            projected.project(&run, (!rid.is_empty()).then_some(rid.as_str()))?;
            let mut lane = key_story::check(c, b, &projected, &run, a, incomplete)?;
            lane["routeId"] = json!(rid);
            lane["incomplete"] = json!(incomplete);
            lanes.push(lane);
            continue;
        }
        let finished = records.contains_key(&format!("finish:{rid}"));
        if finished {
            ended.insert(rid.clone());
        }
        let pages: BTreeMap<_, _> = reading
            .pages
            .iter()
            .map(|p| (p.id.as_str(), &p.content))
            .collect();
        let mut push = |mut row: Value| {
            if let Some(ids) = row["documentIds"].as_array() {
                let relevant: Vec<_> = ids
                    .iter()
                    .filter_map(|id| pages.get(id.as_str()?))
                    .collect();
                row["basis"] = json!(doc::hash(&json!([row["basis"], relevant])));
            } else if let Some(content) = row["documentId"].as_str().and_then(|id| pages.get(id)) {
                row["basis"] = json!(doc::hash(&json!([row["basis"], content])))
            }
            issues_push(&mut rows, row, rid, &records, desktop);
            let last = rows.last().unwrap();
            if !visible_ids.insert((rid, last["issueId"].as_str().unwrap().to_owned())) {
                rows.pop();
            }
        };
        if check {
            if run.unanswered == 0 && event_id.is_none() {
                for node in &unresolved {
                    push(json!({"kind":"condition","level":"check","nodeId":node.id,
                        "title":node.title,"message":"结局条件尚未确定，暂不判断伏笔遗漏",
                        "basis":doc::hash(&json!([node.condition,run.choices,run.status[&node.id]]))}));
                }
            }
            for n in &b.branches.nodes {
                if n.condition
                    .as_ref()
                    .is_some_and(|r| contradiction(r) && (author || !private(b, r)))
                {
                    push(
                        json!({"kind":"condition","level":"error","nodeId":n.id,"title":n.title,"message":"同一选择被要求同时满足互斥选项","basis":n.condition}),
                    );
                }
            }
            if let Some(p) = &reading.problem {
                push(
                    json!({"kind":"jump","documentId":p["documentId"],"message":p["message"],"level":"error","basis":doc::hash(&json!(run.choices))}),
                );
            }
            for message in reading.warnings.iter().collect::<BTreeSet<_>>() {
                let (id, text) = message.split_once(" · ").unwrap_or(("", message));
                let broken =
                    text.contains("失效") || text.contains("移除") || text.contains("跳转");
                push(
                    json!({"kind":if broken{"jump"}else{"condition"},"message":text,"documentId":id,"level":if broken{"error"}else{"check"},"basis":doc::hash(&json!(run.choices))}),
                );
            }
            for n in b.branches.nodes.iter().filter(|n| {
                n.kind == "choice"
                    && run.status[&n.id] == Reached
                    && !run.choices.contains_key(&n.id)
            }) {
                push(
                    json!({"kind":"choice","nodeId":n.id,"title":n.title,"level":"check","message":"缺少必要选择","basis":doc::hash(&json!(n.options))}),
                );
            }
        }
        let mut projected = b.clone();
        projected.project(&run, (!rid.is_empty()).then_some(rid.as_str()))?;
        if check {
            let times = planning::SimultaneousTimes::new(&projected);
            for (stamp, _, source) in &reading.anchors {
                let Some(id) = stamp["eventId"].as_str() else {
                    continue;
                };
                if event_id.is_some_and(|v| v != id) {
                    continue;
                }
                let reason = if !b.get(id).is_some_and(Event::active) {
                    Some("时间锚点的关联事件已失效")
                } else if run.events.get(id) == Some(&Blocked) {
                    Some("当前路线不经过此时间锚点的事件")
                } else if projected
                    .get(id)
                    .is_some_and(|e| stamp["timelineId"].as_str().is_some_and(|line| times.conflict_on(e, line)))
                {
                    Some("事件时间顺序存在冲突")
                } else {
                    None
                };
                if let Some(message) = reason {
                    push(
                        json!({"kind":"time","message":message,"level":"check","eventId":id,"documentId":source,"tokenId":stamp["id"],"basis":stamp}),
                    )
                }
            }
        }
        let mut lane = json!({"routeId":rid,"incomplete":incomplete,"finished":finished});
        if !unresolved.is_empty() {
            lane["endingUncertain"] = json!(true);
            lane["readingIncomplete"] = json!(reading_incomplete);
        }
        let mut cut = Some(reading.flags.len());
        let mut current_event = event_id;
        if mode == "compare" {
            let line = a["timelineId"]
                .as_str()
                .or_else(|| {
                    event_id
                        .and_then(|id| b.get(id))
                        .map(|e| e.timeline_id.as_str())
                })
                .or_else(|| b.clocks.first().map(|l| l.id.as_str()))
                .unwrap_or("");
            let times = planning::SimultaneousTimes::new(&projected);
            let order = projected.line_order(line)?;
            let event =
                if let Some(id) = event_id {
                    projected.get(id)
                } else {
                    order.iter().rev().copied().find(|e| {
                        e.active() && times.view(e).slot(line).is_some_and(|s| !s.waiting())
                    })
                };
            current_event = event.map(|e| e.id.as_str());
            if let (Some(id), None) = (event_id, event) {
                lane["status"] = json!(if run.events.get(id) == Some(&Blocked) {
                    "skipped"
                } else {
                    "unknown"
                });
                lanes.push(lane);
                continue;
            }
            let at = if event_id.is_some() { phase } else { "after" };
            let point = states::point(c, &projected, &run, line, event, at, author)?;
            lane["eventId"] = json!(current_event);
            lane["status"] = json!(if point.resolved { "reached" } else { "unknown" });
            lane["time"] = point.time;
            lane["events"] = json!(point.events);
            lane["skippedIds"] = json!(run
                .events
                .iter()
                .filter_map(|(id, s)| (*s == Blocked).then_some(id))
                .collect::<Vec<_>>());
            lane["facts"] = json!(point.facts);
            if let Some(id) = event_id {
                // Never use the whole story for a mid-scene comparison.
                let anchors = reading
                    .anchors
                    .iter()
                    .filter(|(s, _, _)| {
                        s["eventId"] == id
                            && s["timelineId"].as_str().is_none_or(|l| l == line)
                            && s["phase"].as_str().unwrap_or("during") == phase
                    })
                    .collect::<Vec<_>>();
                cut = if anchors.len() == 1 {
                    lane["documentId"] = json!(anchors[0].2);
                    Some(anchors[0].1)
                } else {
                    None
                };
            }
        }
        if check {
            for event in projected.events.iter().filter(|e| {
                e.active()
                    && e.requirement.is_some()
                    && (mode == "issues"
                        || Some(e.id.as_str()) == current_event
                            && phase == "before"
                            && event_id.is_some())
            }) {
                if let Some(mut problem) =
                    states::requirement(c, b, &projected, &run, event, author)?
                {
                    let anchors = reading
                        .anchors
                        .iter()
                        .filter(|(s, _, _)| s["eventId"] == event.id)
                        .map(|(_, _, id)| id.as_str());
                    let ids: BTreeSet<_> = event
                        .sources
                        .iter()
                        .map(|s| s.document_id.as_str())
                        .chain(anchors)
                        .chain(event.document_ids.iter().map(String::as_str))
                        .collect();
                    let primary = event
                        .sources
                        .iter()
                        .find(|s| s.role == "primary")
                        .or_else(|| event.sources.first())
                        .map(|s| s.document_id.as_str())
                        .or_else(|| ids.first().copied());
                    if let Some(id) = primary {
                        problem["documentId"] = json!(id);
                        problem["documentIds"] = json!(ids);
                    }
                    push(problem)
                }
            }
        }
        let mut flags_out = BTreeMap::new();
        if let Some(limit) = cut {
            let mut by_flag = BTreeMap::<&str, Vec<&flags::Hit>>::new();
            for h in reading.flags.iter().take(limit) {
                by_flag.entry(&h.target_id).or_default().push(h)
            }
            for (fid, tree) in &documents {
                let hits = by_flag
                    .get(fid.as_str())
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                let mut report = flags::evaluate(tree, hits, rid, incomplete, author);
                if check {
                    for item in report["items"].as_array().unwrap() {
                        let open = matches!(item["status"].as_str(), Some("open" | "stage"))
                            && item["repeat"] != true;
                        let ending = event_id.is_none() && (finished || a["checkEnding"] == true);
                        if item["issue"].is_string() || open && ending && !incomplete {
                            push(
                                json!({"kind":"flag","flagId":fid,"documentId":item["documentId"],"tokenId":item["tokenId"],"key":item["key"],
                            "level":"check","message":item["issue"].as_str().unwrap_or("结尾仍有铺垫未最终回收"),"basis":doc::hash(&report)}),
                            )
                        }
                    }
                }
                if !desktop {
                    report.as_object_mut().unwrap().remove("items");
                }
                flags_out.insert(fid, report);
            }
            lane["flags"] = json!(flags_out);
        }
        lanes.push(lane)
    }
    if mode == "coverage"
        || mode == "issues"
            && a.get("routeId").is_none()
            && a.get("compareRoutes").is_none()
            && a.get("issueId").is_none()
    {
        for n in b
            .branches
            .nodes
            .iter()
            .filter(|n| !coverage.contains(&n.id))
        {
            let uncertain = warnings.contains(&n.id);
            let mut row = json!({"nodeId":n.id,"title":n.title,"kind":"coverage","level":"info","status":if uncertain{"unknown"}else{"uncovered"},"message":if uncertain{"可达条件尚未确定"}else{"已检查路线没有经过此处"}});
            row["issueId"] = json!(doc::hash(&json!(["coverage", n.id])));
            rows.push(row)
        }
    }
    if let Some(id) = a["issueId"].as_str() {
        rows.retain(|v| {
            v["issueId"] == id
                || v["kind"] == "requirement"
                    && legacy_ids(
                        v["eventId"].as_str().unwrap(),
                        v["documentIds"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(Value::as_str),
                    )
                    .any(|key| key == id)
        });
        if rows.is_empty() {
            return invalid("问题已失效或不在当前可见范围");
        }
    }
    if let Some(id) = a["documentId"].as_str() {
        rows.retain(|v| {
            v["documentId"] == id
                || v["flagId"] == id
                || v["documentIds"]
                    .as_array()
                    .is_some_and(|ids| ids.iter().any(|doc| doc == id))
        })
    }
    if !desktop {
        if mode == "flags" || mode == "compare" {
            for lane in &lanes {
                let route = &lane["routeId"];
                if mode == "compare" {
                    rows.push(json!({"routeId":route,"status":lane["status"],"eventId":lane["eventId"],"time":lane["time"],"incomplete":lane["incomplete"]}));
                    for fact in lane["facts"].as_array().into_iter().flatten() {
                        if a["settingId"]
                            .as_str()
                            .is_none_or(|id| fact["subject"] == id || fact["target"] == id)
                        {
                            let mut v = json!({"routeId":route,"id":fact["id"]});
                            for key in [
                                "kind",
                                "subject",
                                "target",
                                "name",
                                "value",
                                "level",
                                "eventId",
                                "needsReview",
                            ] {
                                if let Some(value) = fact.get(key) {
                                    v[key] = value.clone()
                                }
                            }
                            rows.push(v)
                        }
                    }
                } else {
                    for (id, report) in lane["flags"].as_object().into_iter().flatten() {
                        rows.push(json!({"routeId":route,"flagId":id,"report":report}));
                    }
                }
            }
        }
        for row in &mut rows {
            if let Some(m) = row.as_object_mut() {
                m.remove("fingerprint");
                if a.get("issueId").is_none() {
                    m.remove("basis");
                    m.remove("requirement");
                    m.remove("factIds");
                    m.remove("actual");
                }
            }
        }
        let mut result = json!({"items":rows,"incomplete":!partial.is_empty()});
        if mode == "issues" || mode == "coverage" {
            result["issueCount"] = json!(rows
                .iter()
                .filter(|v| v["level"] != "info" && v["decision"].is_null())
                .map(|v| v["issueId"].as_str())
                .collect::<BTreeSet<_>>()
                .len());
        }
        return page(a, result);
    }
    Ok(json!({"lanes":lanes,"items":rows,"incomplete":partial,"finished":ended}))
}

fn page(a: &Value, mut out: Value) -> Result<Value> {
    let budget = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let digest = doc::hash(&out);
    if a["knownResultDigest"] == digest {
        return Ok(json!({"unchanged":true,"resultDigest":digest}));
    }
    let rows = out
        .as_object_mut()
        .unwrap()
        .remove("items")
        .unwrap_or(json!([]));
    let rows = rows.as_array().unwrap();
    out["total"] = json!(rows.len());
    out["resultDigest"] = json!(digest);
    out["items"] = json!([]);
    out["digest"] = json!("0".repeat(64));
    out["estimatedTokens"] = json!(9999);
    let mut count = 0;
    for row in rows.iter().skip(offset).take(50) {
        out["items"].as_array_mut().unwrap().push(row.clone());
        if !fits(&out, budget.saturating_sub(15)) {
            out["items"].as_array_mut().unwrap().pop();
            break;
        }
        count += 1
    }
    if offset < rows.len() && count == 0 {
        let mut minimal = rows[offset].clone();
        if let Some(m) = minimal.as_object_mut() {
            for k in ["actual", "factIds", "requirement", "title", "documentIds"] {
                m.remove(k);
            }
            m.insert("detailsOmitted".into(), json!(true));
        }
        out["items"] = json!([minimal]);
        if !fits(&out, budget.saturating_sub(15)) {
            return invalid("请提高 maxTokens 或缩小范围");
        }
        count = 1;
    }
    if offset.saturating_add(count) < rows.len() {
        out["nextOffset"] = json!(offset + count)
    }
    let key = doc::hash(&json!([offset, &out]));
    if a["knownDigest"] == key {
        return Ok(json!({"unchanged":true,"digest":key,"resultDigest":digest}));
    }
    out["digest"] = json!(key);
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    if !fits(&out, budget) {
        return invalid("请提高 maxTokens");
    }
    Ok(out)
}
pub(in crate::mcp_service) fn query(c: &Connection, a: &Value) -> Result<Value> {
    if a.get("viewerId").is_some()
        || a.get("time").is_some()
        || a.get("compareEventId").is_some()
        || a["includeHistory"] == true
    {
        return invalid("compareRoutes 只支持事件时点对照");
    }
    inspect(c, &Board::load(c)?, a, false)
}
pub(in crate::mcp_service) fn validate_issue(c: &Connection, id: &str, route: &str) -> Result<()> {
    let mut args = json!({"issueId":id});
    if !route.is_empty() {
        args["routeId"] = json!(route)
    }
    args["checkEnding"] = json!(true);
    args["maxTokens"] = json!(6000);
    query(c, &args).map(|_| ())
}
pub(super) fn search(c: &Connection, a: &Value, desktop: bool) -> Result<Value> {
    if a.get("groupId").is_some()
        || a.get("reading").is_some()
        || a.get("choices").is_some()
        || a.get("routeId").is_some()
    {
        return invalid("寻找路线不能同时指定路线或试读");
    }
    let b = Board::load(c)?;
    let result = explore::explore(&b, a, desktop || a["includeSecrets"] == true, desktop)?;
    if desktop {
        Ok(result)
    } else {
        page(a, result)
    }
}

#[tauri::command(async)]
pub(crate) fn inspect_story(project_id: String, request: Value) -> Result<Value> {
    if request["inspection"] == "cancel" {
        explore::STOP.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        return Ok(Value::Null);
    }
    let c = {
        let _guard = crate::cloud_sync::DATA_LOCK.lock();
        store::open_database(&project_id)?
    };
    let tx = c.unchecked_transaction().map_err(err)?;
    if request["inspection"] == "search" {
        return search(&tx, &request, true);
    }
    let b = Board::load(&tx)?;
    let mut result = inspect(&tx, &b, &request, true)?;
    result["revision"] = json!(doc::hash(&json!(b)));
    Ok(result)
}
