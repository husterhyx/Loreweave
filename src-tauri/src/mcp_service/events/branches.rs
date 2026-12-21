//! Branches refer to canonical events. Only the transient projection can filter or
//! reschedule them. Never persist a projection, including when saving a route.
use super::*;
use memory::context::{fits, tokens};
mod engine;
pub(crate) mod audit;
pub(in crate::mcp_service) mod passages;
mod reading;
pub(in crate::mcp_service) use reading::visible_chapters;
pub(crate) mod flags;
pub(crate) use passages::validate_recovered;
use engine::{Graph, Run};
#[cfg(test)]
pub(super) mod acceptance;

type Choices = BTreeMap<String, String>;
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Story {
    groups: Vec<Group>,
    nodes: Vec<Node>,
    links: Vec<Link>,
    routes: Vec<Route>,
    overrides: Vec<Override>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    id: String,
    name: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OptionItem {
    id: String,
    label: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Node {
    id: String,
    group_id: String,
    kind: String,
    #[serde(default)]
    title: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    event_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    options: Vec<OptionItem>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    condition: Option<Rule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    y: Option<f64>,
}
#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Link {
    from: String,
    to: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    option_id: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Route {
    id: String,
    name: String,
    choices: Choices,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Override {
    route_id: String,
    event_id: String,
    timeline_id: String,
    start: String,
    #[serde(default)]
    at: String,
    #[serde(default)]
    end: String,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(super) struct Rule {
    kind: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    items: Vec<Rule>,
    #[serde(skip_serializing_if = "String::is_empty")]
    node_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    option_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    event_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    fact_id: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    label: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    op: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    value: String,
}
fn invalid<T>(s: &str) -> Result<T> {
    Err(format!("INVALID_ARGUMENT: {s}"))
}
fn decode<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    serde_json::from_value(v.clone()).map_err(|e| format!("INVALID_ARGUMENT: {e}"))
}
pub(in crate::mcp_service) fn marked(n: &Value) -> bool {
    n["type"] == "storyCue" || n["attrs"]["storyScope"].is_object() || n["marks"]
        .as_array()
        .is_some_and(|ms| ms.iter().any(|m| m["type"] == "storyRoute"))
        || n["content"]
            .as_array()
            .is_some_and(|nodes| nodes.iter().any(marked))
}
impl Rule {
    fn contains(&self, event: &str) -> bool {
        self.event_id == event || self.items.iter().any(|r| r.contains(event))
    }
}
impl Story {
    pub(super) fn empty(&self) -> bool {
        self.groups.is_empty()
            && self.nodes.is_empty()
            && self.routes.is_empty()
            && self.links.is_empty()
            && self.overrides.is_empty()
    }
    pub(super) fn references(&self, id: &str) -> bool {
        self.nodes
            .iter()
            .any(|n| n.event_id == id || n.condition.as_ref().is_some_and(|r| r.contains(id)))
            || self.overrides.iter().any(|o| o.event_id == id)
    }
    fn route(&self, id: &str) -> Result<&Route> {
        self.routes
            .iter()
            .find(|r| r.id == id)
            .ok_or_else(|| "INVALID_ARGUMENT: 未找到指定路线 routeId".into())
    }
    fn apply_overrides(&self, events: &mut [Event], clocks: &[Clock], route: &str) -> Result<()> {
        for o in self.overrides.iter().filter(|o| o.route_id == route) {
            let Some(e) = events.iter_mut().find(|e| e.id == o.event_id) else {
                continue;
            };
            let Some(mut slot) = e.slot(&o.timeline_id) else {
                return invalid("请先在事件中添加对应时间线，再调整路线时间");
            };
            let c = clocks
                .iter()
                .find(|c| c.id == o.timeline_id)
                .ok_or("INVALID_ARGUMENT: timelineId")?;
            required(&o.start, 120)?;
            slot.start.clone_from(&o.start);
            slot.at.clone_from(&o.at);
            slot.end.clone_from(&o.end);
            slot.validate(c)?;
            e.update_slot(slot);
        }
        Ok(())
    }
    fn validate(&self, b: &Board) -> Result<()> {
        let g = Graph::new(b, true)?;
        let mut routes = BTreeSet::new();
        let mut names = BTreeSet::new();
        for r in &self.routes {
            required(&r.id, 100)?;
            required(&r.name, 64)?;
            if r.id == "?" || !routes.insert(&r.id) || !names.insert(r.name.trim()) {
                return invalid("路线名称或 ID 重复");
            }
            g.validate(&r.choices)?;
        }
        self.validate_times(b)
    }
    pub(super) fn validate_times(&self, b: &Board) -> Result<()> {
        if self.overrides.is_empty() {
            return Ok(());
        }
        let routes = self.routes.iter().map(|r| &r.id).collect::<BTreeSet<_>>();
        let mut overrides = BTreeSet::new();
        for o in &self.overrides {
            if !routes.contains(&o.route_id)
                || b.get(&o.event_id).is_none()
                || !overrides.insert((&o.route_id, &o.event_id, &o.timeline_id))
            {
                return invalid("路线时间引用无效或重复");
            }
        }
        for route in self
            .overrides
            .iter()
            .map(|o| &o.route_id)
            .collect::<BTreeSet<_>>()
        {
            let mut test = b.clone();
            self.apply_overrides(&mut test.events, &b.clocks, route)?;
            test.ordered()?;
        }
        Ok(())
    }
    // MCP batches upsert individual records. Edge removal and graph deletion
    // require an author action in the structure editor.
    fn merge(&mut self, p: Story) -> Result<()> {
        let mut unique = BTreeSet::new();
        if !p
            .overrides
            .iter()
            .all(|o| unique.insert((&o.route_id, &o.event_id, &o.timeline_id)))
            || p.links.iter().collect::<BTreeSet<_>>().len() != p.links.len()
        {
            return invalid("同批连线或时间调整重复");
        }
        macro_rules! upsert {
            ($k:ident,$key:ident) => {
                let mut seen = BTreeSet::new();
                for v in p.$k {
                    if !seen.insert(v.$key.clone()) {
                        return invalid("同批记录 ID 重复");
                    }
                    if let Some(old) = self.$k.iter_mut().find(|a| a.$key == v.$key) {
                        *old = v
                    } else {
                        self.$k.push(v)
                    }
                }
            };
        }
        upsert!(groups, id);
        upsert!(nodes, id);
        upsert!(routes, id);
        for edge in p.links {
            if !self.links.contains(&edge) {
                self.links.push(edge)
            }
        }
        for o in p.overrides {
            self.overrides.retain(|a| {
                a.event_id != o.event_id
                    || a.route_id != o.route_id
                    || a.timeline_id != o.timeline_id
            });
            self.overrides.push(o)
        }
        Ok(())
    }
}
pub(super) fn edit(c: &Connection, b: &mut Board, a: &Value) -> Result<String> {
    let mut story: Story = decode(&a["story"])?;
    let mut selected = String::new();
    // Quick-create and link a real event atomically so a failed validation
    // cannot leave an orphan in the library.
    if let Some(id) = a["newEventNode"].as_str() {
        let node = story
            .nodes
            .iter_mut()
            .find(|n| n.id == id && n.kind == "event" && n.event_id.is_empty())
            .ok_or("INVALID_ARGUMENT: node")?;
        let (e, base) = prepare(c, b, &json!({"title":node.title,"schedules":[]}), true)?;
        selected = e.id.clone();
        node.event_id.clone_from(&selected);
        b.put(e, &base)?;
    }
    b.branches = story;
    b.branches.validate(b)?;
    Ok(selected)
}
pub(in crate::mcp_service) fn manage(c: &Connection, a: &Value, out: &mut Value) -> Result<()> {
    let mut b = Board::load(c)?;
    let p: Story = decode(&a["patch"])?;
    if p.empty() {
        return invalid("patch 不能为空");
    }
    b.branches.merge(p)?;
    b.branches.validate(&b)?;
    b.save(c)?;
    out["branches"] = json!({"groups":b.branches.groups.len(),"nodes":b.branches.nodes.len(),"routes":b.branches.routes.len()});
    Ok(())
}

impl Board {
    fn simulate(&self, a: &Value, author: bool) -> Result<Run> {
        let id = a.get("routeId").map(|_| string(a, "routeId")).transpose()?;
        let mut choices = id
            .map(|id| self.branches.route(id).map(|r| r.choices.clone()))
            .transpose()?
            .unwrap_or_default();
        if let Some(raw) = a.get("choices") {
            choices.extend(decode::<Choices>(raw)?)
        }
        let graph = Graph::new(self, false)?;
        graph.validate(&choices)?;
        Ok(graph.run(choices, author))
    }
    // Without a chosen route, keep the clock of an explicitly referenced
    // event separate from the projection used for facts and event queries.
    fn shared_anchor_times(&self, run: &Run, author: bool) -> Result<time::AnchorTimes> {
        let mut result = time::AnchorTimes::new();
        let mut scheduled = BTreeSet::new();
        for o in &self.branches.overrides {
            scheduled.insert(o.event_id.as_str());
        }
        // Include both sides of simultaneous links so that a route-specific
        // donor can change the time of an otherwise unscheduled anchor.
        for e in &self.events {
            for r in e.relations.iter().filter(|r| r.kind == "same") {
                scheduled.insert(&e.id);
                scheduled.insert(&r.target);
            }
        }
        let mut record = |e: &Event, times: &planning::SimultaneousTimes, view_board: &Board| {
            let view = times.view(e);
            let lines = result.entry(e.id.clone()).or_default();
            for slot in view.slots() {
                let t = lines
                    .entry(slot.timeline_id.clone())
                    .or_insert_with(|| time::AnchorTime {
                        title: e.title.clone(),
                        slot: slot.clone(),
                        conflict: false,
                        varies: false,
                    });
                t.varies |=
                    t.slot.start != slot.start || t.slot.at != slot.at || t.slot.end != slot.end;
                t.conflict |= times.conflict(e) || view.time_conflict(view_board);
            }
        };
        let base = planning::SimultaneousTimes::new(self);
        let mut compared = BTreeSet::new();
        if !scheduled.is_empty() && !self.branches.routes.is_empty() {
            let graph = Graph::new(self, false)?;
            let relevant: Vec<_> = self
                .events
                .iter()
                .filter(|e| e.active() && scheduled.contains(e.id.as_str()))
                .collect();
            for route in &self.branches.routes {
                if run.choices.iter().any(|(id, option)| {
                    run.status.get(id) == Some(&engine::Status::Reached)
                        && route.choices.get(id) != Some(option)
                }) {
                    continue;
                }
                let path = graph.run(route.choices.clone(), author);
                let mut view = Board {
                    events: relevant
                        .iter()
                        .filter(|e| path.includes(&e.id))
                        .copied()
                        .cloned()
                        .collect(),
                    clocks: self.clocks.clone(),
                    ..Default::default()
                };
                self.branches
                    .apply_overrides(&mut view.events, &self.clocks, &route.id)?;
                let times = planning::SimultaneousTimes::new(&view);
                for e in &view.events {
                    record(e, &times, &view);
                    compared.insert(e.id.clone());
                }
            }
        }
        for e in self
            .events
            .iter()
            .filter(|e| e.active() && !compared.contains(&e.id))
        {
            if run.events.get(&e.id) == Some(&engine::Status::Unknown) {
                record(e, &base, self);
            }
        }
        Ok(result)
    }

    fn project(&mut self, run: &Run, id: Option<&str>) -> Result<()> {
        self.route_id = id.map(str::to_owned);
        self.route_nodes = run.status.iter()
            .filter(|(_, status)| **status == engine::Status::Reached)
            .map(|(node, _)| (node.clone(), run.choices.get(node).cloned().unwrap_or_default()))
            .collect();
        self.route_events = self
            .events
            .iter()
            .filter(|e| e.active() && !run.includes(&e.id))
            .map(|e| e.id.clone())
            .collect();
        self.route_uncertain = run
            .events
            .iter()
            .filter(|(_, s)| matches!(s, engine::Status::Unknown | engine::Status::Pending))
            .map(|(id, _)| id.clone())
            .collect();
        self.excluded_memories = self
            .events
            .iter()
            .filter(|e| !run.includes(&e.id))
            .flat_map(|e| e.memory_ids.iter().cloned())
            .collect();
        self.events.retain(|e| run.includes(&e.id));
        for e in &mut self.events {
            e.canonical_revision = Some(e.revision())
        }
        let ids = self
            .events
            .iter()
            .map(|e| e.id.clone())
            .collect::<BTreeSet<_>>();
        for e in &mut self.events {
            e.relations.retain(|r| ids.contains(&r.target));
            if !ids.contains(&e.parent_id) {
                e.parent_id.clear()
            }
        }
        if let Some(id) = id {
            self.branches
                .apply_overrides(&mut self.events, &self.clocks, id)?;
        }
        Ok(())
    }
    pub(super) fn has_route(&self, id: &str) -> bool {
        self.branches.routes.iter().any(|r| r.id == id)
    }
    // None means common. An empty set cannot pass time to any route in this view.
    pub(super) fn time_routes(&self, attrs: &Value) -> Option<Vec<String>> {
        let scope = reading::scope(attrs);
        let id = scope["id"].as_str().unwrap_or_default();
        match scope["kind"].as_str() {
            None | Some("common") => None,
            Some("routes") => Some(scope["ids"].as_array().into_iter().flatten()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty() && self.route_id.as_ref().is_none_or(|r| r == s))
                .map(str::to_owned).collect()),
            Some("node") if self.route_id.is_some() && self.route_nodes.get(id).is_some_and(|choice|
                scope["optionId"].as_str().is_none_or(|opt| opt == choice)) => None,
            Some("event") if self.route_id.is_some() && self.get(id).is_some_and(Event::active) => None,
            _ => Some(vec![]),
        }
    }
    pub(in crate::mcp_service) fn excluded_memory(&self, id: &str) -> bool {
        self.excluded_memories.contains(id)
    }
    pub(in crate::mcp_service) fn branch_digest(&self) -> Option<String> {
        if self.branches.empty() {
            return None;
        }
        // Moving a card on the canvas must not invalidate the manuscript review.
        let mut graph = self.branches.clone();
        for node in &mut graph.nodes {
            if self.skipped_endings.contains(&node.id) {
                node.condition = None;
            }
            node.x = None;
            node.y = None
        }
        if let Some(id)=&self.route_id {
            graph.routes.retain(|r| r.id==*id);
            graph.overrides.retain(|r|r.route_id==*id);
        }
        let linked = graph
            .nodes
            .iter()
            .map(|n| n.event_id.as_str())
            .collect::<BTreeSet<_>>();
        let revisions = self
            .events
            .iter()
            .filter(|e| linked.contains(e.id.as_str()))
            .map(Event::revision)
            .collect::<Vec<_>>();
        let inputs=self.world.initial.iter().filter(|f|graph.nodes.iter().any(|n|n.condition.as_ref().is_some_and(|r|r.related(&f.id))) || self.events.iter().any(|e|e.requirement.as_ref().is_some_and(|r|r.related(&f.id)))).collect::<Vec<_>>();
        Some(doc::hash(&json!([graph,revisions,inputs])))
    }
    pub(in crate::mcp_service) fn for_query(
        c: &Connection,
        a: &Value,
        dynamic: bool,
    ) -> Result<(Self, Option<Value>)> {
        let mut b = Self::load(c)?;
        if b.branches.empty() && a.get("routeId").is_none() && a.get("choices").is_none() {
            return Ok((b, None));
        }
        let mut request = a.clone();
        if let Some(pos) = a.get("time") {
            let id = string(pos, "documentId")?;
            let d =
                crate::mcp_service::reads::lookup(c, id)?.ok_or("INVALID_ARGUMENT: documentId")?;
            if let Some(route) = time::route_at(&doc::parse(&d.content), pos)? {
                if route == "?" {
                    return invalid("正文路线待确定，请先标明适用路线");
                }
                if a.get("routeId").is_some_and(|x| x != &route) || a.get("choices").is_some() {
                    return invalid("正文路线与查询路线不一致");
                }
                request["routeId"] = json!(route)
            }
        }
        let implicit = request.get("routeId").is_none() && request.get("choices").is_none();
        if implicit && request.get("time").is_none() && !dynamic {
            return Ok((b, None));
        }
        if implicit && b.branches.nodes.is_empty() && b.branches.overrides.is_empty() {
            return Ok((b, None));
        }
        if a["status"] == "candidate" {
            return invalid("路线预演仅使用正式事件");
        }
        let author = a["includeSecrets"] == true && a.get("viewerId").is_none();
        let run = b.simulate(&request, author)?;
        if implicit && a.get("time").is_some() {
            b.anchor_times = b.shared_anchor_times(&run, author)?;
        }
        let id = request["routeId"].as_str();
        let mut info = run.summary(&b.branches, id);
        b.project(&run, id)?;
        if (implicit && !b.branches.overrides.is_empty())
            || (id.is_none() && !b.route_uncertain.is_empty())
        {
            info["routeRequired"] = json!(true);
        }
        for k in ["eventId", "compareEventId"] {
            if a[k].as_str().is_some_and(|k| !run.includes(k)) {
                if info["routeRequired"] == true
                    && b.route_uncertain.contains(a[k].as_str().unwrap())
                {
                    continue;
                }
                return invalid("指定事件在此路线不可达或信息不足");
            }
        }
        b.skipped_endings = run.skipped_endings;
        Ok((b, Some(info)))
    }
}
#[tauri::command]
pub(crate) fn preview_route(project_id: String, request: Value) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = store::open_database(&project_id)?;
    let mut b = Board::load(&c)?;
    let revision = doc::hash(&json!(b));
    if let Some(scope) = request.get("matchScope") {
        // Ordinary preview only needs the names of applicable routes. Avoid
        // loading the manuscript or building a projected board for each one.
        let mut result = Graph::new(&b, false)?.match_scope(scope)?;
        result["revision"] = json!(revision);
        return Ok(result);
    }
    let (run, route, reading) = if request.get("reading").is_some() {
        let (run, route, pages) = reading::project(&c, &b, &request, true)?;
        (run, route, Some(pages))
    } else {
        (b.simulate(&request, true)?, request["routeId"].as_str().map(str::to_owned), None)
    };
    if route.is_none() && (reading.is_some() || request.get("choices").is_none()) {
        b.anchor_times = b.shared_anchor_times(&run, true)?;
        b.anchor_times.retain(|id, _| !matches!(run.events.get(id), Some(engine::Status::Blocked | engine::Status::Pending)));
    }
    b.project(&run, route.as_deref())?;
    let mut board = display(&c, &b, String::new())?;
    board["revision"] = json!(revision);
    board["projectedRoute"] = json!(b.route_id.as_deref().unwrap_or(""));
    board["excludedEvents"] = json!(b.route_events);
    board["uncertainEvents"] = json!(b.route_uncertain);
    board["anchorTimes"] = json!(b.anchor_times);
    Ok(json!({"board":board,"run":run,"reading":reading}))
}

pub(in crate::mcp_service) fn read(c: &Connection, a: &Value) -> Result<Value> {
    if a.get("findNodeId").is_some()||a.get("findEventId").is_some()||a["explore"]==true||a.get("maxPaths").is_some(){return audit::search(c,a,false)}
    let b = Board::load(c)?;
    if a.get("reading").is_some() {
        return reading::read(c, &b, a);
    }
    let story = &b.branches;
    let group = a["groupId"].as_str();
    if group.is_some_and(|id| !story.groups.iter().any(|g| g.id == id)) {
        return invalid("groupId");
    }
    let author = a["includeSecrets"] == true;
    let run = b.simulate(a, author)?;
    let limit = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let mut outgoing = BTreeMap::<&str, Vec<&Link>>::new();
    if a["includeLinks"] != false {
        for link in &story.links {
            outgoing.entry(&link.from).or_default().push(link)
        }
    }
    let by_id = b
        .events
        .iter()
        .map(|e| (e.id.as_str(), e))
        .collect::<BTreeMap<_, _>>();
    let mut rows = vec![];
    for n in story
        .nodes
        .iter()
        .filter(|n| group.is_none_or(|id| id == n.group_id))
    {
        let mut item = json!(n);
        if !author && n.condition.as_ref().is_some_and(|r| r.guarded(&b)) {
            item["condition"] = json!({"kind":"protected"})
        }
        if let Some(e) = by_id.get(n.event_id.as_str()) {
            item["title"] = json!(e.title)
        }
        item["status"] = json!(run.status[&n.id]);
        if let Some(v) = run.choices.get(&n.id) {
            item["selected"] = json!(v)
        }
        if let Some(v) = run.reasons.get(&n.id) {
            item["reason"] = json!(v)
        }
        if let Some(edges) = outgoing.get(n.id.as_str()) {
            item["links"] = json!(edges)
        }
        rows.push(item)
    }
    let routes: Vec<_> = story
        .routes
        .iter()
        .map(|r| json!({"id":r.id,"name":r.name}))
        .collect();
    let digest = doc::hash(&json!([
        story.groups,
        story.routes,
        rows,
        run.choices,
        a["routeId"],
        story.overrides
    ]));
    if a["knownDigest"] == digest {
        return Ok(json!({"unchanged":true,"digest":digest}));
    }
    let mut out = json!({"total":rows.len(),"items":[],"digest":digest,"estimatedTokens":9999,"route":run.summary(story, a["routeId"].as_str())});
    for row in rows.iter().skip(offset).take(100) {
        out["items"].as_array_mut().unwrap().push(row.clone());
        if !fits(&out, limit - 24) {
            out["items"].as_array_mut().unwrap().pop();
            break;
        }
    }
    let count = out["items"].as_array().unwrap().len();
    if count + offset < rows.len() {
        if count == 0 {
            return invalid("increase maxTokens or disable includeLinks");
        }
        out["nextOffset"] = json!(count + offset)
    }
    for (key, list) in [("groups", json!(story.groups)), ("routes", json!(routes))] {
        out[key] = list;
        if !fits(&out, limit - 8) {
            out.as_object_mut().unwrap().remove(key);
            out["omittedCatalog"] = json!(true)
        }
    }
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    if !fits(&out, limit) {
        return invalid("increase maxTokens");
    }
    Ok(out)
}
