//! Desktop-only, read-only checks. Alternatives belong to this inspection, never to the graph.
use super::*;

fn evidence(rule: &Rule, run: &Run, point: &states::Point, out: &mut Vec<Value>) {
    if !rule.items.is_empty() {
        for part in &rule.items {
            evidence(part, run, point, out);
        }
        return;
    }
    let state = if point.resolved {
        rule.test(run, point)
    } else {
        Unknown
    };
    let mut row = json!({"rule":rule, "status":state});
    if rule.kind == "choice" && point.resolved {
        match point.choice_order.get(&rule.node_id) {
            Some(Reached) => row["actualId"] = json!(run.choices.get(&rule.node_id)),
            Some(Blocked) => row["reason"] = json!("选择在核对事件之后"),
            _ if run.status.get(&rule.node_id) == Some(&Blocked) => {
                row["reason"] = json!("路线未经过此选择");
            }
            _ => row["reason"] = json!("无法确定选择与核对事件的先后顺序"),
        }
    }
    if rule.kind == "fact" {
        if let Some(f) = point.facts.iter().find(|f| f["id"] == rule.fact_id) {
            row["value"] = f["value"].clone();
            row["sourceId"] = f["eventId"].clone();
        }
    }
    if rule.kind == "event" {
        row["reason"] = json!(match run.events.get(&rule.event_id) {
            Some(Blocked) => "路线未经过",
            Some(Unknown | Pending) => "路线条件未定",
            _ if state == Blocked => "在核对时点之前尚未发生",
            _ if state == Unknown => "时间依据不足或有冲突",
            _ => "已在此前发生",
        });
    }
    out.push(row);
}

fn before(c: &Connection, base: &Board, board: &Board, run: &Run, target: &Event) -> Result<Value> {
    let Some(rule) = &target.requirement else {
        return invalid("请先设置发生前的状态要求");
    };
    let Some(event) = board.get(&target.id) else {
        return Ok(if run.events.get(&target.id) == Some(&Blocked) {
            json!({"status":"skipped","reason":"路线不经过核对事件"})
        } else {
            json!({"status":"unknown","reason":"是否经过核对事件尚未确定"})
        });
    };
    let (status, point) = states::assess(c, base, board, run, event, rule, true)?;
    let mut checks = vec![];
    evidence(rule, run, &point, &mut checks);
    let (result, reason) = match status {
        Reached => ("met", "发生前的要求已满足"),
        Blocked => ("missing", "发生前的要求未满足"),
        _ if !point.resolved => ("unknown", "核对事件待安排或存在时间冲突"),
        _ => ("unknown", "选择、事件时间或动态资料尚未确定"),
    };
    let node = run.event_nodes(&base.branches, &target.id).next();
    Ok(
        json!({"status":result,"reason":reason,"time":point.time,"checks":checks,"matchedNodeId":node}),
    )
}

fn ending(base: &Board, board: &Board, run: &Run, target: &Event, a: &Value) -> Result<Value> {
    let alternatives: Vec<String> = match a.get("alternativeIds") {
        Some(value) => decode(value)?,
        None => vec![],
    };
    let mut events = vec![("primary", target.id.as_str())];
    events.extend(alternatives.iter().map(|id| ("alternative", id.as_str())));
    if let Some(id) = a["waiverId"].as_str() {
        events.push(("waived", id));
    }
    if let Some(id) = a["appliesId"].as_str() {
        events.push(("scope", id));
    }
    let times = planning::SimultaneousTimes::new(board);
    let mut seen = BTreeSet::new();
    let mut checks = vec![];
    let mut matched = None;
    let mut uncertain = false;
    for (role, id) in events {
        if !seen.insert(id) || !base.get(id).is_some_and(Event::active) {
            return invalid("核对事件重复、已删除或已废弃，请重新选择");
        }
        // Shared events with no graph node appear in every projection. That
        // alone cannot prove an alternative was taken on this route.
        let mut state = run.events.get(id).copied().unwrap_or(Unknown);
        let mut row = json!({"role":role, "rule":{"kind":"event","eventId":id}});
        let reason = match state {
            Reached => {
                let Some(e) = board.get(id) else {
                    return invalid("路线事件已失效");
                };
                let slot = times.slot(e, &e.timeline_id);
                if times.conflict_on(e, &e.timeline_id) {
                    state = Unknown;
                    "时间冲突"
                } else if slot.as_ref().is_none_or(|s| s.waiting()) {
                    state = Unknown;
                    "时间待安排"
                } else {
                    row["time"] = json!(slot);
                    "已发生"
                }
            }
            Blocked => "路线未经过",
            _ if !run.events.contains_key(id) => "未接入剧情结构",
            _ => "前置选择或条件未定",
        };
        row["status"] = json!(state);
        row["reason"] = json!(reason);
        checks.push(row);
        if role == "scope" {
            match state {
                Blocked => {
                    return Ok(
                        json!({"status":"skipped","reason":"未经过指定的适用事件","checks":checks}),
                    )
                }
                Unknown | Pending => {
                    return Ok(
                        json!({"status":"unknown","reason":"适用范围尚未确定","checks":checks}),
                    )
                }
                Reached => (),
            }
        } else if state == Reached && matched.is_none() {
            matched = Some((role, id));
        }
        uncertain |= matches!(state, Unknown | Pending);
    }
    let mut matched_node = matched.and_then(|(_, id)| run.event_nodes(&base.branches, id).next());
    let mut status = matched.map(|pair| pair.0);
    // A saved answer only counts if its choice node is reached on this route.
    if let Some(choice) = a.get("waiverChoice") {
        let node_id = choice["nodeId"].as_str().unwrap_or_default();
        let option = choice["optionId"].as_str().unwrap_or_default();
        if a.get("waiverId").is_some()
            || !base.branches.nodes.iter().any(|node| {
                node.id == node_id
                    && node.kind == "choice"
                    && node.options.iter().any(|o| o.id == option)
            })
        {
            return invalid("放弃选项已失效或重复，请重新选择");
        }
        let answer = run.choice(node_id, option);
        checks.push(json!({"role":"waived","status":answer,
            "rule":{"kind":"choice","nodeId":node_id,"optionId":option},
            "actualId":run.choices.get(node_id).filter(|_| run.status.get(node_id) == Some(&Reached)),
            "reason":match answer {
                Reached => "已明确选择",
                Blocked => "未选择此项",
                _ => "选择尚未确定",
            }
        }));
        if answer == Reached && matched.is_none() {
            status = Some("waived");
            matched_node = Some(node_id);
        }
        uncertain |= matches!(answer, Unknown | Pending);
    }
    let status = status.unwrap_or(if uncertain { "unknown" } else { "missing" });
    let reason = match status {
        "primary" => "已经过关键事件",
        "alternative" => "已经过替代剧情",
        "waived" => "已有明确放弃记录",
        "unknown" => "仍有事件或时间依据未定",
        _ => "未经过关键事件，也没有匹配的替代或放弃记录",
    };
    Ok(
        json!({"status":status,"reason":reason,"matchedId":matched.map(|p| p.1),
        "matchedNodeId":matched_node,"checks":checks}),
    )
}

pub(super) fn check(
    c: &Connection,
    base: &Board,
    board: &Board,
    run: &Run,
    a: &Value,
    incomplete: bool,
) -> Result<Value> {
    let Some(target) = a["eventId"]
        .as_str()
        .and_then(|id| base.get(id))
        .filter(|e| e.active())
    else {
        return invalid("请指定有效的核对事件");
    };
    let mut lane = if a["phase"] == "before" {
        before(c, base, board, run, target)?
    } else {
        ending(base, board, run, target, a)?
    };
    if incomplete && lane["status"] != "skipped" {
        lane["status"] = json!("unknown");
        lane["reason"] = json!(if run.unanswered > 0 {
            "还有未作答的选择，暂不判断遗漏"
        } else {
            "路线未查完，请核对条件、结局或试读跳转"
        });
    }
    Ok(lane)
}
