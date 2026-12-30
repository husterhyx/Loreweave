//! One read-only traversal for the desktop reader and get_branches.
//! Never write the projected tree (or its temporary choices) to the document store.
use super::*;
use engine::Status::{Blocked, Reached, Unknown};
pub(super) mod inspect;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Page {
    pub(super) id: String,
    title: String,
    pub(super) content: String,
    text: String,
    prior: bool,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Reading {
    #[serde(skip)]
    pub(super) flags: Vec<flags::Hit>,
    #[serde(skip)]
    pub(super) anchors: Vec<(Value,usize,String)>,
    #[serde(skip)]
    pub(super) uncertain_flags: bool,
    pub(super) pages: Vec<Page>,
    trail: Vec<Decision>,
    pub(super) prompt: Option<Value>,
    pub(super) warnings: Vec<String>,
    pub(super) problem: Option<Value>,
    matches: Vec<String>,
}
impl Reading {
    pub(super) fn incomplete(&self, run: &Run) -> bool {
        run.unanswered > 0 || self.problem.is_some() || self.prompt.is_some()
            || !self.warnings.is_empty() || self.uncertain_flags
    }
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Decision {
    node_id: String,
    option_id: String,
}

fn string_at<'a>(a: &'a Value, key: &str) -> &'a str {
    a[key].as_str().unwrap_or("")
}
pub(super) fn scope(attrs: &Value) -> Value {
    if attrs["storyScope"].is_object() {
        return attrs["storyScope"].clone();
    }
    match string_at(attrs, "routeId") {
        "" => Value::Null,
        "?" => json!({"kind":"pending"}),
        id => json!({"kind":"routes","ids":[id]}),
    }
}

fn local_scope(n: &Value) -> Option<Value> {
    n["marks"].as_array()?.iter().find(|m| m["type"] == "storyRoute")
        .map(|mark| scope(&mark["attrs"]))
}

fn node_scope(n: &Value, base: &Value) -> Value {
    local_scope(n).unwrap_or_else(|| {
        if n["type"] == "doc" || n["attrs"]["storyScope"].is_object() {
            scope(&n["attrs"])
        } else {
            base.clone()
        }
    })
}

fn scene_scope<'a>(child: &'a Value, whole: &'a Value) -> Option<&'a Value> {
    let boundary = &child["attrs"]["sceneBoundary"];
    if !boundary.is_object() {
        return None;
    }
    Some(if boundary["storyScope"].is_object() { &boundary["storyScope"] } else { whole })
}

struct Reader<'a> {
    b: &'a Board,
    graph: &'a Graph<'a>,
    run: Run,
    author: bool,
    trial: bool,
    fixed: Option<&'a str>,
    answers: Choices,
    seeding: bool,
    // On desktop resume, consume only the still-valid prefix, in encounter order.
    history: Option<Vec<Decision>>,
    result: Reading,
    doc_id: String,
    prior: bool,
    jump: Option<(String, String)>,
    jump_from: String,
    probe: Option<inspect::Probe<'a>>,
}

impl Reader<'_> {
    fn stopped(&self) -> bool {
        self.result.prompt.is_some() || self.result.problem.is_some()
    }
    // A forward jump can skip whole chapters or only the beginning of one.
    // Preview, interactive reading and passage checks share these boundaries.
    fn enter(&mut self, id: &str) -> Option<bool> {
        if self.stopped() {
            return None;
        }
        let (doc, point) = match &self.jump {
            Some(dest) => dest,
            None => return Some(false),
        };
        if doc != id {
            return None;
        }
        if point.is_empty() {
            self.jump = None;
        }
        Some(self.jump_from != id)
    }
    fn check_destination(&mut self, visible: bool, readable: bool) {
        if !readable && !self.stopped() {
            let reason = if visible { "跳转目标没有可读内容" } else { "跳转目标在此路线不可见" };
            self.result.problem = Some(json!({"documentId":self.jump_from,"message":reason}));
        }
    }
    fn check_forward(&mut self, ids: &BTreeSet<String>) -> bool {
        if self.jump.as_ref().is_some_and(|(dest, _)| ids.contains(dest)) {
            self.doc_id = self.jump_from.clone();
            self.result.problem = Some(
                json!({"documentId":self.jump_from,"message":"跳转目标位于前文或定位点已失效，暂不支持循环"}),
            );
            self.jump = None;
            return false;
        }
        true
    }
    fn warn(&mut self, reason: &str) {
        let text = format!("{} · {}", self.doc_id, reason);
        if self.result.warnings.len() < 32 && !self.result.warnings.contains(&text) {
            self.result.warnings.push(text);
        }
    }
    fn problem(&mut self, reason: &str) {
        if self.trial {
            self.result.problem = Some(json!({"documentId":self.doc_id,"message":reason}));
        } else {
            self.warn(reason)
        }
    }
    fn ask(&mut self, id: &str) -> bool {
        let Some(node) = self
            .b
            .branches
            .nodes
            .iter()
            .find(|n| n.id == id && n.kind == "choice")
        else {
            self.problem("选择节点已移除");
            return false;
        };
        if self.run.choices.contains_key(id) {
            return true;
        }
        let stored = self
            .history
            .as_ref()
            .and_then(|h| h.get(self.result.trail.len()));
        let answer = if self.history.is_some() && !self.seeding {
            stored
                .filter(|d| d.node_id == id)
                .map(|d| d.option_id.as_str())
        } else {
            self.answers.get(id).map(String::as_str)
        };
        if let Some(option) = answer.filter(|s| node.options.iter().any(|o| o.id == *s)) {
            let choice = Decision {
                node_id: id.to_owned(),
                option_id: option.to_owned(),
            };
            self.run.choices.insert(id.to_owned(), option.to_owned());
            self.result.trail.push(choice);
            self.run = self
                .graph
                .run(std::mem::take(&mut self.run.choices), self.author);
            true
        } else {
            self.result.prompt = Some(
                json!({"documentId":self.doc_id,"nodeId":id,"title":node.title,"options":node.options}),
            );
            false
        }
    }
    fn resolve(&mut self, node: &str, event: &str) -> bool {
        while self.trial && !self.stopped() {
            let Some(id) = self.graph.prerequisite(&self.run, node, event) else {
                break;
            };
            if !self.ask(&id) {
                return false;
            }
        }
        !self.stopped()
    }
    fn on_routes(&mut self, ids: &[Value]) -> bool {
        if !ids
            .iter()
            .any(|id| self.b.branches.routes.iter().any(|r| id == &r.id))
        {
            self.problem("这段正文关联的路线已移除");
            return false;
        }
        if let Some(id) = self.fixed {
            return ids.iter().any(|v| v == id);
        }
        // Match only choices encountered on this path. A cached, unreachable
        // decision (e.g. investigate after refusing a guest) has no effect.
        loop {
            let mut missing = None;
            for route in &self.b.branches.routes {
                if !ids.iter().any(|v| v == &route.id) {
                    continue;
                }
                if self.run.choices.iter().any(|(k, v)| {
                    self.run.status.get(k) == Some(&Reached) && route.choices.get(k) != Some(v)
                }) {
                    continue;
                }
                let next = self.b.branches.nodes.iter().find(|n| {
                    n.kind == "choice"
                        && self.run.status.get(&n.id) == Some(&Reached)
                        && !self.run.choices.contains_key(&n.id)
                        && route.choices.contains_key(&n.id)
                });
                if let Some(n) = next {
                    missing = Some(n.id.clone())
                } else if self.run.unanswered == 0 {
                    return true;
                }
            }
            let Some(id) = missing else { return false };
            if !self.trial || !self.ask(&id) {
                return false;
            }
        }
    }
    fn visible(&mut self, s: &Value) -> bool {
        if s.is_null() {
            return true;
        }
        let id = string_at(s, "id");
        match string_at(s, "kind") {
            "common" => true,
            "routes" => self.on_routes(s["ids"].as_array().map(Vec::as_slice).unwrap_or_default()),
            "event" => {
                if !self.b.events.iter().any(|e| e.id == id && e.active()) {
                    self.problem("适用事件已失效");
                    return false;
                }
                if self.run.events.get(id) == Some(&Unknown) && !self.resolve("", id) {
                    return false;
                }
                match self.run.events.get(id) {
                    Some(Reached) | None => true,
                    Some(Blocked) => false,
                    _ => {
                        self.problem("事件适用条件待核对");
                        false
                    }
                }
            }
            "node" => {
                if !self.resolve(id, "") {
                    return false;
                }
                match self.run.status.get(id) {
                    Some(Reached) => s["optionId"]
                        .as_str()
                        .is_none_or(|o| self.run.choices.get(id).is_some_and(|v| v == o)),
                    Some(Blocked) => false,
                    _ => {
                        self.problem("正文适用条件待核对");
                        false
                    }
                }
            }
            _ => false,
        }
    }
    fn cue(&mut self, attrs: &Value) -> Option<Value> {
        if attrs["kind"] == "point" {
            if let Some(probe) = &mut self.probe {
                probe.arrive(&self.doc_id, string_at(attrs, "id"));
            }
            return None;
        }
        if !self.prior {
            self.seeding = false;
        }
        let id = string_at(attrs, "nodeId");
        if !self.resolve(id, "") {
            return None;
        }
        let possible_jump = attrs["jumps"].as_object().is_some_and(|j| !j.is_empty());
        if possible_jump && self.run.status.get(id) != Some(&Blocked)
            && (self.run.status.get(id) != Some(&Reached) || !self.run.choices.contains_key(id))
        {
            if let Some(probe) = &mut self.probe {
                probe.unresolved_jump(id, &self.doc_id, &attrs["jumps"]);
            }
        }
        match self.run.status.get(id) {
            Some(Reached) => {}
            Some(Blocked) => return None,
            _ => {
                self.problem("选择已失效或前置条件未确定");
                return None;
            }
        }
        let Some(n) = self
            .b
            .branches
            .nodes
            .iter()
            .find(|n| n.id == id && n.kind == "choice")
        else {
            self.problem("选择节点已失效");
            return None;
        };
        let Some(answer) = self.run.choices.get(id) else {
            self.problem("该路线缺少选择");
            return None;
        };
        let option = n.options.iter().find(|o| &o.id == answer)?;
        // The answer belongs to the question, but each visible cue owns its jump.
        // A later jump cannot change a passage we already visited or skipped.
        let past = self.probe.as_ref().is_some_and(inspect::Probe::finished);
        if let Some(dest) = attrs["jumps"].get(answer.as_str()).filter(|_| !past) {
            let doc = string_at(dest, "documentId");
            let point = string_at(dest, "pointId");
            if doc.is_empty() || (doc == self.doc_id && point.is_empty()) {
                let reason = "不能跳回当前篇开头，请指定后文定位点";
                if self.probe.is_some() {
                    self.result.problem = Some(json!({"documentId":self.doc_id,"message":reason}));
                } else {
                    self.problem(reason);
                }
                return None;
            }
            self.jump = Some((doc.to_owned(), point.to_owned()));
            self.jump_from = self.doc_id.clone();
            if let Some(probe) = self.probe.as_mut() {
                probe.jumping(id, answer, &self.doc_id, doc, point);
            }
        }
        Some(
            json!({"type":"text","text":format!("〔{} · {}〕",n.title,option.label),"marks":[{"type":"bold"}]}),
        )
    }
    fn filter(&mut self, n: &Value, base: &Value) -> Option<Value> {
        if self.stopped() {
            return None;
        }
        let kind = string_at(n, "type");
        let attrs = &n["attrs"];
        let s = node_scope(n, base);
        if let Some(children) = n["content"].as_array() {
            let mut out = vec![];
            let mut inherited = &s;
            for child in children {
                if self.stopped() || (self.jump.is_none()
                    && self.probe.as_ref().is_some_and(|p| !p.render && p.finished())) {
                    break;
                }
                if kind == "doc" {
                    if let Some(scene) = scene_scope(child, &s) {
                        inherited = scene;
                    }
                }
                if let Some(mut v) = self.filter(child, inherited) {
                    // A route projection contains reader-facing prose only.
                    if kind == "doc" {
                        if let Some(attrs) = v["attrs"].as_object_mut() {
                            attrs.remove("sceneBoundary");
                        }
                    }
                    out.push(v)
                }
            }
            if out.is_empty() {
                return None;
            }
            let mut item = n.clone();
            item["content"] = Value::Array(out);
            if kind == "doc" {
                if let Some(obj) = item["attrs"].as_object_mut() {
                    obj.remove("routeId");
                    obj.remove("storyScope");
                }
            }
            return Some(item);
        }
        if matches!(kind, "paragraph" | "heading" | "doc") {
            return None;
        }
        if let Some((doc, point)) = &self.jump {
            if let Some(probe) = self.probe.as_mut() {
                probe.skipped(n);
            }
            if doc != &self.doc_id
                || kind != "storyCue"
                || attrs["kind"] != "point"
                || attrs["id"] != *point
            {
                return None;
            }
            self.jump = None;
            let visible = self.visible(&s);
            if let Some(probe) = &mut self.probe {
                probe.landed(attrs);
                if visible {
                    probe.arrive(&self.doc_id, string_at(attrs, "id"));
                }
            }
            if !visible && !self.stopped() {
                self.result.problem =
                    Some(json!({"documentId":self.jump_from,"message":"跳转定位点在此路线不可见"}));
            }
            return None;
        }
        if kind != "storyCue" && self.probe.as_ref().is_some_and(|p| !p.needs_leaf(&self.doc_id, n)) {
            return None;
        }
        let visible = self.visible(&s);
        if let Some(probe) = self.probe.as_mut() {
            probe.visited(&self.doc_id, n, visible);
        }
        if !visible {
            if s["kind"] == "pending" && kind == "flagToken" {
                self.result.uncertain_flags = true;
            }
            return None;
        }
        if !self.prior && self.probe.is_none() {
            if kind=="timeAnchor" && attrs["stamp"]["eventId"].is_string(){self.result.anchors.push((attrs["stamp"].clone(),self.result.flags.len(),self.doc_id.clone()));}
            flags::collect(n, &self.doc_id, &mut self.result.flags);
        }
        if kind == "storyCue" {
            let cue = self.cue(attrs);
            if let (Some(probe), Some(text)) = (&mut self.probe, &cue) {
                probe.readable(&self.doc_id, text);
            }
            return cue.filter(|_| self.probe.as_ref().is_none_or(|p| p.render));
        }
        if self.probe.as_ref().is_some_and(|p| !p.render) {
            return None;
        }
        let mut item = n.clone();
        if let Some(ms) = item["marks"].as_array_mut() {
            ms.retain(|m| m["type"] != "storyRoute")
        }
        Some(item)
    }
}

// Saved routes can retain paused answers. Only compare active decisions.
fn same_path(run: &Run, r: &Route) -> bool {
    run.choices
        .iter()
        .all(|(id, v)| run.status.get(id) != Some(&Reached) || r.choices.get(id) == Some(v))
        && r.choices
            .iter()
            .all(|(id, v)| run.status.get(id) != Some(&Reached) || run.choices.get(id) == Some(v))
}
pub(super) const CHAPTERS: &str =
    "SELECT d.id,d.title,d.content FROM documents d LEFT JOIN directories f ON d.directory_id=f.id
        WHERE d.kind='body' ORDER BY f.id IS NULL,f.sort_order,f.created_at,f.id,d.sort_order,d.id";

pub(super) fn project(
    c: &Connection,
    b: &Board,
    a: &Value,
    author: bool,
) -> Result<(Run, Option<String>, Reading)> {
    project_with_draft(c, b, a, author, None)
}

// The author card follows the same cues, jumps and scope rules as the reader.
// Follow the same visible passages and forward jumps as the route preview.
// Search the projected prose so hidden alternatives cannot cause matches.
pub(in crate::mcp_service) fn visible_chapters(
    c: &Connection, a: &Value, query: &str,
) -> Result<Vec<String>> {
    let mut args = a.clone();
    args["reading"] = json!({"mode":"preview"});
    let (_, _, view) = project(c, &Board::load(c)?, &args, a["includeSecrets"] == true)?;
    Ok(view.pages.into_iter()
        .filter(|p| !p.prior && (query.is_empty() || p.title.to_lowercase().contains(query)
            || p.text.to_lowercase().contains(query)))
        .map(|p| p.id).collect())
}

#[derive(Default)]
pub(in crate::mcp_service) struct ReviewLinks {
    pub links: BTreeSet<String>,
    pub flags: BTreeSet<String>,
    pub fingerprint: String,
    pub anchors: BTreeMap<String, (usize, usize)>,
}

// Collect content and references after the reader has followed choices and jumps, but
// before it drops textless pages (which may still contain Flag tokens).
pub(in crate::mcp_service) fn review_links(
    c: &Connection, selector: &Value,
) -> Result<BTreeMap<String, ReviewLinks>> {
    let mut args = selector.clone();
    args["reading"] = json!({"mode":"preview"});
    let mut links = BTreeMap::new();
    project_collect(c, &Board::load(c)?, &args, false, None, Some(&mut links))?;
    Ok(links)
}

// A draft is supplied only by the editor, never by MCP or an ordinary preview.
pub(super) fn project_with_draft(
    c: &Connection,
    b: &Board,
    a: &Value,
    author: bool,
    draft: Option<(&str, &Value)>,
) -> Result<(Run, Option<String>, Reading)> {
    project_collect(c, b, a, author, draft, None)
}

fn project_collect(
    c: &Connection,
    b: &Board,
    a: &Value,
    author: bool,
    draft: Option<(&str, &Value)>,
    mut links: Option<&mut BTreeMap<String, ReviewLinks>>,
) -> Result<(Run, Option<String>, Reading)> {
    let config = &a["reading"];
    let trial = match string_at(config, "mode") {
        "preview" => false,
        "trial" => true,
        _ => return invalid("reading.mode"),
    };
    let start = config["startId"].as_str();
    let graph = Graph::new(b, false)?;
    let seed = b.simulate(a, author)?;
    let (run, mut answers) = if trial {
        (graph.run(Choices::new(), author), seed.choices)
    } else {
        (seed, Choices::new())
    };
    let seed_route = a["seed"]
        .as_str()
        .filter(|_| trial && start.is_some() && a["trail"] == json!([]));
    if let Some(id) = seed_route {
        answers.clone_from(&b.branches.route(id)?.choices);
    }
    let fixed = a["routeId"].as_str().filter(|id| {
        !trial
            && b.branches
                .routes
                .iter()
                .any(|r| r.id == *id && same_path(&run, r))
    });
    let mut reader = Reader {
        b,
        graph: &graph,
        run,
        author,
        trial,
        fixed,
        answers,
        seeding: seed_route.is_some(),
        history: a.get("trail").map(decode).transpose()?,
        result: Reading::default(),
        doc_id: String::new(),
        prior: start.is_some(),
        jump: None,
        jump_from: String::new(),
        probe: None,
    };
    let mut stmt = c.prepare(CHAPTERS).map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    let mut found = start.is_none();
    let mut ids = BTreeSet::new();
    while let Some(row) = rows.next().map_err(err)? {
        let id: String = row.get(0).map_err(err)?;
        ids.insert(id.clone());
        if start == Some(&id) {
            found = true;
            reader.prior = false
        }
        let Some(reached) = reader.enter(&id) else { continue };
        let saved;
        let doc = if let Some((_, body)) = draft.filter(|(did, _)| *did == id) {
            body
        } else {
            let raw: String = row.get(2).map_err(err)?;
            // Unmarked prose cannot affect a hover unless it is a jump target.
            if draft.is_some()
                && !reached
                && !raw.contains("flagToken")
                && !raw.contains("flagReference")
                && !raw.contains("storyCue")
            {
                continue;
            }
            saved = doc::parse(&raw);
            &saved
        };
        reader.doc_id = id.clone();
        // Earlier chapters supply inherited time, but jumping to a chapter
        // cannot be used to read text behind an unanswered decision.
        let mut first_hit = reader.result.flags.len();
        let filtered = reader.filter(doc, &Value::Null);
        if let Some(map) = links.as_deref_mut() {
            let page = filtered.as_ref().unwrap_or(&Value::Null);
            let (text, mut refs) = crate::mcp_service::memory::source_parts(page);
            let title: String = row.get(1).map_err(err)?;
            let linked = map.entry(id.clone()).or_default();
            // A hidden sentence before an anchor must not move it in this route's review.
            refs.retain(|item| {
                if let Some(key) = item["anchorId"].as_str() {
                    linked.anchors.insert(key.into(), (
                        item["block"].as_u64().unwrap_or_default() as usize,
                        item["offset"].as_u64().unwrap_or_default() as usize,
                    ));
                    return false;
                }
                true
            });
            linked.fingerprint = doc::hash(&json!([title, text, refs]));
            for item in refs {
                if let Some(target) = item["targetId"].as_str() {
                    linked.links.insert(target.to_owned());
                    if item.get("phase").is_some() {
                        linked.flags.insert(target.to_owned());
                    }
                }
            }
        }
        if !reader.prior {
            reader.seeding = false;
        }
        if (links.is_none() && draft.is_none()) || reached {
            if let Some(page) = filtered {
                if a["includeExcerpts"] == true && first_hit < reader.result.flags.len() {
                    flags::excerpts(&page, &mut reader.result.flags, &mut first_hit);
                }
                let mut text = String::new();
                crate::mcp_service::reads::render(
                    &page,
                    0,
                    &mut text,
                    &mut vec![],
                    crate::mcp_service::reads::RenderMode::Reading,
                );
                if !text.trim().is_empty() && draft.is_none() {
                    reader.result.pages.push(Page {
                        id: id.clone(),
                        title: row.get(1).map_err(err)?,
                        content: page.to_string(),
                        text,
                        prior: reader.prior,
                    });
                } else if reached {
                    reader.check_destination(true, !text.trim().is_empty());
                }
            } else if reached {
                reader.check_destination(false, false);
            }
        }
        if !reader.check_forward(&ids) {
            break;
        }
    }
    if !found {
        return invalid("reading.startId");
    }
    if config["documentId"]
        .as_str()
        .is_some_and(|id| !ids.contains(id))
    {
        return invalid("reading.documentId");
    }
    if reader.jump.is_some() && !reader.stopped() {
        reader.doc_id = reader.jump_from.clone();
        reader.result.problem =
            Some(json!({"documentId":reader.jump_from,"message":"跳转目标已移除或定位点不存在"}));
    }
    let mut matched = reader.fixed.map(str::to_owned);
    if matched.is_none() && reader.run.unanswered == 0 {
        reader.result.matches = b
            .branches
            .routes
            .iter()
            .filter(|r| same_path(&reader.run, r))
            .map(|r| r.id.clone())
            .collect();
        if reader.result.matches.len() == 1 {
            matched = reader.result.matches.first().cloned()
        } else if reader.result.matches.len() > 1 {
            reader.warn("多条命名路线匹配，时间安排请在路线预览中核对");
        }
    }
    Ok((reader.run, matched, reader.result))
}

// Read-only MCP surface: return no raw TipTap tree or hidden source indices.
// A document page uses Unicode offsets; a catalogue page uses chapter offsets.
pub(super) fn read(c: &Connection, b: &Board, a: &Value) -> Result<Value> {
    if a.get("groupId").is_some() {
        return invalid("reading does not take groupId");
    }
    let (_, route, result) = project(c, b, a, a["includeSecrets"] == true)?;
    let limit = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let id = a["reading"]["documentId"].as_str();
    let pages: Vec<_> = result.pages.iter().filter(|p| !p.prior).collect();
    let digest = doc::hash(&json!([route, a["reading"], a["choices"], result]));
    if a["knownDigest"] == digest {
        return Ok(json!({"unchanged":true,"digest":digest}));
    }
    let mut out = json!({"routeId":route,"digest":digest,"total":pages.len(),"offset":offset,"estimatedTokens":9999});
    if let Some(prompt) = result.prompt {
        out["prompt"] = prompt;
        if !fits(&out, limit / 2) {
            out["prompt"] = json!({"nodeId":out["prompt"]["nodeId"],"optionsOmitted":true});
        }
    }
    if let Some(problem) = result.problem {
        out["problem"] = problem
    }
    if !result.warnings.is_empty() {
        out["warningsCount"] = json!(result.warnings.len())
    }
    if let Some(id) = id {
        out["documentId"] = json!(id);
        if let Some(page) = pages.iter().find(|p| p.id == id) {
            out["visible"] = json!(true);
            let chars = page
                .text
                .chars()
                .skip(offset)
                .take(limit * 4 + 1)
                .collect::<Vec<_>>();
            if chars.is_empty() && offset > page.text.chars().count() {
                return invalid("reading offset");
            }
            let mut hi = chars.len();
            let mut lo = 0;
            while lo < hi {
                let mid = (hi + lo).div_ceil(2);
                out["text"] = json!(chars[..mid].iter().collect::<String>());
                if fits(&out, limit - 18) {
                    lo = mid
                } else {
                    hi = mid - 1
                }
            }
            if lo == 0 && !chars.is_empty() {
                return invalid("increase maxTokens");
            }
            out["text"] = json!(chars[..lo].iter().collect::<String>());
            if lo < chars.len() || offset + lo < page.text.chars().count() {
                out["nextOffset"] = json!(offset + lo)
            }
        } else {
            out["visible"] = json!(false)
        }
    } else {
        if offset > pages.len() {
            return invalid("reading offset");
        }
        out["items"] = json!([]);
        for p in pages.iter().skip(offset).take(100) {
            out["items"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":p.id,"title":p.title}));
            if !fits(&out, limit - 18) {
                out["items"].as_array_mut().unwrap().pop();
                break;
            }
        }
        let n = out["items"].as_array().unwrap().len();
        if offset + n < pages.len() {
            if n == 0 {
                return invalid("increase maxTokens");
            }
            out["nextOffset"] = json!(offset + n)
        }
    }
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    if !fits(&out, limit) {
        return invalid("increase maxTokens");
    }
    Ok(out)
}

#[cfg(test)]
mod passage_tests;
#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (Connection, Board) {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE directories(id TEXT,sort_order INTEGER,created_at INTEGER);
            CREATE TABLE documents(id TEXT,title TEXT,content TEXT,kind TEXT,directory_id TEXT,sort_order INTEGER);").unwrap();
        let b = Board {
            branches: decode(&json!({
                "groups":[{"id":"inn","name":"旅店"}],
                "nodes":[{"groupId":"inn","id":"door","kind":"choice","title":"是否收留",
                    "options":[{"id":"yes","label":"收留"},{"id":"no","label":"婉拒"}]},
                    {"groupId":"inn","id":"pass","kind":"condition","title":"收留了旅客",
                     "condition":{"kind":"choice","nodeId":"door","optionId":"yes"}}],
                "routes":[{"id":"warm","name":"灯火长明","choices":{"door":"yes"}},
                    {"id":"cold","name":"雪夜归途","choices":{"door":"no"}}]
            }))
            .unwrap(),
            ..Board::default()
        };
        (db, b)
    }
    fn chapter(db: &Connection, id: &str, route: &str, children: Value) {
        let doc = json!({"type":"doc","attrs":{"routeId":route},"content":[{"type":"paragraph","content":children}]});
        db.execute(
            "INSERT INTO documents VALUES(?1,?1,?2,'body',NULL,0)",
            [id, &doc.to_string()],
        )
        .unwrap();
    }
    fn cue(jumps: Value) -> Value {
        json!({"type":"storyCue","attrs":{"kind":"choice","id":"ask","nodeId":"door","jumps":jumps}})
    }
    fn run(db: &Connection, b: &Board, args: Value) -> Reading {
        project(db, b, &args, true).unwrap().2
    }
    #[test]
    fn preview_matches_saved_routes_without_guessing_unanswered_choices() {
        let (_, mut b) = fixture();
        b.branches
            .routes
            .push(decode(&json!({"id":"open","name":"尚未决定","choices":{}})).unwrap());
        b.events.push(Event {
            id: "arrival".into(),
            ..Event::default()
        });
        b.branches.nodes.push(
            decode(&json!({
                "groupId":"inn","id":"checkin","kind":"event","title":"入住","eventId":"arrival"
            }))
            .unwrap(),
        );
        b.branches
            .links
            .push(decode(&json!({"from":"pass","to":"checkin"})).unwrap());
        let graph = Graph::new(&b, false).unwrap();
        for scope in [
            json!({"kind":"node","id":"door","optionId":"yes"}),
            json!({"kind":"node","id":"pass"}),
            json!({"kind":"event","id":"arrival"}),
        ] {
            assert_eq!(
                graph.match_scope(&scope).unwrap(),
                json!({"matched":["warm"],"uncertain":["open"]})
            );
        }
        assert!(graph
            .match_scope(&json!({"kind":"node","id":"door","optionId":"lost"}))
            .is_err());
        assert!(graph
            .match_scope(&json!({"kind":"event","id":"lost"}))
            .is_err());
    }
    #[test]
    fn flag_hover_reads_local_scope_live_draft_and_both_horizons() {
        let (db, b) = fixture();
        let plans = json!({"type":"doc","content":[
            {"type":"flagPlan","attrs":{"id":"cuts","phase":"setup","leaves":[{"routeId":"cold","reason":"留给读者"}]}},
            {"type":"flagPlan","attrs":{"id":"room","phase":"payoff","setupIds":["cuts"]}}
        ]});
        db.execute(
            "INSERT INTO documents VALUES('f','旧钥匙',?1,'flag',NULL,0)",
            [plans.to_string()],
        )
        .unwrap();
        chapter(&db, "01", "cold", json!([{"type":"text","text":"旧稿"}]));
        let marker = |id: &str, phase: &str, plan: &str| json!({"type":"flagToken","attrs":{"targetId":"f","tokenId":id,"phase":phase,"planId":plan}});
        chapter(&db, "02", "warm", json!([marker("z", "payoff", "room")]));
        let setup = marker("x", "setup", "cuts");
        let mut stage = marker("p", "payoff", "room");
        stage["attrs"]["stage"] = json!(true);
        let mut body =
            json!({"type":"doc","content":[{"type":"paragraph","content":[setup,stage]}]});
        let read = |body: &Value, token: &str| {
            flags::hover::read(
                &db,
                &b,
                "f",
                &json!({"content":body.to_string(),"documentId":"01","tokenId":token}),
            )
            .unwrap()
        };
        let shared = read(&body, "x");
        assert_eq!(shared["here"], "open", "{shared}");
        assert_eq!(shared["end"], "mixed");
        assert!(shared["recoveredIn"].is_null());
        body["attrs"] = json!({"routeId":"cold"});
        let cold = read(&body, "x");
        assert_eq!(cold["end"], "deferred");
        assert_eq!(cold["routeName"], "雪夜归途");
        body["content"][0]["content"][0]["marks"] =
            json!([{"type":"storyRoute","attrs":{"routeId":"warm"}}]);
        let warm = read(&body, "x");
        assert_eq!(warm["routeName"], "灯火长明");
        assert_eq!(warm["end"], "resolved");
        assert_eq!(warm["recoveredIn"], "02");
        assert!(read(&body, "p")["issue"].is_string());
        body["attrs"] = json!({"routeId":"warm"});
        let response = read(&body, "p");
        assert_eq!(response["here"], "stage");
        assert_eq!(response["targets"][0]["key"], "cuts");
        assert_eq!(response["end"], "resolved");
        let raw: String = db
            .query_row("SELECT content FROM documents WHERE id='01'", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert!(raw.contains("旧稿"));
    }

    #[test]
    fn flag_hover_excludes_skipped_markers_and_reports_broken_bindings() {
        let (db, b) = fixture();
        db.execute(
            "INSERT INTO documents VALUES('f','钥匙','{}','flag',NULL,0)",
            [],
        )
        .unwrap();
        chapter(&db, "01", "", json!([]));
        let setup =
            json!({"type":"flagToken","attrs":{"targetId":"f","tokenId":"a","phase":"setup"}});
        let payoff = json!({"type":"flagToken","attrs":{"targetId":"f","tokenId":"p","phase":"payoff","setupIds":["a"]}});
        let read = |b: &Board, children: Value, token: &str| {
            let body = json!({"type":"doc","content":[{"type":"paragraph","content":children}]});
            flags::hover::read(
                &db,
                b,
                "f",
                &json!({"content":body.to_string(),"documentId":"01","tokenId":token}),
            )
            .unwrap()
        };
        let jump = cue(json!({"yes":{"documentId":"01","pointId":"finish"}}));
        let point = json!({"type":"storyCue","attrs":{"kind":"point","id":"finish"}});
        let skipped = json!([jump, setup, point, payoff]);
        let reached = read(&b, skipped.clone(), "a");
        assert_eq!(reached["routeName"], "雪夜归途");
        assert_eq!(reached["end"], "resolved");
        assert_eq!(read(&b, skipped, "p")["here"], "mixed");
        let linear = Board::default();
        let ordinary = read(&linear, json!([setup, payoff]), "a");
        assert_eq!(ordinary["routeName"], "全篇");
        assert_eq!(ordinary["here"], "open");
        assert_eq!(ordinary["end"], "resolved");
        let broken = read(&linear, json!([payoff]), "p");
        assert_eq!(broken["issue"], "对应的铺垫尚未出现或已失效");
        assert!(broken["here"].is_null());
        assert!(read(&linear, json!([setup, setup]), "a")["issue"].is_string());
    }

    #[test]
    fn flags_follow_repeated_choices_jump_local_scope_and_start() {
        let (db, b) = fixture();
        let token = |id: &str| json!({"type":"flagToken","attrs":{"targetId":"flag","tokenId":id,"phase":"setup","title":"钥匙"}});
        let mut cold = token("cold");
        cold["marks"] = json!([{"type":"storyRoute","attrs":{"routeId":"cold"}}]);
        let mut repeat = cue(json!({"yes":{"documentId":"a","pointId":"after"}}));
        repeat["attrs"]["id"] = json!("ask2");
        chapter(
            &db,
            "a",
            "",
            json!([token("shared"),cue(json!({})),cold,repeat,token("skipped"),
            {"type":"storyCue","attrs":{"id":"after","kind":"point"}},token("after")]),
        );
        chapter(&db, "b", "", json!([token("last")]));
        for (args, expected) in [
            (json!({"reading":{"mode":"trial"}}), vec!["shared"]),
            (
                json!({"reading":{"mode":"trial"},"choices":{"door":"yes"}}),
                vec!["shared", "after", "last"],
            ),
            (
                json!({"reading":{"mode":"preview"},"routeId":"cold"}),
                vec!["shared", "cold", "skipped", "after", "last"],
            ),
            (
                json!({"reading":{"mode":"trial","startId":"b"},"trail":[],"seed":"cold"}),
                vec!["last"],
            ),
        ] {
            let hits = json!(run(&db, &b, args.clone()).flags);
            let keys = hits
                .as_array()
                .unwrap()
                .iter()
                .map(|h| h["tokenId"].as_str().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(keys, expected, "{args}");
        }
    }
    #[test]
    fn scenes_follow_route_until_end_with_local_overrides_and_no_private_metadata() {
        let (db, b) = fixture();
        let tree = json!({"type":"doc","attrs":{"routeId":"cold"},"content":[
            {"type":"paragraph","attrs":{"sceneBoundary":{"id":"first","title":"剧透","storyScope":{"kind":"routes","ids":["warm"]}}},
                "content":[{"type":"text","text":"热汤"}]},
            {"type":"paragraph","content":[{"type":"text","text":"添柴"},
                {"type":"text","text":"转身","marks":[{"type":"storyRoute","attrs":{"routeId":"cold"}}]},
                {"type":"flagToken","attrs":{"targetId":"f","tokenId":"warm-only","phase":"setup"}}]},
            {"type":"paragraph","attrs":{"sceneBoundary":{"end":true}},"content":[{"type":"text","text":"离开"}]}
        ]});
        db.execute("INSERT INTO documents VALUES('a','a',?1,'body',NULL,0)",[tree.to_string()]).unwrap();
        for (route, yes, no) in [("warm", "添柴", "离开"),("cold", "转身", "热汤")] {
            let reading=run(&db,&b,json!({"reading":{"mode":"preview"},"routeId":route}));
            let page=&reading.pages[0];
            assert!(page.text.contains(yes) && !page.text.contains(no));
            assert!(!page.content.contains("sceneBoundary") && !page.content.contains("剧透"));
            assert_eq!(reading.flags.len(),usize::from(route=="warm"));
            assert_eq!(page.text.contains("转身"),route=="cold");
        }
        let at = |i, offset| time::routes_at(&tree, &json!({"blockIndex":i,"offset":offset})).unwrap();
        assert_eq!(at(1, 0), ["warm"]);
        assert_eq!(at(1, 2), ["cold"]);
        assert_eq!(at(2, 0), ["cold"]);
    }
    #[test]
    fn mixed_paragraph_rewind_and_local_overrides() {
        let (db, b) = fixture();
        chapter(
            &db,
            "a",
            "",
            json!([
            {"type":"text","text":"两声敲门"},cue(json!({})),
            {"type":"text","text":"递上姜汤","marks":[{"type":"storyRoute","attrs":{"storyScope":{"kind":"node","id":"pass"}}}]},
            {"type":"text","text":"借灯下山","marks":[{"type":"storyRoute","attrs":{"routeId":"cold"}}]},
            {"type":"timeAnchor","attrs":{"stamp":{"id":"coldOnly"}},"marks":[{"type":"storyRoute","attrs":{"routeId":"cold"}}]},
            {"type":"text","text":"暴风雪来临"}]),
        );
        chapter(
            &db,
            "b",
            "cold",
            json!([
                {"type":"text","text":"不应出现"},
                {"type":"text","text":"共用对白","marks":[{"type":"storyRoute","attrs":{"routeId":""}}]},
                {"type":"text","text":"两条路线","marks":[{"type":"storyRoute","attrs":{"storyScope":{"kind":"routes","ids":["warm","cold"]}}}]}
            ]),
        );
        chapter(
            &db,
            "c",
            "",
            json!([{"type":"image","attrs":{"src":"snow","storyScope":{"kind":"routes","ids":["cold"]}}}]),
        );
        chapter(&db, "d", "?", json!([{"type":"text","text":"待确定"}]));
        let trial = json!({"reading":{"mode":"trial"},"trail":[]});
        let pending = run(&db, &b, trial.clone());
        assert_eq!(pending.pages.len(), 1);
        assert_eq!(pending.pages[0].text.trim(), "两声敲门");
        assert_eq!(pending.prompt.unwrap()["nodeId"], "door");
        for option in ["yes", "no", "gone"] {
            let mut req = trial.clone();
            req["trail"] = json!([{"nodeId":"door","optionId":option}]);
            let viewed = run(&db, &b, req);
            if option == "gone" {
                assert!(viewed.prompt.is_some() && viewed.trail.is_empty());
                continue;
            }
            let warm = option == "yes";
            assert_eq!(viewed.pages.len(), if warm { 2 } else { 3 });
            let page = &viewed.pages[0];
            assert_eq!(page.text.contains("递上姜汤"), warm);
            assert_eq!(page.text.contains("借灯下山"), !warm);
            assert_eq!(page.content.contains("coldOnly"), !warm);
            assert_eq!(page.text.matches("暴风雪来临").count(), 1);
            assert!(viewed.pages[1].text.contains("共用对白两条路线"));
            assert_eq!(viewed.pages[1].text.contains("不应出现"), !warm);
        }
        let again = run(&db, &b, trial);
        assert_eq!(again.pages[0].text.trim(), "两声敲门");
    }
    #[test]
    fn repeated_question_reuses_one_answer_but_follows_each_visible_jump() {
        let (db, b) = fixture();
        let repeat = |id: &str, destination: Value| {
            let mut marker = cue(json!({"yes":destination}));
            marker["attrs"]["id"] = json!(id);
            marker
        };
        chapter(
            &db,
            "a",
            "",
            json!([
                {"type":"text","text":"敲门"}, cue(json!({})),
                {"type":"text","text":"门口"},
                repeat("again",json!({"documentId":"a","pointId":"inside"})),
                {"type":"text","text":"道别"},
                {"type":"storyCue","attrs":{"kind":"point","id":"inside"}},
                {"type":"text","text":"风雪"}
            ]),
        );
        chapter(
            &db,
            "b",
            "",
            json!([repeat("later",json!({"documentId":"d"})),{"type":"text","text":"送行"}]),
        );
        chapter(&db, "c", "", json!([{"type":"text","text":"山路"}]));
        chapter(&db, "d", "", json!([{"type":"text","text":"清晨"}]));

        let trail = |option: &str| {
            json!({"reading":{"mode":"trial"},
            "trail":[{"nodeId":"door","optionId":option}]})
        };
        for args in [
            trail("yes"),
            json!({"reading":{"mode":"trial"},"choices":{"door":"yes"}}),
            json!({"reading":{"mode":"preview"},"routeId":"warm"}),
        ] {
            let r = run(&db, &b, args.clone());
            assert!(r.prompt.is_none() && r.problem.is_none(), "{args}");
            if args["reading"]["mode"] == "trial" {
                assert_eq!(r.trail.len(), 1);
            }
            assert!(!r.pages[0].text.contains("道别"), "{args}");
            assert!(r.pages[0].text.contains("风雪"));
            assert!(!r.pages[1].text.contains("送行"));
            assert_eq!(r.pages.len(), 3);
            assert_eq!(r.pages[2].id, "d");
        }

        let rewind = run(&db, &b, json!({"reading":{"mode":"trial"},"trail":[]}));
        assert_eq!(rewind.prompt.unwrap()["nodeId"], "door");
        assert_eq!(rewind.pages[0].text.trim(), "敲门");
        let changed = run(&db, &b, trail("no"));
        assert_eq!(changed.trail.len(), 1);
        assert!(changed.pages[0].text.contains("道别"));
        assert!(changed.pages[1].text.contains("送行"));
        assert_eq!(changed.pages[2].id, "c");
    }
    #[test]
    fn jumps_only_to_visible_forward_targets() {
        for (target, ok) in [
            (json!({"documentId":"a","pointId":"next"}), true),
            (json!({"documentId":"a"}), false),
            (json!({"documentId":"b"}), true),
            (json!({"documentId":"missing"}), false),
            (json!({"documentId":"b","pointId":"lost"}), false),
            (json!({"documentId":"c"}), false),
            (json!({"documentId":"b","pointId":"hidden"}), false),
        ] {
            let (db, b) = fixture();
            chapter(
                &db,
                "a",
                "",
                json!([cue(json!({"yes":target})),{"type":"text","text":"跳过这里"},
                {"type":"storyCue","attrs":{"kind":"point","id":"next"}},{"type":"text","text":"到达篇内"}]),
            );
            chapter(
                &db,
                "b",
                "",
                json!([{"type":"storyCue","attrs":{"kind":"point","id":"hidden"},"marks":[{"type":"storyRoute","attrs":{"routeId":"cold"}}]},cue(json!({})),{"type":"text","text":"到达次篇"}]),
            );
            chapter(&db, "c", "cold", json!([{"type":"text","text":"隐藏"}]));
            let r = run(
                &db,
                &b,
                json!({"reading":{"mode":"trial"},"choices":{"door":"yes"}}),
            );
            assert_eq!(r.problem.is_none(), ok, "{target} {:?}", r.problem);
            assert_eq!(r.trail.len(), 1);
            assert!(!r
                .pages
                .iter()
                .any(|p| p.text.contains("跳过这里") || p.text.contains("隐藏")));
            if ok {
                assert!(r.pages.last().unwrap().text.contains("到达次篇"))
            }
        }
    }
    #[test]
    fn start_with_route_and_paginate_unicode() {
        let (db, b) = fixture();
        chapter(&db, "a", "", json!([cue(json!({}))]));
        let text = "🌨借灯下山".repeat(400);
        chapter(&db, "b", "cold", json!([{"type":"text","text":text}]));
        let req = json!({"reading":{"mode":"trial","startId":"b"},"trail":[],"seed":"cold"});
        let r = run(&db, &b, req);
        assert!(r.pages[0].prior && !r.pages[1].prior);
        assert_eq!(r.trail[0].option_id, "no");
        let mut req =
            json!({"reading":{"mode":"preview","documentId":"b"},"routeId":"cold","maxTokens":500});
        let mut full = String::new();
        loop {
            let resp = read(&db, &b, &req).unwrap();
            assert!(fits(&resp, 500));
            full.push_str(resp["text"].as_str().unwrap());
            let Some(offset) = resp["nextOffset"].as_u64() else {
                req["knownDigest"] = resp["digest"].clone();
                break;
            };
            assert_eq!(offset as usize, full.chars().count());
            req["offset"] = json!(offset);
        }
        assert_eq!(full.trim(), text);
        assert_eq!(read(&db, &b, &req).unwrap()["unchanged"], true);
        req["routeId"] = json!("warm");
        assert_eq!(read(&db, &b, &req).unwrap()["visible"], false);
    }

    #[test]
    fn flag_regression_reader_omits_marker_titles_but_keeps_prose_and_hits() {
        let (db, b) = fixture();
        chapter(
            &db,
            "a",
            "",
            json!([
                {"type":"text","text":"旅客递来"},
                {"type":"flagToken","attrs":{"targetId":"f","title":"失踪的女儿","tokenId":"a","phase":"setup"}},
                {"type":"text","text":"钥匙。","marks":[{"type":"flagReference","attrs":{"targetId":"f"}}]}
            ]),
        );
        for mode in ["preview", "trial"] {
            let args = json!({"reading":{"mode":mode,"documentId":"a"}});
            let r = read(&db, &b, &args).unwrap();
            assert_eq!(r["text"], "旅客递来钥匙。");
            assert_eq!(run(&db, &b, args).flags.len(), 2);
        }
    }
}
