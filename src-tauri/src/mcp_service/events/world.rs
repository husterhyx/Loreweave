//! Initial facts live on the project. A later transition belongs to exactly
//! one event, even if many clocks, text markers or plots refer to that event.
use super::*;
use crate::mcp_service::memory::context::{fits, tokens};
use sha2::{Digest, Sha256};

#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Change {
    pub(super) id: String,
    kind: String,
    subject: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    target: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    name: String,
    pub(super) value: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    reverse: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub(super) phase: String,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(super) ended: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) level: Option<f64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    note: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    properties: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    format: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    options: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    secret_id: String,
    // Only the authoring UI can deliberately publish a guarded value.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    reveal: bool,
}
impl Change {
    pub(super) fn settings(&self) -> impl Iterator<Item = &String> {
        std::iter::once(&self.subject).chain((self.kind == "relation").then_some(&self.target))
    }
    fn label(&self) -> &str {
        if self.ended {
            ""
        } else {
            &self.value
        }
    }
    pub(super) fn protected(&self) -> &str {
        if self.kind == "knowledge" {
            &self.target
        } else {
            &self.secret_id
        }
    }
    fn inherit_definition(&mut self, old: &Change) -> Result<()> {
        if !old.same_field(self) {
            return Err("INVALID_ARGUMENT: 变更对象请新建独立记录".into());
        }
        if self.kind == "attribute" {
            let format = if old.format.is_empty() {
                "text"
            } else {
                &old.format
            };
            if (!self.format.is_empty() && self.format != format)
                || (!self.options.is_empty() && self.options != old.options)
            {
                return Err(
                    "INVALID_ARGUMENT: 请沿用已有属性的类型和选项，可省略 format 与 options".into(),
                );
            }
            if self.format.is_empty() {
                self.format.clone_from(&old.format);
            }
            self.options.clone_from(&old.options);
        }
        Ok(())
    }
    fn same_field(&self, o: &Change) -> bool {
        self.subject == o.subject
            && self.kind == o.kind
            && self.target == o.target
            && self.name == o.name
    }
}
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Secret {
    id: String,
    title: String,
    content: String,
    setting_ids: Vec<String>,
    event_ids: Vec<String>,
}
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
struct Kind {
    name: String,
    reverse: String,
}
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
struct Suggestion {
    id: String,
    base: String,
    items: Vec<Change>,
}
#[derive(Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default, deny_unknown_fields)]
pub(super) struct World {
    pub(super) initial: Vec<Change>,
    secrets: Vec<Secret>,
    types: Vec<Kind>,
    views: Vec<Value>,
    pub(super) direct: bool,
    pending: Vec<Suggestion>,
}
impl World {
    pub(super) fn has_secret(&self, id: &str) -> bool { self.secrets.iter().any(|s| s.id == id) }
    pub(super) fn empty(&self) -> bool {
        self == &Self::default()
    }
    fn initial_hash(&self, items: &[Change]) -> String {
        let facts = self
            .initial
            .iter()
            .filter(|f| items.iter().any(|v| v.id == f.id))
            .collect::<Vec<_>>();
        let secrets = self
            .secrets
            .iter()
            .filter(|s| items.iter().any(|f| f.protected() == s.id))
            .collect::<Vec<_>>();
        doc::hash(&json!([facts, secrets]))
    }
}
pub(super) fn setting(c: &Connection, id: &str) -> Result<()> {
    if !c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM documents WHERE id=? AND kind='setting')",
            [id],
            |r| r.get::<_, bool>(0),
        )
        .map_err(err)?
    {
        return Err(format!("INVALID_ARGUMENT: 找不到设定 {id}"));
    }
    Ok(())
}
pub(super) fn phase(s: &str) -> u8 {
    match s {
        "before" => 0,
        "during" => 1,
        _ => 2,
    }
}
fn unpack<T: serde::de::DeserializeOwned>(v: &Value) -> Result<T> {
    serde_json::from_value(v.clone()).map_err(|e| format!("INVALID_ARGUMENT: {e}"))
}
fn existing(b: &Board) -> impl Iterator<Item = &Change> {
    b.world
        .initial
        .iter()
        .chain(b.events.iter().flat_map(|e| &e.changes))
}
// Resolve metadata by record identity, never by mutable story order.
fn guards(b: &Board) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    for f in existing(b).filter(|f| !f.secret_id.is_empty()) {
        map.entry(f.id.clone())
            .or_insert_with(|| f.secret_id.clone());
    }
    map
}
fn inherit_guard(f: &mut Change, guards: &BTreeMap<String, String>) {
    if !f.reveal && f.secret_id.is_empty() {
        if let Some(secret) = guards.get(&f.id) {
            f.secret_id.clone_from(secret)
        }
    }
}
// Earlier development builds allowed proposals and event rows to omit
// the guard of their initial record. Filter them on read, before approval.
pub(super) fn protect_legacy(b: &mut Board) {
    let mut initial = BTreeMap::new();
    for f in b.world.initial.iter().filter(|f| !f.secret_id.is_empty()) {
        initial.insert(f.id.clone(), f.secret_id.clone());
    }
    for f in b.events.iter_mut().flat_map(|e| &mut e.changes) {
        inherit_guard(f, &initial);
    }
    let all = guards(b);
    for f in b.pending.iter_mut().flat_map(|p| &mut p.event.changes) {
        inherit_guard(f, &all);
    }
    for f in b.world.pending.iter_mut().flat_map(|p| &mut p.items) {
        inherit_guard(f, &initial);
    }
}
pub(super) fn reject_reveal(list: &[Change]) -> Result<()> {
    if list.iter().any(|f| f.reveal) {
        return Err("INVALID_ARGUMENT: 请作者在关系中心解除保护".into());
    }
    Ok(())
}
pub(super) fn validate_changes(
    c: &Connection,
    b: &Board,
    list: &mut [Change],
    initial: bool,
) -> Result<()> {
    if list.is_empty() {
        return Ok(());
    }
    if list.len() > if initial { 10000 } else { 100 } {
        return Err("INVALID_ARGUMENT: 变化记录过多".into());
    }
    let mut keys = BTreeSet::new();
    let mut fields = BTreeMap::new();
    let mut identities = BTreeMap::new();
    let mut protection = guards(b);
    // Saving a different initial fact sends the complete initial list. A
    // secret introduced later must not rewrite an existing public baseline.
    if initial {
        for f in b.world.initial.iter().filter(|f| f.secret_id.is_empty()) {
            protection.remove(&f.id);
        }
    }
    for f in existing(b) {
        identities.entry(f.id.clone()).or_insert_with(|| f.clone());
        if f.kind != "relation" {
            fields.insert(
                (
                    f.kind.clone(),
                    f.subject.clone(),
                    f.name.clone(),
                    f.target.clone(),
                ),
                f.id.clone(),
            );
        }
    }
    for f in list.iter_mut() {
        if f.kind != "relation" {
            let k = (
                f.kind.clone(),
                f.subject.clone(),
                f.name.clone(),
                f.target.clone(),
            );
            if let Some(id) = fields.get(&k) {
                if f.id.is_empty() {
                    f.id = id.clone()
                } else if f.id != *id {
                    return Err("INVALID_ARGUMENT: 同名属性或知情记录请沿用原 ID".into());
                }
            }
            if f.id.is_empty() {
                f.id = uuid()
            }
            fields.insert(k, f.id.clone());
        }
        if f.id.is_empty() {
            f.id = uuid()
        }
        required(&f.id, 100)?;
        if let Some(old) = identities.get(&f.id) {
            f.inherit_definition(old)?;
        }
        if f.reveal && (f.kind == "knowledge" || !f.secret_id.is_empty()) {
            return Err("INVALID_ARGUMENT: 公开资料不能同时关联秘密".into());
        }
        if !f.secret_id.is_empty() {
            protection
                .entry(f.id.clone())
                .or_insert_with(|| f.secret_id.clone());
        }
        identities.entry(f.id.clone()).or_insert_with(|| f.clone());
        if initial {
            f.phase.clear();
            f.previous = None;
        } else if f.phase.is_empty() {
            f.phase = "after".into()
        }
        if !keys.insert((f.id.clone(), f.phase.clone()))
            || (initial && f.ended)
            || !matches!(f.phase.as_str(), "" | "before" | "during" | "after")
        {
            return Err("INVALID_ARGUMENT: 同一阶段不能重复改变同一记录".into());
        }
        if !f.ended {
            required(&f.value, 240)?
        }
        if f.value.chars().count() > 240
            || f.note.chars().count() > 1000
            || f.reverse.chars().count() > 48
            || f.properties.len() > 24
            || f.properties
                .iter()
                .any(|(k, v)| required(k, 48).is_err() || v.chars().count() > 240)
            || f.previous.as_ref().is_some_and(|s| s.chars().count() > 240)
            || f.options.len() > 60
            || f.options.iter().any(|s| required(s, 120).is_err())
        {
            return Err("INVALID_ARGUMENT: 设定变化内容过长".into());
        }
        for id in f.settings() {
            setting(c, id)?
        }
        match f.kind.as_str() {
            "relation" if f.target != f.subject && f.name.is_empty() => {
                if !f.ended {
                    required(&f.value, 48)?
                }
            }
            "attribute" if f.target.is_empty() => {
                required(&f.name, 48)?;
                if !f.ended
                    && !match f.format.as_str() {
                        "" | "text" => true,
                        "number" => f.value.parse::<f64>().is_ok_and(f64::is_finite),
                        "boolean" => matches!(f.value.as_str(), "是" | "否"),
                        "choice" => f.options.contains(&f.value),
                        _ => false,
                    }
                {
                    return Err("INVALID_ARGUMENT: 属性值与类型不匹配".into());
                }
            }
            "knowledge"
                if f.name.is_empty()
                    && (f.ended || matches!(f.value.as_str(), "知情" | "线索")) =>
            {
                DocumentRole::Participant.check(c, "subject", &f.subject)?;
            }
            _ => return Err("INVALID_ARGUMENT: 请核对变化类型、主体和对象".into()),
        }
        if (f.kind == "knowledge" || !f.secret_id.is_empty())
            && !b.world.secrets.iter().any(|s| s.id == f.protected())
        {
            return Err("INVALID_ARGUMENT: 找不到对应秘密".into());
        }
    }
    // Resolve after the whole batch so phase order in the request cannot bypass a guard.
    for f in list {
        inherit_guard(f, &protection);
    }
    Ok(())
}
pub(super) fn merge(list: &mut Vec<Change>, items: Vec<Change>) {
    for mut item in items {
        if let Some(slot) = list
            .iter_mut()
            .find(|x| x.id == item.id && x.phase == item.phase)
        {
            // Omitting a guard on an existing slot must not publish it.
            // Only an explicit author edit can lift the protection.
            if item.secret_id.is_empty() {
                item.secret_id.clone_from(&slot.secret_id);
            }
            *slot = item
        } else {
            list.push(item)
        }
    }
}
pub(super) fn edit(c: &Connection, b: &mut Board, a: &Value) -> Result<String> {
    if let Some(row) = a.get("secret") {
        let s: Secret = unpack(row)?;
        required(&s.id, 100)?;
        required(&s.title, 100)?;
        required(&s.content, 4000)?;
        for id in &s.setting_ids {
            setting(c, id)?
        }
        if s.event_ids.iter().any(|id| b.get(id).is_none()) {
            return Err("INVALID_ARGUMENT: eventId".into());
        }
        b.world.secrets.retain(|v| v.id != s.id);
        b.world.secrets.push(s);
    }
    if let Some(v) = a.get("initial") {
        let mut items: Vec<Change> = unpack(v)?;
        validate_changes(c, b, &mut items, true)?;
        b.world.initial = items;
    }
    if let Some(id) = a["removeSecret"].as_str() {
        if existing(b)
            .chain(b.pending.iter().flat_map(|p| &p.event.changes))
            .chain(b.world.pending.iter().flat_map(|s| &s.items))
            .any(|f| f.protected() == id)
        {
            return Err("请先移除关联的资料、知情变化与候选".into());
        }
        b.world.secrets.retain(|s| s.id != id);
    }
    if let Some(v) = a.get("types") {
        let kinds: Vec<Kind> = unpack(v)?;
        let mut names = BTreeSet::new();
        for k in &kinds {
            required(&k.name, 48)?;
            if !names.insert(k.name.trim()) || k.reverse.chars().count() > 48 {
                return Err("关系类型重名或反向称谓过长".into());
            }
        }
        b.world.types = kinds;
    }
    if let Some(v) = a.get("views") {
        if v.to_string().len() > 1_000_000 {
            return Err("保存视图过多，请先整理".into());
        }
        b.world.views = unpack(v)?;
    }
    if let Some(d) = a["direct"].as_bool() {
        b.world.direct = d
    }
    if let Some(id) = a["proposalId"].as_str() {
        let pos = b
            .world
            .pending
            .iter()
            .position(|p| p.id == id)
            .ok_or("NOT_FOUND: proposal")?;
        let mut p = b.world.pending.remove(pos);
        if a["accept"] == true {
            if p.base != b.world.initial_hash(&p.items) {
                return Err(conflict());
            }
            validate_changes(c, b, &mut p.items, true)?;
            merge(&mut b.world.initial, p.items);
        }
    }
    Ok(String::new())
}
pub(in crate::mcp_service) fn propose(c: &Connection, a: &Value, full: bool) -> Result<Value> {
    let mut b = Board::load(c)?;
    let mut items: Vec<Change> = unpack(&a["items"])?;
    let event = a["eventId"].as_str();
    reject_reveal(&items)?;
    validate_changes(c, &b, &mut items, event.is_none())?;
    let ids = items.iter().map(|i| &i.id).collect::<Vec<_>>();
    let mut result = json!({"ids":ids});
    if let Some(id) = event {
        let e = b.get(id).ok_or("INVALID_ARGUMENT: eventId")?;
        let changes = items;
        let out = super::propose(
            c,
            &json!({"items":[{"eventId":id,"expectedRevision":e.revision(),"changes":changes}]}),
            full,
        )?;
        result
            .as_object_mut()
            .unwrap()
            .extend(out[0].as_object().unwrap().clone());
        return Ok(result);
    }
    if full && b.world.direct {
        merge(&mut b.world.initial, items);
        result["status"] = json!("confirmed");
    } else {
        let id = uuid();
        result["proposalId"] = json!(id);
        result["status"] = json!("candidate");
        b.world.pending.push(Suggestion {
            id,
            base: b.world.initial_hash(&items),
            items,
        });
    }
    b.save(c)?;
    Ok(result)
}

pub(in crate::mcp_service) fn schema(name: &str, p: &mut serde_json::Map<String, Value>) {
    let s = json!({"type":"string"});
    let phases = json!({"type":"string","enum":["before","during","after"]});
    if matches!(name, "propose_relations" | "propose_events") {
        let mut changes = json!({"type":"array","maxItems":100,"items":{"type":"object","additionalProperties":false,"required":["kind","subject","value"],"properties":{
            "id":s,"subject":s,"kind":{"type":"string","enum":["relation","attribute","knowledge"]},"target":s,"name":s,"value":s,"reverse":s,"ended":{"type":"boolean"},"level":{"type":"number"},"phase":phases,"note":s,"previous":s,"secretId":s,"properties":{"type":"object"},"format":s,"options":{"type":"array","items":s}
        }}});
        if name == "propose_events" {
            p.get_mut("items").unwrap()["items"]["properties"]["changes"] = changes;
            p.get_mut("items").unwrap()["items"]["properties"]["minor"] = json!({"type":"boolean"});
        } else {
            changes["minItems"] = json!(1);
            p.insert("items".into(), changes);
        }
    }
    for k in [
        "eventId",
        "timelineId",
        "compareEventId",
        "settingId",
        "viewerId",
        "knownDigest",
        "knownResultDigest",
    ] {
        p.entry(k).or_insert_with(|| s.clone());
    }
    if matches!(name, "get_relations" | "read_document") {
        p.insert("phase".into(), phases);
    }
    for k in [
        "includeSecrets",
        "includeHistory",
        "includeRelations",
        "includeChanges",
    ] {
        p.insert(k.into(), json!({"type":"boolean"}));
    }
    if name == "get_relations" {
        p.insert(
            "maxTokens".into(),
            json!({"type":"integer","minimum":500,"maximum":6000}),
        );
        p.insert("offset".into(), json!({"type":"integer","minimum":0}));
    }
}
#[derive(Default)]
struct State<'a> {
    // A key with no value has conflicting evidence. Do not expose either value.
    now: BTreeMap<&'a str, Option<(&'a Change, &'a str)>>,
    history: Vec<(&'a Change, &'a str)>,
    warnings: BTreeSet<&'a str>,
}
// A date and a relative day both sort chronologically on their own clock.
// Never compare a free-text date by its spelling.
fn calendar_day(mode: &str, value: &str) -> Option<i32> {
    match mode {
        "day" => value.parse().ok(),
        "date" if valid_date(value) => value.replace('-', "").parse().ok(),
        _ => None,
    }
}

// On symbolic clocks, only a chain of explicit ordering constraints proves
// an interval has finished. Collapse simultaneous nodes before following it.
fn relative_order(events: &[&Event], groups: &[usize], anchor: usize) -> BTreeMap<usize, bool> {
    let index: BTreeMap<_, _> = events
        .iter()
        .enumerate()
        .map(|(i, e)| (e.id.as_str(), groups[i]))
        .collect();
    let mut prior = vec![vec![]; events.len()];
    let mut later = vec![vec![]; events.len()];
    for (i, e) in events.iter().enumerate() {
        for link in &e.relations {
            let Some(&other) = index.get(link.target.as_str()) else {
                continue;
            };
            let (a, b) = match link.kind.as_str() {
                "before" => (groups[i], other),
                "after" => (other, groups[i]),
                _ => continue,
            };
            prior[b].push(a);
            later[a].push(b);
        }
    }
    let mut order = BTreeMap::new();
    for (edges, earlier) in [(prior, true), (later, false)] {
        let mut todo = vec![groups[anchor]];
        while let Some(i) = todo.pop() {
            for &j in &edges[i] {
                if order.insert(j, earlier).is_none() {
                    todo.push(j);
                }
            }
        }
    }
    order
}
fn match_value(f: &Change, g: &Change) -> bool {
    f.ended == g.ended
        && f.value == g.value
        && f.reverse == g.reverse
        && f.level == g.level
        && f.properties == g.properties
        && f.secret_id == g.secret_id
}
fn resolve<'a>(b: &'a Board, points: &[Value]) -> Result<State<'a>> {
    let mut result = State::default();
    for f in &b.world.initial {
        result.now.insert(&f.id, Some((f, "")));
        result.history.push((f, ""))
    }
    if points.is_empty() {
        return Ok(result);
    }
    let times = planning::SimultaneousTimes::new(b);
    let mut recorded = BTreeSet::new();
    let mut evidence = BTreeMap::<&str, Option<(&Change, &str)>>::new();
    let mut absent = BTreeSet::new();
    let mut invalid = BTreeSet::new();
    for point in points {
        let line = string(point, "timelineId")?;
        let clock = b
            .clocks
            .iter()
            .find(|c| c.id == line)
            .ok_or("INVALID_ARGUMENT: timelineId")?;
        let events: Vec<_> = b
            .line_order(line)?
            .into_iter()
            .filter(|e| e.active())
            .collect();
        let groups = planning::clusters(&events);
        let anchor = point["eventId"]
            .as_str()
            .map(|id| {
                events
                    .iter()
                    .position(|e| e.id == id)
                    .ok_or("INVALID_ARGUMENT: eventId 与时间线不符")
            })
            .transpose()?;
        let cutoff = phase(point["phase"].as_str().unwrap_or("during"));
        let anchor_slot = anchor.and_then(|j| times.slot(events[j], line));
        let mut local = BTreeMap::<&str, Option<(&Change, &str)>>::new();
        let mut affected = BTreeSet::new();
        let mode = clock.mode.as_str();
        let dated = matches!(mode, "day" | "date");
        let at_end =
            cutoff == phase("after") && anchor_slot.as_ref().is_some_and(|s| !s.end.is_empty());
        let boundary = anchor_slot
            .as_ref()
            .map(|s| if at_end { &s.end } else { &s.start })
            .map(String::as_str)
            .or_else(|| point["value"].as_str())
            .unwrap_or("");
        let day = calendar_day(mode, boundary);
        // An end on the start date does not erase a known time or ordering
        // at the start. Only a different date can widen that boundary.
        let crosses_day = at_end
            && anchor_slot.as_ref().and_then(|s| calendar_day(mode, &s.start)) != day;
        let mut precedence = None;
        // Sort the changes themselves. Start order remains the tie breaker,
        // and only changes at the same effective date, group and phase compete.
        let mut batch = BTreeMap::new();
        for (i, e) in events.iter().enumerate() {
            if e.changes.is_empty() {
                continue;
            }
            let s = times.slot(e, line).unwrap();
            if s.waiting() {
                continue;
            }
            let same = anchor.is_some_and(|j| groups[i] == groups[j]);
            // Simultaneous events share one start, but may have different ends.
            let start = if groups[i] == i {
                calendar_day(mode, &s.start)
            } else {
                times
                    .slot(events[groups[i]], line)
                    .and_then(|slot| calendar_day(mode, &slot.start))
            };
            let end = calendar_day(mode, &s.end);
            for f in &e.changes {
                let key = f.id.as_str();
                affected.insert(key);
                let ph = phase(&f.phase);
                if let Some(old) = result.now.get(key) {
                    local.entry(key).or_insert(*old);
                }
                if point["uncertain"] == true || times.conflict_on(e, line) {
                    invalid.insert(key);
                    continue;
                }
                let ends = ph == phase("after") && !s.end.is_empty();
                let effective = if ends { end } else { start };
                let included = if let Some(j) = anchor {
                    if i == j || same && (!ends || cutoff < phase("after")) {
                        ph <= cutoff
                    } else if dated && (ends || crosses_day) {
                        // An end date gives no precise time within that day.
                        let Some((a, b)) = effective.zip(day) else {
                            invalid.insert(key);
                            continue;
                        };
                        a < b || same && a == b && at_end && ends
                    } else if ends && matches!(mode, "free" | "custom") {
                        let order =
                            precedence.get_or_insert_with(|| relative_order(&events, &groups, j));
                        let Some(&earlier) = order.get(&groups[i]) else {
                            invalid.insert(key);
                            continue;
                        };
                        earlier
                    } else {
                        i < j
                    }
                } else if mode == "order" {
                    s.rank
                        .zip(boundary.parse().ok())
                        .is_some_and(|(a, b)| a < b)
                } else {
                    effective.zip(day).is_some_and(|(a, b)| {
                        a < b
                            || (a == b
                                && !ends
                                && !s.at.is_empty()
                                && point["detail"]
                                    .as_str()
                                    .is_some_and(|at| at.len() == 5 && s.at.as_str() < at))
                    })
                };
                if included {
                    batch
                        .entry((effective.unwrap_or(i32::MAX), groups[i], ph))
                        .or_insert_with(Vec::new)
                        .push((f, e.id.as_str()));
                }
            }
        }
        for ((_, _, ph), rows) in batch {
            let mut group = BTreeMap::<&str, Option<(&Change, &str)>>::new();
            for (f, eid) in rows {
                if recorded.insert((eid, &f.id, ph)) {
                    result.history.push((f, eid))
                }
                let key = f.id.as_str();
                let old = local
                    .get(key)
                    .copied()
                    .flatten()
                    .map_or("", |(v, _)| v.label());
                if f.previous.as_deref().is_some_and(|v| v != old)
                    || f.label() == old
                        && (f.ended
                            || local
                                .get(key)
                                .copied()
                                .flatten()
                                .is_some_and(|(v, _)| match_value(f, v)))
                {
                    result.warnings.insert(key);
                }
                group
                    .entry(key)
                    .and_modify(|v| {
                        if v.is_some_and(|(o, _)| !match_value(o, f)) {
                            invalid.insert(key);
                            *v = None
                        }
                    })
                    .or_insert(Some((f, eid)));
            }
            local.extend(group);
        }
        // An absent initial fact is different from a conflict. Evidence of a
        // creation on only one of two shared clocks is still inconsistent.
        for k in affected {
            if !local.contains_key(k) {
                if evidence.contains_key(k) {
                    invalid.insert(k);
                }
                absent.insert(k);
            } else if absent.contains(k) {
                invalid.insert(k);
            }
        }
        for (k, v) in local {
            evidence
                .entry(k)
                .and_modify(|prev| {
                    if !matches!((*prev,v),(Some((a,_)),Some((b,_))) if match_value(a,b)) {
                        *prev = None
                    }
                })
                .or_insert(v);
        }
    }
    for key in invalid {
        evidence.insert(key, None);
    }
    result.now.extend(evidence);
    Ok(result)
}
fn event_point(b: &Board, id: &str, line: Option<&str>, at: &str) -> Result<Value> {
    let e = b
        .get(id)
        .filter(|e| e.active())
        .ok_or("INVALID_ARGUMENT: eventId")?;
    let line = line.unwrap_or(&e.timeline_id);
    let times = planning::SimultaneousTimes::new(b);
    if times.view(e).slot(line).is_none_or(|s| s.waiting()) {
        return Err("INVALID_ARGUMENT: 此时间线没有可用安排".into());
    }
    Ok(
        json!({"eventId":id,"timelineId":line,"phase":at,"uncertain":times.conflict_on(e,line)}),
    )
}
fn points(b: &Board, args: &Value, time: &Value) -> Result<Vec<Value>> {
    if let Some(segments) = time["segments"].as_array() {
        if segments.len() != 1 {
            return Err("INVALID_ARGUMENT: 关系查询请选择单个时间位置".into());
        }
        return Ok(segments[0]["times"].as_array().cloned().unwrap_or_default());
    }
    let line = args["timelineId"].as_str();
    if line.is_some_and(|id| !b.clocks.iter().any(|c| c.id == id)) {
        return Err("INVALID_ARGUMENT: timelineId".into());
    }
    args["eventId"]
        .as_str()
        .map(|id| event_point(b, id, line, args["phase"].as_str().unwrap_or("after")))
        .transpose()
        .map(|v| v.into_iter().collect())
}
fn exposed(state: &State, f: &Change, args: &Value) -> bool {
    let secret = f.protected();
    if secret.is_empty() {
        return true;
    }
    if let Some(viewer) = args["viewerId"].as_str() {
        if f.kind == "knowledge" {
            return f.subject == viewer;
        }
        return knows(state, viewer, secret);
    }
    args["includeSecrets"] == true
}
fn knows(state: &State, viewer: &str, id: &str) -> bool {
    state.now.values().flatten().any(|(f, _)| {
        f.kind == "knowledge" && f.subject == viewer && f.target == id && f.label() == "知情"
    })
}
fn row(f: &Change, event: &str, focus: Option<&str>) -> Value {
    let mut v = json!(f);
    v.as_object_mut().unwrap().remove("previous");
    v.as_object_mut().unwrap().remove("reveal");
    if !event.is_empty() {
        v["eventId"] = json!(event)
    }
    if f.kind == "relation" && focus == Some(&f.target) {
        if !f.reverse.is_empty() {
            v["fromHere"] = json!(f.reverse)
        } else {
            v["incoming"] = json!(true)
        }
    }
    v
}
pub(in crate::mcp_service) fn rows(
    c: &Connection,
    b: &Board,
    args: &Value,
    time: &Value,
) -> Result<Vec<Value>> {
    let focus = args["settingId"].as_str();
    if let Some(id) = focus {
        setting(c, id)?
    }
    let viewer = args["viewerId"].as_str();
    if let Some(id) = viewer {
        DocumentRole::Participant.check(c, "viewerId", id)?
    }
    if args.get("phase").is_some() && args.get("eventId").is_none() {
        return Err("INVALID_ARGUMENT: phase requires eventId".into());
    }
    let at = points(b, args, time)?;
    if time["segments"][0].get("reason").is_some() || at.iter().any(|p| p.get("reason").is_some()) {
        // An unresolved explicit marker supersedes the previous time. There
        // is no valid event position from which to derive character state.
        return Ok(vec![]);
    }
    let state = resolve(b, &at)?;
    let mut out = vec![];
    let matches = |f: &Change| focus.is_none_or(|id| f.settings().any(|k| k == id));
    let other = args["compareEventId"]
        .as_str()
        .map(|id| {
            event_point(b, id, args["timelineId"].as_str(), "after").and_then(|p| resolve(b, &[p]))
        })
        .transpose()?;
    // A requested point without an active timeline has no known state.
    // Do not substitute the project's initial facts or compare against them.
    if !time.is_null() && at.is_empty() {
        return Ok(vec![]);
    }
    let mut keys = state.now.keys().copied().collect::<BTreeSet<_>>();
    if let Some(ref o) = other {
        keys.extend(o.now.keys())
    }
    for k in keys {
        let get = |s: &State| {
            s.now
                .get(k)
                .copied()
                .flatten()
                .filter(|(f, _)| !f.ended && matches(f) && exposed(s, f, args))
                .map(|(f, e)| row(f, e, focus))
        };
        // An unresolved value differs from an ended or absent fact. Only
        // advertise conflicts visible to this viewer, including on both sides.
        let unresolved = |s: &State| {
            s.now.get(k) == Some(&None)
                && existing(b).any(|f| f.id == k && matches(f) && exposed(s, f, args))
        };
        let before = get(&state);
        if let Some(ref o) = other {
            let after = get(o);
            let (left, right) = (unresolved(&state), unresolved(o));
            if left || right {
                let side = |unknown: bool, value: Option<Value>| {
                    if unknown {
                        json!({"needsReview":true})
                    } else {
                        value.unwrap_or(Value::Null)
                    }
                };
                out.push(json!({"id":k,"needsReview":true,"before":side(left,before),"after":side(right,after)}));
                continue;
            }
            let equal = state
                .now
                .get(k)
                .copied()
                .flatten()
                .zip(o.now.get(k).copied().flatten())
                .is_some_and(|((a, _), (b, _))| match_value(a, b));
            if before != after && !(before.is_some() && after.is_some() && equal) {
                out.push(json!({"id":k,"before":before,"after":after}))
            }
        } else if let Some(mut v) = before {
            if state.warnings.contains(k) {
                v["needsReview"] = json!(true)
            }
            out.push(v)
        } else if unresolved(&state) {
            out.push(json!({"id":k,"needsReview":true}))
        }
    }
    if args["includeHistory"] == true {
        for (f, id) in &state.history {
            if matches(f) && exposed(&state, f, args) && state.now.get(f.id.as_str()) != Some(&None)
            {
                out.push(json!({"history":row(f,id,focus)}))
            }
        }
    }
    if args["includeSecrets"] == true {
        for s in &b.world.secrets {
            if viewer.is_none_or(|v| knows(&state, v, &s.id))
                && focus.is_none_or(|id| {
                    s.setting_ids.iter().any(|k| k == id)
                        || state
                            .now
                            .values()
                            .flatten()
                            .any(|(f, _)| f.protected() == s.id && matches(f))
                })
            {
                out.push(json!({"secretId":s.id,"title":s.title,"content":s.content}))
            }
        }
    }
    Ok(out)
}
pub(in crate::mcp_service) fn read(c: &Connection, a: &Value) -> Result<Value> {
    if a.get("compareRoutes").is_some(){return super::branches::audit::query(c,a)}
    let dynamic = a.get("eventId").is_some() || a.get("compareEventId").is_some();
    let (b, route, time) = time::context(c, a, dynamic)?;
    let data = if route.as_ref().is_some_and(|r| r["routeRequired"] == true) {
        // Validate selectors even if the path is ambiguous. Use the complete
        // board only for validation, never return its merged values.
        let canonical = Board::load(c)?;
        rows(c, &canonical, a, &time)?;
        vec![]
    } else {
        rows(c, &b, a, &time)?
    };
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let budget = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let resolved = if time.is_null() {
        None
    } else {
        Some(
            time["segments"][0]["times"]
                .as_array()
                .is_some_and(|v| !v.is_empty() && v.iter().all(|p| p.get("reason").is_none())),
        )
    };
    // Hash the complete, permission-filtered sequence, before pagination.
    let mut hasher = Sha256::new();
    serde_json::to_writer(&mut hasher, &(resolved, &data, &route)).map_err(err)?;
    let result_digest = format!("{:x}", hasher.finalize());
    let mut out = json!({"items":[],"total":data.len(),"digest":"0".repeat(64),
        "resultDigest":"0".repeat(64),"estimatedTokens":9999});
    if let Some(v) = route {
        out["route"] = v;
    }
    if let Some(ok) = resolved {
        out["timeResolved"] = json!(ok);
    }
    for v in data.into_iter().skip(offset).take(100) {
        let items = out["items"].as_array_mut().unwrap();
        items.push(v);
        if !fits(&out, budget - 18) {
            out["items"].as_array_mut().unwrap().pop();
            break;
        }
    }
    let n = out["items"].as_array().unwrap().len();
    if offset + n < (out["total"].as_u64().unwrap() as usize) {
        if n == 0 {
            return Err("INVALID_ARGUMENT: increase maxTokens".into());
        }
        out["nextOffset"] = json!(offset + n);
    }
    let digest = doc::hash(&out);
    let scope = if a.get("knownResultDigest").is_some() {
        (a["knownResultDigest"] == result_digest).then_some("result")
    } else {
        (a["knownDigest"] == digest).then_some("page")
    };
    if let Some(scope) = scope {
        let mut same =
            json!({"unchanged":true,"scope":scope,"digest":digest,"resultDigest":result_digest});
        if let Some(v) = out.get("route") {
            same["route"] = v.clone()
        }
        if let Some(ok) = resolved {
            same["timeResolved"] = json!(ok);
        }
        return Ok(same);
    }
    out["resultDigest"] = json!(result_digest);
    out["digest"] = json!(digest);
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    Ok(out)
}
pub(super) fn public_changes(e: &Event) -> Vec<Value> {
    e.changes
        .iter()
        .filter(|f| f.protected().is_empty())
        .map(|f| row(f, "", None))
        .collect()
}

// Only affected setting IDs, chapter references and clocks invalidate incremental reads.
// Never persist secret content in the checkpoint store.
pub(in crate::mcp_service) fn fingerprints(
    c: &Connection,
    b: &Board,
    t: &time::Index,
) -> Result<BTreeMap<String, String>> {
    let mut by_doc: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut lines: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut collect = |f: &Change, h: &str| {
        for key in f.settings() {
            by_doc.entry(key.clone()).or_default().push(h.into())
        }
        if let Some(s) = b.world.secrets.iter().find(|s| s.id == f.protected()) {
            for key in &s.setting_ids {
                by_doc.entry(key.clone()).or_default().push(h.into())
            }
        }
    };
    for f in &b.world.initial {
        collect(f, &doc::hash(&json!(f)))
    }
    let times = planning::SimultaneousTimes::new(b);
    for e in b
        .events
        .iter()
        .filter(|e| e.active() && !e.changes.is_empty())
    {
        let hash = doc::hash(&json!([
            e.id,
            e.changes,
            times.view(e).slots(),
            e.relations
        ]));
        for f in &e.changes {
            collect(f, &hash)
        }
        for s in e.slots() {
            lines.entry(s.timeline_id).or_default().push(hash.clone())
        }
    }
    for s in &b.world.secrets {
        let hash = doc::hash(&json!(s));
        for key in &s.setting_ids {
            by_doc.entry(key.clone()).or_default().push(hash.clone())
        }
        for f in existing(b).filter(|f| f.protected() == s.id) {
            for key in f.settings() {
                by_doc.entry(key.clone()).or_default().push(hash.clone())
            }
        }
    }
    if by_doc.is_empty() {
        return Ok(BTreeMap::new());
    }
    for e in b
        .events
        .iter()
        .filter(|e| e.active() && !e.changes.is_empty())
    {
        for id in e.docs() {
            by_doc.entry(id.clone()).or_default().push(e.revision())
        }
    }
    let line_map: BTreeMap<_, _> = lines
        .into_iter()
        .map(|(k, v)| (k, doc::hash(&json!(v))))
        .collect();
    let mut result: BTreeMap<_, _> = by_doc
        .into_iter()
        .map(|(k, v)| (k, doc::hash(&json!(v))))
        .collect();
    let mut query = c
        .prepare("SELECT id FROM documents WHERE kind='body'")
        .map_err(err)?;
    for id in query
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(err)?
    {
        let id = id.map_err(err)?;
        let mut hashes = vec![];
        if let Some(src) = Source::load(c, &id)? {
            for key in &src.links {
                if let Some(h) = result.get(key) {
                    hashes.push(h.clone())
                }
            }
        }
        for line in t.used_lines(&id) {
            if let Some(h) = line_map.get(line) {
                hashes.push(h.clone())
            }
        }
        if !hashes.is_empty() {
            hashes.extend(result.get(&id).cloned());
            result.insert(id, doc::hash(&json!(hashes)));
        }
    }
    Ok(result)
}

impl Board {
    pub(in crate::mcp_service) fn has_changes(&self) -> bool {
        !self.world.initial.is_empty()
            || !self.world.secrets.is_empty()
            || self.events.iter().any(|e| !e.changes.is_empty())
    }
}

pub(super) fn change_count(e: &Event) -> usize {
    e.changes
        .iter()
        .filter(|f| f.protected().is_empty())
        .count()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn story_event(id: &str, start: &str, end: &str) -> Event {
        Event {
            id: id.into(),
            timeline_id: "main".into(),
            start: start.into(),
            end: end.into(),
            ..Default::default()
        }
    }
    fn knowledge(stage: &str, ended: bool) -> Change {
        Change {
            id: "k".into(),
            kind: "knowledge".into(),
            subject: "sailor".into(),
            target: "bell".into(),
            value: if ended {
                String::new()
            } else {
                "知情".into()
            },
            ended,
            phase: stage.into(),
            ..Default::default()
        }
    }
    fn at<'a>(b: &'a Board, id: &str, stage: &str) -> State<'a> {
        let p = event_point(b, id, Some("main"), stage).unwrap();
        resolve(b, &[p]).unwrap()
    }

    #[test]
    fn phase_order_symbolic_intervals_use_either_direction_of_explicit_order() {
        for mode in ["free", "custom"] {
            let mut b = Board::default();
            b.clocks[0].mode = mode.into();
            b.world.initial.push(knowledge("before", false));
            let mut voyage = story_event("voyage", "启航日", "归港日");
            voyage.changes.push(knowledge("after", true));
            let mut home = story_event("home", "次年返乡", "");
            home.relations.push(Relation {
                kind: "after".into(),
                target: voyage.id.clone(),
            });
            b.events = vec![voyage, home];
            let ended = |b: &Board| {
                let state = at(b, "home", "after");
                assert!(state.now["k"].unwrap().0.ended);
                assert_eq!(state.history.len(), 2);
            };
            ended(&b);
            b.events[1].relations.clear();
            assert!(at(&b, "home", "after").now["k"].is_none());
            b.events[0].relations.push(Relation {
                kind: "before".into(),
                target: "home".into(),
            });
            ended(&b);
            // The order may be expressed through another pair of simultaneous nodes.
            b.events[0].relations[0].target = "arrival".into();
            let mut arrival = story_event("arrival", "归港日", "");
            arrival.relations.push(Relation {
                kind: "same".into(),
                target: "bell".into(),
            });
            let mut bell = story_event("bell", "归港日", "");
            bell.relations.push(Relation {
                kind: "before".into(),
                target: "home".into(),
            });
            b.events.extend([arrival, bell]);
            ended(&b);
        }
    }

    #[test]
    fn same_day_end_keeps_earlier_changes_without_including_the_rest_of_the_day() {
        for (mode, day) in [("day", "3"), ("date", "2026-12-03")] {
            for by_clock in [true, false] {
                for forget in [true, false] {
                    let mut board = Board::default();
                    board.clocks[0].mode = mode.into();
                    if forget {
                        board.world.initial.push(knowledge("before", false));
                    }
                    let mut morning = story_event("morning", day, "");
                    let mut dinner = story_event("dinner", day, day);
                    let mut late = story_event("late", day, "");
                    morning.changes.push(knowledge("after", forget));
                    late.changes.push(knowledge("after", !forget));
                    if by_clock {
                        morning.at = "09:00".into();
                        dinner.at = "18:00".into();
                        late.at = "21:00".into();
                    } else {
                        dinner.relations.push(Relation {
                            kind: "after".into(),
                            target: "morning".into(),
                        });
                        dinner.relations.push(Relation {
                            kind: "before".into(),
                            target: "late".into(),
                        });
                    }
                    board.events = vec![morning, dinner, late];
                    for stage in ["before", "during", "after"] {
                        let state = at(&board, "dinner", stage);
                        assert_eq!(knows(&state, "sailor", "bell"), !forget, "{mode} {stage}");
                        assert_eq!(state.now["k"].unwrap().1, "morning");
                    }
                }
            }
        }
    }

    #[test]
    fn phase_order_simultaneous_starts_do_not_merge_different_ends() {
        let mut b = Board::default();
        b.clocks[0].mode = "day".into();
        let mut voyage = story_event("voyage", "1", "10");
        voyage.relations.push(Relation {
            kind: "same".into(),
            target: "survey".into(),
        });
        voyage.changes.push(knowledge("after", true));
        let mut survey = story_event("survey", "1", "5");
        survey.changes.push(knowledge("after", false));
        b.events = vec![voyage, survey];
        assert!(knows(&at(&b, "survey", "after"), "sailor", "bell"));
        assert!(at(&b, "voyage", "after").now["k"].unwrap().0.ended);
        b.events[1].end = "10".into();
        assert!(at(&b, "voyage", "after").now["k"].is_none());
    }

    #[test]
    fn phase_order_nested_events_and_end_transitions_follow_effective_day() {
        for (mode, a, b, c, d, e) in [
            ("day", "1", "3", "5", "10", "11"),
            (
                "date",
                "2026-01-25",
                "2026-01-27",
                "2026-01-29",
                "2026-02-03",
                "2026-02-04",
            ),
        ] {
            let mut board = Board::default();
            board.clocks[0].mode = mode.into();
            let mut voyage = story_event("voyage", a, d);
            let mut port = story_event("port", b, "");
            let mut forget = knowledge("after", true);
            forget.previous = Some("知情".into());
            voyage.changes.push(forget.clone());
            port.changes.push(knowledge("after", false));
            board.events = vec![voyage, port, story_event("home", e, "")];
            assert!(knows(&at(&board, "port", "after"), "sailor", "bell"));
            for state in [
                at(&board, "voyage", "after"),
                at(&board, "home", "before"),
                resolve(&board, &[json!({"timelineId":"main","value":e})]).unwrap(),
            ] {
                assert!(state.now["k"].unwrap().0.ended);
                assert!(state.warnings.is_empty());
                assert_eq!(
                    state.history.iter().map(|(_, id)| *id).collect::<Vec<_>>(),
                    ["port", "voyage"]
                );
            }
            board.world.initial.push(knowledge("before", false));
            board.events[0].changes.clear();
            board.events[1].end = c.into();
            board.events[1].changes = vec![forget];
            assert!(at(&board, "voyage", "after").now["k"].unwrap().0.ended);
            assert!(knows(&at(&board, "voyage", "during"), "sailor", "bell"));
        }
    }

    #[test]
    fn phase_order_manual_and_anchored_dates_agree_inside_an_interval() {
        for (mode, start, mid, end) in [
            ("day", "1", "3", "10"),
            ("date", "2026-01-30", "2026-02-01", "2026-02-08"),
        ] {
            for stage in ["before", "during", "after"] {
                let mut b = Board::default();
                b.clocks[0].mode = mode.into();
                b.world.initial.push(knowledge("before", false));
                let mut voyage = story_event("voyage", start, end);
                voyage.changes.push(knowledge(stage, true));
                b.events = vec![voyage, story_event("port", mid, "")];
                let manual = resolve(&b, &[json!({"timelineId":"main","value":mid})]).unwrap();
                assert_eq!(knows(&manual, "sailor", "bell"), stage == "after");
                assert_eq!(
                    knows(&at(&b, "port", "after"), "sailor", "bell"),
                    stage == "after"
                );
            }
        }
    }

    #[test]
    fn interval_knowledge_waits_for_the_end_at_other_anchors() {
        for (mode, start, end, middle, later) in [
            ("day", "1", "10", "3", "11"),
            (
                "date",
                "2026-01-28",
                "2026-02-02",
                "2026-01-30",
                "2026-02-03",
            ),
        ] {
            let mut b = Board::default();
            b.clocks[0].mode = mode.into();
            let event = |id: &str, day: &str| Event {
                id: id.into(),
                timeline_id: "main".into(),
                start: day.into(),
                ..Default::default()
            };
            let mut research = event("survey", start);
            research.end = end.into();
            for stage in ["during", "after"] {
                research.changes.push(Change {
                    id: stage.into(),
                    kind: "knowledge".into(),
                    subject: "sailor".into(),
                    target: stage.into(),
                    value: "知情".into(),
                    phase: stage.into(),
                    ..Default::default()
                });
            }
            b.events = vec![
                research,
                event("port", middle),
                event("last-day", end),
                event("home", later),
            ];
            let known = |at: &str, phase: &str, secret: &str| {
                let point = event_point(&b, at, Some("main"), phase).unwrap();
                knows(&resolve(&b, &[point]).unwrap(), "sailor", secret)
            };
            for phase in ["before", "during", "after"] {
                assert!(!known("port", phase, "after"), "{mode} {phase}");
                assert!(!known("last-day", phase, "after"));
            }
            assert!(known("port", "after", "during"));
            assert!(!known("survey", "during", "after"));
            assert!(known("survey", "after", "after"));
            assert!(known("home", "before", "after"));
        }
    }

    #[test]
    fn shared_records_do_not_leak_into_earlier_or_disputed_views() {
        let mut b = Board::default();
        b.clocks[0].mode = "day".into();
        b.clocks.push(Clock {
            id: "away".into(),
            ..b.clocks[0].clone()
        });
        let f = Change {
            id: "state".into(),
            kind: "attribute".into(),
            subject: "he".into(),
            name: "身份".into(),
            value: "引航员".into(),
            phase: "after".into(),
            ..Default::default()
        };
        b.events.push(Event {
            id: "first".into(),
            timeline_id: "main".into(),
            start: "8".into(),
            extra_times: vec![Slot {
                timeline_id: "away".into(),
                start: "3".into(),
                ..Default::default()
            }],
            changes: vec![f.clone()],
            ..Default::default()
        });
        let point = json!({"timelineId":"main","value":"9"});
        let early = json!({"timelineId":"away","value":"2"});
        assert!(resolve(&b, std::slice::from_ref(&early))
            .unwrap()
            .now
            .is_empty());
        assert!(resolve(&b, &[point.clone(), early]).unwrap().now["state"].is_none());
        let both = resolve(
            &b,
            &[point.clone(), json!({"timelineId":"away","value":"4"})],
        )
        .unwrap();
        assert_eq!(both.history.len(), 1);
        assert_eq!(both.now["state"].unwrap().0.value, "引航员");
        let mut second = b.events[0].clone();
        second.id = "second".into();
        second.changes[0].value = "守灯人".into();
        second.relations.push(Relation {
            kind: "same".into(),
            target: "first".into(),
        });
        b.events.push(second);
        assert!(resolve(&b, &[point]).unwrap().now["state"].is_none());
    }
}
