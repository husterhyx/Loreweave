//! Local story events. Desktop decisions and AI proposals use separate write paths.
use super::{
    doc, err,
    memory::{self, Source},
    reviews, store, string, Result,
};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
pub(crate) mod branches;
mod planning;
pub(super) mod world;
use planning::{Plot, Slot};
mod query;
pub(super) mod time;
pub(super) use planning::manage;
pub(super) use query::{read, schema};
#[cfg(test)]
pub(crate) mod tests;

#[derive(Serialize, Deserialize, Clone, Default, PartialEq)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
struct Anchor {
    document_id: String,
    source_revision: String,
    excerpt: String,
    role: String,
    prefix: String,
    suffix: String,
    fingerprint: String,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
struct Relation {
    kind: String,
    target: String,
}

#[derive(Serialize, Deserialize, Clone, Default)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(super) struct Event {
    id: String,
    title: String,
    description: String,
    outcome: String,
    tags: Vec<String>,
    people: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    participant_ids: Vec<String>,
    place: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    place_id: String,
    document_ids: Vec<String>,
    timeline_id: String,
    start: String,
    end: String,
    duration: String,
    rank: Option<i64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    sequence: Option<i64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    extra_times: Vec<Slot>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    plot_ids: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    moves: Vec<Slot>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    changes: Vec<world::Change>,
    #[serde(skip_serializing_if="Option::is_none")]
    requirement: Option<branches::Rule>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    minor: bool,
    parent_id: String,
    importance: String,
    progress: String,
    relations: Vec<Relation>,
    sources: Vec<Anchor>,
    memory_ids: Vec<String>,
    #[serde(skip)]
    canonical_revision: Option<String>,
    scope: BTreeMap<String, Value>,
    version: u64,
}
#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Proposal {
    id: String,
    base: String,
    event: Event,
}
#[derive(Serialize, Deserialize, Clone)]
struct Clock {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    color: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    periods: Vec<String>,
    id: String,
    name: String,
    mode: String,
}
#[derive(Serialize, Deserialize, Clone)]
struct View {
    id: String,
    name: String,
    filters: BTreeMap<String, String>,
}
#[derive(Serialize, Deserialize, Clone)]
pub(super) struct Board {
    #[serde(default, skip_serializing_if = "branches::Story::empty")]
    branches: branches::Story,
    #[serde(skip)]
    route_id: Option<String>,
    #[serde(skip)]
    route_nodes: BTreeMap<String, String>,
    #[serde(skip)]
    route_events: BTreeSet<String>,
    #[serde(skip)]
    route_uncertain: BTreeSet<String>,
    #[serde(skip)]
    skipped_endings: BTreeSet<String>,
    #[serde(skip)]
    anchor_times: time::AnchorTimes,
    #[serde(skip)]
    excluded_memories: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "world::World::empty")]
    world: world::World,
    clocks: Vec<Clock>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    plots: Vec<Plot>,
    views: Vec<View>,
    events: Vec<Event>,
    pending: Vec<Proposal>,
    direct: bool,
    #[serde(
        rename = "directAnchors",
        default,
        skip_serializing_if = "std::ops::Not::not"
    )]
    direct_anchors: bool,
    #[serde(
        rename = "anchorProposals",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    anchor_proposals: Vec<Value>,
}
impl Default for Board {
    fn default() -> Self {
        Self {
            world: Default::default(),
            branches: Default::default(),
            route_id: None,
            route_nodes: BTreeMap::new(),
            route_events: BTreeSet::new(),
            route_uncertain: BTreeSet::new(),
            skipped_endings: BTreeSet::new(),
            anchor_times: Default::default(),
            excluded_memories: BTreeSet::new(),
            clocks: vec![Clock {
                id: "main".into(),
                name: "故事时间".into(),
                mode: "free".into(),
                color: String::new(),
                periods: vec![],
            }],
            plots: vec![],
            views: vec![],
            events: vec![],
            pending: vec![],
            direct: false,
            direct_anchors: false,
            anchor_proposals: vec![],
        }
    }
}
fn uuid() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn conflict() -> String {
    "VERSION_CONFLICT: 资料已改变，请刷新核对后重试".into()
}
fn required(s: &str, max: usize) -> Result<()> {
    if s.trim().is_empty() || s.chars().count() > max {
        return Err(format!("请填写 1 至 {max} 字的内容"));
    }
    Ok(())
}
const IMPORTANCE: [&str; 4] = ["core", "major", "normal", "detail"];
const PROGRESS: [&str; 4] = ["idea", "planned", "written", "discarded"];

enum DocumentRole {
    Participant,
    Place,
    Any,
}

impl DocumentRole {
    fn check(&self, c: &Connection, field: &str, id: &str) -> Result<()> {
        if id.trim().is_empty() {
            return Err(format!("INVALID_ARGUMENT: {field} 不能为空"));
        }
        // Use only the local document identity and inherited base type. Avoid
        // loading the full editor contents or computing a document revision.
        let row: Option<(String, Option<String>)> = c
            .prepare_cached(
                "SELECT d.kind, json_extract(s.profile,'$.base') FROM documents d
             LEFT JOIN setting_profiles s ON d.id=s.document_id WHERE d.id=?1",
            )
            .map_err(err)?
            .query_row([id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(err)?;
        let (kind, base) =
            row.ok_or_else(|| format!("INVALID_ARGUMENT: {field} 在当前项目中找不到对应文档"))?;
        let base = if kind == "setting" {
            base.as_deref()
        } else {
            None
        };
        match self {
            Self::Participant if !matches!(base, Some("character" | "group")) => Err(format!(
                "INVALID_ARGUMENT: {field} 需要人物或组织与群体的设定 ID（character/group）"
            )),
            Self::Place if base != Some("place") => Err(format!(
                "INVALID_ARGUMENT: {field} 需要地点设定 ID（place）"
            )),
            _ => Ok(()),
        }
    }
}

impl Event {
    fn revision(&self) -> String {
        self.canonical_revision
            .clone()
            .unwrap_or_else(|| doc::hash(&json!(self)))
    }
    fn docs(&self) -> impl Iterator<Item = &String> {
        self.document_ids
            .iter()
            .chain(self.sources.iter().map(|a| &a.document_id))
            .chain(self.participant_ids.iter().filter(|s| !s.is_empty()))
            .chain((!self.place_id.is_empty()).then_some(&self.place_id))
            .chain(self.changes.iter().flat_map(world::Change::settings))
    }
    fn validate_bindings(&self, c: &Connection) -> Result<()> {
        let mut ids = BTreeSet::new();
        if !self.participant_ids.is_empty() && self.participant_ids.len() != self.people.len() {
            return Err("INVALID_ARGUMENT: participantIds must align with people".into());
        }
        for id in self.participant_ids.iter().filter(|s| !s.is_empty()) {
            if !ids.insert(id) {
                return Err("INVALID_ARGUMENT: participantIds 不能重复关联同一参与者".into());
            }
            DocumentRole::Participant.check(c, "participantIds", id)?;
        }
        if !self.place_id.is_empty() {
            if self.place.trim().is_empty() {
                return Err("INVALID_ARGUMENT: 使用 placeId 时请填写地点名称 place".into());
            }
            DocumentRole::Place.check(c, "placeId", &self.place_id)?;
        }
        Ok(())
    }
    fn related(&self) -> impl Iterator<Item = &str> {
        self.relations
            .iter()
            .map(|r| r.target.as_str())
            .chain((!self.parent_id.is_empty()).then_some(self.parent_id.as_str()))
    }
    fn active(&self) -> bool {
        self.progress != "discarded"
    }
    fn validate(&self, b: &Board) -> Result<()> {
        required(&self.title, 120)?;
        if !IMPORTANCE.contains(&self.importance.as_str())
            || !PROGRESS.contains(&self.progress.as_str())
        {
            return Err("无效的事件级别或进度".into());
        }
        self.validate_plan(b)?;
        if self.description.chars().count() > 4000
            || self.outcome.chars().count() > 2000
            || self.sources.len() > 50
            || self.relations.len() > 50
            || self
                .rank
                .is_some_and(|r| r.unsigned_abs() > 9_007_199_254_740_991)
        {
            return Err("事件过长或关联过多".into());
        }
        for v in [&self.tags, &self.people, &self.document_ids] {
            if v.len() > 100 {
                return Err("关联项目过多".into());
            }
            for s in v {
                required(s, 120)?;
            }
        }
        if self.relations.iter().any(|r| {
            !matches!(
                r.kind.as_str(),
                "before" | "after" | "same" | "parallel" | "causes"
            )
        }) {
            return Err("无效的事件关系".into());
        }
        if self
            .related()
            .any(|id| id == self.id || !b.events.iter().any(|e| e.id == id))
        {
            return Err("关联事件不存在或指向自身".into());
        }
        Ok(())
    }
}
fn valid_date(s: &str) -> bool {
    let (Some(y), Some(m), Some(d)) = (
        s.get(..4).and_then(|v| v.parse::<u32>().ok()),
        s.get(5..7).and_then(|v| v.parse::<usize>().ok()),
        s.get(8..).and_then(|v| v.parse::<u32>().ok()),
    ) else {
        return false;
    };
    let leap = y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);
    y > 0
        && m > 0
        && m <= 12
        && d > 0
        && d <= [
            0,
            31,
            28 + u32::from(leap),
            31,
            30,
            31,
            30,
            31,
            31,
            30,
            31,
            30,
            31,
        ][m]
        && s == format!("{y:04}-{m:02}-{d:02}")
}
impl Board {
    pub(super) fn load(c: &Connection) -> Result<Self> {
        let row: Option<String> = c
            .query_row("SELECT data FROM project_timeline WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        let mut b: Self = match row {
            Some(s) => serde_json::from_str(&s).map_err(err)?,
            None => Self::default(),
        };
        if b.has_changes() {
            world::protect_legacy(&mut b);
        }
        Ok(b)
    }
    fn save(&self, c: &Connection) -> Result<()> {
        if self.route_id.is_some() || !self.route_events.is_empty() {
            return Err("不能保存路线预演数据".into());
        }
        self.branches.validate_times(self)?;
        c.execute(
            "INSERT OR REPLACE INTO project_timeline VALUES(1,?1)",
            [serde_json::to_string(self).map_err(err)?],
        )
        .map_err(err)?;
        Ok(())
    }
    pub(super) fn setting_links(&self, id: &str) -> impl Iterator<Item = &String> {
        self.get(id)
            .filter(|e| e.active())
            .into_iter()
            .flat_map(|e| e.docs())
    }
    fn get(&self, id: &str) -> Option<&Event> {
        self.events.iter().find(|e| e.id == id)
    }
    fn put(&mut self, mut e: Event, base: &str) -> Result<()> {
        e.validate(self)?;
        let id = e.id.clone();
        let moves = std::mem::take(&mut e.moves);
        if let Some(i) = self.events.iter().position(|x| x.id == e.id) {
            if self.events[i].revision() != base {
                return Err(conflict());
            }
            e.version = self.events[i].version + 1;
            self.events[i] = e
        } else {
            if !base.is_empty() {
                return Err(conflict());
            }
            e.version = 1;
            self.events.push(e)
        }
        self.ordered()?;
        for movement in moves {
            self.place(&id, &movement)?;
        }
        Ok(())
    }
    fn ordered(&self) -> Result<Vec<&Event>> {
        let events: Vec<_> = self.events.iter().collect();
        Ok(self
            .chronological_order(&events, None)?
            .into_iter()
            .map(|i| events[i])
            .collect())
    }

    // Mix in unchanged events so "before X" and "after X" still have a common
    // anchor. Keep alternatives for the same event as separate proposals.
    fn ordered_pending(&self) -> Vec<&Proposal> {
        self.pending_on(None)
    }
    fn pending_on(&self, line: Option<&str>) -> Vec<&Proposal> {
        if self.pending.len() < 2 {
            return self.pending.iter().collect();
        }
        // Preview positional proposals on a copy. Preserve conflicting alternatives for rejection.
        if self.pending.iter().any(|p| !p.event.moves.is_empty()) {
            let by_id: BTreeMap<_, _> = self
                .pending
                .iter()
                .map(|p| (p.event.id.as_str(), p))
                .collect();
            if by_id.len() == self.pending.len() {
                let mut preview = self.clone();
                if self
                    .pending
                    .iter()
                    .all(|p| preview.put(p.event.clone(), &p.base).is_ok())
                {
                    let ordered = match line {
                        Some(id) => preview.line_order(id),
                        None => preview.ordered(),
                    };
                    if let Ok(rows) = ordered {
                        return rows
                            .into_iter()
                            .filter_map(|e| by_id.get(e.id.as_str()).copied())
                            .collect();
                    }
                }
            }
        }
        let mut events: Vec<_> = self.pending.iter().map(|p| &p.event).collect();
        let replaced: BTreeSet<_> = events.iter().map(|e| &e.id).collect();
        events.extend(self.events.iter().filter(|e| !replaced.contains(&e.id)));
        // Mutually incompatible proposals must still be available for rejection.
        let order = self.chronological_order(&events, line).unwrap_or_else(|_| {
            let mut indices: Vec<_> = (0..self.pending.len()).collect();
            indices.sort_by_key(|&i| self.time_key(events[i], i, line));
            indices
        });
        order
            .into_iter()
            .filter_map(|i| self.pending.get(i))
            .collect()
    }
    fn time_key(&self, e: &Event, i: usize, line: Option<&str>) -> planning::OrderKey {
        let id = line.unwrap_or(&e.timeline_id);
        let line = self
            .clocks
            .iter()
            .position(|c| c.id == id)
            .unwrap_or(self.clocks.len());
        let s = e.slot(id).unwrap_or_default();
        let order = s.sequence.or(s.rank);
        let (sort, at) = match self.clocks.get(line).map(|c| c.mode.as_str()) {
            Some("date") => (
                s.start.replace('-', "").parse().ok(),
                s.at.replace(':', "").parse().ok(),
            ),
            Some("day") => (s.start.parse().ok(), s.at.replace(':', "").parse().ok()),
            _ => (order, None),
        };
        (line, sort.is_none(), sort, at, order.is_none(), order, i)
    }
    fn chronological_order(&self, events: &[&Event], line: Option<&str>) -> Result<Vec<usize>> {
        let idx: BTreeMap<_, _> = events
            .iter()
            .enumerate()
            .map(|(i, e)| (e.id.as_str(), i))
            .collect();
        let mut edges = vec![vec![]; events.len()];
        let mut incoming = vec![0; events.len()];
        let mut checked = BTreeSet::new();
        let groups = planning::clusters(events);
        let mut members = vec![vec![]; events.len()];
        let mut keys: Vec<_> = events
            .iter()
            .enumerate()
            .map(|(i, e)| self.time_key(e, i, line))
            .collect();
        // An explicit move can put an untimed event between two known
        // times without inventing a timestamp. The prior known hour is a
        // local sort key only, never exposed as evidence in story time.
        if events
            .iter()
            .any(|e| e.sequence.is_some() || e.extra_times.iter().any(|s| s.sequence.is_some()))
        {
            let mut manual: Vec<_> = keys
                .iter()
                .copied()
                .filter(|k| k.2.is_some() && k.5.is_some())
                .collect();
            manual.sort_by_key(|k| (k.0, k.2, k.5, k.6));
            let mut prior = None;
            for k in manual {
                if k.3.is_some() {
                    prior = Some(k);
                } else if let Some(last) = prior.filter(|last| last.0 == k.0 && last.2 == k.2) {
                    keys[k.6].3 = last.3
                }
            }
        }
        for (i, &e) in events.iter().enumerate() {
            let mut path = BTreeSet::new();
            let mut cursor = e;
            while !checked.contains(&cursor.id) {
                if !path.insert(&cursor.id) {
                    return Err("事件层级不能循环包含".into());
                }
                let Some(&p) = idx.get(cursor.parent_id.as_str()) else {
                    break;
                };
                cursor = events[p];
            }
            checked.extend(path);
            members[groups[i]].push(i);
            keys[groups[i]] = keys[groups[i]].min(keys[i]);
            keys[groups[i]].6 = groups[i];
            for r in &e.relations {
                let Some(&j) = idx.get(r.target.as_str()) else {
                    continue;
                };
                let (a, z) = match r.kind.as_str() {
                    "before" => (groups[i], groups[j]),
                    "after" => (groups[j], groups[i]),
                    _ => continue,
                };
                if a == z {
                    return Err("同时发生的事件不能互相指定先后，请先解除关系".into());
                }
                edges[a].push(z);
                incoming[z] += 1;
            }
        }
        // Give prerequisites the priority of their earliest dependent. A new
        // "before B" must not let unrelated C overtake B in an A,B,C story.
        if edges.iter().any(|v| !v.is_empty()) {
            let mut blocked = incoming.clone();
            let mut queue: Vec<usize> = (0..events.len()).filter(|i| blocked[*i] == 0).collect();
            let mut i = 0;
            while i < queue.len() {
                for &j in &edges[queue[i]] {
                    blocked[j] -= 1;
                    if blocked[j] == 0 {
                        queue.push(j);
                    }
                }
                i += 1
            }
            for &i in queue.iter().rev() {
                for &j in &edges[i] {
                    if keys[i].0 == keys[j].0 && keys[i] > keys[j] {
                        keys[i] = keys[j];
                        keys[i].6 = i
                    }
                }
            }
        }
        let mut ready: BTreeSet<_> = keys
            .iter()
            .copied()
            .enumerate()
            .filter(|(i, _)| !members[*i].is_empty() && incoming[*i] == 0)
            .map(|(_, k)| k)
            .collect();
        let mut out = vec![];
        while let Some(k) = ready.pop_first() {
            out.extend_from_slice(&members[k.6]);
            for &j in &edges[k.6] {
                incoming[j] -= 1;
                if incoming[j] == 0 {
                    ready.insert(keys[j]);
                }
            }
        }
        if out.len() != events.len() {
            return Err("先后顺序形成了循环，请检查事件关系".into());
        }
        Ok(out)
    }
}
pub(crate) fn initialize_new_project(c: &Connection) -> Result<()> {
    let mut board = Board {
        direct: true,
        direct_anchors: true,
        ..Board::default()
    };
    board.world.direct = true;
    board.save(c)
}
pub(super) fn snapshot(c: &Connection) -> Result<Value> {
    Ok(json!(Board::load(c)?))
}
pub(super) fn restore(c: &Connection, v: &Value) -> Result<()> {
    serde_json::from_value::<Board>(v.clone())
        .map_err(err)?
        .save(c)
}

#[derive(Default)]
struct Cache(BTreeMap<String, Option<Source>>);
impl Cache {
    fn load(&mut self, c: &Connection, id: &str) -> Result<Option<&Source>> {
        if !self.0.contains_key(id) {
            self.0.insert(id.into(), Source::load(c, id)?);
        }
        Ok(self.0[id].as_ref())
    }
    fn state(&mut self, c: &Connection, a: &Anchor) -> Result<(&'static str, Option<usize>)> {
        let Some(s) = self.load(c, &a.document_id)? else {
            return Ok(("missing", None));
        };
        if a.excerpt.is_empty() {
            return Ok((
                if a.fingerprint == s.fingerprint {
                    "current"
                } else {
                    "stale"
                },
                None,
            ));
        }
        let pos = reviews::unique(&s.text, &a.excerpt);
        Ok((
            if pos.is_some() { "current" } else { "stale" },
            pos.map(|i| s.text[..i].encode_utf16().count()),
        ))
    }
}
fn prepare(c: &Connection, b: &Board, a: &Value, author: bool) -> Result<(Event, String)> {
    let mut patch = a.as_object().ok_or("INVALID_ARGUMENT: event")?.clone();
    let old = if a.get("eventId").is_some() {
        Some(b.get(string(a, "eventId")?).ok_or("NOT_FOUND: event")?)
    } else {
        None
    };
    let base = old.map_or_else(String::new, Event::revision);
    if old.is_some() && string(a, "expectedRevision")? != base
        || old.is_none() && a.get("expectedRevision").is_some()
    {
        return Err(conflict());
    }
    patch.remove("eventId");
    patch.remove("expectedRevision");
    if ["id", "version", "scope", "memoryIds"]
        .iter()
        .any(|k| patch.contains_key(*k))
    {
        return Err("INVALID_ARGUMENT: protected field".into());
    }
    let schedules = patch.remove("schedules");
    if schedules.is_some() {
        for field in ["timelineId", "start", "end", "duration", "rank", "at"] {
            if patch.remove(field).is_some() && !author {
                return Err("INVALID_ARGUMENT: schedules 不能与单线时间字段混用".into());
            }
        }
    } else if patch.get("timelineId").is_some_and(|v| v == "") {
        return Err("INVALID_ARGUMENT: 无时间线请使用 schedules: []".into());
    }
    if ["sequence", "extraTimes", "moves"]
        .iter()
        .any(|key| patch.contains_key(*key))
    {
        return Err("INVALID_ARGUMENT: use schedules".into());
    }
    let mut value = json!(old.cloned().unwrap_or_else(|| Event {
        id: uuid(),
        importance: "normal".into(),
        progress: "idea".into(),
        timeline_id: "main".into(),
        ..Event::default()
    }));
    // A legacy partial update must not silently attach an existing ID to a new label.
    for (label, ids) in [("people", "participantIds"), ("place", "placeId")] {
        if value.get(ids).is_some()
            && patch.get(label).is_some_and(|v| v != &value[label])
            && !patch.contains_key(ids)
        {
            return Err(format!(
                "INVALID_ARGUMENT: supply {ids} when changing linked {label}"
            ));
        }
    }
    value.as_object_mut().unwrap().extend(patch);
    let mut e: Event = serde_json::from_value(value).map_err(err)?;
    if let Some(mut input) = schedules {
        planning::restore_inheritance(b, old, &mut input)?;
        let slots: Vec<Slot> = serde_json::from_value(input)
            .map_err(|x| format!("INVALID_ARGUMENT: schedules {x}"))?;
        e.set_schedules(b, slots)?;
    } else if old.is_some_and(|o| o.timeline_id != e.timeline_id || o.rank != e.rank) {
        e.sequence = None;
    }
    if !author && a.get("changes").is_some() {
        world::reject_reveal(&e.changes)?;
    }
    world::validate_changes(c, b, &mut e.changes, false)?;
    if !author && a.get("changes").is_some() {
        if let Some(old) = old {
            // MCP reads may omit protected changes. Upsert the supplied fields
            // without clearing secrets or sibling transitions on the same event.
            let mut combined = old.changes.clone();
            world::merge(&mut combined, e.changes);
            if combined.len() > 100 {
                return Err("INVALID_ARGUMENT: 变化记录过多".into());
            }
            e.changes = combined;
        }
    }
    e.title = e.title.trim().into();
    e.validate_bindings(c)?;
    let mut cache = Cache::default();
    for id in &e.document_ids {
        if !old.is_some_and(|x| x.document_ids.contains(id)) && cache.load(c, id)?.is_none() {
            return Err("NOT_FOUND: document".into());
        }
    }
    for source in &mut e.sources {
        if old.is_some_and(|x| x.sources.contains(source)) {
            continue;
        }
        if source.role.is_empty() {
            source.role = "primary".into()
        }
        if !matches!(
            source.role.as_str(),
            "primary" | "recall" | "mention" | "note"
        ) || source.excerpt.chars().count() > 4000
        {
            return Err("INVALID_ARGUMENT: source role or excerpt".into());
        }
        let s = cache
            .load(c, &source.document_id)?
            .ok_or("NOT_FOUND: source")?;
        if s.revision != source.source_revision || !s.text.contains(&source.excerpt) {
            return Err(conflict());
        }
        (source.prefix, source.suffix) = reviews::context(&s.text, &source.excerpt);
        source.fingerprint = s.fingerprint.clone();
    }
    if !author {
        for source in &e.sources {
            if cache.state(c, source)?.0 != "current" {
                return Err(conflict());
            }
        }
    }
    if a.get("requirement").is_some(){ branches::audit::validate_requirement(b,&e,old,author)?; }
    e.validate(b)?;
    Ok((e, base))
}

pub(super) fn propose(c: &Connection, a: &Value, full: bool) -> Result<Value> {
    let mut b = Board::load(c)?;
    let direct = full
        && b.direct
        && (b.world.direct
            || !a["items"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|v| v.get("changes").is_some()||v.get("requirement").is_some()));
    let mut out = vec![];
    for input in a["items"].as_array().ok_or("INVALID_ARGUMENT: items")? {
        let (e, base) = prepare(c, &b, input, false)?;
        if direct {
            let id = e.id.clone();
            b.put(e, &base)?;
            out.push(json!({"eventId":id,"status":"confirmed"}));
        } else {
            let id = uuid();
            out.push(json!({"eventId":e.id,"proposalId":id,"status":"candidate"}));
            b.pending.push(Proposal { id, base, event: e });
        }
    }
    // A later move in this batch can rebalance positions of earlier items.
    if direct {
        for item in &mut out {
            let event = b.get(string(item, "eventId")?).ok_or("NOT_FOUND: event")?;
            item["revision"] = json!(event.revision());
        }
    }
    b.save(c)?;
    Ok(json!(out))
}
fn link_memory(
    c: &Connection,
    b: &mut Board,
    id: &str,
    expected: &str,
    e: &mut Event,
) -> Result<()> {
    if b.events
        .iter()
        .any(|x| x.memory_ids.iter().any(|m| m == id))
    {
        return Err("这条记忆已关联事件".into());
    }
    let lib = memory::snapshot(c)?;
    let m = lib["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["id"] == id && m["status"] == "confirmed" && m["kind"] == "event")
        .ok_or("请先确认关键事件记忆")?;
    if doc::hash(m) != expected {
        return Err(conflict());
    }
    if let Some(did) = m["documentId"].as_str() {
        let q = m["excerpt"].as_str().unwrap_or_default();
        if !e
            .sources
            .iter()
            .any(|a| a.document_id == did && a.excerpt == q)
        {
            let mut anchor = Anchor {
                document_id: did.into(),
                excerpt: q.into(),
                role: if e.sources.is_empty() {
                    "primary"
                } else {
                    "note"
                }
                .into(),
                source_revision: string(m, "sourceRevision")?.into(),
                fingerprint: string(m, "fingerprint")?.into(),
                ..Default::default()
            };
            if let Some(s) = Source::load(c, did)? {
                (anchor.prefix, anchor.suffix) = reviews::context(&s.text, q);
            }
            e.sources.push(anchor)
        }
    }
    e.memory_ids.push(id.into());
    Ok(())
}
fn apply(c: &Connection, b: &mut Board, a: &Value) -> Result<String> {
    let mut selected = String::new();
    match string(a, "type")? {
        "branches" => return branches::edit(c, b, a),
        "world" => return world::edit(c, b, a),
        "save" => {
            if let Some(index) = a.get("expectedImpactIndex") {
                if !time::impact_index(c, index)? {
                    return Err("VERSION_CONFLICT: 预览的时间依据、正文或伏笔关联已变化，草稿已保留。请刷新后重新比较。".into());
                }
            }
            // The board revision does not include edits to the cited prose.
            // Check the preview's evidence in the same transaction as the event.
            if let Some(expected) = a.get("expectedImpactDocuments") {
                let documents = expected.as_object().ok_or("INVALID_ARGUMENT: expectedImpactDocuments")?;
                for (id, revision) in documents {
                    let revision = revision.as_str().ok_or("INVALID_ARGUMENT: document revision")?;
                    if !super::reads::lookup(c, id)?.is_some_and(|d| d.revision == revision) {
                        return Err("VERSION_CONFLICT: 预览中的资料已变化，草稿已保留。请刷新后重新比较。".into());
                    }
                }
            }
            let (mut e, mut base) = prepare(c, b, &a["event"], true)?;
            if a["detachSame"] == true && !base.is_empty() {
                b.detach_same(&e.id)?;
                e.relations.retain(|r| r.kind != "same");
                base = b.get(&e.id).unwrap().revision();
            }
            if let Some(id) = a["memoryId"].as_str() {
                link_memory(c, b, id, string(a, "memoryRevision")?, &mut e)?
            }
            selected = e.id.clone();
            b.put(e, &base)?;
        }
        "accept" | "reject" => {
            let pos = b
                .pending
                .iter()
                .position(|p| p.id == a["id"])
                .ok_or("NOT_FOUND: proposal")?;
            let p = b.pending.remove(pos);
            if a["type"] == "accept" {
                for source in &p.event.sources {
                    if Cache::default().state(c, source)?.0 != "current" {
                        return Err(conflict());
                    }
                }
                for id in &p.event.document_ids {
                    if Source::load(c, id)?.is_none() {
                        return Err(conflict());
                    }
                }
                p.event.validate_bindings(c)?;
                let mut p = p;
                world::validate_changes(c, b, &mut p.event.changes, false)?;
                branches::audit::validate_requirement(b,&p.event,None,true)?;
                selected = p.event.id.clone();
                b.put(p.event, &p.base)?;
            }
        }
        "plot" | "removePlot" | "batch" | "detachSame" => return b.plan_action(a),
        "delete" => {
            let id = string(a, "id")?;
            let pos = b
                .events
                .iter()
                .position(|e| e.id == id)
                .ok_or("NOT_FOUND: event")?;
            if b.branches.references(id) {
                return Err("该事件仍用于剧情结构，请先解除节点或条件关联".into());
            }
            b.detach_same(id)?;
            b.events.remove(pos);
            for e in &mut b.events {
                if e.parent_id == id {
                    e.parent_id.clear();
                    e.version += 1
                }
                let len = e.relations.len();
                e.relations.retain(|r| r.target != id);
                if len != e.relations.len() {
                    e.version += 1
                }
            }
        }
        "clock" => {
            let name = string(a, "name")?.trim();
            required(name, 48)?;
            let mode = string(a, "mode")?;
            if !matches!(mode, "date" | "day" | "custom" | "order" | "free") {
                return Err("时间体系无效".into());
            }
            let color = a["color"].as_str().unwrap_or_default().to_string();
            if !matches!(
                &*color,
                "" | "violet"
                    | "blue"
                    | "teal"
                    | "green"
                    | "amber"
                    | "orange"
                    | "rose"
                    | "pink"
                    | "slate"
            ) {
                return Err("INVALID_ARGUMENT: color".into());
            }
            let periods = serde_json::from_value::<Vec<String>>(
                a.get("periods").cloned().unwrap_or(json!([])),
            )
            .map_err(err)?;
            if periods.len() > 32
                || periods.iter().collect::<BTreeSet<_>>().len() != periods.len()
                || periods.iter().any(|s| required(s, 24).is_err())
            {
                return Err("请填写不重复的时段，最多 32 个，每个不超过 24 字".into());
            }
            if b.clocks.iter().any(|x| x.name == name && x.id != a["id"]) {
                return Err("时间线名称已存在".into());
            }
            if let Some(id) = a["id"].as_str() {
                let line = b
                    .clocks
                    .iter_mut()
                    .find(|t| t.id == id)
                    .ok_or("NOT_FOUND: timeline")?;
                line.name = name.into();
                line.mode = mode.into();
                if a.get("color").is_some() {
                    line.color = color
                }
                if a.get("periods").is_some() {
                    line.periods = periods
                }
                for e in b.events.iter().filter(|e| e.on(id)) {
                    e.validate(b)?;
                }
            } else {
                selected = uuid();
                b.clocks.push(Clock {
                    id: selected.clone(),
                    name: name.into(),
                    mode: mode.into(),
                    color,
                    periods,
                });
            }
        }
        "removeClock" => {
            let id = string(a, "id")?;
            if id == "main"
                || b.events.iter().any(|e| e.on(id))
                || b.pending.iter().any(|p| p.event.on(id))
            {
                return Err("仅可删除空的附加时间线".into());
            }
            b.clocks.retain(|t| t.id != id);
            b.views
                .retain(|v| v.filters.get("timelineId").is_none_or(|k| k != id));
        }
        "view" => {
            let name = string(a, "name")?.trim();
            required(name, 48)?;
            let filters = serde_json::from_value(a["filters"].clone()).map_err(err)?;
            b.views.push(View {
                id: uuid(),
                name: name.into(),
                filters,
            });
        }
        "removeView" => b.views.retain(|v| v.id != a["id"]),
        "directAnchors" => {
            b.direct_anchors = a["enabled"].as_bool().ok_or("INVALID_ARGUMENT: enabled")?
        }
        "acceptAnchors" | "rejectAnchors" => time::decide(c, b, a)?,
        "direct" => b.direct = a["enabled"].as_bool().ok_or("INVALID_ARGUMENT: enabled")?,
        _ => return Err("INVALID_ARGUMENT: action".into()),
    }
    Ok(selected)
}
fn display_times(e: &Event, times: &planning::SimultaneousTimes, v: &mut Value) {
    let resolved = times.view(e);
    v["schedules"] = json!(resolved.slots());
    if let Some(slots) = v["schedules"].as_array_mut() {
        for s in slots {
            if let Some(from) = times.from(e, s["timelineId"].as_str().unwrap_or_default()) {
                s["inheritedFrom"] = json!(from);
            }
        }
    }
    if times.from(e, &e.timeline_id).is_some() {
        v["start"] = json!(resolved.start);
        v["at"] = json!(resolved.at);
        v["sequence"] = json!(resolved.sequence);
    }
    if let Some(lines) = times.conflict_lines(e) {
        v["timeConflict"] = json!(true);
        v["timeConflictLines"] = json!(lines);
    }
}

// Run the same edit on a private board. Only timing fields can enter this
// path. It never calls Board::save or changes the project's revision.
fn preview_times(c: &Connection, revision: &str, event: &Value, detach: bool) -> Result<Value> {
    let mut b = Board::load(c)?;
    if doc::hash(&json!(b)) != revision {
        return Err(conflict());
    }
    let patch = json!({
        "eventId":string(event, "eventId")?, "expectedRevision":string(event, "expectedRevision")?,
        "schedules":event["schedules"], "relations":event["relations"], "progress":event["progress"]
    });
    apply(c, &mut b, &json!({"type":"save","event":patch,"detachSame":detach}))?;
    let times = planning::SimultaneousTimes::new(&b);
    let mut result = json!({});
    for e in &b.events {
        let mut row = json!({"relations":e.relations});
        display_times(e, &times, &mut row);
        result[&e.id] = row;
    }
    Ok(result)
}

#[tauri::command(async)]
pub(crate) fn preview_event_times(
    project_id: String,
    expected_revision: String,
    event: Value,
    detach_same: bool,
) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = store::open_read_only(&project_id)?;
    preview_times(&c, &expected_revision, &event, detach_same)
}

fn display(c: &Connection, b: &Board, selected: String) -> Result<Value> {
    let mut cache = Cache::default();
    let mut result = json!(b);
    result["revision"] = json!(doc::hash(&result));
    result["selected"] = json!(selected);
    // A 1.8 board could contain both "same" and "before". Keep it
    // accessible for repair without relaxing validation for new writes.
    let ordered = b.ordered().unwrap_or_else(|err| {
        result["orderWarning"] = json!(err);
        b.events.iter().collect()
    });
    let mut orders = BTreeMap::new();
    for clock in &b.clocks {
        orders.insert(
            &clock.id,
            b.line_order(&clock.id)
                .unwrap_or_else(|err| {
                    result["orderWarning"] = json!(err);
                    b.events.iter().filter(|e| e.on(&clock.id)).collect()
                })
                .into_iter()
                .map(|e| &e.id)
                .collect::<Vec<_>>(),
        );
    }
    result["lineOrder"] = json!(orders);
    result["projectType"] = json!(memory::Profile::load(c)?.project_type);
    let times = planning::SimultaneousTimes::new(b);
    let pending_times = planning::SimultaneousTimes::default();
    let mut row = |e: &Event, pending: bool| -> Result<Value> {
        let mut v = json!(e);
        v["revision"] = json!(e.revision());
        display_times(e, if pending { &pending_times } else { &times }, &mut v);
        if pending && e.violates_own_constraints(b) {
            v["timeConflict"] = json!(true);
        }
        v.as_object_mut().unwrap().remove("extraTimes");
        v.as_object_mut().unwrap().remove("moves");
        for (i, s) in e.sources.iter().enumerate() {
            let (state, position) = cache.state(c, s)?;
            v["sources"][i]["state"] = json!(state);
            v["sources"][i]["position"] = json!(position);
        }
        Ok(v)
    };
    result["events"] = Value::Array(
        ordered
            .into_iter()
            .map(|e| row(e, false))
            .collect::<Result<_>>()?,
    );
    result["pending"] = Value::Array(
        b.ordered_pending()
            .into_iter()
            .map(|p| Ok(json!({"id":p.id,"base":p.base,"event":row(&p.event, true)?})))
            .collect::<Result<_>>()?,
    );
    Ok(result)
}
#[tauri::command(async)]
pub(crate) fn project_timeline(project_id: String) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = store::open_database(&project_id)?;
    display(&c, &Board::load(&c)?, String::new())
}
#[tauri::command]
pub(crate) fn save_timeline(
    project_id: String,
    expected_revision: String,
    action: Value,
) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    if crate::cloud_sync::project_deleted(&project_id)? {
        return Err("NOT_FOUND: project".into());
    }
    let mut c = store::open_database(&project_id)?;
    let tx = c.transaction().map_err(err)?;
    let mut b = Board::load(&tx)?;
    if doc::hash(&json!(b)) != expected_revision {
        return Err(conflict());
    }
    let selected = apply(&tx, &mut b, &action)?;
    b.save(&tx)?;
    let result = display(&tx, &b, selected)?;
    tx.commit().map_err(err)?;
    Ok(result)
}
