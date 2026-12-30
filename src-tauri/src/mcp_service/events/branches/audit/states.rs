use super::*;

impl Rule {
    fn uses_choice(&self) -> bool {
        self.kind == "choice" || self.items.iter().any(Self::uses_choice)
    }
    fn contains_own(&self, id: &str) -> bool {
        (self.kind == "event" && self.event_id == id)
            || self.items.iter().any(|r| r.contains_own(id))
    }
    pub(super) fn test(&self, run: &Run, view: &Point) -> Status {
        let yes = |v| if v { Reached } else { Blocked };
        match self.kind.as_str() {
            "fact" => {
                if !view.resolved {
                    return Unknown;
                }
                let Some(f) = view.facts.iter().find(|f| f["id"] == self.fact_id) else {
                    return if self.op == "exists" {
                        Blocked
                    } else {
                        Unknown
                    };
                };
                if f["needsReview"] == true {
                    return Unknown;
                }
                match self.op.as_str() {
                    "exists" => Reached,
                    "eq" => yes(f["value"] == self.value),
                    "gte" | "lte" => {
                        let v = f["level"]
                            .as_f64()
                            .or_else(|| f["value"].as_str()?.parse::<f64>().ok());
                        match (v, self.value.parse::<f64>()) {
                            (Some(n), Ok(c)) => yes(if self.op == "gte" { n >= c } else { n <= c }),
                            _ => Unknown,
                        }
                    }
                    _ => Unknown,
                }
            }
            "event" => view.events.get(&self.event_id).copied().unwrap_or(Unknown),
            "choice" => match run.status.get(&self.node_id) {
                Some(Blocked) => Blocked,
                Some(Reached) => match view.choice_order.get(&self.node_id) {
                    Some(Reached) => run.choice(&self.node_id, &self.option_id),
                    Some(Blocked) => Blocked,
                    _ => Unknown,
                },
                _ => Unknown,
            },
            "manual" => match self.value.as_str() {
                "yes" => Reached,
                "no" => Blocked,
                _ => Unknown,
            },
            "not" => match self.items.first().map(|r| r.test(run, view)) {
                Some(Reached) => Blocked,
                Some(Blocked) => Reached,
                _ => Unknown,
            },
            "all" | "any" => {
                let all = self.kind == "all";
                let mut result = yes(all);
                for r in &self.items {
                    match r.test(run, view) {
                        v if v == yes(!all) => return v,
                        Unknown | Pending => result = Unknown,
                        _ => (),
                    }
                }
                result
            }
            _ => Unknown,
        }
    }
    pub(in crate::mcp_service::events::branches) fn related(&self, id: &str) -> bool {
        self.fact_id == id || self.items.iter().any(|r| r.related(id))
    }
}

pub(in crate::mcp_service::events) fn validate_requirement(
    b: &Board,
    e: &Event,
    old: Option<&Event>,
    author: bool,
) -> Result<()> {
    if !author && e.requirement.as_ref().is_some_and(|r| private(b, r)) {
        return invalid("不能提交受保护的状态要求");
    }
    if !author
        && old
            .and_then(|e| e.requirement.as_ref())
            .is_some_and(|r| private(b, r))
    {
        return invalid("受保护的要求只能由作者修改");
    }
    if let Some(r) = &e.requirement {
        if r.contains_own(&e.id) {
            return invalid("事件不能要求自身已经发生");
        }
        r.dependencies(&Graph::new(b, false)?, &mut BTreeSet::new(), 0, true)?;
    }
    Ok(())
}
pub(in crate::mcp_service::events) fn private(b: &Board, r: &Rule) -> bool {
    r.guarded(b)
        || r.kind == "fact"
            && !b
                .world
                .initial
                .iter()
                .chain(b.events.iter().flat_map(|e| &e.changes))
                .any(|f| f.id == r.fact_id)
        || r.items.iter().any(|child| private(b, child))
}
#[derive(Default)]
pub(super) struct Point {
    pub(super) choice_order: BTreeMap<String, Status>,
    pub(super) facts: Vec<Value>,
    pub(super) events: BTreeMap<String, Status>,
    pub(super) time: Value,
    pub(super) resolved: bool,
}

pub(super) fn point(
    c: &Connection,
    b: &Board,
    run: &Run,
    line: &str,
    event: Option<&Event>,
    phase: &str,
    author: bool,
) -> Result<Point> {
    let mut p = Point::default();
    let times = planning::SimultaneousTimes::new(b);
    let list = b
        .line_order(line)?
        .into_iter()
        .filter(|e| e.active())
        .collect::<Vec<_>>();
    let groups = planning::clusters(&list);
    let position = event.and_then(|e| list.iter().position(|other| other.id == e.id));
    if event.is_some() && position.is_none() {
        return Ok(p);
    }
    let mut args = json!({"includeSecrets":author});
    if let Some(e) = event {
        let Some(slot) = times.view(e).slot(line) else {
            return Ok(p);
        };
        if slot.waiting() || times.conflict_on(e, line) {
            return Ok(p);
        }
        args["eventId"] = json!(e.id);
        args["timelineId"] = json!(line);
        args["phase"] = json!(phase);
        p.time = json!(slot);
    }
    p.resolved = true;
    p.facts = world::rows(c, b, &args, &Value::Null)?;
    for (i, e) in list.iter().enumerate() {
        let status = if times.view(e).slot(line).is_none_or(|s| s.waiting())
            || times.conflict_on(e, line)
        {
            Unknown
        } else if position
            .is_some_and(|j| groups[i] < groups[j] || groups[i] == groups[j] && phase != "before")
        {
            Reached
        } else {
            Blocked
        };
        p.events.insert(e.id.clone(), status);
    }
    for (id, s) in &run.events {
        if *s != Reached {
            p.events.insert(id.clone(), *s);
        }
    }
    Ok(p)
}
// The issue queue and positive route checks must evaluate the same instant.
pub(super) fn assess(
    c: &Connection,
    base: &Board,
    b: &Board,
    run: &Run,
    e: &Event,
    r: &Rule,
    author: bool,
) -> Result<(Status, Point)> {
    let mut p = point(c, b, run, &e.timeline_id, Some(e), "before", author)?;
    if p.resolved && r.uses_choice() {
        p.choice_order = run.choices_at_event(&base.branches, &e.id);
    }
    let uncertain = b
        .route_uncertain
        .iter()
        .filter_map(|id| base.get(id))
        .any(|event| event.changes.iter().any(|f| r.related(&f.id)));
    let state = if !p.resolved || uncertain {
        Unknown
    } else {
        r.test(run, &p)
    };
    Ok((state, p))
}

pub(super) fn requirement(
    c: &Connection,
    base: &Board,
    b: &Board,
    run: &Run,
    e: &Event,
    author: bool,
) -> Result<Option<Value>> {
    let Some(r) = &e.requirement else {
        return Ok(None);
    };
    if !author && private(base, r) {
        return Ok(None);
    }
    let (state, p) = assess(c, base, b, run, e, r, author)?;
    if state == Reached {
        return Ok(None);
    }
    let fact_ids = p
        .facts
        .iter()
        .filter_map(|f| f["id"].as_str())
        .filter(|id| r.related(id))
        .collect::<Vec<_>>();
    let evidence = p
        .facts
        .iter()
        .filter(|f| f["id"].as_str().is_some_and(|id| r.related(id)))
        .collect::<Vec<_>>();
    let actual=evidence.iter().map(|v|json!({"id":v["id"],"value":v["value"],"level":v["level"],"eventId":v["eventId"],"needsReview":v["needsReview"]})).collect::<Vec<_>>();
    let item = json!({"actual":actual,"kind":"requirement","eventId":e.id,"title":e.title,
        "message":if state==Blocked{"发生前的状态要求未满足"}else{"发生前的时间或条件依据不足"},
        "level":"check","factIds":fact_ids,"status":state,"requirement":r,
        "basis":doc::hash(&json!([r,state,evidence,p.time,e.revision(),run.choices]))});
    Ok(Some(item))
}
