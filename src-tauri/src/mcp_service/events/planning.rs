//! One event owns its content. A clock owns only a position and a local date.
//! Keep the first slot in the legacy fields so old event revisions remain valid.
use super::*;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub(super) struct Slot {
    pub timeline_id: String,
    pub start: String,
    pub end: String,
    pub duration: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rank: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sequence: Option<i64>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub position: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub relative_to: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Plot {
    pub id: String,
    pub name: String,
    pub color: String,
    pub description: String,
    pub group: String,
}

impl Slot {
    pub fn waiting(&self) -> bool {
        self.start.is_empty()
            && self.rank.is_none()
            && self.sequence.is_none()
            && self.position.is_empty()
    }
    pub(super) fn validate(&self, c: &Clock) -> Result<()> {
        if [&self.start, &self.end, &self.duration]
            .iter()
            .any(|s| s.chars().count() > 120)
            || self
                .rank
                .is_some_and(|r| r.unsigned_abs() > 9_007_199_254_740_991)
        {
            return Err("时间、时长或序号超出范围".into());
        }
        if !self.at.is_empty()
            && (self.start.is_empty()
                || self.at.len() != 5
                || self.at.as_bytes()[2] != b':'
                || !self
                    .at
                    .bytes()
                    .enumerate()
                    .all(|(i, x)| i == 2 || x.is_ascii_digit())
                || &self.at[..2] >= "24"
                || &self.at[3..] >= "60")
        {
            return Err("请先填写开始时间，时刻使用 HH:mm".into());
        }
        for s in [&self.start, &self.end]
            .into_iter()
            .filter(|s| !s.is_empty())
        {
            match c.mode.as_str() {
                "date" if !valid_date(s) => return Err("请输入有效公历日期 YYYY-MM-DD".into()),
                "day" if s.parse::<i32>().is_err() => return Err("相对天数请填写整数".into()),
                _ => {}
            }
        }
        if !self.start.is_empty()
            && !self.end.is_empty()
            && ((c.mode == "date" && self.start > self.end)
                || (c.mode == "day"
                    && self.start.parse::<i32>().ok() > self.end.parse::<i32>().ok()))
        {
            return Err("结束时间早于开始时间".into());
        }
        Ok(())
    }
    fn compare(&self, other: &Slot, c: &Clock) -> Option<std::cmp::Ordering> {
        if self.start.is_empty() || other.start.is_empty() {
            return None;
        }
        let by_day = match c.mode.as_str() {
            "date" => self.start.cmp(&other.start),
            "day" => self
                .start
                .parse::<i32>()
                .ok()?
                .cmp(&other.start.parse::<i32>().ok()?),
            _ => return None,
        };
        Some(
            if by_day.is_eq() && !self.at.is_empty() && !other.at.is_empty() {
                self.at.cmp(&other.at)
            } else {
                by_day
            },
        )
    }

    fn violates(&self, kind: &str, other: &Slot, clock: &Clock) -> bool {
        let Some(cmp) = self.compare(other, clock) else {
            return false;
        };
        // Two dates on the same day can still be ordered unless both
        // specify the exact same time.
        let tied = cmp.is_eq() && !self.at.is_empty() && !other.at.is_empty();
        match kind {
            "before" => cmp.is_gt() || tied,
            "after" => cmp.is_lt() || tied,
            "same" => !cmp.is_eq(),
            _ => false,
        }
    }
}

impl Event {
    pub(super) fn on(&self, id: &str) -> bool {
        !id.is_empty()
            && (self.timeline_id == id || self.extra_times.iter().any(|s| s.timeline_id == id))
    }
    fn first(&self) -> Slot {
        Slot {
            timeline_id: self.timeline_id.clone(),
            start: self.start.clone(),
            end: self.end.clone(),
            duration: self.duration.clone(),
            at: self.at.clone(),
            rank: self.rank,
            sequence: self.sequence,
            ..Slot::default()
        }
    }
    pub(super) fn slot(&self, id: &str) -> Option<Slot> {
        if self.timeline_id == id && !id.is_empty() {
            Some(self.first())
        } else {
            self.extra_times
                .iter()
                .find(|s| s.timeline_id == id)
                .cloned()
        }
    }
    fn set_first(&mut self, s: Slot) {
        self.timeline_id = s.timeline_id;
        self.start = s.start;
        self.end = s.end;
        self.duration = s.duration;
        self.at = s.at;
        self.rank = s.rank;
        self.sequence = s.sequence;
    }
    pub(super) fn update_slot(&mut self, s: Slot) {
        if self.timeline_id == s.timeline_id {
            self.set_first(s)
        } else if let Some(p) = self
            .extra_times
            .iter_mut()
            .find(|p| p.timeline_id == s.timeline_id)
        {
            *p = s
        }
    }
    pub(super) fn slots(&self) -> Vec<Slot> {
        let mut slots: Vec<Slot> = (!self.timeline_id.is_empty())
            .then(|| self.first())
            .into_iter()
            .chain(self.extra_times.iter().cloned())
            .collect();
        for s in &mut slots {
            if let Some(m) = self.moves.iter().find(|m| m.timeline_id == s.timeline_id) {
                s.position.clone_from(&m.position);
                s.relative_to.clone_from(&m.relative_to);
            }
        }
        slots
    }
    // A blank draft may be joining a clock or changing group at the same
    // time as a move. Use its new edges in place of the saved event's edges.
    fn has_dated_peer(&self, b: &Board, line: &str) -> bool {
        if !self.active() {
            return false;
        }
        let mut members = vec![self];
        members.extend(b.events.iter().filter(|e| e.id != self.id && e.active() && e.on(line)));
        let groups = clusters(&members);
        members.iter().zip(&groups).skip(1).any(|(e, group)| {
            *group == groups[0] && e.slot(line).is_some_and(|s| !s.start.is_empty())
        })
    }
    pub(super) fn set_schedules(&mut self, b: &Board, mut slots: Vec<Slot>) -> Result<()> {
        for slot in &mut slots {
            let line = &slot.timeline_id;
            let clock = b
                .clocks
                .iter()
                .find(|c| c.id == *line)
                .ok_or("INVALID_ARGUMENT: schedules.timelineId")?;
            let old = self.slot(line);
            slot.sequence = old.as_ref().and_then(|s| s.sequence);
            slot.rank = old.as_ref().and_then(|s| s.rank);
            let is_date = matches!(&*clock.mode, "date" | "day");
            if is_date && slot.start.is_empty() {
                slot.sequence = None;
                slot.rank = None;
            }
            if !slot.relative_to.is_empty() && !matches!(slot.position.as_str(), "before" | "after")
            {
                return Err("INVALID_ARGUMENT: relativeTo 需要 before 或 after".into());
            }
            let inherited_move = is_date && slot.start.is_empty()
                && matches!(slot.position.as_str(), "first" | "last" | "before" | "after")
                && self.has_dated_peer(b, line);
            match slot.position.as_str() {
                "" => continue,
                "waiting" => {
                    slot.start.clear();
                    slot.end.clear();
                    slot.at.clear();
                    slot.sequence = None;
                    slot.rank = None;
                    slot.position.clear();
                    continue;
                }
                "before" | "after" => {
                    if let Some(peer) = b
                        .get(&slot.relative_to)
                        .filter(|e| e.id != self.id && e.slot(line).is_some_and(|s| s.waiting()))
                    {
                        if let Some(from) = SimultaneousTimes::new(b).from(peer, line) {
                            slot.relative_to = from.to_owned();
                        }
                    }
                    let target = b
                        .get(&slot.relative_to)
                        .filter(|e| e.id != self.id)
                        .and_then(|e| e.slot(line))
                        .filter(|p| !p.waiting())
                        .ok_or("INVALID_ARGUMENT: 请选择同线已安排的其他事件")?;
                    if is_date && slot.start.is_empty() && !inherited_move {
                        slot.start = target.start.clone();
                    }
                    if is_date && !inherited_move && slot.start != target.start {
                        return Err("请选择同一天的事件，或先调整日期".into());
                    }
                }
                "first" | "last" => {}
                _ => return Err("INVALID_ARGUMENT: schedules.position".into()),
            }
            if is_date && slot.start.is_empty() && !inherited_move {
                return Err("请先填写日期或天数".into());
            }
            self.moves.push(Slot {
                timeline_id: line.clone(),
                position: std::mem::take(&mut slot.position),
                relative_to: std::mem::take(&mut slot.relative_to),
                ..Default::default()
            });
        }
        let mut slots = slots.into_iter();
        self.set_first(slots.next().unwrap_or_default());
        self.extra_times = slots.collect();
        Ok(())
    }
    pub(super) fn validate_plan(&self, b: &Board) -> Result<()> {
        if self.place.chars().count() > 120 {
            return Err("地点超过 120 字".into());
        }
        if self.plot_ids.len() > 100
            || self.plot_ids.iter().collect::<BTreeSet<_>>().len() != self.plot_ids.len()
            || self
                .plot_ids
                .iter()
                .any(|id| !b.plots.iter().any(|p| &p.id == id))
        {
            return Err("INVALID_ARGUMENT: 剧情线不存在、重复或超过 100 条".into());
        }
        if self.timeline_id.is_empty()
            && (!self.extra_times.is_empty()
                || !self.first().waiting()
                || !self.end.is_empty()
                || !self.at.is_empty()
                || !self.duration.is_empty())
        {
            return Err("INVALID_ARGUMENT: 时间安排缺少所属时间线".into());
        }
        let mut seen = BTreeSet::new();
        for slot in self.slots() {
            let clock = b
                .clocks
                .iter()
                .find(|c| c.id == slot.timeline_id)
                .ok_or("NOT_FOUND: 时间线")?;
            slot.validate(clock)?;
            if !seen.insert(slot.timeline_id) {
                return Err("INVALID_ARGUMENT: 每条时间线只能安排一次".into());
            }
        }
        Ok(())
    }
    // Only used to validate a placement or an unconfirmed proposal. Saved
    // boards compute both endpoints together after resolving inheritance.
    pub(super) fn violates_own_constraints(&self, b: &Board) -> bool {
        self.relations.iter().any(|r| {
            let Some(target) = b.get(&r.target) else {
                return false;
            };
            self.slots().iter().any(|s| {
                let Some(t) = target.slot(&s.timeline_id) else {
                    return false;
                };
                let Some(c) = b.clocks.iter().find(|c| c.id == s.timeline_id) else {
                    return false;
                };
                s.violates(&r.kind, &t, c)
            })
        })
    }
}

// The directed graph describes story facts. A placement only changes the
// stable tie-break order. Simultaneous events form one vertex per clock.
pub(super) fn clusters(events: &[&Event]) -> Vec<usize> {
    let index: BTreeMap<_, _> = events.iter().enumerate().map(|(i, e)| (&e.id, i)).collect();
    let mut out: Vec<_> = (0..events.len()).collect();
    fn root(p: &mut [usize], mut i: usize) -> usize {
        while p[i] != i {
            p[i] = p[p[i]];
            i = p[i]
        }
        i
    }
    for (i, e) in events.iter().enumerate() {
        for r in e.relations.iter().filter(|r| r.kind == "same") {
            if let Some(&j) = index.get(&r.target) {
                let a = root(&mut out, i);
                let b = root(&mut out, j);
                out[a.max(b)] = a.min(b);
            }
        }
    }
    for i in 0..out.len() {
        out[i] = root(&mut out, i)
    }
    out
}

pub(super) type OrderKey = (
    usize,
    bool,
    Option<i64>,
    Option<u16>,
    bool,
    Option<i64>,
    usize,
);

impl Board {
    pub(super) fn line_order(&self, line: &str) -> Result<Vec<&Event>> {
        let events: Vec<_> = self.events.iter().filter(|e| e.on(line)).collect();
        Ok(self
            .chronological_order(&events, Some(line))?
            .into_iter()
            .map(|i| events[i])
            .collect())
    }

    pub(super) fn place(&mut self, id: &str, m: &Slot) -> Result<()> {
        let line = &m.timeline_id;
        let clock = self
            .clocks
            .iter()
            .find(|c| &c.id == line)
            .ok_or("NOT_FOUND: timeline")?;
        let dated = matches!(clock.mode.as_str(), "day" | "date");
        let event = self.get(id).ok_or("NOT_FOUND: event")?;
        if event.slot(line).is_some_and(|s| s.waiting()) {
            let times = SimultaneousTimes::new(self);
            if let Some(donor) = times.from(event, line) {
                // The donor is independently scheduled. Move its group so that
                // even the initiating follower keeps both date and sequence empty.
                return self.place(donor, m);
            }
            if dated || times.conflict_on(event, line) {
                return Err("同时事件存在时间冲突，请先核对时间再调整排序。".into());
            }
        }
        let order = self.line_order(line)?;
        let groups = clusters(&order);
        let src = order
            .iter()
            .position(|e| e.id == id)
            .ok_or("NOT_FOUND: event")?;
        let slot = order[src].slot(line).unwrap();
        let movable: BTreeSet<_> = order
            .iter()
            .enumerate()
            .filter(|(i, _)| groups[*i] == groups[src])
            .map(|(_, e)| e.id.clone())
            .collect();
        let mut rest = vec![];
        let mut positions = BTreeMap::new();
        for (i, e) in order.iter().enumerate() {
            if groups[i] == groups[src] {
                continue;
            }
            let s = e.slot(line).unwrap();
            if s.waiting() || dated && s.start != slot.start {
                continue;
            }
            rest.push((e.id.clone(), groups[i], s.sequence.or(s.rank)));
            positions.insert(&e.id, groups[i]);
        }
        let at = match m.position.as_str() {
            "first" => 0,
            "last" => rest.len(),
            "before" | "after" => {
                let g = positions
                    .get(&m.relative_to)
                    .ok_or("请选择同线、同日且不在本组的已安排事件")?;
                if m.position == "before" {
                    rest.iter().position(|v| v.1 == *g).unwrap()
                } else {
                    rest.iter().rposition(|v| v.1 == *g).unwrap() + 1
                }
            }
            _ => return Err("INVALID_ARGUMENT: position".into()),
        };
        let mut expected: Vec<_> = rest.iter().map(|v| v.0.clone()).collect();
        expected.insert(at, id.into());
        let key = |i: usize| rest.get(i).and_then(|v| v.2);
        let lo = at.checked_sub(1).and_then(key);
        let hi = key(at);
        let gap = 1024;
        let next = match (lo, hi) {
            (None, None) if rest.is_empty() => Some(gap),
            (Some(l), None) if at == rest.len() => l.checked_add(gap),
            (None, Some(h)) if at == 0 => h.checked_sub(gap),
            (Some(l), Some(h)) if l + 1 < h => Some(l + (h - l) / 2),
            _ => None,
        }
        .filter(|v| v.unsigned_abs() <= 9_007_199_254_740_991);
        let mut update = BTreeMap::new();
        if next.is_none() {
            // Only rebalance when there is no usable gap. Never rewrite the
            // legacy numeric time value used by old body anchors.
            for (i, (event, _, _)) in rest.iter().enumerate() {
                update.insert(event.clone(), (i + 1 + usize::from(i >= at)) as i64 * gap);
            }
        }
        for member in &movable {
            update.insert(member.clone(), next.unwrap_or((at + 1) as i64 * gap));
        }
        for e in &mut self.events {
            let Some(&seq) = update.get(&e.id) else {
                continue;
            };
            let mut local = e.slot(line).unwrap();
            // A blank peer follows the group dynamically, including after a move.
            if e.id != id && local.waiting() {
                continue;
            }
            if movable.contains(&e.id) && dated && e.id != id && local.start != slot.start {
                if !local.end.is_empty() {
                    return Err("同组事件有结束日期，请先核对时间范围或解除同时关系".into());
                }
                local.start.clone_from(&slot.start);
            }
            local.sequence = Some(seq);
            e.update_slot(local);
        }
        let ids: BTreeSet<_> = expected.iter().collect();
        let actual: Vec<_> = self
            .line_order(line)?
            .into_iter()
            .filter(|e| ids.contains(&e.id))
            .map(|e| &e.id)
            .collect();
        if actual != expected.iter().collect::<Vec<_>>()
            || self.events.iter().any(|e| {
                (movable.contains(&e.id) || e.relations.iter().any(|r| movable.contains(&r.target)))
                    && e.violates_own_constraints(self)
            })
        {
            return Err(
                "目标位置与已有先后关系或时刻冲突，请先核对时间或解除约束。未移动事件。".into(),
            );
        }
        Ok(())
    }
    // Removing the hub of a simultaneous group must not also separate its
    // other members. Only bridge previously connected components.
    pub(super) fn detach_same(&mut self, id: &str) -> Result<()> {
        let members = {
            let events: Vec<_> = self.events.iter().collect();
            let pos = events
                .iter()
                .position(|e| e.id == id)
                .ok_or("NOT_FOUND: event")?;
            let groups = clusters(&events);
            (0..events.len())
                .filter(|&i| i != pos && groups[i] == groups[pos])
                .collect::<Vec<_>>()
        };
        for e in &mut self.events {
            e.relations
                .retain(|r| r.kind != "same" || (e.id != id && r.target != id));
        }
        let groups = clusters(&self.events.iter().collect::<Vec<_>>());
        let mut representatives = BTreeMap::new();
        for i in members {
            let count = self.events[i].relations.len();
            let current = representatives.entry(groups[i]).or_insert((count, i));
            *current = (*current).min((count, i));
        }
        let mut reps: Vec<_> = representatives.into_values().collect();
        reps.sort_unstable();
        if let Some((_, hub)) = reps.pop() {
            let target = self.events[hub].id.clone();
            for (count, i) in reps {
                if count >= 50 {
                    return Err("同时事件关联过多，请先精简关系".into());
                }
                self.events[i].relations.push(Relation {
                    kind: "same".into(),
                    target: target.clone(),
                });
            }
        }
        Ok(())
    }
    pub(super) fn plan_action(&mut self, a: &Value) -> Result<String> {
        match string(a, "type")? {
            "plot" => {
                let id = a["id"].as_str().map_or_else(uuid, str::to_owned);
                let name = string(a, "name")?.trim().to_owned();
                required(&name, 48)?;
                if self.plots.iter().any(|p| p.name == name && p.id != id) {
                    return Err("剧情线名称已存在".into());
                }
                let color = a["color"].as_str().unwrap_or("violet").to_owned();
                let group = a["group"].as_str().unwrap_or("").trim().to_owned();
                let description = a["description"].as_str().unwrap_or("").trim().to_owned();
                if !matches!(
                    &*color,
                    "violet"
                        | "blue"
                        | "teal"
                        | "green"
                        | "amber"
                        | "orange"
                        | "rose"
                        | "pink"
                        | "slate"
                ) || group.chars().count() > 48
                    || description.chars().count() > 1000
                {
                    return Err("剧情线颜色、分组或简介无效".into());
                }
                let plot = Plot {
                    id: id.clone(),
                    name,
                    color,
                    group,
                    description,
                };
                if a.get("id").is_some() {
                    *self
                        .plots
                        .iter_mut()
                        .find(|p| p.id == id)
                        .ok_or("NOT_FOUND: plot")? = plot;
                } else {
                    self.plots.push(plot);
                }
                return Ok(id);
            }
            "removePlot" => {
                let id = string(a, "id")?;
                if self
                    .pending
                    .iter()
                    .any(|p| p.event.plot_ids.iter().any(|s| s == id))
                {
                    return Err("请先处理这条剧情线的候选事件".into());
                }
                self.plots.retain(|p| p.id != id);
                for e in &mut self.events {
                    e.plot_ids.retain(|k| k != id)
                }
                for v in &mut self.views {
                    if let Some(ids) = v.filters.get_mut("plots") {
                        *ids = ids
                            .split(',')
                            .filter(|s| *s != id)
                            .collect::<Vec<_>>()
                            .join(",");
                    }
                }
            }
            "batch" => {
                let ids: BTreeSet<String> =
                    serde_json::from_value(a["ids"].clone()).map_err(err)?;
                if ids.is_empty() || ids.iter().any(|id| self.get(id).is_none()) {
                    return Err("NOT_FOUND: event".into());
                }
                let target = string(a, "target")?;
                match string(a, "kind")? {
                    "plot" if self.plots.iter().any(|p| p.id == target) => {
                        for e in self.events.iter_mut().filter(|e| ids.contains(&e.id)) {
                            if !e.plot_ids.iter().any(|p| p == target) {
                                if e.plot_ids.len() >= 100 {
                                    return Err("该事件已关联 100 条剧情线".into());
                                }
                                e.plot_ids.push(target.to_owned());
                            }
                        }
                    }
                    "clock" if self.clocks.iter().any(|c| c.id == target) => {
                        for e in self
                            .events
                            .iter_mut()
                            .filter(|e| ids.contains(&e.id) && !e.on(target))
                        {
                            if e.timeline_id.is_empty() {
                                e.timeline_id = target.to_owned()
                            } else {
                                e.extra_times.push(Slot {
                                    timeline_id: target.to_owned(),
                                    ..Default::default()
                                })
                            }
                        }
                    }
                    _ => return Err("INVALID_ARGUMENT: 请选择已有时间线或剧情线".into()),
                }
            }
            "detachSame" => {
                let id = string(a, "id")?;
                self.detach_same(id)?;
                return Ok(id.to_owned());
            }
            _ => return Err("INVALID_ARGUMENT: action".into()),
        }
        Ok(String::new())
    }
}

// Resolve inheritance and conflicts for reads only. A broken constraint
// affects both endpoints on its clock, without changing either revision.
#[derive(Default)]
pub(super) struct SimultaneousTimes {
    inherited: BTreeMap<String, BTreeMap<String, (String, Slot)>>,
    conflicts: BTreeMap<String, BTreeSet<String>>,
}

impl SimultaneousTimes {
    pub(super) fn new(b: &Board) -> Self {
        let mut result = Self::resolve_groups(b);
        let ordered = |r: &Relation| matches!(r.kind.as_str(), "before" | "after");
        if !b.events.iter().any(|e| e.relations.iter().any(ordered)) {
            return result;
        }
        // Index once per board, rather than searching all incoming relations
        // for every event and every manuscript anchor.
        let active: BTreeMap<_, _> = b.events.iter()
            .filter(|e| e.active())
            .map(|e| (e.id.as_str(), e))
            .collect();
        let clocks: BTreeMap<_, _> = b.clocks.iter()
            .filter(|c| matches!(c.mode.as_str(), "day" | "date"))
            .map(|c| (c.id.as_str(), c))
            .collect();
        for owner in active.values() {
            if !owner.relations.iter().any(ordered) {
                continue;
            }
            for s in result.view(owner).slots() {
                let Some(clock) = clocks.get(s.timeline_id.as_str()) else { continue };
                for r in owner.relations.iter().filter(|r| ordered(r)) {
                    let Some(target) = active.get(r.target.as_str()) else { continue };
                    let Some(t) = result.slot(target, &s.timeline_id) else { continue };
                    if s.violates(&r.kind, &t, clock) {
                        result.mark(owner, clock);
                        result.mark(target, clock);
                    }
                }
            }
        }
        result
    }

    fn resolve_groups(b: &Board) -> Self {
        let mut result = Self::default();
        if !b
            .events
            .iter()
            .any(|e| e.relations.iter().any(|r| r.kind == "same"))
        {
            return result;
        }
        for clock in &b.clocks {
            let events: Vec<_> = b
                .events
                .iter()
                .filter(|e| e.active() && e.on(&clock.id))
                .collect();
            let groups = clusters(&events);
            let mut members: BTreeMap<usize, Vec<(&Event, Slot)>> = BTreeMap::new();
            for (e, g) in events.into_iter().zip(groups) {
                members
                    .entry(g)
                    .or_default()
                    .push((e, e.slot(&clock.id).unwrap()));
            }
            for group in members.values().filter(|g| g.len() > 1) {
                let Some((donor, source)) = group
                    .iter()
                    .filter(|(_, s)| !s.waiting())
                    .max_by_key(|(_, s)| (!s.start.is_empty(), !s.at.is_empty()))
                else {
                    continue;
                };
                if group
                    .iter()
                    .any(|(_, s)| s.violates("same", source, clock))
                {
                    for (e, _) in group {
                        result.mark(e, clock);
                    }
                    continue;
                }
                for (e, raw) in group {
                    if !raw.waiting() {
                        continue;
                    }
                    let mut local = raw.clone();
                    local.start.clone_from(&source.start);
                    local.at.clone_from(&source.at);
                    local.sequence = source.sequence.or(source.rank);
                    result
                        .inherited
                        .entry(e.id.clone())
                        .or_default()
                        .insert(clock.id.clone(), (donor.id.clone(), local));
                }
            }
        }
        result
    }
    fn mark(&mut self, e: &Event, clock: &Clock) {
        self.conflicts.entry(e.id.clone()).or_default().insert(clock.id.clone());
    }
    pub(super) fn conflict_lines(&self, e: &Event) -> Option<&BTreeSet<String>> {
        self.conflicts.get(&e.id)
    }
    pub(super) fn conflict(&self, e: &Event) -> bool {
        self.conflict_lines(e).is_some()
    }
    pub(super) fn conflict_on(&self, e: &Event, line: &str) -> bool {
        self.conflict_lines(e).is_some_and(|lines| lines.contains(line))
    }
    pub(super) fn slot(&self, e: &Event, line: &str) -> Option<Slot> {
        match self.inherited.get(&e.id).and_then(|lines| lines.get(line)) {
            Some((_, slot)) => Some(slot.clone()),
            None => e.slot(line),
        }
    }
    pub(super) fn view<'a>(&self, e: &'a Event) -> std::borrow::Cow<'a, Event> {
        let mut result = std::borrow::Cow::Borrowed(e);
        if let Some(lines) = self.inherited.get(&e.id) {
            for (_, s) in lines.values() {
                result.to_mut().update_slot(s.clone());
            }
        }
        result
    }
    pub(super) fn from(&self, e: &Event, line: &str) -> Option<&str> {
        self.inherited
            .get(&e.id)?
            .get(line)
            .map(|(id, _)| id.as_str())
    }
}

// An unchanged MCP read-back must not turn a derived time into a fixed one.
pub(super) fn restore_inheritance(b: &Board, old: Option<&Event>, input: &mut Value) -> Result<()> {
    let Some(rows) = input.as_array_mut() else {
        return Ok(());
    };
    let mut times = None;
    for row in rows {
        if row.get("inheritedFrom").is_none() {
            continue;
        }
        let e = old.ok_or("INVALID_ARGUMENT: inheritedFrom")?;
        let line = string(row, "timelineId")?;
        let resolved = times.get_or_insert_with(|| SimultaneousTimes::new(b));
        if resolved.from(e, line) != Some(string(row, "inheritedFrom")?) {
            return Err("INVALID_ARGUMENT: inheritedFrom 与当前同时组不符".into());
        }
        let slot = resolved.view(e).slot(line).unwrap();
        if row.get("start").is_some_and(|s| s != &slot.start)
            || row.get("at").is_some_and(|s| s != &slot.at)
            || row.get("position").is_some()
        {
            return Err("INVALID_ARGUMENT: 修改继承的时间前请移除 inheritedFrom".into());
        }
        let fields = row.as_object_mut().unwrap();
        for k in ["start", "at", "inheritedFrom"] {
            fields.remove(k);
        }
    }
    Ok(())
}

// Reuse the desktop validators. Only accept catalog edits, never the
// desktop action type, direct-write switches, deletion or approval actions.
pub(in crate::mcp_service) fn manage(c: &Connection, a: &Value, out: &mut Value) -> Result<()> {
    let (plot, create) = match string(a, "action")? {
        "createPlot" => (true, true),
        "updatePlot" => (true, false),
        "createTimeline" => (false, true),
        "updateTimeline" => (false, false),
        _ => return Err("INVALID_ARGUMENT: action".into()),
    };
    let mut b = Board::load(c)?;
    let (key, foreign) = if plot {
        ("plotId", ["timelineId", "mode", "periods"])
    } else {
        ("timelineId", ["plotId", "group", "description"])
    };
    if create && a.get(key).is_some() || foreign.iter().any(|k| a.get(k).is_some()) {
        return Err("INVALID_ARGUMENT: 参数与操作类型不匹配".into());
    }
    let mut patch = if create {
        if plot {
            json!({})
        } else {
            json!({"mode":"free"})
        }
    } else {
        let id = string(a, key)?;
        if plot {
            json!(b
                .plots
                .iter()
                .find(|p| p.id == id)
                .ok_or("NOT_FOUND: plotId")?)
        } else {
            json!(b
                .clocks
                .iter()
                .find(|c| c.id == id)
                .ok_or("NOT_FOUND: timelineId")?)
        }
    };
    patch["type"] = json!(if plot { "plot" } else { "clock" });
    let mut changed = false;
    for k in ["name", "color", "group", "description", "mode", "periods"] {
        if let Some(v) = a.get(k) {
            patch[k] = v.clone();
            changed = true
        }
    }
    if !changed || create && a.get("name").is_none() {
        return Err("INVALID_ARGUMENT: 需要名称或要修改的属性".into());
    }
    let selected = apply(c, &mut b, &patch)?;
    out[key] = if create {
        json!(selected)
    } else {
        a[key].clone()
    };
    b.save(c)
}
