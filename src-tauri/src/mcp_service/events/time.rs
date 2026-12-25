//! Body-time state follows continuous reading order. Offsets are Unicode scalar
//! positions in semantic blocks, never byte or ProseMirror offsets.
use super::super::reads;
use super::*;
use rusqlite::params;
mod routed;
use routed::{manuscript, route_ids, Page};
pub(in crate::mcp_service) use routed::context;

type Pos = (usize, usize);
type State = BTreeMap<String, Slot>;
#[derive(Clone)]
struct Slot {
    now: Value,
    previous: Option<Value>,
}
#[derive(Default)]
struct Chapter {
    initial: State,
    changes: Vec<(Pos, Value, State)>,
    mode: String,
    local_times: BTreeMap<String, String>,
    local_lines: BTreeSet<String>,
}
#[derive(Default)]
pub(in crate::mcp_service) struct Index {
    clocks: BTreeSet<String>,
    chapters: BTreeMap<String, Chapter>,
    pub(in crate::mcp_service) review_routes: BTreeMap<String, String>,
    invalid: BTreeSet<String>,
    closed: BTreeSet<String>,
}
fn field<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or_default()
}

fn time_mode(attrs: &Value) -> &'static str {
    match field(attrs, "timeMode") {
        "independent" => "independent",
        "reset" => "reset",
        _ => "continuous",
    }
}

// Match scopeFromAttrs, including legacy chapters and route marks.
fn impact_scope(attrs: &Value) -> Value {
    if attrs["storyScope"].is_object() {
        return attrs["storyScope"].clone();
    }
    match field(attrs, "routeId") {
        "" => json!({"kind":"common"}),
        "?" => json!({"kind":"pending"}),
        id => json!({"kind":"routes","ids":[id]}),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImpactIndex {
    event_id: String,
    lines: BTreeSet<String>,
    all_anchors: bool,
    peers: BTreeMap<String, BTreeSet<String>>,
    recalls: BTreeSet<String>,
    flags: BTreeSet<String>,
    links: BTreeSet<String>,
    pages: Vec<Value>,
}

// Rebuild the same ordered evidence as impactIndex in eventImpact.ts inside
// the save transaction. Only cited documents also require a full revision.
pub(super) fn impact_index(c: &Connection, expected: &Value) -> Result<bool> {
    let index: ImpactIndex = serde_json::from_value(expected.clone())
        .map_err(|_| "INVALID_ARGUMENT: expectedImpactIndex")?;
    let pages = manuscript(c, None, false, Some(&index.event_id))?;
    let linked: BTreeSet<_> = pages.iter().filter(|p| p.linked).map(|p| p.id.clone()).collect();
    if linked != index.links {
        return Ok(false);
    }
    let last = pages.iter().rposition(|p| index.recalls.contains(&p.id));
    let mut rows = index.pages.iter();
    for (i, page) in pages.iter().enumerate() {
        let prior = last.is_some_and(|end| i <= end);
        let mode = time_mode(&page.attrs);
        let mut inputs = Vec::new();
        for (_, stamp, scope) in &page.marks {
            let Some(line) = stamp["timelineId"].as_str() else { continue };
            if field(stamp, "id").is_empty() {
                continue;
            }
            let affected = index.lines.is_empty() || index.lines.contains(line);
            let event = field(stamp, "eventId");
            let linked = if event == index.event_id {
                index.all_anchors || affected
            } else {
                index.peers.get(line).is_some_and(|ids| ids.contains(event))
            };
            if (prior && affected) || (linked && field(stamp, "endOf").is_empty()) {
                inputs.push(json!([stamp, scope.as_ref().map(impact_scope)]));
            }
        }
        if !inputs.is_empty() || index.recalls.contains(&page.id) || (prior && mode != "continuous") {
            let row = json!([page.id, mode, impact_scope(&page.attrs), inputs]);
            if rows.next() != Some(&row) {
                return Ok(false);
            }
        }
    }
    Ok(rows.next().is_none() && branches::flags::linked_notebooks(c, &index.event_id)? == index.flags)
}
// Only a time reference, never evidence that this event or its effects
// have actually been reached on an undecided route.
pub(super) type AnchorTimes = BTreeMap<String, BTreeMap<String, AnchorTime>>;
#[derive(Clone, Serialize)]
pub(super) struct AnchorTime {
    pub title: String,
    pub slot: planning::Slot,
    pub varies: bool,
    pub conflict: bool,
}

fn event_label(title: &str, slot: &planning::Slot, clock: &Clock, phase: &str) -> String {
    let date = |s: &str| {
        if clock.mode == "day" {
            format!("第 {s} 天")
        } else {
            s.to_owned()
        }
    };
    let mut label = if !slot.start.is_empty() {
        date(&slot.start)
    } else {
        String::new()
    };
    if !slot.at.is_empty() {
        label.push_str(&format!(" · {}", slot.at))
    }
    if !slot.end.is_empty() {
        label.push_str(&format!(" – {}", date(&slot.end)))
    }
    if !label.is_empty() {
        label.push_str(" · ")
    }
    format!(
        "{}{} · {}",
        label,
        title,
        match phase {
            "before" => "发生前",
            "after" => "发生后",
            _ => "进行中",
        }
    )
}
fn valid(mode: &str, value: &str) -> bool {
    required(value, 120).is_ok()
        && match mode {
            "date" => valid_date(value),
            "day" => value.parse::<i32>().is_ok(),
            "order" => value
                .parse::<i64>()
                .is_ok_and(|n| n.unsigned_abs() <= 9_007_199_254_740_991),
            _ => true,
        }
}
fn event_time<'a>(
    b: &'a Board,
    times: &planning::SimultaneousTimes,
    eid: &str,
    line: &str,
) -> std::result::Result<(&'a str, planning::Slot, bool), &'static str> {
    if let Some(t) = b.anchor_times.get(eid).and_then(|lines| lines.get(line)) {
        if t.varies {
            return Err("时间因路线而异");
        }
        return Ok((&t.title, t.slot.clone(), t.conflict));
    }
    if b.route_uncertain.contains(eid) {
        return Err("此事件的适用路线待确定");
    }
    if b.route_events.contains(eid) {
        return Err("当前路线不经过此事件");
    }
    let event = b.get(eid).filter(|e| e.active()).ok_or("关联事件已失效")?;
    let slot = times.slot(event, line).ok_or("事件在此时间线没有安排")?;
    Ok((&event.title, slot, times.conflict_on(event, line)))
}

fn resolve(b: &Board, times: &planning::SimultaneousTimes, s: &Value, id: &str) -> Value {
    let line = field(s, "timelineId");
    let clock = b.clocks.iter().find(|t| t.id == line);
    let mut v = json!({"timelineId":line,"name":clock.map_or(field(s,"name"),|c|&c.name),"sourceDocumentId":id,"anchorId":s["id"]});
    let value = field(s, "value");
    let mut label = value.to_owned();
    if let Some(eid) = s["eventId"].as_str() {
        v["eventId"] = json!(eid);
        v["phase"] = s["phase"].clone();
        let moment = clock.ok_or("原时间线不可用").and_then(|clock| {
            let (title, slot, conflict) = event_time(b, times, eid, line)?;
            label = event_label(title, &slot, clock, field(s, "phase"));
            Ok((slot, conflict))
        });
        let (slot, conflict) = match moment {
            Ok(t) => t,
            Err(reason) => {
                v["uncertain"] = json!(true);
                v["reason"] = json!(reason);
                v["label"] = json!(reason);
                return v;
            }
        };
        // Position affects inherited time even if the event label stays the same.
        // Include it in local fingerprints, never in compact time reads.
        if let Some(order) = slot.sequence.or(slot.rank) {
            v["_placement"] = json!(order);
        }
        if conflict {
            v["uncertain"] = json!(true)
        }
    } else {
        v["value"] = json!(value);
        let mode = field(s, "mode");
        if clock.is_none_or(|c| c.mode != mode) || !valid(mode, value) {
            v["uncertain"] = json!(true)
        }
        label = match mode {
            "day" => format!("第 {value} 天"),
            "order" => format!("顺序 {value}"),
            _ => label,
        };
    }
    if let Some(d) = s["detail"].as_str().filter(|s| !s.is_empty()) {
        v["detail"] = json!(d);
        label.push_str(&format!(" · {d}"))
    }
    v["label"] = json!(label);
    v
}

fn rendered(n: &Value) -> String {
    let mut text = String::new();
    reads::render(n, 0, &mut text, &mut vec![], reads::RenderMode::Text);
    text
}
fn local_scope<'a>(n: &'a Value, outer: Option<&'a Value>) -> Option<&'a Value> {
    n["marks"]
        .as_array()
        .and_then(|ms| ms.iter().find(|m| m["type"] == "storyRoute"))
        .map(|m| &m["attrs"])
        .or_else(|| n["attrs"]["storyScope"].is_object().then(|| &n["attrs"]))
        .or(outer)
}
fn collect<'a>(
    n: &'a Value,
    offset: &mut usize,
    local: Option<&'a Value>,
    out: &mut Vec<(usize, Value, Option<&'a Value>)>,
) {
    let local = local_scope(n, local);
    if n["type"] == "timeAnchor" {
        out.push((*offset, n["attrs"]["stamp"].clone(), local));
        return;
    }
    if let Some(children) = n["content"].as_array() {
        for (i, ch) in children.iter().enumerate() {
            if i > 0 && reads::separated(ch) {
                *offset += 1
            }
            collect(ch, offset, local, out)
        }
    } else {
        *offset += rendered(n).chars().count()
    }
}
// Document filters follow explicit markers only. Inheriting a time from
// another chapter does not make this chapter a source of the event.
pub(super) fn event_uses(
    c: &Connection,
    document: Option<&str>,
    event: Option<&str>,
) -> Result<BTreeMap<String, Vec<Value>>> {
    let mut uses = BTreeMap::<String, Vec<Value>>::new();
    let sql = if document.is_some() {
        "SELECT id,content FROM documents WHERE id=?1 AND kind='body'"
    } else {
        "SELECT d.id,d.content FROM documents d LEFT JOIN directories f ON d.directory_id=f.id
         WHERE d.kind='body' AND instr(d.content,'\"timeAnchor\"')
         ORDER BY f.id IS NULL,f.sort_order,f.created_at,f.id,d.sort_order,d.id"
    };
    let mut stmt = c.prepare(sql).map_err(err)?;
    let mut rows = stmt
        .query(rusqlite::params_from_iter(document))
        .map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let id: String = row.get(0).map_err(err)?;
        let raw: String = row.get(1).map_err(err)?;
        if !raw.contains("\"timeAnchor\"") {
            continue;
        }
        let doc = doc::parse(&raw);
        for (block, n) in doc["content"].as_array().into_iter().flatten().enumerate() {
            let mut marks = vec![];
            collect(n, &mut 0, None, &mut marks);
            for (pos, s, _) in marks {
                let Some(e) = s["eventId"].as_str() else {
                    continue;
                };
                if event.is_some_and(|id| id != e)
                    || s["endOf"].is_string()
                    || field(&s, "id").is_empty()
                    || field(&s, "timelineId").is_empty()
                {
                    continue;
                }
                uses.entry(e.into()).or_default().push(json!({"documentId":id,"blockIndex":block,"offset":pos,"anchorId":s["id"],"timelineId":s["timelineId"],"phase":s["phase"]}))
            }
        }
    }
    Ok(uses)
}

// An unprojected scan (e.g. get_changes) needs a common clock and a
// separate one for each route that has diverged from it. A projected scan
// carries just the selected route. Never seed a route from a sibling.
type Streams = BTreeMap<String, State>;

fn update_streams(streams: &mut Streams, routes: Option<&[String]>, mut apply: impl FnMut(&mut State)) {
    if let Some(routes) = routes {
        for route in routes {
            if !streams.contains_key(route) {
                let shared = streams.get("").cloned().unwrap_or_default();
                streams.insert(route.clone(), shared);
            }
            apply(streams.get_mut(route).unwrap());
        }
    } else {
        for state in streams.values_mut() {
            apply(state);
        }
    }
}

fn advance(state: &mut State, line: &str, stamp: &Value, now: Option<&Value>) -> bool {
    if let Some(now) = now {
        let previous = state.remove(line).map(|slot| slot.now);
        state.insert(line.into(), Slot { now: now.clone(), previous });
    } else {
        if !state.get(line).is_some_and(|v| v.now["anchorId"] == stamp["endOf"]) {
            return false;
        }
        // A restored time can be ended again, with no further fallback.
        if let Some(now) = state.remove(line).and_then(|slot| slot.previous) {
            state.insert(line.into(), Slot { now, previous: None });
        }
    }
    true
}

impl Index {
    pub(super) fn check_recovered_ranges(&self, did: &str) -> Result<()> {
        if self.chapters.get(did).is_some_and(|chapter| {
            chapter.changes.iter().any(|(_, stamp, _)| self.invalid.contains(field(stamp, "id")))
        }) {
            return Err("草稿中的时间范围在新位置无法配对，请核对起止锚点".into());
        }
        Ok(())
    }
    pub(super) fn invalid_range_ids(self) -> BTreeSet<String> {
        self.invalid
    }
    pub(in crate::mcp_service) fn load(c: &Connection, b: &Board) -> Result<Self> {
        Self::scan(c, b, None)
    }
    fn scan(c: &Connection, b: &Board, replace: Option<(&str, &Value)>) -> Result<Self> {
        Ok(Self::build(b, &manuscript(c, replace, false, None)?))
    }
    fn build(b: &Board, pages: &[Page]) -> Self {
        let mut index = Self {
            clocks: b.clocks.iter().map(|t| t.id.clone()).collect(),
            ..Self::default()
        };
        let times = planning::SimultaneousTimes::new(b);
        let mut streams = Streams::from([(b.route_id.clone().unwrap_or_default(), State::new())]);
        let mut paired = BTreeSet::new();
        for Page { id, attrs, marks, .. } in pages {
            let scoped = route_key(attrs);
            if b.route_id.is_none() && !scoped.is_empty() && b.has_route(scoped) {
                index.review_routes.insert(id.clone(), scoped.into());
            }
            let route = b.route_id.as_deref().unwrap_or(scoped);
            let routes = b.time_routes(attrs);
            let mode = time_mode(attrs);
            // A visible scene can override an otherwise hidden chapter. Start
            // on its route's incoming clock and ignore the chapter's own anchors.
            let reset_here = mode == "reset" && routes.as_ref().is_none_or(|ids| ids.iter().any(|id| id == route));
            let mut state = if mode != "independent" && !reset_here {
                streams.get(route).or_else(|| streams.get("")).cloned().unwrap_or_default()
            } else {
                State::new()
            };
            if mode == "reset" {
                update_streams(&mut streams, routes.as_deref(), State::clear);
            }
            let mut chapter = Chapter {
                initial: state.clone(),
                mode: mode.into(),
                ..Chapter::default()
            };
            for (at, s, local) in marks {
                let line = field(s, "timelineId");
                let key = field(s, "id");
                if line.is_empty() || key.is_empty() {
                    continue;
                }
                let local_routes = local.as_ref().map(|attrs| b.time_routes(attrs));
                let paths = local_routes.as_ref().unwrap_or(&routes).as_deref();
                let applies = paths.is_none_or(|ids| ids.iter().any(|id| id == route))
                    || (b.route_id.is_none() && local.is_none());
                if b.route_id.is_some() && !applies {
                    // Keep unrelated markers out of query segments and review dependencies.
                    continue;
                }
                let end = s["endOf"].as_str();
                let now = end.is_none().then(|| resolve(b, &times, s, id));
                let mut matched = applies && advance(&mut state, line, s, now.as_ref());
                if mode != "independent" {
                    update_streams(&mut streams, paths, |carry| {
                        matched |= advance(carry, line, s, now.as_ref());
                    });
                }
                if let Some(end) = end {
                    if matched {
                        index.closed.insert(end.into());
                    } else if applies {
                        index.invalid.insert(key.into());
                    }
                } else if s["paired"] == true && matched {
                    paired.insert(key.to_owned());
                }
                chapter.changes.push((*at, s.clone(), state.clone()));
            }
            index.chapters.insert(id.clone(), chapter);
        }
        index
            .invalid
            .extend(paired.difference(&index.closed).cloned());
        index
    }
    fn values(&self, state: &State, line: Option<&str>, for_digest: bool) -> Value {
        Value::Array(
            state
                .iter()
                .filter(|(k, _)| line.is_none_or(|id| k.as_str() == id))
                .map(|(_, s)| {
                    let mut v = s.now.clone();
                    if !for_digest {
                        if let Some(fields) = v.as_object_mut() {
                            fields.remove("_placement");
                        }
                    }
                    if self.invalid.contains(field(&v, "anchorId")) {
                        v["uncertain"] = json!(true)
                    }
                    v
                })
                .collect(),
        )
    }
    pub(in crate::mcp_service) fn fingerprint(
        &self,
        c: &Connection,
        id: &str,
        text: &str,
        excerpt: &str,
        visible: Option<&BTreeMap<String, Pos>>,
    ) -> Result<Option<String>> {
        let Some(ch) = self.chapters.get(id) else {
            return Ok(None);
        };
        if ch.initial.is_empty() && ch.changes.is_empty() && ch.local_times.is_empty() {
            return Ok(None);
        }
        // Review excerpts are plain text, rendered with a newline between blocks.
        // A repeated excerpt cannot be located safely, so retain whole-chapter scope.
        let range = if let Some(byte) = reviews::unique(text, excerpt) {
            let from = text[..byte].chars().count();
            let until = from + excerpt.chars().count();
            let doc = doc::parse(&reads::lookup(c, id)?.ok_or("NOT_FOUND: document")?.content);
            let mut offset = 0;
            let mut bases = vec![];
            for n in doc["content"].as_array().into_iter().flatten() {
                bases.push(offset);
                offset += rendered(n).chars().count() + 1
            }
            Some((from, until, bases))
        } else {
            None
        };
        Ok(self.digest(ch, range, visible))
    }
    // Explicit markers associate a document with an event. Inherited
    // chapters still depend on the time fingerprint, not a new source.
    pub(super) fn used_lines(&self, id: &str) -> BTreeSet<&str> {
        self.chapters
            .get(id)
            .into_iter()
            .flat_map(|ch| {
                ch.initial
                    .keys()
                    .chain(ch.local_lines.iter())
                    .map(String::as_str)
                    .chain(ch.changes.iter().map(|(_, s, _)| field(s, "timelineId")))
            })
            .collect()
    }
    pub(super) fn event_documents(&self) -> BTreeMap<&str, BTreeMap<&str, &str>> {
        let mut docs = BTreeMap::<&str, BTreeMap<&str, &str>>::new();
        for (id, ch) in &self.chapters {
            for (_, stamp, _) in &ch.changes {
                if stamp["endOf"].is_string() {
                    continue;
                }
                if let Some(event) = stamp["eventId"].as_str() {
                    docs.entry(event)
                        .or_default()
                        .entry(id)
                        .or_insert(field(stamp, "timelineId"));
                }
            }
        }
        docs
    }
    pub(in crate::mcp_service) fn document_digest(&self, id: &str) -> Option<String> {
        self.digest(self.chapters.get(id)?, None, None)
    }
    pub(in crate::mcp_service) fn document_times(&self) -> impl Iterator<Item = (&str, String)> {
        self.chapters
            .iter()
            .filter_map(|(id, ch)| self.digest(ch, None, None).map(|hash| (id.as_str(), hash)))
    }
    fn digest(
        &self,
        ch: &Chapter,
        range: Option<(usize, usize, Vec<usize>)>,
        visible: Option<&BTreeMap<String, Pos>>,
    ) -> Option<String> {
        let mut first = &ch.initial;
        let mut rows = vec![];
        for ((block, pos), s, state) in &ch.changes {
            if let Some((from, until, bases)) = &range {
                let offset = bases[*block] + pos;
                if offset <= *from {
                    first = state;
                    continue;
                }
                if offset >= *until {
                    break;
                }
            }
            let (block, pos) = match visible {
                Some(positions) => match positions.get(field(s, "id")) {
                    Some(at) => *at,
                    None => continue,
                },
                None => (*block, *pos),
            };
            rows.push(json!([
                block,
                pos,
                s["id"],
                s["endOf"],
                self.invalid.contains(field(s, "id")),
                self.values(state, None, true)
            ]))
        }
        if !ch.local_times.is_empty() {
            rows.push(json!({"routes":ch.local_times}));
        }
        if rows.is_empty() && first.is_empty() {
            return None;
        }
        Some(doc::hash(&json!([self.values(first, None, true), rows])))
    }
    pub(in crate::mcp_service) fn query(
        &self,
        id: &str,
        doc: &Value,
        args: &Value,
    ) -> Result<Value> {
        let ch = self
            .chapters
            .get(id)
            .ok_or("INVALID_ARGUMENT: time requires a body document")?;
        let start = position(doc, args, false)?;
        let end = range_end(doc, args, start)?;
        let line = args["timelineId"].as_str();
        if line.is_some_and(|l| !self.clocks.contains(l)) {
            return Err("INVALID_ARGUMENT: timelineId".into());
        }
        let mut state = &ch.initial;
        let mut rows = vec![];
        let mut from = start;
        let mut warnings = vec![];
        for (pos, s, next) in &ch.changes {
            if line.is_some_and(|l| s["timelineId"] != l) {
                continue;
            }
            if *pos > start && *pos >= end {
                break;
            }
            if *pos >= start && self.invalid.contains(field(s, "id")) {
                warnings.push(s["id"].clone())
            }
            if *pos > from {
                rows.push(json!({"from":from,"to":pos,"times":self.values(state,line,false)}));
                from = *pos;
            }
            state = next
        }
        rows.push(json!({"from":from,"to":end,"times":self.values(state,line,false)}));
        let mut out = json!({"documentId":id,"mode":ch.mode,"segments":rows});
        if !warnings.is_empty() {
            out["checkAnchors"] = json!(warnings)
        }
        if out.to_string().len() > 48 * 1024 {
            return Err("INVALID_ARGUMENT: narrow time selection".into());
        }
        Ok(out)
    }
}
fn position(doc: &Value, a: &Value, end: bool) -> Result<Pos> {
    let (block, offset) = if end {
        ("endBlockIndex", "endOffset")
    } else {
        ("blockIndex", "offset")
    };
    let i = a[block]
        .as_u64()
        .or_else(|| end.then(|| a["blockIndex"].as_u64().unwrap_or(0)))
        .unwrap_or(0) as usize;
    let pos = a[offset].as_u64().unwrap_or(0) as usize;
    let n = doc["content"]
        .get(i)
        .ok_or("INVALID_ARGUMENT: blockIndex")?;
    if pos > rendered(n).chars().count() {
        return Err("INVALID_ARGUMENT: character offset".into());
    }
    Ok((i, pos))
}
// A local mark replaces the chapter route. Positions count rendered Unicode
// characters, matching the time API, including semantic reference text.
pub(super) fn scene_blocks(doc: &Value) -> impl Iterator<Item = (&Value, Option<&Value>)> {
    let mut active = None;
    doc["content"].as_array().into_iter().flatten().map(move |block| {
        let boundary = &block["attrs"]["sceneBoundary"];
        if boundary.is_object() {
            active = boundary["storyScope"].is_object().then_some(boundary);
        }
        (block, active)
    })
}

pub(super) fn route_key(attrs: &Value) -> &str {
    let scope = &attrs["storyScope"];
    match scope["kind"].as_str() {
        Some("pending") => "?",
        Some("routes") if scope["ids"].as_array().is_some_and(|ids| ids.len() == 1) =>
            scope["ids"][0].as_str().unwrap_or_default(),
        Some(_) => "",
        None => attrs["routeId"].as_str().unwrap_or_default(),
    }
}

pub(super) fn routes_at(doc: &Value, pos: &Value) -> Result<Vec<String>> {
    fn collect_ranges<'a>(
        n: &'a Value,
        offset: &mut usize,
        outer: Option<&'a Value>,
        out: &mut Vec<(usize, usize, Option<&'a Value>)>,
    ) {
        let local = local_scope(n, outer);
        if let Some(children) = n["content"].as_array() {
            for (i, ch) in children.iter().enumerate() {
                if i > 0 && reads::separated(ch) {
                    *offset += 1
                }
                collect_ranges(ch, offset, local, out)
            }
        } else {
            let start = *offset;
            *offset += rendered(n).chars().count();
            if *offset > start {
                out.push((start, *offset, local))
            }
        }
    }
    let start = position(doc, pos, false)?;
    let end = range_end(doc, pos, start)?;
    let mut default = &doc["attrs"];
    let mut routes = BTreeSet::new();
    for (i, (block, scene)) in scene_blocks(doc).enumerate().take(end.0 + 1).skip(start.0) {
        default = if block["attrs"]["storyScope"].is_object() {
            &block["attrs"]
        } else {
            scene.unwrap_or(&doc["attrs"])
        };
        let mut spans = vec![];
        collect_ranges(block, &mut 0, None, &mut spans);
        let mut matched = false;
        for (from, to, local) in spans {
            if (i, to) > start && ((i, from) < end || (start == end && (i, from) <= start)) {
                routes.insert(route_ids(local.unwrap_or(default)));
                matched = true;
            }
        }
        if !matched && start == end {
            routes.insert(route_ids(default));
        }
    }
    if routes.len() > 1 {
        return Err("INVALID_ARGUMENT: 选区跨越多条剧情路线，请分段读取".into());
    }
    Ok(routes.pop_first().unwrap_or_else(|| route_ids(default)))
}
fn range_end(doc: &Value, a: &Value, start: Pos) -> Result<Pos> {
    if a.get("endOffset").is_none() && a.get("endBlockIndex").is_none() {
        return Ok(start);
    }
    let end = position(doc, a, true)?;
    if end <= start {
        return Err("INVALID_ARGUMENT: end must follow start".into());
    }
    Ok(end)
}
// A body position and a top-level event describe alternative story times.
// Keep event ranking and the relationship snapshot on the same selector.
pub(in crate::mcp_service) fn context_position(args: &Value) -> Result<Option<&Value>> {
    let Some(position) = args.get("time") else {
        return Ok(None);
    };
    for key in ["eventId", "timelineId", "phase"] {
        if args.get(key).is_some() {
            return Err(format!(
                "INVALID_ARGUMENT: time 与顶层 {key} 不能同时使用，请按正文位置或事件时点二选一"
            ));
        }
    }
    Ok(Some(position))
}
pub(in crate::mcp_service) fn query(
    c: &Connection,
    id: &str,
    doc: &Value,
    args: &Value,
) -> Result<Value> {
    let mut a = args.clone();
    a["documentId"] = json!(id);
    let (_, route, mut out) = routed::at(c, &json!({"time":a}), doc)?;
    if let Some(v) = route {
        out["route"] = v
    }
    Ok(out)
}
pub(in crate::mcp_service) fn contains(n: &Value) -> bool {
    n["type"] == "timeAnchor"
        || n["content"]
            .as_array()
            .is_some_and(|v| v.iter().any(contains))
}

fn insert(doc: &mut Value, (block, pos): Pos, stamp: &Value) -> Result<()> {
    let b = &mut doc["content"][block];
    if !matches!(
        b["type"].as_str(),
        Some("paragraph" | "heading" | "callout")
    ) {
        return Err("INVALID_ARGUMENT: expected inline-capable block".into());
    }
    if b.get("content").is_none() {
        b["content"] = json!([])
    }
    let nodes = b["content"]
        .as_array_mut()
        .ok_or("INVALID_ARGUMENT: invalid content")?;
    let mut offset = 0;
    let mut index = 0;
    while index < nodes.len() {
        let n = &nodes[index];
        if offset == pos && n["type"] != "timeAnchor" {
            break;
        }
        let text = rendered(n);
        let len = text.chars().count();
        if pos < offset + len {
            if n["type"] != "text" {
                return Err("INVALID_ARGUMENT: cannot split inline token".into());
            }
            let mut right = n.clone();
            let cut = text.char_indices().nth(pos - offset).unwrap().0;
            right["text"] = json!(&text[cut..]);
            nodes[index]["text"] = json!(&text[..cut]);
            index += 1;
            nodes.insert(index, right);
            break;
        }
        index += 1;
        offset += len
    }
    nodes.insert(index, json!({"type":"timeAnchor","attrs":{"stamp":stamp}}));
    Ok(())
}
fn document(c: &Connection, req: &Value) -> Result<Value> {
    let d = reads::lookup(c, string(req, "documentId")?)?.ok_or("NOT_FOUND: document")?;
    if d.kind != "body" {
        return Err("INVALID_ARGUMENT: time anchors require a body document".into());
    }
    if req["expectedRevision"] != d.revision {
        return Err(conflict());
    }
    Ok(doc::parse(&d.content))
}
fn stamp(b: &Board, a: &Value) -> Result<Value> {
    let line = string(a, "timelineId")?;
    let clock = b
        .clocks
        .iter()
        .find(|t| t.id == line)
        .ok_or("INVALID_ARGUMENT: timelineId")?;
    let mut s = json!({"id":uuid(),"name":clock.name,"mode":clock.mode,"timelineId":line,"inline":a["inline"]==true,"value":""});
    if ["value", "eventId", "endOf"]
        .iter()
        .filter(|k| a.get(**k).is_some())
        .count()
        != 1
        || a.get("phase").is_some() && a.get("eventId").is_none()
    {
        return Err("INVALID_ARGUMENT: supply one of value, eventId or endOf".into());
    }
    if let Some(end) = a["endOf"].as_str() {
        if a.get("detail").is_some()
            || a.get("endOffset").is_some()
            || a.get("endBlockIndex").is_some()
            || end.is_empty()
        {
            return Err("INVALID_ARGUMENT: endOf".into());
        }
        s["endOf"] = json!(end);
    } else if let Some(id) = a["eventId"].as_str() {
        let e = b
            .get(id)
            .filter(|e| e.on(line) && e.active())
            .ok_or("INVALID_ARGUMENT: confirmed eventId on same timeline required")?;
        let phase = a["phase"].as_str().unwrap_or("during");
        s["eventId"] = json!(id);
        s["phase"] = json!(phase);
        let times = planning::SimultaneousTimes::new(b);
        s["value"] = json!(event_label(
            &e.title,
            &times.view(e).slot(&clock.id).unwrap_or_default(),
            clock,
            phase
        ));
    } else {
        let value = string(a, "value")?.trim();
        if !valid(&clock.mode, value) {
            return Err(format!("INVALID_ARGUMENT: invalid {} time", clock.mode));
        }
        s["value"] = json!(value)
    }
    if let Some(d) = a["detail"].as_str() {
        let time = d.len() == 5
            && d.as_bytes()[2] == b':'
            && d.bytes()
                .enumerate()
                .all(|(i, x)| i == 2 || x.is_ascii_digit())
            && &d[..2] < "24"
            && &d[3..] < "60";
        if !time && !clock.periods.iter().any(|p| p == d) {
            return Err("INVALID_ARGUMENT: detail must be HH:mm or a named period".into());
        }
        s["detail"] = json!(d)
    }
    Ok(s)
}
fn prepare(c: &Connection, b: &Board, a: &Value) -> Result<(Value, Value)> {
    let id = string(a, "documentId")?;
    let mut doc = document(c, a)?;
    let mut items = vec![];
    let mut actions = vec![];
    let mut seen = BTreeSet::new();
    for i in a["items"].as_array().ok_or("INVALID_ARGUMENT: items")? {
        let start = position(&doc, i, false)?;
        let end = range_end(&doc, i, start)?;
        let mut s = stamp(b, i)?;
        let line = field(&s, "timelineId").to_owned();
        if !seen.insert((start, line.clone())) {
            return Err("INVALID_ARGUMENT: duplicate timeline at position".into());
        }
        let mut item = json!({"blockIndex":start.0,"offset":start.1,"excerpt":rendered(&doc["content"][start.0]).chars().skip(start.1.saturating_sub(24)).take(70).collect::<String>()});
        if start < end {
            if !seen.insert((end, line.clone())) {
                return Err("INVALID_ARGUMENT: duplicate endpoint".into());
            }
            s["paired"] = json!(true);
            item["endBlockIndex"] = json!(end.0);
            item["endOffset"] = json!(end.1);
            actions.push((end,json!({"id":uuid(),"endOf":s["id"],"timelineId":line,"mode":s["mode"],"name":s["name"],"inline":s["inline"],"value":""})));
        }
        item["stamp"] = s.clone();
        actions.push((start, s));
        items.push(item)
    }
    actions.sort_by_key(|a| std::cmp::Reverse(a.0));
    for (pos, s) in &actions {
        insert(&mut doc, *pos, s)?
    }
    let old = Index::load(c, b)?;
    let next = Index::scan(c, b, Some((id, &doc)))?;
    if !next.invalid.is_subset(&old.invalid) || !old.closed.is_subset(&next.closed) {
        return Err("INVALID_ARGUMENT: crossing range or unmatched endOf on this timeline".into());
    }
    let mut deps = vec![];
    for item in &items {
        let start = position(&doc, item, false)?;
        let end = range_end(&doc, item, start)?;
        let line = field(&item["stamp"], "timelineId");
        let chapter = &old.chapters[id];
        let mut state = &chapter.initial;
        for (pos, s, at) in &chapter.changes {
            if *pos <= start {
                state = at
            } else if *pos < end && s["timelineId"] == line {
                return Err("INVALID_ARGUMENT: range contains same-line anchor".into());
            }
        }
        let prior = state.get(line);
        // As in the editor, don't insert another range inside an existing pair.
        if prior.is_some_and(|v| old.closed.contains(field(&v.now, "anchorId"))) {
            return Err(
                "INVALID_ARGUMENT: this timeline already has an end at a later position".into(),
            );
        }
        deps.push(json!([
            prior.map(|v| &v.now),
            prior.and_then(|v| v.previous.as_ref())
        ]))
    }
    Ok((
        json!({"id":uuid(),"documentId":id,"expectedRevision":a["expectedRevision"],"items":items,"context":doc::hash(&json!(deps))}),
        doc,
    ))
}
fn write(c: &Connection, p: &Value, doc: &Value) -> Result<()> {
    let id = string(p, "documentId")?;
    c.execute(
        "UPDATE documents SET content=?1,updated_at=CURRENT_TIMESTAMP WHERE id=?2",
        params![doc.to_string(), id],
    )
    .map_err(err)?;
    Ok(())
}
pub(super) fn decide(c: &Connection, b: &mut Board, a: &Value) -> Result<()> {
    let i = b
        .anchor_proposals
        .iter()
        .position(|p| p["id"] == a["id"])
        .ok_or("NOT_FOUND: proposal")?;
    let p = b.anchor_proposals.remove(i);
    if a["type"] == "acceptAnchors" {
        let mut input = p.clone();
        for i in input["items"].as_array_mut().unwrap() {
            let s = i["stamp"].take();
            for k in [
                "timelineId",
                "inline",
                "phase",
                "eventId",
                "endOf",
                "detail",
            ] {
                if s.get(k).is_some() {
                    i[k] = s[k].clone()
                }
            }
            if s.get("eventId").is_none() && s.get("endOf").is_none() {
                i["value"] = s["value"].clone()
            }
        }
        let (proposal, doc) = prepare(c, b, &input)?;
        if p["context"] != proposal["context"] {
            return Err(conflict());
        }
        for (i, item) in proposal["items"].as_array().unwrap().iter().enumerate() {
            for key in ["mode", "name", "value"] {
                if item["stamp"][key] != p["items"][i]["stamp"][key] {
                    return Err(conflict());
                }
            }
        }
        write(c, &p, &doc)?;
    }
    Ok(())
}
pub(in crate::mcp_service) fn propose(c: &Connection, a: &Value, full: bool) -> Result<Value> {
    let mut b = Board::load(c)?;
    let (p, doc) = prepare(c, &b, a)?;
    if full && b.direct_anchors {
        write(c, &p, &doc)?;
        Ok(
            json!({"status":"confirmed","anchorIds":p["items"].as_array().unwrap().iter().map(|x|&x["stamp"]["id"]).collect::<Vec<_>>()}),
        )
    } else {
        let result = json!({"status":"candidate","proposalId":p["id"]});
        b.anchor_proposals.push(p);
        b.save(c)?;
        Ok(result)
    }
}
