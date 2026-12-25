//! Route-sensitive clocks share the same parsed markers for a whole request.
//! Keep authoring positions in the original document even in route projections.
use super::*;

pub(super) fn route_ids(attrs: &Value) -> Vec<String> {
    let scope = &attrs["storyScope"];
    if scope["kind"] == "routes" {
        let mut ids: Vec<String> = scope["ids"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|id| !id.is_empty())
            .map(str::to_owned)
            .collect();
        ids.sort_unstable();
        ids.dedup();
        return ids;
    }
    let id = route_key(attrs);
    if id.is_empty() {
        Vec::new()
    } else {
        vec![id.to_owned()]
    }
}

pub(super) struct Page {
    pub id: String,
    pub attrs: Value,
    pub marks: Vec<(Pos, Value, Option<Value>)>,
    pub linked: bool,
    routes: BTreeSet<String>,
}

// Matches bodyTime().eventLinks, including leaf blocks and inline marks.
// Check each scope explicitly, even when a child overrides its parent.
fn references_event(tree: &Value, event: &str) -> bool {
    fn follows(attrs: &Value, event: &str) -> bool {
        let scope = &attrs["storyScope"];
        scope["kind"] == "event" && scope["id"] == event
    }
    fn passage(node: &Value, event: &str) -> bool {
        follows(&node["attrs"], event)
            || node["marks"].as_array().into_iter().flatten().any(|m| follows(&m["attrs"], event))
            || node["content"].as_array().into_iter().flatten().any(|n| passage(n, event))
    }
    follows(&tree["attrs"], event) || tree["content"].as_array().into_iter().flatten().any(|block| {
        let scene = &block["attrs"]["sceneBoundary"];
        let planned = !field(scene, "id").is_empty() && (follows(scene, event)
            || scene["events"].as_array().is_some_and(|ids| ids.iter().any(|id| id == event)));
        planned || passage(block, event)
    })
}

// An unmarked sentence can inherit a route's clock. Inspect its scope even
// when there is no timeAnchor anywhere in this chapter.
fn local_scopes(node: &Value, base: Option<&Value>, routes: &mut BTreeSet<String>) {
    let scope = local_scope(node, base);
    if let Some(children) = node["content"].as_array().filter(|a| !a.is_empty()) {
        for child in children {
            local_scopes(child, scope, routes);
        }
    } else if let Some(scope) = scope {
        let ids = route_ids(scope);
        if ids.is_empty() {
            routes.insert(String::new());
        }
        routes.extend(ids);
    }
}

pub(super) fn manuscript(
    c: &Connection,
    replace: Option<(&str, &Value)>,
    dependencies: bool,
    impact_event: Option<&str>,
) -> Result<Vec<Page>> {
    let mut stmt = c.prepare("SELECT d.id,CASE WHEN instr(d.content,'\"timeAnchor\"') OR instr(d.content,'\"timeMode\"')
        OR instr(d.content,'\"routeId\"') OR instr(d.content,'\"storyScope\"') OR instr(d.content,'\"storyRoute\"')
        OR (?1 AND instr(d.content,'\"sceneBoundary\"')) THEN d.content END
        FROM documents d LEFT JOIN directories f ON d.directory_id=f.id WHERE d.kind='body'
        ORDER BY f.id IS NULL,f.sort_order,f.created_at,f.id,d.sort_order,d.id").map_err(err)?;
    let mut rows = stmt.query([impact_event.is_some()]).map_err(err)?;
    let mut pages = Vec::new();
    while let Some(row) = rows.next().map_err(err)? {
        let id: String = row.get(0).map_err(err)?;
        let raw: Option<String> = row.get(1).map_err(err)?;
        let parsed;
        let tree = if let Some((_, doc)) = replace.filter(|(key, _)| *key == id) {
            doc
        } else {
            parsed = raw.as_deref().map(doc::parse).unwrap_or_default();
            &parsed
        };
        let attrs = &tree["attrs"];
        let mut routes = BTreeSet::new();
        let mut marks = Vec::new();
        let bound = route_key(attrs);
        if dependencies && bound.is_empty() {
            routes.extend(route_ids(attrs));
        }
        let timed = replace.is_some_and(|(key, _)| key == id)
            || raw.as_deref().is_some_and(|s| s.contains("\"timeAnchor\""));
        for (block, (node, scene)) in scene_blocks(tree).enumerate() {
            if dependencies {
                local_scopes(node, scene, &mut routes);
            }
            if timed {
                let mut items = Vec::new();
                collect(node, &mut 0, scene, &mut items);
                marks.extend(
                    items
                        .into_iter()
                        .map(|(pos, stamp, scope)| ((block, pos), stamp, scope.cloned())),
                );
            }
        }
        routes.remove(bound);
        pages.push(Page {
            id,
            attrs: attrs.clone(),
            linked: impact_event.is_some_and(|event| references_event(tree, event)),
            routes,
            marks,
        });
    }
    Ok(pages)
}

impl Index {
    // Project each referenced route once, sharing it across all dependent
    // chapters. Explicit route reviews already have their own projected index.
    pub(in crate::mcp_service) fn dependencies(c: &Connection, b: &Board) -> Result<Self> {
        let pages = manuscript(c, None, true, None)?;
        let mut index = Self::build(b, &pages);
        let mut users: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        for page in &pages {
            for id in &page.routes {
                users.entry(id).or_default().push(&page.id);
            }
        }
        for (route, ids) in users {
            let projected = if route.is_empty() {
                let mut shared = b.clone();
                shared.route_id = Some(String::new());
                shared
            } else if b.has_route(route) {
                b.clone().select(&json!({"routeId":route}), true)?.0
            } else {
                continue;
            };
            let view = Self::build(&projected, &pages);
            for id in ids {
                if let Some(hash) = view.document_digest(id) {
                    let chapter = index.chapters.get_mut(id).unwrap();
                    chapter.local_times.insert(route.into(), hash);
                    chapter
                        .local_lines
                        .extend(view.used_lines(id).into_iter().map(str::to_owned));
                }
            }
        }
        Ok(index)
    }
}

pub(in crate::mcp_service) fn context(
    c: &Connection,
    args: &Value,
    dynamic: bool,
) -> Result<(Board, Option<Value>, Value)> {
    let Some(position) = context_position(args)? else {
        let (board, route) = Board::for_query(c, args, dynamic)?;
        return Ok((board, route, Value::Null));
    };
    let id = string(position, "documentId")?;
    let d = reads::lookup(c, id)?.ok_or("INVALID_ARGUMENT: documentId")?;
    at(c, args, &doc::parse(&d.content))
}

pub(super) fn at(
    c: &Connection,
    args: &Value,
    tree: &Value,
) -> Result<(Board, Option<Value>, Value)> {
    let pos = &args["time"];
    let id = string(pos, "documentId")?;
    let ids = routes_at(tree, pos)?;
    let explicit = args.get("routeId");
    if ids.iter().any(|id| id == "?") {
        return Err("INVALID_ARGUMENT: 正文路线待确定，请先标明适用路线".into());
    }
    if !ids.is_empty()
        && (explicit.is_some_and(|key| !ids.iter().any(|s| key == s))
            || args.get("choices").is_some())
    {
        return Err("INVALID_ARGUMENT: 正文路线与查询路线不一致".into());
    }
    let mut request = args.clone();
    if ids.len() == 1 {
        request["routeId"] = json!(ids[0]);
    }
    let base = Board::load(c)?;
    let pages = manuscript(c, None, false, None)?;
    if ids.len() > 1 && explicit.is_none() {
        let mut views = Vec::new();
        for route in ids {
            request["routeId"] = json!(route);
            let (view, _) = base.clone().select(&request, true)?;
            views.push(Index::build(&view, &pages).query(id, tree, pos)?);
        }
        let time = consensus(views)?;
        let (board, info) = base.select(args, true)?;
        return Ok((board, info, time));
    }
    let (mut board, info) = base.select(&request, true)?;
    if ids.is_empty()
        && explicit.is_none()
        && args.get("choices").is_none()
        && !route_key(&tree["attrs"]).is_empty()
    {
        board.route_id = Some(String::new());
    }
    let time = Index::build(&board, &pages).query(id, tree, pos)?;
    Ok((board, info, time))
}

// Compare each clock separately. Identity and location of a marker are not
// the time itself. Two distinct markers may specify the very same instant.
fn common_clock(points: &[&Value], count: usize) -> Value {
    let first = points[0];
    let unknown = points.len() != count || points.iter().any(|p| p["uncertain"] == true);
    let differs = points.iter().any(|p| {
        p["eventId"] != first["eventId"]
            || p["phase"].as_str().unwrap_or("during")
                != first["phase"].as_str().unwrap_or("during")
            || p["value"] != first["value"]
            || p["detail"] != first["detail"]
            || (first["eventId"].is_string() && p["label"] != first["label"])
    });
    let same_source = points.len() == count
        && points.iter().all(|p| {
            p["sourceDocumentId"] == first["sourceDocumentId"] && p["anchorId"] == first["anchorId"]
        });
    if unknown || differs {
        let reason = if unknown {
            "时间待确定"
        } else {
            "时间因路线而异"
        };
        let mut out = json!({"timelineId":first["timelineId"],"name":first["name"],
            "label":reason,"reason":reason,"uncertain":true});
        if same_source {
            out["sourceDocumentId"] = first["sourceDocumentId"].clone();
            out["anchorId"] = first["anchorId"].clone();
        }
        return out;
    }
    let mut out = first.clone();
    if !same_source {
        let fields = out.as_object_mut().unwrap();
        fields.remove("sourceDocumentId");
        fields.remove("anchorId");
    }
    out
}

fn consensus(views: Vec<Value>) -> Result<Value> {
    // A range may cross a marker on just one route. Split at every such
    // boundary before comparing the values in each interval.
    let mut changes = BTreeMap::<Pos, Vec<(usize, &Value)>>::new();
    let mut warnings = BTreeSet::new();
    let mut end = Value::Null;
    for (i, view) in views.iter().enumerate() {
        for row in view["segments"].as_array().unwrap() {
            let start = serde_json::from_value(row["from"].clone()).map_err(err)?;
            changes.entry(start).or_default().push((i, &row["times"]));
            end = row["to"].clone();
        }
        warnings.extend(
            view["checkAnchors"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str),
        );
    }
    let mut current = vec![&Value::Null; views.len()];
    let mut rows = vec![];
    let mut segments = changes.into_iter().peekable();
    while let Some((from, updates)) = segments.next() {
        for (i, times) in updates {
            current[i] = times;
        }
        let mut lines: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
        for point in current
            .iter()
            .flat_map(|v| v.as_array().into_iter().flatten())
        {
            lines
                .entry(field(point, "timelineId"))
                .or_default()
                .push(point);
        }
        let times = lines
            .values()
            .map(|items| common_clock(items, views.len()))
            .collect::<Vec<_>>();
        let to = segments
            .peek()
            .map_or_else(|| end.clone(), |(next, _)| json!(next));
        let mut segment = json!({"from":from,"to":to,"times":times});
        if times.is_empty() {
            segment["reason"] = json!("时间待确定");
        }
        rows.push(segment);
    }
    let mut out =
        json!({"documentId":views[0]["documentId"],"mode":views[0]["mode"],"segments":rows});
    if !warnings.is_empty() {
        out["checkAnchors"] = json!(warnings);
    }
    if out.to_string().len() > 48 * 1024 {
        return Err("INVALID_ARGUMENT: narrow time selection or increase maxTokens".into());
    }
    Ok(out)
}
