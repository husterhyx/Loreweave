//! Explicit, revision-guarded body operations. Never accept unvalidated story
//! markup in the generic block editor or use offsets from projected text.
use super::*;
use crate::mcp_service::reads;
pub(in crate::mcp_service) mod scenes;

pub(in crate::mcp_service) fn schema(tool: &str) -> Value {
    let description = if tool == "create_document" {
        "Optional body markup after content. See edit_document.passages."
    } else {
        "Scope: {scope,blockIndex?,quote?} (unique quote or offset+endOffset Unicode, else whole block/doc). scope=route ID, '' common, ? pending, null inherit, or {kind:routes,ids}|{kind:event,id}|{kind:node,id,optionId?}. Insert: {blockIndex,offset?,choice:nodeId OR point:label,cueId?,scope?,jumps?:{optionId:{documentId?,pointId?}}}. Offset defaults to end. Update by cueId without blockIndex, or {cueId,remove:true}. Forward jumps only."
    };
    json!({"type":"array","minItems":1,"maxItems":100,"description":description,"items":{"type":"object"}})
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Scope {
    Routes {
        ids: Vec<String>,
    },
    Event {
        id: String,
    },
    Node {
        id: String,
        #[serde(rename = "optionId")]
        option: Option<String>,
    },
    Common {},
    Pending {},
}

// Use the editor's single-route representation so time and review queries
// also inherit named routes. A missing mark and an explicit common mark differ.
struct Mark {
    route: String,
    extra: Value,
    clear: bool,
}
impl Mark {
    fn parse(b: &Board, value: &Value) -> Result<Self> {
        let mut mark = Mark {
            route: String::new(),
            extra: Value::Null,
            clear: value.is_null(),
        };
        if let Some(id) = value.as_str() {
            if !matches!(id, "" | "?") {
                b.branches.route(id)?;
            }
            mark.route = id.into();
        } else if !mark.clear {
            match decode(value)? {
                Scope::Common {} => (),
                Scope::Pending {} => mark.route = "?".into(),
                Scope::Routes { ids } => {
                    if ids.is_empty() || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
                        return invalid("scope.ids must be nonempty and unique");
                    }
                    for id in &ids {
                        b.branches.route(id)?;
                    }
                    if ids.len() == 1 {
                        mark.route.clone_from(&ids[0]);
                    } else {
                        mark.extra = value.clone();
                    }
                }
                Scope::Event { id } => {
                    if !b.events.iter().any(|e| e.active() && e.id == id) {
                        return invalid("scope requires a confirmed event");
                    }
                    mark.extra = value.clone();
                }
                Scope::Node { id, option } => {
                    let valid = b.branches.nodes.iter().any(|n| {
                        n.id == id
                            && match &option {
                                Some(o) => {
                                    n.kind == "choice" && n.options.iter().any(|item| &item.id == o)
                                }
                                None => n.kind == "condition",
                            }
                    });
                    if !valid {
                        return invalid(
                            "scope requires a condition or a choice with a valid optionId",
                        );
                    }
                    mark.extra = value.clone();
                }
            }
        }
        Ok(mark)
    }

    fn apply(&self, n: &mut Value) -> Result<()> {
        if !n["attrs"].is_null() && !n["attrs"].is_object() {
            return invalid("invalid node attrs");
        }
        match n["type"].as_str() {
            Some("doc") => {
                n["attrs"]["routeId"] = if self.route.is_empty() {
                    Value::Null
                } else {
                    json!(self.route)
                };
                n["attrs"]["storyScope"] = self.extra.clone();
            }
            Some("image" | "horizontalRule") => {
                n["attrs"]["storyScope"] = if self.clear {
                    Value::Null
                } else if self.extra.is_object() {
                    self.extra.clone()
                } else {
                    match self.route.as_str() {
                        "" => json!({"kind":"common"}),
                        "?" => json!({"kind":"pending"}),
                        id => json!({"kind":"routes","ids":[id]}),
                    }
                };
            }
            _ => {
                let mut marks = n["marks"].as_array().cloned().unwrap_or_default();
                marks.retain(|m| m["type"] != "storyRoute");
                if !self.clear {
                    marks.push(json!({"type":"storyRoute","attrs":{
                        "routeId":self.route, "storyScope":self.extra
                    }}));
                }
                if marks.is_empty() {
                    if let Some(obj) = n.as_object_mut() {
                        obj.remove("marks");
                    }
                } else {
                    n["marks"] = Value::Array(marks);
                }
            }
        }
        Ok(())
    }
}

fn rendered(node: &Value) -> String {
    let mut text = String::new();
    reads::render(node, 0, &mut text, &mut Vec::new(), reads::RenderMode::Text);
    text
}

// Slice by Unicode scalar values like semantic reads, preserving every mark.
fn split(n: &mut Value, count: usize) -> Value {
    let text = n["text"].as_str().unwrap();
    let cut = text
        .char_indices()
        .nth(count)
        .map_or(text.len(), |(i, _)| i);
    let mut tail = n.clone();
    tail["text"] = json!(&text[cut..]);
    n["text"] = json!(&text[..cut]);
    tail
}

// Traverse nested lists/quotes in the same order as reads::render. Whole
// blocks include zero-width atoms; a quoted text span leaves them alone.
fn paint(
    n: &mut Value,
    pos: &mut usize,
    span: Option<(usize, usize)>,
    mark: &Mark,
) -> Result<bool> {
    let mut changed = false;
    if n["type"] == "codeBlock" {
        return invalid("code blocks cannot carry route marks");
    }
    if matches!(n["type"].as_str(), Some("image" | "horizontalRule")) {
        let start = *pos;
        *pos += rendered(n).chars().count();
        if let Some((a, b)) = span {
            if b <= start || a >= *pos {
                return Ok(false);
            }
            if a > start || b < *pos {
                return invalid("cannot split image");
            }
        }
        mark.apply(n)?;
        return Ok(true);
    }
    let Some(children) = n["content"].as_array_mut() else {
        return Ok(false);
    };
    let mut out = Vec::with_capacity(children.len());
    for (i, mut child) in children.drain(..).enumerate() {
        if i > 0 && reads::separated(&child) {
            *pos += 1;
        }
        if matches!(
            child["type"].as_str(),
            Some("text" | "flagToken" | "hardBreak" | "storyCue" | "timeAnchor")
        ) {
            let start = *pos;
            *pos += rendered(&child).chars().count();
            let mut tail = None;
            if let Some((a, b)) = span {
                if *pos == start || b <= start || a >= *pos {
                    out.push(child);
                    continue;
                }
                if child["type"] != "text" && (a > start || b < *pos) {
                    return invalid("cannot split inline token");
                }
                if b < *pos {
                    tail = Some(split(&mut child, b - start));
                }
                if a > start {
                    let right = split(&mut child, a - start);
                    out.push(child);
                    child = right;
                }
            }
            mark.apply(&mut child)?;
            changed = true;
            out.push(child);
            out.extend(tail);
        } else {
            changed |= paint(&mut child, pos, span, mark)?;
            out.push(child);
        }
    }
    *children = out;
    Ok(changed)
}

fn set_scope(doc: &mut Value, op: &Value, mark: &Mark) -> Result<()> {
    let index = op["blockIndex"].as_u64().map(|n| n as usize);
    let offset = op["offset"].as_u64();
    let end = op["endOffset"].as_u64();
    let quote = op["quote"].as_str();
    if quote.is_none() && index.is_none() && offset.is_none() && end.is_none() {
        return mark.apply(doc);
    }
    let blocks = doc["content"].as_array_mut().ok_or("missing blocks")?;
    let (index, span) = if let Some(q) = quote {
        if q.is_empty() || offset.is_some() || end.is_some() {
            return invalid("supply a nonempty quote without offsets");
        }
        let mut found = None;
        for (i, block) in blocks.iter().enumerate() {
            if index.is_some_and(|v| v != i) {
                continue;
            }
            let text = rendered(block);
            if let Some(byte) = text.find(q) {
                if found.is_some() || text.rfind(q) != Some(byte) {
                    return invalid("ambiguous quote, use blockIndex and offsets");
                }
                let from = text[..byte].chars().count();
                found = Some((i, Some((from, from + q.chars().count()))));
            }
        }
        found.ok_or("quote not found in a single block")?
    } else {
        let i = index.ok_or("blockIndex required with offsets")?;
        let range = match (offset, end) {
            (None, None) => None,
            (Some(a), Some(b)) if a < b => Some((a as usize, b as usize)),
            _ => return invalid("expected offset < endOffset"),
        };
        (i, range)
    };
    let block = blocks.get_mut(index).ok_or("invalid blockIndex")?;
    let mut pos = 0;
    if !paint(block, &mut pos, span, mark)? || span.is_some_and(|(_, end)| end > pos) {
        return invalid("scope outside block or empty selection");
    }
    Ok(())
}

fn insert(
    block: &mut Value,
    offset: Option<usize>,
    mut cue: Value,
    explicit_scope: bool,
) -> Result<()> {
    if !matches!(
        block["type"].as_str(),
        Some("paragraph" | "heading" | "callout")
    ) {
        return invalid("insert a cue in a paragraph, heading or callout");
    }
    if block["content"].is_null() {
        block["content"] = json!([]);
    }
    let children = block["content"].as_array_mut().ok_or("invalid block")?;
    if let Some(at) = offset {
        let mut pos = 0;
        for i in 0..children.len() {
            let end = pos + rendered(&children[i]).chars().count();
            if at < end {
                let mut index = i;
                if at > pos {
                    if children[i]["type"] != "text" {
                        return invalid("cannot split inline token");
                    }
                    if !explicit_scope {
                        if let Some(m) = children[i]["marks"]
                            .as_array()
                            .and_then(|ms| ms.iter().find(|m| m["type"] == "storyRoute"))
                        {
                            cue["marks"] = json!([m]);
                        }
                    }
                    let tail = split(&mut children[i], at - pos);
                    index += 1;
                    children.insert(index, tail);
                }
                children.insert(index, cue);
                return Ok(());
            }
            pos = end;
        }
        if at != pos {
            return invalid("offset outside block");
        }
    }
    children.push(cue);
    Ok(())
}

fn walk_cues(n: &Value, f: &mut impl FnMut(&Value)) {
    if n["type"] == "storyCue" {
        f(&n["attrs"]);
    }
    if let Some(children) = n["content"].as_array() {
        for child in children {
            walk_cues(child, f);
        }
    }
}
fn find_parent<'a>(doc: &'a mut Value, id: &str) -> Option<(&'a mut Vec<Value>, usize)> {
    let children = doc.get_mut("content")?.as_array_mut()?;
    if let Some(i) = children
        .iter()
        .position(|c| c["type"] == "storyCue" && c["attrs"]["id"] == id)
    {
        return Some((children, i));
    }
    children.iter_mut().find_map(|c| find_parent(c, id))
}

fn configure(b: &Board, did: &str, op: &Value, cue: &mut Value) -> Result<()> {
    let a = &mut cue["attrs"];
    if let Some(label) = op["point"].as_str() {
        if a["kind"] != "point" || op.get("choice").is_some() || op.get("jumps").is_some() {
            return invalid("point cannot be a choice or have jumps");
        }
        required(label, 80)?;
        a["label"] = json!(label.trim());
        return Ok(());
    }
    if a["kind"] != "choice" {
        return invalid("expected a choice");
    }
    let node = op["choice"]
        .as_str()
        .or_else(|| a["nodeId"].as_str())
        .unwrap_or("");
    let n = b
        .branches
        .nodes
        .iter()
        .find(|n| n.id == node && n.kind == "choice")
        .ok_or("unknown choice, use manage_branches first")?;
    a["nodeId"] = json!(n.id);
    a["label"] = json!(n.title);
    if let Some(jumps) = op.get("jumps") {
        a["jumps"] = jumps.clone();
    }
    for (option, dest) in a["jumps"].as_object_mut().ok_or("invalid jumps")? {
        if !n.options.iter().any(|item| item.id == *option) {
            return invalid("unknown option in jumps");
        }
        if dest.as_object().is_none_or(|o| {
            o.iter().any(|(k, v)| {
                !matches!(k.as_str(), "documentId" | "pointId")
                    || v.as_str().is_none_or(|s| s.trim().is_empty())
            })
        }) {
            return invalid("jump requires {documentId?,pointId?}");
        }
        if dest.get("documentId").is_none() {
            dest["documentId"] = json!(did);
        }
        if dest["documentId"] == did && dest.get("pointId").is_none() {
            return invalid("same-document jump needs a later pointId");
        }
    }
    Ok(())
}

fn operation(b: &Board, did: &str, doc: &mut Value, op: &Value) -> Result<Option<String>> {
    for (key, v) in op.as_object().ok_or("missing operation")? {
        let valid = match key.as_str() {
            "scope" => true,
            "choice" | "point" | "cueId" | "quote" => v.is_string(),
            "blockIndex" | "offset" | "endOffset" => v.as_u64().is_some(),
            "jumps" => v.is_object(),
            "remove" => v == true,
            _ => false,
        };
        if !valid {
            return invalid(&format!("invalid {key}"));
        }
    }
    let scope = op.get("scope").map(|v| Mark::parse(b, v)).transpose()?;
    let configure_cue = ["choice", "point", "jumps"]
        .iter()
        .any(|k| op.get(k).is_some());
    let remove = op["remove"] == true;
    if !configure_cue && !remove && op.get("cueId").is_none() {
        set_scope(doc, op, scope.as_ref().ok_or("missing scope or cue")?)?;
        return Ok(None);
    }
    if op.get("endOffset").is_some() || op.get("quote").is_some() {
        return invalid("use blockIndex and optional offset to insert a cue");
    }
    let index = op["blockIndex"].as_u64();
    let mut id = op["cueId"].as_str().map(str::to_owned);
    if index.is_some() && id.is_none() {
        id = Some(uuid());
    }
    let id = id.ok_or("cueId required to update or remove")?;
    required(&id, 100)?;
    let mut matches = 0;
    walk_cues(doc, &mut |a| {
        if a["id"] == id {
            matches += 1
        }
    });
    if let Some(i) = index {
        if matches != 0 {
            return invalid("duplicate cueId");
        }
        if remove || (op.get("choice").is_none() && op.get("point").is_none()) {
            return invalid("insert requires choice or point");
        }
        let kind = if op.get("choice").is_some() {
            "choice"
        } else {
            "point"
        };
        let mut cue =
            json!({"type":"storyCue","attrs":{"kind":kind,"id":id,"nodeId":"","jumps":{}}});
        configure(b, did, op, &mut cue)?;
        if let Some(s) = &scope {
            s.apply(&mut cue)?;
        }
        let block = doc["content"]
            .get_mut(i as usize)
            .ok_or("invalid blockIndex")?;
        insert(
            block,
            op["offset"].as_u64().map(|v| v as usize),
            cue,
            scope.is_some(),
        )?;
        return Ok(Some(id));
    }
    if matches != 1 || op.get("offset").is_some() {
        return invalid("need a unique existing cueId and no offset");
    }
    let (children, i) = find_parent(doc, &id).ok_or("missing cue")?;
    if remove {
        if configure_cue || scope.is_some() {
            return invalid("remove takes only cueId");
        }
        children.remove(i);
    } else {
        if !configure_cue && scope.is_none() {
            return invalid("no change supplied for cueId");
        }
        if configure_cue {
            configure(b, did, op, &mut children[i])?;
        }
        if let Some(s) = scope {
            s.apply(&mut children[i])?;
        }
    }
    Ok(None)
}

fn at(i: usize, msg: &str) -> String {
    format!(
        "INVALID_ARGUMENT: passages[{i}]: {}",
        msg.trim_start_matches("INVALID_ARGUMENT: ")
    )
}

pub(in crate::mcp_service) fn apply(
    c: &Connection,
    did: &str,
    kind: &str,
    doc: &mut Value,
    ops: &Value,
    result: &mut Value,
) -> Result<()> {
    if kind != "body" {
        return invalid("passages require a body document");
    }
    let b = Board::load(c)?;
    let mut ids = BTreeMap::new();
    for (i, op) in ops
        .as_array()
        .ok_or("INVALID_ARGUMENT: passages")?
        .iter()
        .enumerate()
    {
        if let Some(id) = operation(&b, did, doc, op).map_err(|e| at(i, &e))? {
            if op.get("cueId").is_none() {
                ids.insert(i.to_string(), id);
            }
        }
    }
    if !ids.is_empty() {
        result["cueIds"] = json!(ids);
    }
    Ok(())
}

// Check the final tree inside the write transaction. A batch may refer to
// a point created later in the same request. Existing unrelated broken links
// must not stop the author from fixing a different choice.
pub(in crate::mcp_service) fn check_jumps(
    c: &Connection,
    did: &str,
    ops: &Value,
    result: &Value,
) -> Result<()> {
    let mut changed = BTreeMap::new();
    let mut removed = BTreeMap::new();
    let ops = ops.as_array().ok_or("INVALID_ARGUMENT: passages")?;
    for (i, op) in ops.iter().enumerate() {
        if let Some(id) = op["cueId"]
            .as_str()
            .or_else(|| result["cueIds"][i.to_string()].as_str())
        {
            if op["remove"] == true {
                removed.insert(id, i);
            }
            changed.insert(id, i);
        }
    }
    if removed.is_empty() && !ops.iter().any(|op| op.get("jumps").is_some()) {
        return Ok(());
    }
    let mut chapters = BTreeMap::new();
    let mut points = BTreeMap::new();
    let mut links = Vec::new();
    let mut stmt = c.prepare(reading::CHAPTERS).map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let doc_id: String = row.get(0).map_err(err)?;
        let order = chapters.len();
        chapters.insert(doc_id.clone(), order);
        let raw: &str = row.get_ref(2).map_err(err)?.as_str().map_err(err)?;
        if !raw.contains("\"storyCue\"") {
            continue;
        }
        let mut seq = 0;
        walk_cues(&doc::parse(raw), &mut |attrs| {
            seq += 1;
            let id = attrs["id"].as_str().unwrap_or_default();
            if attrs["kind"] == "point" {
                points
                    .entry((doc_id.clone(), id.to_owned()))
                    .and_modify(|pos| *pos = None)
                    .or_insert(Some(seq));
            } else if let Some(jumps) = attrs["jumps"].as_object() {
                for target in jumps.values() {
                    let doc = target["documentId"].as_str().unwrap_or_default();
                    let point = target["pointId"].as_str().unwrap_or_default();
                    if doc_id == did && changed.contains_key(id) {
                        links.push((changed[id], seq, doc.to_owned(), point.to_owned()));
                    } else if doc == did && removed.contains_key(point) {
                        let from = if doc_id == did { seq } else { 0 };
                        links.push((removed[point], from, doc.to_owned(), point.to_owned()));
                    }
                }
            }
        });
    }
    for (i, from, target, point) in links {
        let Some(&order) = chapters.get(&target) else {
            return Err(at(i, "jump target must be an existing body document"));
        };
        if from != 0 && order < chapters[did] {
            return Err(at(i, "backward jump"));
        }
        if !point.is_empty() {
            let Some(Some(to)) = points.get(&(target.clone(), point)) else {
                return Err(at(
                    i,
                    "missing or ambiguous pointId; detach existing jumps before removal",
                ));
            };
            if target == did && *to <= from {
                return Err(at(i, "pointId must follow the choice"));
            }
        }
    }
    Ok(())
}

// Called in the publication transaction so forward jumps see the new chapter
// at its actual reading position. Use the same scope and option rules as MCP.
pub(crate) fn validate_recovered(
    c: &Connection,
    docs: &[store::Document],
    did: &str,
    kind: &str,
    tree: &Value,
) -> Result<()> {
    fn check(b: &Board, did: &str, n: &Value, ops: &mut Vec<Value>) -> Result<()> {
        let a = &n["attrs"];
        for field in ["storyScope", "routeId"] {
            if !a[field].is_null() {
                Mark::parse(b, &a[field])?;
            }
        }
        if n["type"] == "storyCue" && a["kind"] == "choice" {
            let mut cue = n.clone();
            configure(b, did, &json!({}), &mut cue)?;
            ops.push(json!({"cueId":a["id"],"jumps":a["jumps"]}));
        }
        if n["type"] == "timeAnchor" {
            let stamp = &a["stamp"];
            if !b.clocks.iter().any(|t| stamp["timelineId"] == t.id)
                || stamp["eventId"].as_str().is_some_and(|id| {
                    !b.events.iter().any(|e| e.active() && e.id == id)
                })
            {
                return invalid("时间锚点关联的时间线或事件已失效");
            }
        }
        for child in ["marks", "content"].iter().flat_map(|k| n[*k].as_array()).flatten() {
            check(b, did, child, ops)?;
        }
        Ok(())
    }
    flags::validate(c, docs, did, kind, tree)?;
    let mut ops = vec![];
    let board = Board::load(c)?;
    check(&board, did, tree, &mut ops)?;
    if time::contains(tree) {
        time::Index::load(c, &board)?.check_recovered_ranges(did)?;
    }
    check_jumps(c, did, &Value::Array(ops), &Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clear_and_explicit_common_are_distinct_even_in_nested_content() {
        let mut doc = json!({"type":"doc","content":[{"type":"blockquote","content":[
            {"type":"paragraph","content":[{"type":"text","text":"雪"}]},
            {"type":"paragraph","content":[{"type":"text","text":"🌲风声","marks":[{"type":"italic"}]}]}
        ]},{"type":"image","attrs":{"assetId":"x"}}]});
        let b = Board::default();
        operation(&b, "d", &mut doc, &json!({"scope":"?"})).unwrap();
        assert_eq!(doc["attrs"]["routeId"], "?");
        operation(
            &b,
            "d",
            &mut doc,
            &json!({"scope":"","blockIndex":0,"offset":3,"endOffset":5}),
        )
        .unwrap();
        let text = &doc["content"][0]["content"][1]["content"];
        assert_eq!(text[0]["text"], "🌲");
        assert_eq!(text[1]["text"], "风声");
        assert_eq!(text[1]["marks"][1]["attrs"]["routeId"], "");
        operation(&b, "d", &mut doc, &json!({"scope":null,"quote":"风声"})).unwrap();
        assert_eq!(
            doc["content"][0]["content"][1]["content"][1]["marks"],
            json!([{"type":"italic"}])
        );
        operation(&b, "d", &mut doc, &json!({"scope":"","blockIndex":1})).unwrap();
        assert_eq!(doc["content"][1]["attrs"]["storyScope"]["kind"], "common");
        operation(&b, "d", &mut doc, &json!({"scope":null,"blockIndex":1})).unwrap();
        assert!(doc["content"][1]["attrs"]["storyScope"].is_null());
    }

    #[test]
    fn quotes_preserve_anchors_and_atomic_flags() {
        let doc = json!({"type":"doc","content":[{"type":"paragraph","content":[
            {"type":"timeAnchor","attrs":{"stamp":{"id":"day"}}},
            {"type":"flagToken","attrs":{"title":"铜铃","tokenId":"bell"}},
            {"type":"hardBreak"},{"type":"text","text":"响了"}
        ]}]});
        let b = Board::default();
        for op in [
            json!({"scope":"","quote":"铜"}),
            json!({"point":"门口","blockIndex":0,"offset":1}),
        ] {
            assert!(operation(&b, "d", &mut doc.clone(), &op).is_err());
        }
        let mut after = doc.clone();
        operation(
            &b,
            "d",
            &mut after,
            &json!({"scope":"?","quote":"铜铃\n响了"}),
        )
        .unwrap();
        let inline = &after["content"][0]["content"];
        assert_eq!(inline[0], doc["content"][0]["content"][0]);
        assert_eq!(inline[1]["attrs"]["tokenId"], "bell");
        assert_eq!(inline[3]["marks"][0]["attrs"]["routeId"], "?");
    }
}
