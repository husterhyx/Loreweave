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
mod query;
pub(super) mod time;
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
    parent_id: String,
    importance: String,
    progress: String,
    relations: Vec<Relation>,
    sources: Vec<Anchor>,
    memory_ids: Vec<String>,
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
#[derive(Serialize, Deserialize)]
pub(super) struct Board {
    clocks: Vec<Clock>,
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
            clocks: vec![Clock {
                id: "main".into(),
                name: "故事时间".into(),
                mode: "free".into(),
                color: String::new(),
                periods: vec![],
            }],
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
        doc::hash(&json!(self))
    }
    fn docs(&self) -> impl Iterator<Item = &String> {
        self.document_ids
            .iter()
            .chain(self.sources.iter().map(|a| &a.document_id))
            .chain(self.participant_ids.iter().filter(|s| !s.is_empty()))
            .chain((!self.place_id.is_empty()).then_some(&self.place_id))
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
    // Compare explicit dates only within the same clock. A tie can still be ordered within a day.
    fn time_conflict(&self, board: &Board) -> bool {
        if self.start.is_empty() || self.relations.is_empty() {
            return false;
        }
        let Some(clock) = board.clocks.iter().find(|c| c.id == self.timeline_id) else {
            return false;
        };
        self.relations.iter().any(|r| {
            let Some(target) = board.get(&r.target) else {
                return false;
            };
            if target.timeline_id != self.timeline_id || target.start.is_empty() {
                return false;
            }
            let cmp = match clock.mode.as_str() {
                "date" => self.start.cmp(&target.start),
                "day" => self
                    .start
                    .parse::<i32>()
                    .ok()
                    .cmp(&target.start.parse::<i32>().ok()),
                _ => return false,
            };
            match r.kind.as_str() {
                "before" => cmp.is_gt(),
                "after" => cmp.is_lt(),
                "same" => !cmp.is_eq(),
                _ => false,
            }
        })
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
        let clock = b
            .clocks
            .iter()
            .find(|c| c.id == self.timeline_id)
            .ok_or("NOT_FOUND: 时间线")?;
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
        for s in [&self.start, &self.end, &self.duration, &self.place] {
            if s.chars().count() > 120 {
                return Err("时间、时长或地点超过 120 字".into());
            }
        }
        for s in [&self.start, &self.end]
            .into_iter()
            .filter(|s| !s.is_empty())
        {
            match clock.mode.as_str() {
                "date" if !valid_date(s) => return Err("请输入有效公历日期 YYYY-MM-DD".into()),
                "day" if s.parse::<i32>().is_err() => return Err("相对天数请填写整数".into()),
                _ => (),
            }
        }
        if !self.start.is_empty()
            && !self.end.is_empty()
            && ((clock.mode == "date" && self.start > self.end)
                || (clock.mode == "day"
                    && self.start.parse::<i32>().ok() > self.end.parse::<i32>().ok()))
        {
            return Err("结束时间早于开始时间".into());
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
        row.map_or_else(
            || Ok(Self::default()),
            |s| serde_json::from_str(&s).map_err(err),
        )
    }
    fn save(&self, c: &Connection) -> Result<()> {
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
        Ok(())
    }
    fn ordered(&self) -> Result<Vec<&Event>> {
        let events: Vec<_> = self.events.iter().collect();
        Ok(self
            .chronological_order(&events)?
            .into_iter()
            .map(|i| events[i])
            .collect())
    }

    // Mix in unchanged events so "before X" and "after X" still have a common
    // anchor. Keep alternatives for the same event as separate proposals.
    fn ordered_pending(&self) -> Vec<&Proposal> {
        if self.pending.len() < 2 {
            return self.pending.iter().collect();
        }
        let mut events: Vec<_> = self.pending.iter().map(|p| &p.event).collect();
        let replaced: BTreeSet<_> = events.iter().map(|e| &e.id).collect();
        events.extend(self.events.iter().filter(|e| !replaced.contains(&e.id)));
        // Mutually incompatible proposals must still be available for rejection.
        let order = self.chronological_order(&events).unwrap_or_else(|_| {
            let mut indices: Vec<_> = (0..self.pending.len()).collect();
            indices.sort_by_key(|&i| self.time_key(events[i], i));
            indices
        });
        order
            .into_iter()
            .filter_map(|i| self.pending.get(i))
            .collect()
    }
    fn time_key(
        &self,
        e: &Event,
        i: usize,
    ) -> (usize, bool, Option<i64>, bool, Option<i64>, usize) {
        let line = self
            .clocks
            .iter()
            .position(|t| t.id == e.timeline_id)
            .unwrap_or_default();
        let sort = match self.clocks.get(line).map(|c| c.mode.as_str()) {
            Some("date") => e.start.replace('-', "").parse().ok(),
            Some("day") => e.start.parse().ok(),
            _ => e.rank,
        };
        (line, sort.is_none(), sort, e.rank.is_none(), e.rank, i)
    }
    // Stable topological order. Parentage and temporal precedence are independent graphs.
    fn chronological_order(&self, events: &[&Event]) -> Result<Vec<usize>> {
        let idx: BTreeMap<_, _> = events
            .iter()
            .enumerate()
            .map(|(i, e)| (e.id.as_str(), i))
            .collect();
        let mut edges = vec![vec![]; events.len()];
        let mut incoming = vec![0; events.len()];
        let mut checked = BTreeSet::new();
        let mut keys = vec![];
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
            for r in &e.relations {
                let Some(&j) = idx.get(r.target.as_str()) else {
                    continue;
                };
                let (a, z) = match r.kind.as_str() {
                    "before" => (i, j),
                    "after" => (j, i),
                    _ => continue,
                };
                edges[a].push(z);
                incoming[z] += 1;
            }
            keys.push(self.time_key(e, i));
        }
        let mut ready: BTreeSet<_> = keys
            .iter()
            .copied()
            .filter(|k| incoming[k.5] == 0)
            .collect();
        let mut out = vec![];
        while let Some(k) = ready.pop_first() {
            out.push(k.5);
            for &j in &edges[k.5] {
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
    e.validate(b)?;
    Ok((e, base))
}

pub(super) fn propose(c: &Connection, a: &Value, full: bool) -> Result<Value> {
    let mut b = Board::load(c)?;
    let direct = full && b.direct;
    let mut out = vec![];
    for input in a["items"].as_array().ok_or("INVALID_ARGUMENT: items")? {
        let (e, base) = prepare(c, &b, input, false)?;
        if direct {
            let id = e.id.clone();
            b.put(e, &base)?;
            out.push(json!({"eventId":id,"revision":b.get(&id).unwrap().revision(),"status":"confirmed"}));
        } else {
            let id = uuid();
            out.push(json!({"eventId":e.id,"proposalId":id,"status":"candidate"}));
            b.pending.push(Proposal { id, base, event: e });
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
        "save" => {
            let (mut e, base) = prepare(c, b, &a["event"], true)?;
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
                selected = p.event.id.clone();
                b.put(p.event, &p.base)?;
            }
        }
        "delete" => {
            let id = string(a, "id")?;
            let pos = b
                .events
                .iter()
                .position(|e| e.id == id)
                .ok_or("NOT_FOUND: event")?;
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
                for e in b.events.iter().filter(|e| e.timeline_id == id) {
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
                || b.events.iter().any(|e| e.timeline_id == id)
                || b.pending.iter().any(|p| p.event.timeline_id == id)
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
fn display(c: &Connection, b: &Board, selected: String) -> Result<Value> {
    let mut cache = Cache::default();
    let mut result = json!(b);
    result["revision"] = json!(doc::hash(&result));
    result["selected"] = json!(selected);
    result["projectType"] = json!(memory::Profile::load(c)?.project_type);
    let mut row = |e: &Event| -> Result<Value> {
        let mut v = json!(e);
        v["revision"] = json!(e.revision());
        if e.time_conflict(b) {
            v["timeConflict"] = json!(true);
        }
        for (i, s) in e.sources.iter().enumerate() {
            let (state, position) = cache.state(c, s)?;
            v["sources"][i]["state"] = json!(state);
            v["sources"][i]["position"] = json!(position);
        }
        Ok(v)
    };
    result["events"] = Value::Array(
        b.ordered()?
            .into_iter()
            .map(&mut row)
            .collect::<Result<_>>()?,
    );
    result["pending"] = Value::Array(
        b.ordered_pending()
            .into_iter()
            .map(|p| Ok(json!({"id":p.id,"base":p.base,"event":row(&p.event)?})))
            .collect::<Result<_>>()?,
    );
    Ok(result)
}
#[tauri::command]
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
