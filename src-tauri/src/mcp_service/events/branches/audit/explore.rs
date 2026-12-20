use super::*;
use std::sync::atomic::{AtomicU64, Ordering};

pub(super) static STOP: AtomicU64 = AtomicU64::new(0);

// Only branch on questions reached by this prefix. A disabled downstream
// question does not multiply the number of paths. A cut-off is never a proof.
pub(super) fn explore(b: &Board, a: &Value, author: bool, desktop: bool) -> Result<Value> {
    let graph = Graph::new(b, false)?;
    let node = a["findNodeId"].as_str();
    let event = a["findEventId"].as_str();
    if node.is_some() && event.is_some()
        || node.is_some_and(|id| !b.branches.nodes.iter().any(|n| n.id == id))
        || event.is_some_and(|id| !b.events.iter().any(|e| e.id == id && e.active()))
    {
        return invalid("请指定一个有效的节点或事件");
    }
    let limit = a["maxPaths"].as_u64().unwrap_or(512);
    if !(1..=4096).contains(&limit) {
        return invalid("maxPaths 1..4096");
    }
    let token = STOP.load(Ordering::Relaxed);
    let mut stack = vec![Choices::new()];
    let mut paths = 0;
    let mut visited = 0;
    let mut reached = BTreeSet::new();
    let mut uncertain = BTreeSet::new();
    let mut cancelled = false;
    let mut found = None;
    let mut truncated = false;
    let mut target_unknown = false;
    let started = std::time::Instant::now();
    let mut answers: BTreeMap<&str, Choices> = BTreeMap::new();
    while !stack.is_empty() {
        if desktop && STOP.load(Ordering::Relaxed) != token {
            cancelled = true;
            break;
        }
        if paths >= limit
            || visited >= limit * 12 + 64
            || started.elapsed().as_secs() >= if desktop { 15 } else { 3 }
        {
            truncated = true;
            break;
        }
        visited += 1;
        let choices = stack.pop().unwrap();
        let run = graph.run(choices, author);
        if let Some(n) = b.branches.nodes.iter().find(|n| {
            n.kind == "choice" && run.status[&n.id] == Reached && !run.choices.contains_key(&n.id)
        }) {
            if stack.len() + n.options.len() > 8192 {
                truncated = true;
                break;
            }
            for option in n.options.iter().rev() {
                let mut next = run.choices.clone();
                next.insert(n.id.clone(), option.id.clone());
                stack.push(next);
            }
            continue;
        }
        paths += 1;
        let status = node
            .map(|id| run.status[id])
            .or_else(|| event.map(|id| run.events.get(id).copied().unwrap_or(Reached)));
        if status == Some(Reached) {
            found = Some(run.choices);
            break;
        }
        target_unknown |= matches!(status, Some(Unknown | Pending));
        for n in &b.branches.nodes {
            match run.status[&n.id] {
                Reached => {
                    reached.insert(&n.id);
                    if desktop && n.kind == "ending" && answers.len() < 100 {
                        answers.entry(&n.id).or_insert_with(|| run.choices.clone());
                    }
                }
                Unknown | Pending => {
                    uncertain.insert(&n.id);
                }
                Blocked => (),
            }
        }
    }
    let exhaustive = !cancelled && !truncated && found.is_none();
    let mut result =
        json!({"paths":paths,"exhaustive":exhaustive,"cancelled":cancelled,"truncated":truncated});
    if event.is_some() || node.is_some() {
        result["status"] = json!(if found.is_some() {
            "found"
        } else if !exhaustive {
            "limited"
        } else if target_unknown {
            "unknown"
        } else {
            "unreachable"
        });
        if let Some(path) = found {
            result["choices"] = json!(path)
        }
    } else {
        let mut rows = vec![];
        for n in &b.branches.nodes {
            if reached.contains(&n.id) {
                continue;
            }
            let status = if uncertain.contains(&n.id) {
                "unknown"
            } else if exhaustive {
                "unreachable"
            } else {
                "uncovered"
            };
            rows.push(json!({"nodeId":n.id,"title":n.title,"status":status}));
        }
        result["items"] = json!(rows);
        result["reached"] = json!(reached.len());
        if desktop {
            result["examples"] = json!(answers)
        }
    }
    Ok(result)
}
