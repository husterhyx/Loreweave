//! Read-only, editor-only projection for one occurrence. Never infer the
//! hovered scope from the caret, a previously opened notebook or the timeline.
use super::*;

fn marker_scope(body: &Value, fid: &str, token: &str) -> Option<Value> {
    let mut found = crate::mcp_service::events::time::scene_blocks(body)
        .flat_map(|(block, scene)| {
            let mut list = vec![];
            nodes(block, &mut list);
            list.into_iter().map(move |node| (node, scene))
        })
        .filter(|(n, _)| n["type"] == "flagToken" && n["attrs"]["tokenId"] == token);
    let (marker, scene) = found.next()?;
    if found.next().is_some() || marker["attrs"]["targetId"] != fid {
        return None;
    }
    let owner = array(&marker["marks"])
        .iter()
        .find(|mark| mark["type"] == "storyRoute")
        .map(|mark| &mark["attrs"])
        .or(scene)
        .unwrap_or(&body["attrs"]);
    Some(reading::scope(owner))
}

fn summarize(tree: &Value, hits: &[&Hit], at: usize, route: &str, incomplete: bool) -> Value {
    // No leave or later payoff can retroactively change the reader's knowledge.
    let prefix = evaluate(tree, &hits[..=at], route, true, true);
    let here = &prefix["items"][at];
    if let Some(issue) = here.get("issue") {
        return json!({"issue":issue});
    }
    let payoff = here["phase"] == "payoff";
    let mut result = json!({"here":here["status"],"repeat":here["repeat"] == true});
    let keys = if payoff {
        let targets = array(&here["setupIds"]);
        let mut replies = vec![];
        let mut status = "resolved";
        for key in targets {
            if let Some(setup) = array(&prefix["items"])
                .iter()
                .find(|item| item["phase"] == "setup" && &item["key"] == key)
            {
                replies.push(json!({"key":key,"documentId":setup["documentId"]}));
                if setup["status"] == "review" {
                    return json!({"issue":"对应的铺垫待核对"});
                }
                if setup["status"] != "resolved" {
                    status = "stage";
                }
            }
        }
        result["targets"] = json!(replies);
        result["here"] = json!(status);
        targets
    } else {
        std::slice::from_ref(&here["key"])
    };
    if incomplete {
        result["end"] = json!("incomplete");
        return result;
    }
    let full = evaluate(tree, hits, route, false, true);
    let rows = array(&full["items"]);
    let mut states = BTreeSet::new();
    for row in rows {
        if row["phase"] == "setup" && keys.contains(&row["key"]) {
            states.insert(row["status"].as_str().unwrap_or("review"));
        }
    }
    let end = if rows[at].get("issue").is_some() || states.contains("review") {
        "review"
    } else if states.len() > 1 {
        "partial"
    } else {
        states.first().copied().unwrap_or("review")
    };
    result["end"] = json!(end);
    if end == "resolved" && keys.len() == 1 {
        if let Some(row) = rows.iter().find(|r| {
            r["phase"] == "payoff"
                && r["stage"] != true
                && r.get("issue").is_none()
                && array(&r["setupIds"]).contains(&keys[0])
        }) {
            result["recoveredIn"] = row["documentId"].clone();
        }
    }
    result
}

// In a shared scene show only facts in agreement across routes that actually
// reach the marker. A difference in chapter alone does not imply a new status.
fn merge(result: &mut Value, other: &Value) {
    if result["issue"] != other["issue"] || result["here"] != other["here"] {
        result["here"] = json!("mixed");
        result["issue"] = Value::Null;
    }
    if result["targets"] != other["targets"] {
        result["targets"] = Value::Null;
        result["differentTargets"] = json!(true);
    }
    if result["end"] != other["end"] {
        result["end"] = json!("mixed");
    }
    if result["end"] != "resolved" || result["recoveredIn"] != other["recoveredIn"] {
        result["recoveredIn"] = Value::Null;
    }
    result["repeat"] = json!(result["repeat"] == true && other["repeat"] == true);
}

pub(in crate::mcp_service::events::branches) fn read(
    c: &Connection,
    b: &Board,
    fid: &str,
    hover: &Value,
) -> Result<Value> {
    let did = string(hover, "documentId")?;
    let token = string(hover, "tokenId")?;
    let body = doc::parse(string(hover, "content")?);
    let Some(scope) = marker_scope(&body, fid, token) else {
        return Ok(json!({"issue":"标记已变化或编号重复"}));
    };
    if scope["kind"] == "pending" {
        return Ok(json!({"issue":"这处标记的路线待确定"}));
    }
    let raw: Option<String> = c
        .query_row(
            "SELECT content FROM documents WHERE id=?1 AND kind='flag'",
            [fid],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let Some(raw) = raw else {
        return Ok(json!({"issue":"关联的伏笔文档已移除"}));
    };
    let tree = doc::parse(&raw);
    let mut routes = b
        .branches
        .routes
        .iter()
        .filter(|r| scope["kind"] != "routes" || array(&scope["ids"]).iter().any(|id| id == &r.id))
        .map(Some)
        .collect::<Vec<_>>();
    if routes.is_empty() {
        if scope["kind"] == "routes" {
            return Ok(json!({"issue":"标记关联的路线已移除"}));
        }
        routes.push(None);
    }
    let mut merged: Option<Value> = None;
    let mut count = 0;
    let mut label = "";
    let mut uncertain = false;
    for selected in routes {
        let mut args = json!({"reading":{"mode":"preview"}});
        if let Some(r) = selected {
            args["routeId"] = json!(r.id);
        }
        let (run, route, view) =
            reading::project_with_draft(c, b, &args, true, Some((did, &body)))?;
        let partial = view.incomplete(&run) || run.incomplete(&b.branches);
        let hits = view
            .flags
            .iter()
            .filter(|h| h.target_id == fid)
            .collect::<Vec<_>>();
        let Some(at) = hits
            .iter()
            .position(|h| h.document_id == did && h.token_id == token)
        else {
            uncertain |= partial;
            continue;
        };
        let state = summarize(
            &tree,
            &hits,
            at,
            route.as_deref().unwrap_or_default(),
            partial,
        );
        count += 1;
        if let Some(r) = selected {
            label = &r.name;
        }
        match &mut merged {
            Some(result) => merge(result, &state),
            None => merged = Some(state),
        }
    }
    let Some(mut result) = merged else {
        return Ok(
            json!({"issue": if uncertain {"路线条件尚未确定"} else {"当前路线未经过这处标记"}}),
        );
    };
    if uncertain {
        return Ok(json!({"issue":"部分路线尚未确定"}));
    }
    result["routeName"] = json!(if count > 1 {
        "适用路线"
    } else if label.is_empty() {
        "全篇"
    } else {
        label
    });
    Ok(result)
}
