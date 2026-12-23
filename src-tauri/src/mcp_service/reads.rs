#[cfg(test)]
mod tests;

use super::events::branches::flags;
use super::{doc, err, flag_occurrences, metadata, page, store, string, Result};
use crate::setting::{self, Hit};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const COLUMNS: &str = store::DOCUMENT_COLUMNS;
const MAX_BYTES: usize = 64 * 1024;

pub(super) fn lookup(c: &Connection, id: &str) -> Result<Option<store::Document>> {
    let mut stmt = c
        .prepare_cached(&format!("SELECT {COLUMNS} FROM documents WHERE id=?1"))
        .map_err(err)?;
    let mut doc = stmt
        .query_row([id], store::document_row)
        .optional()
        .map_err(err)?;
    if let Some(d) = &mut doc {
        d.revision = doc::revision(d);
    }
    Ok(doc)
}

fn bounds(args: &Value) -> (usize, usize) {
    (
        args["offset"].as_u64().unwrap_or(0) as usize,
        args["limit"].as_u64().unwrap_or(50).clamp(1, 200) as usize,
    )
}

const FILTER:&str="(?1 IS NULL OR kind=?1) AND (?2 IS NULL OR (kind='setting' AND (COALESCE(json_extract((SELECT profile FROM setting_profiles WHERE document_id=documents.id),'$.base'),'general')=?2 OR json_extract((SELECT profile FROM setting_profiles WHERE document_id=documents.id),'$.custom')=?2)))";
fn describe(item: &mut Value, profile: Option<&crate::setting::Profile>, args: &Value) {
    if item["kind"] != "setting"
        || (args["view"] == "compact"
            && args.get("settingType").is_none()
            && args["includeSummary"] != true)
    {
        return;
    }
    item["settingType"] = json!(profile.map_or("general", |p| if p.custom.is_empty() {
        &p.base
    } else {
        &p.custom
    }));
    if let Some(p) = profile {
        if !p.custom.is_empty() {
            item["base"] = json!(p.base);
        }
        if args["includeSummary"] == true {
            item["summary"] = json!(p.summary);
        }
    }
}
fn list(c: &Connection, args: &Value) -> Result<Value> {
    let compact = args["view"] == "compact";
    let kind = args["kind"].as_str();
    let filter = crate::setting::filter(c, args)?;
    let (offset, limit) = bounds(args);
    let total: usize = c
        .query_row(
            &format!("SELECT count(*) FROM documents WHERE {FILTER}"),
            params![kind, filter],
            |r| r.get::<_, i64>(0).map(|n| n as usize),
        )
        .map_err(err)?;
    let cols = if compact && filter.is_none() && args["includeSummary"] != true {
        "id,title,kind,NULL"
    } else if compact {
        "id,title,kind,(SELECT profile FROM setting_profiles WHERE document_id=documents.id)"
    } else {
        COLUMNS
    };
    let sql = format!(
        "SELECT {cols} FROM documents WHERE {FILTER}
         ORDER BY kind,directory_id,sort_order,id LIMIT ?3 OFFSET ?4"
    );
    let mut q = c.prepare(&sql).map_err(err)?;
    let items = q
        .query_map(
            params![kind, filter, limit as i64, offset.min(total) as i64],
            |row| {
                if compact {
                    let id: String = row.get(0)?;
                    let title: String = row.get(1)?;
                    let kind: String = row.get(2)?;
                    let mut v = json!({"id":id,"title":title,"kind":kind});
                    let p = row
                        .get::<_, Option<String>>(3)?
                        .map(|raw| serde_json::from_str(&raw))
                        .transpose()
                        .map_err(|e| {
                            rusqlite::Error::FromSqlConversionFailure(
                                3,
                                rusqlite::types::Type::Text,
                                Box::new(e),
                            )
                        })?;
                    describe(&mut v, p.as_ref(), args);
                    Ok(v)
                } else {
                    let mut d = store::document_row(row)?;
                    d.revision = doc::revision(&d);
                    let mut v = metadata(&d);
                    describe(&mut v, d.setting.as_ref(), args);
                    Ok(v)
                }
            },
        )
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    let next = offset.saturating_add(items.len());
    Ok(json!({"items":items,"total":total,"nextOffset":(next<total).then_some(next)}))
}

fn setting_snippet(hit: Hit<'_>, query: &str, limit: usize) -> (&'static str, String) {
    let (field, prefix, value) = match hit {
        Hit::Type { custom, base } => {
            let name = if custom.is_empty() {
                base.into()
            } else {
                format!("{custom}（{base}）")
            };
            return ("type", format!("类型：{name}"));
        }
        Hit::Alias(name) => ("alias", "别名：".into(), name),
        Hit::Summary(summary) => ("summary", String::new(), summary),
        Hit::Attribute(a) => ("attribute", format!("{}：", a.key), a.value.as_str()),
    };
    // Keep the key visible and spend the remaining characters around the hit.
    let space = limit.saturating_sub(prefix.chars().count());
    let length = value.chars().count();
    if length <= space {
        return (field, format!("{prefix}{value}"));
    }
    let lower = value.to_lowercase();
    let index = lower[..lower.find(query).unwrap_or(0)].chars().count();
    let width = space.saturating_sub(2);
    let lead = width.saturating_sub(query.chars().count()).min(30);
    let start = index.saturating_sub(lead).min(length - width);
    let mut snippet = prefix;
    if start > 0 {
        snippet.push('…');
    }
    snippet.extend(value.chars().skip(start).take(width));
    if start + width < length {
        snippet.push('…');
    }
    (field, snippet)
}

fn search(c: &Connection, args: &Value) -> Result<Value> {
    let query = string(args, "query")?.to_lowercase();
    let compact = args["view"] == "compact";
    let (offset, limit) = bounds(args);
    let sql = format!(
        "SELECT {COLUMNS} FROM documents WHERE {FILTER}
         ORDER BY kind,directory_id,sort_order,id"
    );
    let mut q = c.prepare(&sql).map_err(err)?;
    let mut rows = q
        .query(params![
            args["kind"].as_str(),
            crate::setting::filter(c, args)?
        ])
        .map_err(err)?;
    let mut items = Vec::new();
    let mut total = 0;
    while let Some(row) = rows.next().map_err(err)? {
        let mut d = store::document_row(row).map_err(err)?;
        let content = flags::public_tree(&d.content);
        let text = doc::text(&content);
        let lower = text.to_lowercase();
        let hit = lower.find(&query);
        let profile_hit = if d.kind == "setting" {
            setting::find_match(d.setting.as_ref(), &query)
        } else {
            None
        };
        if hit.is_none() && profile_hit.is_none() && !d.title.to_lowercase().contains(&query) {
            continue;
        }
        total += 1;
        if total <= offset || items.len() >= limit {
            continue;
        }
        d.revision = doc::revision(&d);
        let mut item = if compact {
            json!({"id":d.id,"title":d.title,"kind":d.kind,"revision":d.revision})
        } else {
            metadata(&d)
        };
        describe(&mut item, d.setting.as_ref(), args);
        let cap = if compact { 96 } else { 160 };
        if let Some(matched) = profile_hit {
            let (field, snippet) = setting_snippet(matched, &query, cap);
            item["settingMatch"] = json!(field);
            item["snippet"] = json!(snippet);
        } else if !compact || hit.is_some() {
            let ci = lower[..hit.unwrap_or(0)].chars().count();
            let snippet: String = text.chars().skip(ci.saturating_sub(30)).take(cap).collect();
            item["snippet"] = json!(snippet);
        } else {
            item["titleOnly"] = json!(true);
        }
        if let Some(pos) = hit.filter(|_| compact) {
            // Count the same separators as the legacy plain-text renderer.
            let mut end = 0;
            let index = blocks(&content).iter().position(|b| {
                end += doc::text(b).to_lowercase().len()
                    + usize::from(matches!(
                        b["type"].as_str(),
                        Some("heading" | "paragraph" | "callout")
                    ));
                end > pos
            });
            item["blockIndex"] = json!(index);
        }
        items.push(item);
    }
    let next = offset.saturating_add(items.len());
    Ok(json!({"items":items,"total":total,"nextOffset":(next<total).then_some(next)}))
}

fn blocks(v: &Value) -> &[Value] {
    v["content"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

// Separate metadata from user-authored text. Never copy links' URLs or image src.
pub(super) fn separated(child: &Value) -> bool {
    matches!(
        child["type"].as_str(),
        Some(
            "paragraph"
                | "heading"
                | "callout"
                | "listItem"
                | "blockquote"
                | "bulletList"
                | "orderedList"
        )
    )
}
// Keep editing offsets and memory fingerprints stable. Only route readers
// suppress inline Flag labels. Semantic output receives a permission-filtered tree.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum RenderMode {
    Text,
    Reading,
    Source,
    Semantic,
}

pub(super) fn render(
    v: &Value,
    index: usize,
    text: &mut String,
    refs: &mut Vec<Value>,
    mode: RenderMode,
) {
    let semantic = matches!(mode, RenderMode::Semantic | RenderMode::Source);
    if semantic {
        if v["type"] == "flagPlan"
            && v["attrs"].is_object()
            && (mode == RenderMode::Semantic
                || v["attrs"]["secretId"]
                    .as_str()
                    .unwrap_or_default()
                    .is_empty())
        {
            refs.push(json!({"block":index,"flagPlan":v["attrs"]}));
        }
        if v["type"] == "storyCue" {
            refs.push(json!({"block":index,"offset":text.chars().count(),"storyCue":v["attrs"]}));
        }
        if v["attrs"]["storyScope"].is_object() {
            refs.push(json!({"block":index,"offset":text.chars().count(),"storyScope":v["attrs"]["storyScope"]}));
        }
        if v["type"] == "timeAnchor" {
            let s = &v["attrs"]["stamp"];
            let mut marker = json!({"block":index,"offset":text.chars().count(),"anchorId":s["id"],"timelineId":s["timelineId"]});
            for k in ["eventId", "phase", "endOf", "detail"] {
                if let Some(val) = s.get(k) {
                    marker[k] = val.clone()
                }
            }
            if s.get("eventId").is_none() && s.get("endOf").is_none() {
                marker["value"] = s["value"].clone()
            }
            refs.push(marker);
        }
        for mark in v["marks"]
            .as_array()
            .into_iter()
            .flatten()
            .chain(std::iter::once(v))
        {
            let a = &mark["attrs"];
            if mark["type"] == "storyRoute" {
                let length = match v["type"].as_str() {
                    Some("hardBreak") => 1,
                    Some("flagToken") => v["attrs"]["title"]
                        .as_str()
                        .unwrap_or("Flag")
                        .chars()
                        .count(),
                    _ => v["text"].as_str().unwrap_or_default().chars().count(),
                };
                let mut span = json!({"block":index,"offset":text.chars().count(),"length":length});
                if a["storyScope"].is_object() {
                    span["storyScope"] = a["storyScope"].clone();
                } else {
                    span["routeId"] = json!(a["routeId"].as_str().unwrap_or_default());
                }
                refs.push(span);
            }
            if let Some(id) = a["targetId"].as_str() {
                match mark["type"].as_str() {
                    Some("manualLink" | "documentReference") => {
                        refs.push(json!({"block":index,"targetId":id}));
                    }
                    Some("flagToken" | "flagReference") => {
                        let mut marker = json!({"block":index,"targetId":id,
                            "phase":a["phase"].as_str().unwrap_or("setup"),"tokenId":a["tokenId"]});
                        if mode == RenderMode::Semantic {
                            for key in ["planId", "setupIds", "stage", "stageExplicit"] {
                                if !a[key].is_null() {
                                    marker[key] = a[key].clone();
                                }
                            }
                        }
                        refs.push(marker);
                    }
                    _ => {}
                }
            }
        }
    }
    match v["type"].as_str() {
        Some("image") => {
            text.push_str("[图片]");
            if semantic {
                let a = &v["attrs"];
                let mut image = json!({"block":index,"assetId":a["assetId"]});
                for field in ["alt", "title"] {
                    if let Some(s) = a[field].as_str().filter(|s| !s.is_empty()) {
                        image[field] = json!(s);
                    }
                }
                refs.push(image);
            }
        }
        Some("hardBreak") => text.push('\n'),
        Some("flagPlan") if mode == RenderMode::Semantic => {
            for field in ["title", "note"] {
                text.push_str(v["attrs"][field].as_str().unwrap_or_default());
            }
        }
        Some("flagPlan") => text.push_str(&doc::text(v)),
        Some("flagToken") if mode == RenderMode::Reading => {}
        Some("flagToken") => text.push_str(v["attrs"]["title"].as_str().unwrap_or("Flag")),
        _ => text.push_str(v["text"].as_str().unwrap_or_default()),
    }
    for (i, child) in blocks(v).iter().enumerate() {
        if i > 0 && separated(child) {
            text.push('\n');
        }
        render(child, index, text, refs, mode);
    }
}

// Formatting and automatic links split a single passage into multiple
// text nodes. Report one contiguous range while keeping every other ref.
fn compact_passages(refs: Vec<Value>) -> Vec<Value> {
    if !refs.iter().any(|r| r.get("length").is_some()) {
        return refs;
    }
    let mut out: Vec<Value> = Vec::with_capacity(refs.len());
    let mut last: Option<usize> = None;
    for r in refs {
        if let Some(len) = r["length"].as_u64() {
            if let Some(i) = last {
                let prev = &mut out[i];
                let n = prev["length"].as_u64().unwrap_or_default();
                if len > 0
                    && prev["block"] == r["block"]
                    && prev["routeId"] == r["routeId"]
                    && prev["storyScope"] == r["storyScope"]
                    && r["offset"].as_u64() == Some(prev["offset"].as_u64().unwrap_or_default() + n)
                {
                    prev["length"] = json!(n + len);
                    continue;
                }
            }
            last = (len > 0).then_some(out.len());
        } else if r.get("offset").is_some() {
            last = None;
        }
        out.push(r);
    }
    out
}

fn check_revision(d: &store::Document, args: &Value) -> Result<()> {
    if (bounds(args).0 > 0 || args.get("expectedRevision").is_some())
        && args["expectedRevision"] != d.revision
    {
        return Err("VERSION_CONFLICT: reread document from offset 0".into());
    }
    Ok(())
}

fn project(d: &store::Document, content: &Value, mode: &str, start: usize, limit: usize) -> Value {
    let all = blocks(content);
    let end = start.saturating_add(limit).min(all.len());
    let mut out = json!({
        "id":d.id, "title":d.title, "revision":d.revision, "offset":start, "total":all.len(),
        "nextOffset":(end<all.len()).then_some(end)
    });
    let mut lines = Vec::new();
    let mut refs = Vec::new();
    for (index, b) in all.iter().enumerate().take(end).skip(start) {
        if mode == "outline" {
            if b["type"] == "heading" {
                lines.push(json!({"block":index,"level":b["attrs"]["level"],"title":doc::text(b)}));
            }
        } else {
            let mut text = String::new();
            let projection = if mode == "semantic" {
                RenderMode::Semantic
            } else {
                RenderMode::Text
            };
            render(b, index, &mut text, &mut refs, projection);
            lines.push(Value::String(text));
        }
    }
    if mode == "semantic" {
        let scenes = super::scenes::semantic(all, start, end);
        if !scenes.is_empty() {
            out["scenes"] = json!(scenes);
        }
        if content["attrs"]["storyScope"].is_object() {
            out["storyScope"] = content["attrs"]["storyScope"].clone()
        }
        if let Some(id) = content["attrs"]["routeId"].as_str() {
            out["routeId"] = json!(id)
        }
        if let Some(m) = content["attrs"]["timeMode"].as_str() {
            out["timeMode"] = json!(m)
        }
    }
    if !refs.is_empty() {
        out["refs"] = Value::Array(compact_passages(refs));
    }
    out[if mode == "outline" {
        "headings"
    } else {
        "blocks"
    }] = Value::Array(lines);
    out
}

fn single(c: &Connection, args: &Value) -> Result<Value> {
    let d = lookup(c, string(args, "documentId")?)?.ok_or("NOT_FOUND: document")?;
    check_revision(&d, args)?;
    if d.kind != "body" && args.get("time").is_some() {
        return Err("INVALID_ARGUMENT: time requires a body document".into());
    }
    if ["eventId", "timelineId", "phase", "includeRelations"]
        .iter()
        .any(|k| args.get(*k).is_some())
        && args["mode"] != "setting"
    {
        return Err("INVALID_ARGUMENT: 读取关系请用 setting 模式".into());
    }
    if args["mode"] == "setting" {
        if d.kind != "setting" {
            return Err("INVALID_ARGUMENT: expected a setting".into());
        }
        let mut result = json!({"document":metadata(&d),"revision":d.revision,
            "setting":d.setting.as_ref().map(crate::setting::Profile::for_mcp),
            "hasCover":d.setting.as_ref().is_some_and(|p|p.cover_asset_id.is_some())});
        if args["includeRelations"] == true || args.get("eventId").is_some() {
            let mut a = args.clone();
            a["settingId"] = json!(d.id);
            result["relations"] = super::events::world::read(c, &a)?;
        }
        return Ok(result);
    }
    let mode = args["mode"].as_str().unwrap_or("full");
    let content = if matches!(mode, "full" | "semantic") {
        flags::for_read(c, &d.content, args["includeSecrets"] == true)?
    } else {
        flags::public_tree(&d.content)
    };
    let time = args
        .get("time")
        .map(|a| super::events::time::query(c, &d.id, &content, a))
        .transpose()?;
    if mode == "full" {
        let mut content = content;
        let raw = content
            .get_mut("content")
            .and_then(Value::as_array_mut)
            .map(std::mem::take)
            .unwrap_or_default();
        let mut result = page(raw, args);
        if let Some(t) = time {
            result["time"] = t
        }
        if let Some(id) = content["attrs"]["routeId"].as_str() {
            result["routeId"] = json!(id)
        }
        if let Some(m) = content["attrs"]["timeMode"].as_str() {
            result["timeMode"] = json!(m)
        }
        result["document"] = metadata(&d);
        result["revision"] = json!(d.revision);
        result["text"] = json!(doc::text(&json!({"content":result["items"]})));
        return Ok(result);
    }
    let (offset, limit) = bounds(args);
    let mut result = project(&d, &content, mode, offset, limit);
    if let Some(t) = time {
        result["time"] = t
    }
    Ok(result)
}

fn batch_item(
    c: &Connection,
    request: &Value,
    mode: &str,
    include_secrets: bool,
    time: Option<&(super::events::time::Index, Value)>,
    remaining: usize,
    first: bool,
) -> Result<Value> {
    let id = string(request, "documentId")?;
    let Some(d) = lookup(c, id)? else {
        return Ok(json!({"id":id,"error":"NOT_FOUND"}));
    };
    if check_revision(&d, request).is_err() {
        return Ok(json!({"id":id,"error":"VERSION_CONFLICT"}));
    }
    let (start, limit) = bounds(request);
    let content = if mode == "semantic" {
        flags::for_read(c, &d.content, include_secrets)?
    } else {
        flags::public_tree(&d.content)
    };
    let total = blocks(&content).len();
    if start > total {
        return Ok(json!({"id":id,"error":"INVALID_OFFSET"}));
    }
    let scope = match request.get("time").zip(time) {
        Some((a, (idx, schema))) => {
            match super::validate_arguments(schema, a).and_then(|_| {
                if content["attrs"]["routeId"].is_string() || d.content.contains("\"storyRoute\"")
                    || d.content.contains("\"storyScope\"") {
                    super::events::time::query(c, id, &content, a)
                } else {
                    idx.query(id, &content, a)
                }
            }) {
                Ok(value) => Some(value),
                Err(e) => {
                    let Some(message) = e.strip_prefix("INVALID_ARGUMENT: ") else {
                        return Err(e);
                    };
                    // An unrecognized parameter name can itself exceed the page budget.
                    let detail: String = message.chars().take(160).collect();
                    return Ok(
                        json!({"id":id,"error":"INVALID_ARGUMENT","message":format!("time: {detail}")}),
                    );
                }
            }
        }
        None => None,
    };
    // Only retry shorter prefixes when the requested page exceeds the budget.
    let mut n = limit.min(total - start);
    let chunk = |n| {
        let mut slice = project(&d, &content, mode, start, n);
        if let Some(value) = &scope {
            slice["time"] = value.clone()
        }
        slice
    };
    let mut slice = chunk(n);
    while n > 1 && slice.to_string().len() > remaining {
        n /= 2;
        slice = chunk(n);
    }
    if first && slice.to_string().len() > remaining {
        return Ok(
            json!({"id":id,"error":"BLOCK_TOO_LARGE","offset":start,"revision":d.revision,"retry":"read_document"}),
        );
    }
    Ok(slice)
}

fn batch(c: &Connection, args: &Value) -> Result<Value> {
    let requests = args["documents"]
        .as_array()
        .ok_or("INVALID_ARGUMENT: documents")?;
    let mode = args["mode"].as_str().unwrap_or("semantic");
    let mut ids = BTreeSet::new();
    for request in requests {
        let id = string(request, "documentId")?;
        if id.len() > 128 || !ids.insert(id) {
            return Err("INVALID_ARGUMENT: duplicate or oversized documentId".into());
        }
    }
    let time = if requests.iter().any(|r| r.get("time").is_some()) {
        let b = super::events::Board::load(c)?;
        Some((
            super::events::time::Index::load(c, &b)?,
            super::time_query_schema(),
        ))
    } else {
        None
    };
    // null is larger than every possible nextIndex (0..9).
    let mut remaining = MAX_BYTES - json!({"items":[],"nextIndex":null}).to_string().len();
    let mut items = vec![];
    for request in requests {
        let item = batch_item(
            c,
            request,
            mode,
            args["includeSecrets"] == true,
            time.as_ref(),
            remaining,
            items.is_empty(),
        )?;
        let size = item.to_string().len();
        if size > remaining {
            break;
        }
        remaining = remaining.saturating_sub(size + 1);
        items.push(item);
    }
    let next = (items.len() < requests.len()).then_some(items.len());
    Ok(json!({"items":items,"nextIndex":next}))
}

pub(super) fn execute(name: &str, id: &str, args: &Value) -> Result<Value> {
    let mut c = store::open_database(id)?;
    let tx = c.transaction().map_err(err)?;
    match name {
        "list_documents" => list(&tx, args),
        "search_documents" => search(&tx, args),
        "read_document" => single(&tx, args),
        "read_documents" => batch(&tx, args),
        "get_references" => {
            let did = string(args, "documentId")?;
            let d = lookup(&tx, did)?.ok_or("NOT_FOUND: document")?;
            if args.get("compareRoutes").is_some(){if args["flagReport"]!=true{return Err("INVALID_ARGUMENT: compareRoutes requires flagReport".into())}let mut a=args.clone();a["inspection"]=json!("flags");a["flagId"]=json!(did);a.as_object_mut().unwrap().remove("documentId");return super::events::branches::audit::query(&tx,&a)}
            if args["flagReport"] == true {
                return super::events::branches::flags::query(&tx, args, &d.revision);
            }
            if [
                "routeId",
                "choices",
                "reading",
                "includePlans",
                "includeExcerpts",
                "knownDigest",
                "offset",
                "maxTokens",
                "includeSecrets",
            ]
            .iter()
            .any(|k| args.get(*k).is_some())
            {
                return Err("INVALID_ARGUMENT: set flagReport=true".into());
            }
            let mut stmt = tx
                .prepare(&format!(
                    "SELECT {COLUMNS} FROM documents ORDER BY kind,directory_id,sort_order,id"
                ))
                .map_err(err)?;
            let mut incoming = Vec::new();
            for row in stmt.query_map([], store::document_row).map_err(err)? {
                let mut source = row.map_err(err)?;
                if doc::references(&source.content).contains(did) {
                    source.revision = doc::revision(&source);
                    incoming.push(metadata(&source));
                }
            }
            Ok(
                json!({"outgoing":doc::references(&d.content),"backlinks":incoming,"flags":flag_occurrences(&flags::for_read(&tx,&d.content,false)?),"revision":d.revision}),
            )
        }
        _ => Err("INVALID_ARGUMENT: unknown tool".into()),
    }
}
