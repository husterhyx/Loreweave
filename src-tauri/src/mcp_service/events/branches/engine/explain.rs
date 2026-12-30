//! Author-only explanations. The existing graph still makes every decision.
use super::*;

const EVIDENCE_LIMIT: usize = 24;

impl Graph<'_> {
    pub(super) fn linked_status(
        &self,
        run: &Run,
        id: &str,
        event: bool,
        option: Option<&str>,
    ) -> Status {
        if event {
            run.events.get(id).copied().unwrap_or(Reached)
        } else if let Some(o) = option {
            run.choice(id, o)
        } else {
            run.status[id]
        }
    }

    pub(in super::super) fn explain_scope(
        &self,
        run: &Run,
        route: &Route,
        scope: &Value,
    ) -> (Status, Vec<Value>) {
        let mut rows = vec![];
        let id = scope["id"].as_str().unwrap_or_default();
        let option = scope["optionId"].as_str();
        let status = match scope["kind"].as_str() {
            Some("common") => Reached,
            Some("routes") => {
                let ids = scope["ids"]
                    .as_array()
                    .map(Vec::as_slice)
                    .unwrap_or_default();
                if ids.iter().any(|v| v == &route.id) {
                    Reached
                } else if ids.is_empty()
                    || ids
                        .iter()
                        .any(|v| !self.b.branches.routes.iter().any(|r| v == &r.id))
                {
                    Unknown
                } else {
                    Blocked
                }
            }
            Some("event") if self.events.get(id).is_some_and(|e| e.active()) => {
                let status = self.linked_status(run, id, true, None);
                let ids = self.refs.get(id).map(Vec::as_slice).unwrap_or_default();
                rows.push(json!({"kind":"event","eventId":id,"status":status,"unconditional":ids.is_empty()}));
                // Multiple nodes may introduce the same event. One reached node suffices.
                let starts = ids
                    .iter()
                    .copied()
                    .filter(|n| status != Reached || run.status[*n] == Reached);
                self.explain_path(run, starts, &mut rows);
                status
            }
            Some("node")
                if self.nodes.contains_key(id)
                    && option.is_none_or(|o| self.option(id, o).is_ok()) =>
            {
                let status = self.linked_status(run, id, false, option);
                if let Some(o) = option {
                    rows.push(choice(run, id, o));
                }
                self.explain_path(run, std::iter::once(id), &mut rows);
                status
            }
            Some("pending") => Pending,
            _ => Unknown,
        };
        if rows.len() > EVIDENCE_LIMIT {
            rows.truncate(EVIDENCE_LIMIT);
            rows.push(json!({"kind":"more"}));
        }
        (status, rows)
    }

    // Traverse only the links relevant to this passage. A saved answer on an
    // unreachable branch must never be shown as an active choice.
    fn explain_path<'a>(
        &'a self,
        run: &Run,
        starts: impl Iterator<Item = &'a str>,
        rows: &mut Vec<Value>,
    ) {
        let mut queue: VecDeque<_> = starts.collect();
        let mut seen = BTreeSet::new();
        while let Some(id) = queue.pop_front() {
            if rows.len() > EVIDENCE_LIMIT {
                break;
            }
            if !seen.insert(id) {
                continue;
            }
            let n = self.nodes[id];
            let incoming = self.incoming.get(id).map(Vec::as_slice).unwrap_or_default();
            let reached = incoming.is_empty() || incoming.iter().any(|e| run.link(e) == Reached);
            let status = run.status[id];
            if !reached || (n.condition.is_none() && n.kind != "choice") {
                rows.push(json!({"kind":"node","nodeId":id,"status":status,"upstream":!reached}));
            }
            if reached {
                if let Some(rule) = &n.condition {
                    self.explain_rule(run, id, rule, 0, rows);
                } else if n.kind == "choice" && incoming.is_empty() && rows.is_empty() {
                    rows.push(json!({"kind":"node","nodeId":id,"status":status}));
                }
            }
            for edge in incoming {
                if rows.len() > EVIDENCE_LIMIT {
                    break;
                }
                if reached && run.link(edge) != Reached {
                    continue;
                }
                if !edge.option_id.is_empty() {
                    rows.push(choice(run, &edge.from, &edge.option_id));
                }
                queue.push_back(&edge.from);
            }
        }
    }

    fn explain_rule(&self, run: &Run, id: &str, rule: &Rule, depth: usize, rows: &mut Vec<Value>) {
        if rows.len() > EVIDENCE_LIMIT {
            return;
        }
        let status = rule.evaluate(self, run, id, &mut vec![]);
        let mut row = json!({"kind":rule.kind,"nodeId":id,"status":status});
        match rule.kind.as_str() {
            "choice" => {
                row = choice(run, &rule.node_id, &rule.option_id);
                row["conditionId"] = json!(id);
            }
            "manual" => row["label"] = json!(rule.label),
            "event" => row["eventId"] = json!(rule.event_id),
            "fact" => {
                row["factId"] = json!(rule.fact_id);
                row["op"] = json!(rule.op);
                row["expected"] = json!(rule.value);
                if let Some(sources) = self.fact_sources(run, id, rule) {
                    row["values"] = json!(sources.iter().take(8).map(|(f, source)| {
                        json!({"eventId":source,"value":f.value,"level":f.level,"ended":f.ended,"phase":f.phase})
                    }).collect::<Vec<_>>());
                    row["moreSources"] = json!(sources.len().saturating_sub(8));
                }
            }
            _ => {}
        }
        row["depth"] = json!(depth);
        rows.push(row);
        for child in &rule.items {
            self.explain_rule(run, id, child, depth + 1, rows);
        }
    }
}

fn choice(run: &Run, node: &str, option: &str) -> Value {
    let active = run.status[node] == Reached;
    json!({"kind":"choice","nodeId":node,"optionId":option,"active":active,
        "actualId":run.choices.get(node).filter(|_| active),"status":run.choice(node, option)})
}
