//! Scene operations run in the existing MCP document transaction. A scene
//! owns whole, consecutive top-level blocks, never copies of their content.
use super::*;
use crate::mcp_service::flag_occurrences;

pub(in crate::mcp_service) fn schema() -> Value {
    json!({"type":"array","minItems":1,"maxItems":100,"items":{"type":"object"},
        "description":"Body only, after edits/passages. {op:create,blockIndex,endBlockIndex?,scene?} (0-based, end exclusive; default next boundary). {op:update,sceneId,scene} patch, null clears optional fields. {op:move,sceneId,beforeSceneId?,targetDocumentId?,targetRevision?,inheritRoute?} default append; cross-document requires target revision, keeps route by default. {op:remove,sceneId} unmarks only. scene: title,stage (idea|draft|revision|done),view (limited+pov|multiple|all|unset),place,pov,cast[],events[] (IDs),storyScope (as passages.scope),summary,purpose,mood,fields[{name,value}]. Returns sceneIds by operation index."})
}

fn boundary(block: &Value) -> &Value {
    &block["attrs"]["sceneBoundary"]
}

fn spans(blocks: &[Value]) -> impl Iterator<Item = (usize, usize)> + '_ {
    let mut edges = blocks
        .iter()
        .enumerate()
        .filter(|(_, block)| boundary(block).is_object())
        .map(|(i, _)| i)
        .chain(std::iter::once(blocks.len()))
        .peekable();
    std::iter::from_fn(move || loop {
        let start = edges.next()?;
        let end = *edges.peek()?;
        if boundary(&blocks[start])["id"].is_string() {
            return Some((start, end));
        }
    })
}

pub(in crate::mcp_service) fn semantic(blocks: &[Value], from: usize, to: usize) -> Vec<Value> {
    spans(blocks)
        .filter(|&(start, end)| start < to && from < end && from < to)
        .map(|(start, end)| {
            let mut info = boundary(&blocks[start]).clone();
            info["blockIndex"] = json!(start);
            info["endBlockIndex"] = json!(end);
            info
        })
        .collect()
}

// An unchanged protected node can be round-tripped even when ordinary MCP
// block validation deliberately forbids creating it. Only leaf text may vary.
fn text_only(old: &Value, new: &Value) -> bool {
    if old == new {
        return true;
    }
    let (Some(a), Some(b)) = (old.as_object(), new.as_object()) else {
        return false;
    };
    a.len() == b.len()
        && a.iter().all(|(key, v)| {
            let Some(w) = b.get(key) else { return false };
            if key == "text" && old["type"] == "text" {
                return w.as_str().is_some_and(|s| !s.is_empty());
            }
            if key == "content" {
                if let (Some(left), Some(right)) = (v.as_array(), w.as_array()) {
                    return left.len() == right.len()
                        && left.iter().zip(right).all(|(x, y)| text_only(x, y));
                }
            }
            v == w
        })
}

#[test]
fn scene_opening_edits_preserve_time_flags_and_cues() {
    let original = json!({"type":"paragraph","attrs":{"sceneBoundary":{"id":"night","title":"夜航"}},
    "content":[
        {"type":"timeAnchor","attrs":{"stamp":{"id":"night-time","timelineId":"clock"}}},
        {"type":"text","text":"入夜"},
        {"type":"storyCue","attrs":{"id":"door","kind":"point"}},
        {"type":"flagToken","attrs":{"targetId":"key","tokenId":"brass","phase":"setup"}}
    ]});
    let mut changed = original.clone();
    changed["content"][1]["text"] = json!("夜里起雾了");
    assert!(prepare_block(Some(&original), &mut changed).unwrap());
    for i in [0, 2, 3] {
        let mut deleted = changed.clone();
        deleted["content"].as_array_mut().unwrap().remove(i);
        assert!(prepare_block(Some(&original), &mut deleted).is_err());
    }
    let mut flag_only = original;
    flag_only["content"].as_array_mut().unwrap().drain(0..3);
    let mut plain = json!({"type":"paragraph"});
    assert!(prepare_block(Some(&flag_only), &mut plain).is_err());
    assert!(prepare_block(None, &mut changed).is_err());
}

pub(in crate::mcp_service) fn prepare_block(old: Option<&Value>, new: &mut Value) -> Result<bool> {
    if let Some(old) = old.filter(|b| boundary(b).is_object()) {
        if !new.is_object() || (!new["attrs"].is_null() && !new["attrs"].is_object()) {
            return invalid("invalid block attributes");
        }
        if boundary(new).is_null() {
            new["attrs"]["sceneBoundary"] = boundary(old).clone();
        }
        if boundary(new) != boundary(old) {
            return invalid("use scenes to change a boundary");
        }
        if text_only(old, new) {
            return Ok(true);
        }
        let mut left = old.clone();
        let mut right = new.clone();
        left["attrs"]["sceneBoundary"] = Value::Null;
        right["attrs"]["sceneBoundary"] = Value::Null;
        if marked(&left)
            || marked(&right)
            || time::contains(&left)
            || time::contains(&right)
            || flag_occurrences(&left) != flag_occurrences(&right)
        {
            return invalid("preserve scene opening markers and edit only their adjacent text");
        }
    } else if old.is_some_and(marked) || marked(new) {
        return invalid("protected story markup; use passages or scenes");
    }
    Ok(false)
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Op {
    Create {
        block_index: usize,
        end_block_index: Option<usize>,
        scene: Option<Value>,
    },
    Update {
        scene_id: String,
        scene: Value,
    },
    Remove {
        scene_id: String,
    },
    Move {
        scene_id: String,
        before_scene_id: Option<String>,
        target_document_id: Option<String>,
        target_revision: Option<String>,
        #[serde(default)]
        inherit_route: bool,
    },
}

fn patch(c: &Connection, b: &Board, s: &mut Value, patch: &Value) -> Result<()> {
    let object = patch
        .as_object()
        .ok_or("INVALID_ARGUMENT: scene must be an object")?;
    for (k, v) in object {
        if v.is_null()
            && matches!(
                k.as_str(),
                "summary"
                    | "view"
                    | "purpose"
                    | "mood"
                    | "place"
                    | "pov"
                    | "cast"
                    | "events"
                    | "fields"
                    | "storyScope"
            )
        {
            s.as_object_mut().unwrap().remove(k);
            continue;
        }
        let valid = match k.as_str() {
            "title" | "summary" | "purpose" | "mood" => v.is_string(),
            "place" | "pov" => person_or_place(
                c,
                v,
                if k == "place" {
                    &["place"]
                } else {
                    &["character"]
                },
            )?,
            "stage" => matches!(v.as_str(), Some("idea" | "draft" | "revision" | "done")),
            "view" => matches!(v.as_str(), Some("limited" | "all" | "multiple" | "unset")),
            "cast" | "events" => {
                let mut seen = BTreeSet::new();
                for id in v
                    .as_array()
                    .ok_or("INVALID_ARGUMENT: expected scene ID array")?
                {
                    let valid = if k == "cast" {
                        person_or_place(c, id, &["character", "group"])?
                    } else {
                        b.events.iter().any(|e| e.active() && *id == e.id)
                    };
                    if !valid || !seen.insert(id.as_str().unwrap()) {
                        return invalid("invalid or duplicate scene reference");
                    }
                }
                true
            }
            "fields" => v.as_array().is_some_and(|list| {
                list.iter().all(|f| {
                    f.as_object().is_some_and(|m| m.len() == 2)
                        && f["name"].is_string()
                        && f["value"].is_string()
                })
            }),
            "storyScope" => {
                let mut node = json!({"type":"image"});
                Mark::parse(b, v)?.apply(&mut node)?;
                s[k] = node["attrs"]["storyScope"].take();
                continue;
            }
            _ => false,
        };
        if !valid {
            return invalid(&format!("invalid scene.{k}"));
        }
        s[k] = v.clone();
    }
    if s["view"] == "limited" {
        if !s["pov"].is_string() {
            return invalid("limited view requires a character pov");
        }
    } else if patch["pov"].is_string() {
        return invalid("pov requires limited view");
    } else {
        s.as_object_mut().unwrap().remove("pov");
    }
    Ok(())
}

fn person_or_place(c: &Connection, id: &Value, types: &[&str]) -> Result<bool> {
    let Some(id) = id.as_str() else {
        return Ok(false);
    };
    Ok(reads::lookup(c, id)?.is_some_and(|d| {
        d.kind == "setting" && d.setting.is_none_or(|p| types.contains(&p.base.as_str()))
    }))
}

fn find(blocks: &[Value], id: &str) -> Result<(usize, usize)> {
    let mut matching = spans(blocks).filter(|&(i, _)| boundary(&blocks[i])["id"] == id);
    let span = matching
        .next()
        .ok_or("INVALID_ARGUMENT: sceneId not found in document")?;
    if matching.next().is_some() {
        return invalid("ambiguous sceneId");
    }
    Ok(span)
}

fn clear(block: &mut Value) {
    if let Some(a) = block["attrs"].as_object_mut() {
        a.remove("sceneBoundary");
    }
}
fn normalize(blocks: &mut Vec<Value>) {
    if blocks.is_empty() {
        blocks.push(json!({"type":"paragraph"}))
    }
    let mut open = false;
    for block in blocks {
        if boundary(block)["end"] == true {
            if !open {
                clear(block)
            }
            open = false;
        } else if boundary(block)["id"].is_string() {
            open = true;
        }
    }
}

fn body(c: &Connection, id: &str) -> Result<store::Document> {
    let d = reads::lookup(c, id)?.ok_or("NOT_FOUND: scene document")?;
    if d.kind != "body" {
        return invalid("scenes require a body document");
    }
    Ok(d)
}

fn blocks(root: &mut Value) -> Result<&mut Vec<Value>> {
    let list = root["content"]
        .as_array_mut()
        .ok_or("INVALID_ARGUMENT: missing body blocks")?;
    if list
        .iter()
        .any(|v| !v.is_object() || (!v["attrs"].is_null() && !v["attrs"].is_object()))
    {
        return invalid("invalid scene block attributes");
    }
    Ok(list)
}

fn save(c: &Connection, id: &str, root: &Value) -> Result<()> {
    let raw = root.to_string();
    c.execute(
        "UPDATE documents SET content=?1,updated_at=CURRENT_TIMESTAMP WHERE id=?2",
        rusqlite::params![raw, id],
    )
    .map_err(err)?;
    doc::sync_references(c, id, &raw)
}

fn insert(dst: &mut Vec<Value>, before: Option<&str>, moved: Vec<Value>) -> Result<()> {
    let at = match before {
        Some(id) => find(dst, id)?.0,
        None => dst.len(),
    };
    dst.splice(at..at, moved);
    Ok(())
}

pub(in crate::mcp_service) fn apply(
    c: &Connection,
    did: &str,
    ops: &Value,
    result: &mut Value,
) -> Result<()> {
    let mut source = doc::parse(&body(c, did)?.content);
    let board = Board::load(c)?;
    let mut others: BTreeMap<String, Value> = BTreeMap::new();
    let mut removed_points = Vec::new();
    let operations = ops
        .as_array()
        .filter(|v| (1..=100).contains(&v.len()))
        .ok_or("INVALID_ARGUMENT: expected 1-100 scene operations")?;
    // The other half of a range can be in an untouched third chapter. Compare
    // across the manuscript without blocking unrelated, pre-existing warnings.
    let invalid_before = operations
        .iter()
        .any(|op| op["op"] == "move")
        .then(|| time::Index::load(c, &board).map(time::Index::invalid_range_ids))
        .transpose()?;
    for (i, raw) in operations.iter().enumerate() {
        let scope = reading::scope(&source["attrs"]);
        let list = blocks(&mut source)?;
        let id = match decode::<Op>(raw)? {
            Op::Create {
                block_index: start,
                end_block_index: end,
                scene,
            } => {
                if start >= list.len() || boundary(&list[start])["id"].is_string() {
                    return invalid("start must be an available block");
                }
                if let Some(end) = end {
                    if end <= start
                        || end > list.len()
                        || list[start + 1..end].iter().any(|v| boundary(v).is_object())
                    {
                        return invalid("invalid scene range or overlapping boundary");
                    }
                    if end < list.len() && !boundary(&list[end]).is_object() {
                        list[end]["attrs"]["sceneBoundary"] = json!({"end":true})
                    }
                }
                let id = uuid();
                let mut value = json!({"id":id,"stage":"draft","title":""});
                if let Some(p) = scene {
                    patch(c, &board, &mut value, &p)?
                }
                list[start]["attrs"]["sceneBoundary"] = value;
                id
            }
            Op::Update { scene_id, scene } => {
                let start = find(list, &scene_id)?.0;
                patch(
                    c,
                    &board,
                    &mut list[start]["attrs"]["sceneBoundary"],
                    &scene,
                )?;
                scene_id
            }
            Op::Remove { scene_id } => {
                let start = find(list, &scene_id)?.0;
                list[start]["attrs"]["sceneBoundary"] = json!({"end":true});
                scene_id
            }
            Op::Move {
                scene_id,
                before_scene_id,
                target_document_id,
                target_revision,
                inherit_route,
            } => {
                let (start, end) = find(list, &scene_id)?;
                let mut span: Vec<_> = list.drain(start..end).collect();
                let target = target_document_id.as_deref().unwrap_or(did);
                if target == did {
                    if target_revision.is_some() {
                        return invalid("targetRevision is only for cross-document moves");
                    }
                    insert(list, before_scene_id.as_deref(), span)?;
                } else {
                    let d = body(c, target)?;
                    if target_revision.as_deref() != Some(d.revision.as_str()) {
                        return Err("VERSION_CONFLICT: targetRevision".into());
                    }
                    let dest = others
                        .entry(target.to_owned())
                        .or_insert_with(|| doc::parse(&d.content));
                    let scene = &mut span[0]["attrs"]["sceneBoundary"];
                    if !inherit_route
                        && scene["storyScope"].is_null()
                        && scope != reading::scope(&dest["attrs"])
                    {
                        scene["storyScope"] = if scope.is_null() {
                            json!({"kind":"common"})
                        } else {
                            scope
                        };
                    }
                    for block in &span {
                        walk_cues(block, &mut |attrs| {
                            if attrs["kind"] == "point" {
                                removed_points.push(json!({"cueId":attrs["id"],"remove":true}));
                            }
                        });
                    }
                    let dst = blocks(dest)?;
                    if dst.iter().any(|v| boundary(v)["id"] == scene_id) {
                        return invalid("duplicate sceneId in target");
                    }
                    insert(dst, before_scene_id.as_deref(), span)?;
                }
                scene_id
            }
        };
        normalize(list);
        result["sceneIds"][i.to_string()] = json!(id);
    }
    save(c, did, &source)?;
    for (id, root) in &others {
        save(c, id, root)?;
        result["targetRevisions"][id] = json!(body(c, id)?.revision);
    }
    if let Some(invalid_before) = invalid_before {
        if !time::Index::load(c, &board)?
            .invalid_range_ids()
            .is_subset(&invalid_before)
        {
            return invalid("scene move invalidates a time range");
        }
        for (id, tree) in std::iter::once((did, &source))
            .chain(others.iter().map(|(id, root)| (id.as_str(), root)))
        {
            let mut changed = if id == did {
                std::mem::take(&mut removed_points)
            } else {
                vec![]
            };
            walk_cues(tree, &mut |a| {
                if a["kind"] == "choice" && a["jumps"].is_object() {
                    changed.push(json!({"cueId":a["id"],"jumps":a["jumps"]}));
                }
            });
            check_jumps(c, id, &Value::Array(changed), &Value::Null)?;
        }
    }
    Ok(())
}
