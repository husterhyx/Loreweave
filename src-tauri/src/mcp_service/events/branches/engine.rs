use super::*;
use std::collections::VecDeque;
mod explain;

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Reached,
    Blocked,
    Unknown,
    Pending,
}
use Status::*;
fn yes(v: bool) -> Status {
    if v {
        Reached
    } else {
        Blocked
    }
}
fn combine(it: impl Iterator<Item = Status>, all: bool) -> Status {
    let mut result = yes(all);
    for s in it {
        if s == yes(!all) {
            return s;
        }
        if matches!(s, Unknown | Pending) {
            result = Unknown
        }
    }
    result
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Run {
    pub status: BTreeMap<String, Status>,
    pub reasons: BTreeMap<String, Vec<String>>,
    pub choices: Choices,
    pub events: BTreeMap<String, Status>,
    #[serde(skip)]
    pub(super) skipped_endings: BTreeSet<String>,
    order: Vec<String>,
    pub(super) unanswered: usize,
}
impl Run {
    pub(super) fn event_nodes<'a>(
        &'a self,
        story: &'a Story,
        event: &'a str,
    ) -> impl Iterator<Item = &'a str> {
        story
            .nodes
            .iter()
            .filter(move |n| n.event_id == event && self.status.get(&n.id) == Some(&Reached))
            .map(|n| n.id.as_str())
    }

    // Only active story links establish order. The graph's evaluation order
    // also sorts independent subplots and must not be used as story time.
    // Reached = already available, Blocked = later, absent = order unknown.
    pub(super) fn choices_at_event(&self, story: &Story, event: &str) -> BTreeMap<String, Status> {
        let mut parents = BTreeMap::<&str, Vec<&str>>::new();
        let mut children = BTreeMap::<&str, Vec<&str>>::new();
        for edge in &story.links {
            if self.status.get(&edge.to) == Some(&Reached) && self.link(edge) == Reached {
                parents.entry(&edge.to).or_default().push(&edge.from);
                children.entry(&edge.from).or_default().push(&edge.to);
            }
        }
        let mut result: Option<BTreeMap<String, Status>> = None;
        for node in self.event_nodes(story, event) {
            let mut order = BTreeMap::new();
            for (links, status) in [(&parents, Reached), (&children, Blocked)] {
                let mut stack = vec![node];
                while let Some(id) = stack.pop() {
                    for &next in links.get(id).into_iter().flatten() {
                        if order.insert(next.to_owned(), status).is_none() {
                            stack.push(next);
                        }
                    }
                }
            }
            // If more than one occurrence is reachable, only keep positions
            // that are on the same side of every occurrence.
            if let Some(common) = &mut result {
                common.retain(|id, status| order.get(id) == Some(status));
                if common.is_empty() {
                    break;
                }
            } else {
                result = Some(order);
            }
        }
        result.unwrap_or_default()
    }

    // Blocked endings belong to other paths. An unresolved ending on this
    // path cannot establish that the reader reached the end of the story.
    pub(super) fn unresolved_endings<'a>(
        &'a self,
        story: &'a Story,
    ) -> impl Iterator<Item = &'a Node> {
        story.nodes.iter().filter(|node| {
            node.kind == "ending" && matches!(self.status.get(&node.id), Some(Unknown | Pending))
        })
    }

    pub fn includes(&self, id: &str) -> bool {
        self.events.get(id).is_none_or(|s| *s == Reached)
    }
    pub(super) fn incomplete(&self, story: &Story) -> bool {
        self.unanswered > 0
            || self.events.values().any(|s| matches!(s, Unknown | Pending))
            || self.unresolved_endings(story).next().is_some()
    }
    pub fn summary(&self, story: &Story, id: Option<&str>) -> Value {
        let mut info = json!({"routeId":id,"unanswered":self.unanswered,"unknown":self.status.values().filter(|s|**s==Unknown).count(),
            "pending":self.status.values().filter(|s|**s==Pending).count()});
        if self.incomplete(story) {
            info["incomplete"] = json!(true);
        }
        info
    }
    pub(super) fn choice(&self, node: &str, option: &str) -> Status {
        match self.status[node] {
            Reached => self.choices.get(node).map_or(Unknown, |v| yes(v == option)),
            Blocked => Blocked,
            _ => Unknown,
        }
    }
    fn link(&self, e: &Link) -> Status {
        if e.option_id.is_empty() {
            self.status[&e.from]
        } else {
            self.choice(&e.from, &e.option_id)
        }
    }
}
pub(super) struct Graph<'a> {
    b: &'a Board,
    nodes: BTreeMap<&'a str, &'a Node>,
    incoming: BTreeMap<&'a str, Vec<&'a Link>>,
    events: BTreeMap<&'a str, &'a Event>,
    refs: BTreeMap<&'a str, Vec<&'a str>>,
    order: Vec<&'a str>,
}
fn facts(b: &Board) -> impl Iterator<Item = &world::Change> {
    b.world
        .initial
        .iter()
        .chain(b.events.iter().flat_map(|e| &e.changes))
}
impl Rule {
    pub(super) fn guarded(&self, b: &Board) -> bool {
        (self.kind == "fact" && facts(b).any(|f| f.id == self.fact_id && !f.protected().is_empty()))
            || self.items.iter().any(|r| r.guarded(b))
    }
    pub(super) fn dependencies<'a>(
        &'a self,
        g: &Graph<'a>,
        deps: &mut BTreeSet<&'a str>,
        depth: usize,
        strict: bool,
    ) -> Result<()> {
        if depth > 10 || self.items.len() > 64 {
            return invalid("请简化嵌套条件");
        }
        if !self.items.is_empty() && !matches!(self.kind.as_str(), "all" | "any" | "not") {
            return invalid("条件不接受子项");
        }
        match self.kind.as_str() {
            "choice" => {
                g.option(&self.node_id, &self.option_id)?;
                deps.insert(&self.node_id);
            }
            "event" if g.events.contains_key(self.event_id.as_str()) => {
                if let Some(ids) = g.refs.get(self.event_id.as_str()) {
                    deps.extend(ids)
                }
            }
            "fact" => {
                if strict && !facts(g.b).any(|f| f.id == self.fact_id) {
                    return invalid("找不到关系、属性或知情记录");
                }
                match self.op.as_str() {
                    "exists" => (),
                    "eq" => required(&self.value, 240)?,
                    "gte" | "lte" if self.value.parse::<f64>().is_ok_and(f64::is_finite) => (),
                    _ => return invalid("属性或关系比较无效"),
                }
            }
            "manual" if matches!(self.value.as_str(), "yes" | "no" | "unknown") => {
                required(&self.label, 240)?
            }
            "pending" if depth == 0 => (),
            "not" if self.items.len() == 1 => {
                self.items[0].dependencies(g, deps, depth + 1, strict)?
            }
            "all" | "any" if !self.items.is_empty() => {
                for r in &self.items {
                    r.dependencies(g, deps, depth + 1, strict)?
                }
            }
            _ => return invalid("请检查条件类型、内容和关联事件"),
        }
        Ok(())
    }
    fn evaluate(&self, g: &Graph, run: &Run, node: &str, reasons: &mut Vec<String>) -> Status {
        let mut child_reasons = vec![];
        let (status, label) = match self.kind.as_str() {
            "choice" => {
                let n = g.nodes[self.node_id.as_str()];
                let o = n.options.iter().find(|o| o.id == self.option_id).unwrap();
                (
                    run.choice(&self.node_id, &self.option_id),
                    format!("{} · {}", n.title, o.label),
                )
            }
            "event" => {
                let e = g.events[self.event_id.as_str()];
                (
                    run.events
                        .get(&e.id)
                        .copied()
                        .unwrap_or_else(|| yes(e.active())),
                    format!("发生「{}」", e.title),
                )
            }
            "fact" => {
                let status = g.fact(run, node, self);
                (
                    status,
                    if status == Unknown {
                        "前置状态信息不足或变化待核对"
                    } else {
                        "前置状态未满足"
                    }
                    .to_string(),
                )
            }
            "manual" => (
                match self.value.as_str() {
                    "yes" => Reached,
                    "no" => Blocked,
                    _ => Unknown,
                },
                self.label.clone(),
            ),
            "pending" => (Pending, "适用范围待确定".into()),
            "not" => {
                let s = self.items[0].evaluate(g, run, node, &mut child_reasons);
                (
                    match s {
                        Reached => Blocked,
                        Blocked => Reached,
                        _ => Unknown,
                    },
                    match self.items[0].kind.as_str() {
                        "choice" => {
                            let rule = &self.items[0];
                            let n = g.nodes[rule.node_id.as_str()];
                            let label = n.options.iter().find(|o| o.id == rule.option_id).unwrap();
                            format!("应排除「{} · {}」", n.title, label.label)
                        }
                        "event" => format!(
                            "应排除「{}」",
                            g.events[self.items[0].event_id.as_str()].title
                        ),
                        _ => "排除条件已满足".into(),
                    },
                )
            }
            _ => {
                let parts = self
                    .items
                    .iter()
                    .map(|r| r.evaluate(g, run, node, &mut child_reasons));
                (combine(parts, self.kind == "all"), String::new())
            }
        };
        if status != Reached {
            if child_reasons.is_empty() {
                reasons.push(label)
            } else {
                reasons.extend(child_reasons)
            }
        }
        status
    }
}
impl<'a> Graph<'a> {
    pub fn new(b: &'a Board, strict: bool) -> Result<Self> {
        let s = &b.branches;
        let mut groups = BTreeSet::new();
        let mut names = BTreeSet::new();
        for g in &s.groups {
            required(&g.name, 64)?;
            required(&g.id, 100)?;
            if !groups.insert(&g.id) || !names.insert(g.name.trim()) {
                return invalid("分支组名称或 ID 重复");
            }
        }
        let mut g = Self {
            b,
            nodes: BTreeMap::new(),
            incoming: BTreeMap::new(),
            events: b.events.iter().map(|e| (e.id.as_str(), e)).collect(),
            refs: BTreeMap::new(),
            order: vec![],
        };
        let mut degree = BTreeMap::new();
        for n in &s.nodes {
            required(&n.id, 100)?;
            if !groups.contains(&n.group_id) || g.nodes.insert(&n.id, n).is_some() {
                return invalid("分支组不存在或节点 ID 重复");
            }
            if n.kind != "event" {
                required(&n.title, 120)?
            }
            if n.kind != "event" && !n.event_id.is_empty()
                || n.kind != "choice" && !n.options.is_empty()
            {
                return invalid("节点类型与内容不符");
            }
            match n.kind.as_str() {
                "event" if g.events.contains_key(n.event_id.as_str()) => {
                    g.refs.entry(&n.event_id).or_default().push(&n.id)
                }
                "choice" if (2..=50).contains(&n.options.len()) => {
                    let mut ids = BTreeSet::new();
                    let mut labels = BTreeSet::new();
                    for o in &n.options {
                        required(&o.id, 100)?;
                        required(&o.label, 80)?;
                        if !ids.insert(&o.id) || !labels.insert(o.label.trim()) {
                            return invalid("同一选择的选项不能重复");
                        }
                    }
                }
                "condition" if n.condition.is_some() => (),
                "merge" | "ending" => (),
                _ => return invalid("请检查节点类型、事件 ID、条件或选项数量"),
            }
            degree.insert(n.id.as_str(), 0usize);
        }
        let mut unique = BTreeSet::new();
        for e in &s.links {
            let Some(n) = g.nodes.get(e.from.as_str()) else {
                return invalid("连线起点不存在");
            };
            if !g.nodes.contains_key(e.to.as_str()) || n.kind == "ending" || !unique.insert(e) {
                return invalid("连线无效、重复或从结局出发");
            }
            if n.kind == "choice" || !e.option_id.is_empty() {
                g.option(&e.from, &e.option_id)?
            }
            g.incoming.entry(&e.to).or_default().push(e)
        }
        // A condition can introduce a cross-graph dependency without adding a
        // structural path. Topologically sort both, but only follow real links.
        let mut outgoing = BTreeMap::<&str, Vec<&str>>::new();
        let mut queue = VecDeque::new();
        for n in &s.nodes {
            let mut deps: BTreeSet<&str> = g
                .incoming
                .get(n.id.as_str())
                .into_iter()
                .flatten()
                .map(|e| e.from.as_str())
                .collect();
            if let Some(rule) = &n.condition {
                rule.dependencies(&g, &mut deps, 0, strict)?
            }
            if deps.is_empty() {
                queue.push_back(n.id.as_str())
            }
            *degree.get_mut(n.id.as_str()).unwrap() = deps.len();
            for id in deps {
                outgoing.entry(id).or_default().push(&n.id)
            }
        }
        while let Some(id) = queue.pop_front() {
            g.order.push(id);
            for next in outgoing.get(id).into_iter().flatten() {
                let d = degree.get_mut(next).unwrap();
                *d -= 1;
                if *d == 0 {
                    queue.push_back(*next)
                }
            }
        }
        if g.order.len() != s.nodes.len() {
            return invalid("连线或跨组条件形成循环，请调整前后关系");
        }
        Ok(g)
    }
    fn option(&self, node: &str, option: &str) -> Result<()> {
        if !self
            .nodes
            .get(node)
            .is_some_and(|n| n.options.iter().any(|o| o.id == option))
        {
            return invalid("未找到选择或对应选项，请检查依赖、连线和已保存路线");
        }
        Ok(())
    }
    pub fn validate(&self, choices: &Choices) -> Result<()> {
        for (k, v) in choices {
            self.option(k, v)?
        }
        Ok(())
    }
    // Report the scope of the chapter, independently of any jump that
    // might skip it during a particular playthrough.
    pub fn match_scope(&self, scope: &Value) -> Result<Value> {
        let id = string(scope, "id")?;
        let option = scope["optionId"].as_str();
        let event = match string(scope, "kind")? {
            "event" if self.events.get(id).is_some_and(|e| e.active()) => true,
            "node" if self.nodes.contains_key(id) => {
                if let Some(o) = option {
                    self.option(id, o)?;
                }
                false
            }
            _ => return invalid("正文适用条件已失效"),
        };
        let mut matched = vec![];
        let mut uncertain = vec![];
        for route in &self.b.branches.routes {
            if self.validate(&route.choices).is_err() {
                uncertain.push(&route.id);
                continue;
            }
            let run = self.run(route.choices.clone(), true);
            let status = self.linked_status(&run, id, event, option);
            match status {
                Reached => matched.push(&route.id),
                Blocked => (),
                Unknown | Pending => uncertain.push(&route.id),
            }
        }
        Ok(json!({"matched":matched,"uncertain":uncertain}))
    }
    // Search only upstream paths. Stop at the last write on each path. A
    // common write after a merge therefore supersedes just that fact.
    fn fact_sources(&self, run: &Run, node: &str, r: &Rule) -> Option<Vec<(&world::Change, Option<&str>)>> {
        let mut stack = vec![node];
        let mut seen = BTreeSet::new();
        let mut values = vec![];
        while let Some(id) = stack.pop() {
            if !seen.insert(id) {
                continue;
            }
            if id != node {
                if let Some(f) = self
                    .events
                    .get(self.nodes[id].event_id.as_str())
                    .and_then(|e| {
                        e.changes
                            .iter()
                            .filter(|f| f.id == r.fact_id)
                            .max_by_key(|f| world::phase(&f.phase))
                    })
                {
                    values.push((f, Some(self.nodes[id].event_id.as_str())));
                    continue;
                }
            }
            for edge in self.incoming.get(id).into_iter().flatten() {
                match run.link(edge) {
                    Reached => stack.push(&edge.from),
                    Blocked => (),
                    _ => return None,
                }
            }
        }
        if values.is_empty() {
            values.extend(self.b.world.initial.iter().filter(|f| f.id == r.fact_id).map(|f| (f, None)))
        }
        Some(values)
    }
    fn fact(&self, run: &Run, node: &str, r: &Rule) -> Status {
        let Some(values) = self.fact_sources(run, node, r) else { return Unknown };
        let Some((f, _)) = values.first() else {
            if !facts(self.b).any(|f| f.id == r.fact_id) {
                return Unknown;
            }
            return if r.op == "exists" { Blocked } else { Unknown };
        };
        if values
            .iter()
            .any(|(v, _)| v.value != f.value || v.ended != f.ended || v.level != f.level)
        {
            return Unknown;
        }
        if f.ended {
            return Blocked;
        }
        match r.op.as_str() {
            "exists" => Reached,
            "eq" => yes(f.value == r.value),
            _ => {
                let Some(value) = f.level.or_else(|| f.value.parse().ok()) else {
                    return Unknown;
                };
                let limit = r.value.parse().unwrap();
                yes(if r.op == "gte" {
                    value >= limit
                } else {
                    value <= limit
                })
            }
        }
    }
    // Only ask about missing decisions on paths feeding the current passage.
    pub(super) fn prerequisite(&self, run: &Run, node: &str, event: &str) -> Option<String> {
        let mut needed: BTreeSet<&str> = self
            .refs
            .get(event)
            .into_iter()
            .flatten()
            .copied()
            .collect();
        if !node.is_empty() {
            needed.insert(node);
        }
        let mut first = None;
        for &id in self.order.iter().rev() {
            if !needed.contains(id) {
                continue;
            }
            let n = self.nodes[id];
            match run.status[id] {
                Reached if n.kind == "choice" && !run.choices.contains_key(id) => {
                    first = Some(id.to_owned())
                }
                Unknown => {
                    needed.extend(
                        self.incoming
                            .get(id)
                            .into_iter()
                            .flatten()
                            .map(|l| l.from.as_str()),
                    );
                    if let Some(rule) = &n.condition {
                        rule.dependencies(self, &mut needed, 0, false).ok()?;
                    }
                }
                _ => {}
            }
        }
        first
    }

    pub fn run(&self, choices: Choices, author: bool) -> Run {
        let mut run = Run {
            choices,
            ..Run::default()
        };
        for &id in &self.order {
            let n = self.nodes[id];
            let mut reasons = vec![];
            let mut status = self.incoming.get(id).map_or(Reached, |edges| {
                combine(edges.iter().map(|e| run.link(e)), false)
            });
            if status != Reached {
                reasons.push(
                    if status == Blocked {
                        "前置路线未经过此处"
                    } else {
                        "前置选择或条件尚未确定"
                    }
                    .into(),
                )
            }
            // An ending blocked by its incoming paths never evaluates its own
            // condition. Changing just that condition cannot affect this route.
            if n.kind == "ending" && status == Blocked {
                run.skipped_endings.insert(id.to_owned());
            }
            if let Some(r) = &n.condition {
                if status == Reached {
                    status = if !author && r.guarded(self.b) {
                        reasons.push("受保护的条件".into());
                        Unknown
                    } else {
                        r.evaluate(self, &run, id, &mut reasons)
                    }
                }
            }
            if n.kind == "event" {
                if !self.events[n.event_id.as_str()].active() {
                    status = Blocked;
                    reasons.push("事件已废弃".into())
                }
                run.events
                    .entry(n.event_id.clone())
                    .and_modify(|s| *s = combine([*s, status].into_iter(), false))
                    .or_insert(status);
            }
            if status == Reached {
                run.order.push(id.to_string());
                if n.kind == "choice" && !run.choices.contains_key(id) {
                    run.unanswered += 1
                }
            }
            if !reasons.is_empty() {
                run.reasons.insert(n.id.clone(), reasons);
            }
            run.status.insert(n.id.clone(), status);
        }
        run
    }
}
