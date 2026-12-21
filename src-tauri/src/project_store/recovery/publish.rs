use super::*;
use crate::mcp_service::events::branches;

type Ids = HashMap<String, String>;
fn remap(field: &mut Value, ids: &Ids) {
    if let Some(id) = field.as_str().and_then(|id| ids.get(id)) {
        *field = json!(id);
    }
}

// First allocate all instance identities, then repair local references. Never
// replace IDs in ordinary text, shared Flag plans, routes, choices or events.
pub(super) fn rekey(tree: &mut Value, source: &str, new_id: &str) -> Result<()> {
    let (mut setups, mut times, mut cues) = (Ids::new(), Ids::new(), Ids::new());
    let mut duplicate = false;
    visit(tree, &mut |n| {
        if n["attrs"]["sceneBoundary"]["id"].is_string() {
            n["attrs"]["sceneBoundary"]["id"] = json!(uuid());
        }
        let (field, map) = match n["type"].as_str() {
            Some("flagToken") => (&mut n["attrs"]["tokenId"], &mut setups),
            Some("flagPlan") => (&mut n["attrs"]["id"], &mut setups),
            Some("timeAnchor") => (&mut n["attrs"]["stamp"]["id"], &mut times),
            Some("storyCue") => (&mut n["attrs"]["id"], &mut cues),
            _ => return,
        };
        let fresh = uuid();
        if let Some(old) = field.as_str().filter(|s| !s.is_empty()) {
            duplicate |= map.insert(old.to_owned(), fresh.clone()).is_some();
        }
        *field = json!(fresh);
    });
    if duplicate {
        return Err("草稿内有重复标记，无法安全确定对应关系".into());
    }
    visit(tree, &mut |n| match n["type"].as_str() {
        Some("flagToken" | "flagPlan") => {
            if let Some(ids) = n["attrs"].get_mut("setupIds").and_then(Value::as_array_mut) {
                for id in ids {
                    remap(id, &setups)
                }
            }
        }
        Some("timeAnchor") => {
            if let Some(end) = n["attrs"]["stamp"].get_mut("endOf") {
                remap(end, &times)
            }
        }
        Some("storyCue") => {
            if let Some(jumps) = n["attrs"].get_mut("jumps").and_then(Value::as_object_mut) {
                for dest in jumps.values_mut() {
                    if dest.is_object()
                        && (dest["documentId"] == source || dest["documentId"].is_null())
                    {
                        dest["documentId"] = json!(new_id);
                        if let Some(point) = dest.get_mut("pointId") {
                            remap(point, &cues)
                        }
                    }
                }
            }
        }
        Some("manualLink" | "documentReference") if n["attrs"]["targetId"] == source => {
            n["attrs"]["targetId"] = json!(new_id);
        }
        _ => (),
    });
    Ok(())
}

fn strip_links(tree: &mut Value, files: &HashMap<String, PathBuf>) {
    visit(tree, &mut |n| {
        if let Some(attrs) = n.get_mut("attrs").and_then(Value::as_object_mut) {
            for field in ["routeId", "storyScope", "timeMode", "sceneBoundary"] {
                attrs.remove(field);
            }
        }
        if let Some(marks) = n.get_mut("marks").and_then(Value::as_array_mut) {
            marks.retain(|m| {
                !matches!(
                    m["type"].as_str(),
                    Some("documentReference" | "manualLink" | "flagReference" | "storyRoute")
                )
            });
        }
        if let Some(children) = n.get_mut("content").and_then(Value::as_array_mut) {
            children.retain(|child| {
                !matches!(
                    child["type"].as_str(),
                    Some("flagToken" | "timeAnchor" | "storyCue" | "flagPlan")
                )
            });
        }
        if n["type"] == "image"
            && !n["attrs"]["assetId"]
                .as_str()
                .is_some_and(|id| files.contains_key(id))
        {
            *n = online_image_note(n).unwrap_or_else(
                || json!({"type":"paragraph","content":[{"type":"text","text":"[图片缺失]"}]}),
            );
        }
    });
    if tree["content"].as_array().is_some_and(Vec::is_empty) {
        tree["content"] = json!([{"type":"paragraph"}]);
    }
}

pub(super) fn insert(
    tx: &Connection,
    pid: &str,
    draft: Draft,
    plain: bool,
    profile: Option<PromotionSetting>,
) -> Result<Document> {
    let Draft {
        mut document,
        recovery,
    } = draft;
    if recovery.detached && !plain {
        return Err("跨项目恢复的草稿需移除原项目关联后再转正".into());
    }
    let type_color = if let Some(form) = profile {
        if recovery.kind != "setting" {
            return Err("只有设定草稿可以补充设定资料".into());
        }
        document.title = form.title;
        document.setting = Some(form.setting);
        form.type_color
    } else {
        // Existing aliases belong to the original setting. Only take aliases
        // the author explicitly supplied for the new document.
        if let Some(profile) = &mut document.setting {
            profile.aliases.clear();
        }
        None
    };
    let files = image_files(&project_path(pid)?)?;
    if !plain && assets(&document).iter().any(|id| !files.contains_key(id)) {
        return Err("图片缺失，请先补齐图片或选择移除失效关联".into());
    }
    document.id = uuid();
    document.kind = recovery.kind;
    if let Some(profile) = &mut document.setting {
        if profile
            .cover_asset_id
            .as_ref()
            .is_some_and(|id| !files.contains_key(id))
        {
            profile.cover_asset_id = None;
        }
    }
    let mut tree = doc::parse(&document.content);
    if plain {
        strip_links(&mut tree, &files);
    } else {
        rekey(&mut tree, &recovery.source_document_id, &document.id)?;
    }
    document.content = tree.to_string();
    align_flag_titles(tx, &mut document.content)?;
    if !plain {
        let mut lookup = tx
            .prepare("SELECT kind FROM documents WHERE id=?1")
            .map_err(err)?;
        for id in doc::references(&document.content) {
            if id != document.id && !lookup.exists([&id]).map_err(err)? {
                return Err("关联文档已失效，请先核对引用".into());
            }
        }
        let mut bad_flag = false;
        visit(&mut tree, &mut |n| {
            if matches!(n["type"].as_str(), Some("flagToken" | "flagReference")) {
                let id = n["attrs"]["targetId"].as_str().unwrap_or("");
                bad_flag |=
                    lookup.query_row([id], |r| r.get::<_, String>(0)).as_deref() != Ok("flag");
            }
        });
        if bad_flag {
            return Err("伏笔关联已失效".into());
        }
    }
    insert_document(tx, pid, &mut document, type_color)?;
    if !plain {
        let mut stmt=tx.prepare(&format!("SELECT {DOCUMENT_COLUMNS} FROM documents WHERE id<>?1 AND kind IN ('body','flag') AND (instr(content,'flagPlan') OR instr(content,'flagToken'))")).map_err(err)?;
        let docs = stmt
            .query_map([&document.id], document_row)
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        branches::validate_recovered(tx, &docs, &document.id, &document.kind, &tree)
            .map_err(|e| format!("草稿的剧情关联需要核对 · {e}"))?;
    }
    Ok(document)
}
