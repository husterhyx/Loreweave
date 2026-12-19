//! Shared document invariants used by desktop commands and MCP.
use crate::project_store::Document;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

pub fn hash(value: &Value) -> String {
    format!("{:x}", Sha256::digest(value.to_string().as_bytes()))
}
pub fn revision(d: &Document) -> String {
    // Image URLs are presentation-specific. Asset identity is stable across machines.
    let mut content = parse(&d.content);
    fn normalize(v: &mut Value) {
        if v["type"] == "image" && v["attrs"]["assetId"].is_string() {
            if let Some(a) = v["attrs"].as_object_mut() {
                a.remove("src");
            }
        }
        if let Some(a) = v["content"].as_array_mut() {
            for c in a {
                normalize(c);
            }
        }
    }
    normalize(&mut content);
    let mut fields=json!([
        d.id,
        d.title,
        d.kind,
        d.icon,
        d.icon_color,
        content,
        d.directory_id,
        d.sort_order
    ]);
    if let Some(p)=&d.setting {fields.as_array_mut().unwrap().push(json!(p));}
    hash(&fields)
}
pub fn parse(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or_else(|_| json!({"type":"doc","content": raw.lines().map(|s| if s.is_empty() {json!({"type":"paragraph"})} else {json!({"type":"paragraph","content":[{"type":"text","text":s}]})}).collect::<Vec<_>>()}))
}
pub fn references(content: &str) -> BTreeSet<String> {
    fn walk(v: &Value, ids: &mut BTreeSet<String>) {
        if matches!(
            v["type"].as_str(),
            Some("documentReference" | "manualLink" | "flagReference" | "flagToken")
        ) {
            if let Some(id) = v["attrs"]["targetId"].as_str() {
                ids.insert(id.into());
            }
        }
        if let Some(o) = v.as_object() {
            for c in o.values() {
                walk(c, ids);
            }
        }
        if let Some(a) = v.as_array() {
            for c in a {
                walk(c, ids);
            }
        }
    }
    let mut ids = BTreeSet::new();
    walk(&parse(content), &mut ids);
    ids
}
pub fn text(v: &Value) -> String {
    let mut s = v["text"].as_str().unwrap_or("").to_string();
    if v["type"] == "flagPlan" && v["attrs"]["secretId"].as_str().unwrap_or_default().is_empty() {
        s.push_str(v["attrs"]["title"].as_str().unwrap_or_default());
        s.push_str(v["attrs"]["note"].as_str().unwrap_or_default());
    }
    if v["type"] == "flagToken" {
        s.push_str(v["attrs"]["title"].as_str().unwrap_or("Flag"));
    }
    if let Some(a) = v["content"].as_array() {
        for c in a {
            s.push_str(&text(c));
            if matches!(
                c["type"].as_str(),
                Some("paragraph" | "heading" | "callout")
            ) {
                s.push('\n');
            }
        }
    }
    s
}
pub fn sync_references(c: &rusqlite::Connection, id: &str, content: &str) -> Result<(), String> {
    c.execute(
        "DELETE FROM document_references WHERE source_document_id=?1",
        [id],
    )
    .map_err(|e| e.to_string())?;
    for target in references(content) {
        c.execute(
            "INSERT OR IGNORE INTO document_references SELECT ?1,id FROM documents WHERE id=?2",
            rusqlite::params![id, target],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn validate(
    v: &Value,
    documents: &[Document],
    assets: &BTreeSet<String>,
) -> Result<(), String> {
    fn walk(
        v: &Value,
        parent: &str,
        depth: usize,
        docs: &[Document],
        assets: &BTreeSet<String>,
    ) -> Result<(), String> {
        if depth > 48 {
            return Err("INVALID_ARGUMENT: content is too deeply nested".into());
        }
        let t = v["type"]
            .as_str()
            .ok_or("INVALID_ARGUMENT: missing node type")?;
        let inline = matches!(t, "text" | "hardBreak" | "flagToken");
        let legal = match parent {
            "" => t == "doc",
            "doc" | "blockquote" => matches!(
                t,
                "paragraph"
                    | "heading"
                    | "callout"
                    | "blockquote"
                    | "bulletList"
                    | "orderedList"
                    | "codeBlock"
                    | "horizontalRule"
                    | "flagPlan"
                    | "image"
            ),
            "paragraph" | "heading" | "callout" => inline,
            "bulletList" | "orderedList" => t == "listItem",
            "listItem" => matches!(t, "paragraph" | "bulletList" | "orderedList" | "blockquote"),
            "codeBlock" => t == "text",
            _ => false,
        };
        if !legal {
            return Err(format!("INVALID_ARGUMENT: {t} is not valid in {parent}"));
        }
        if t == "text" && v["text"].as_str().is_none_or(str::is_empty) {
            return Err("INVALID_ARGUMENT: empty text node".into());
        }
        if t == "heading" && !matches!(v["attrs"]["level"].as_u64(), Some(1..=6)) {
            return Err("INVALID_ARGUMENT: heading level".into());
        }
        if t == "image" {
            let id = v["attrs"]["assetId"]
                .as_str()
                .ok_or("INVALID_ARGUMENT: use an existing image assetId")?;
            if !assets.contains(id) {
                return Err("INVALID_ARGUMENT: image does not belong to this project".into());
            }
        }
        if t == "flagToken" {
            let id = v["attrs"]["targetId"].as_str().unwrap_or("");
            if !docs.iter().any(|d| d.id == id && d.kind == "flag")
                || !matches!(v["attrs"]["phase"].as_str(), Some("setup" | "payoff"))
                || v["attrs"]["tokenId"].as_str().is_none_or(str::is_empty)
            {
                return Err("INVALID_ARGUMENT: invalid Flag token".into());
            }
        }
        if let Some(marks) = v.get("marks") {
            for m in marks
                .as_array()
                .ok_or("INVALID_ARGUMENT: marks must be an array")?
            {
                let mt = m["type"].as_str().unwrap_or("");
                if !matches!(
                    mt,
                    "bold"
                        | "italic"
                        | "strike"
                        | "underline"
                        | "code"
                        | "textStyle"
                        | "highlight"
                        | "spoiler"
                        | "documentReference"
                        | "ignoreReference"
                        | "manualLink"
                        | "flagReference"
                        | "link"
                ) {
                    return Err(format!("INVALID_ARGUMENT: unsupported mark {mt}"));
                }
                if matches!(mt, "documentReference" | "manualLink" | "flagReference") {
                    if let Some(id) = m["attrs"]["targetId"].as_str() {
                        if !docs.iter().any(|d| d.id == id) {
                            return Err("INVALID_ARGUMENT: missing reference target".into());
                        }
                    }
                }
                if let Some(href) = m["attrs"]["href"].as_str() {
                    if !href.starts_with("https://") && !href.starts_with("http://") {
                        return Err("INVALID_ARGUMENT: only http(s) links are accepted".into());
                    }
                }
            }
        }
        if let Some(children) = v.get("content") {
            for child in children
                .as_array()
                .ok_or("INVALID_ARGUMENT: content must be an array")?
            {
                walk(child, t, depth + 1, docs, assets)?;
            }
        }
        Ok(())
    }
    walk(v, "", 0, documents, assets)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn revisions_ignore_image_url_hydration_but_detect_text_and_move() {
        let mut d=Document{ id:"doc".into(), content:json!({"type":"doc","content":[{"type":"image","attrs":{"assetId":"image","src":"asset://old"}}]}).to_string(), ..Default::default() };
        let revision = revision(&d);
        d.content = d
            .content
            .replace("asset://old", "https://asset.localhost/new");
        assert_eq!(revision, super::revision(&d));
        d.directory_id = Some("folder".into());
        assert_ne!(revision, super::revision(&d));
    }
    #[test]
    fn rejects_malformed_and_external_asset_nodes() {
        let valid = json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"保留格式","marks":[{"type":"bold"}]}]}]});
        assert!(validate(&valid, &[], &BTreeSet::new()).is_ok());
        assert!(validate(
            &json!({"type":"doc","content":[{"type":"text","text":"invalid root text"}]}),
            &[],
            &BTreeSet::new()
        )
        .is_err());
        assert!(validate(&json!({"type":"doc","content":[{"type":"image","attrs":{"assetId":"unknown","src":"file:///secret"}}]}),&[],&BTreeSet::new()).is_err());
        assert!(validate(&json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"x","marks":[{"type":"manualLink","attrs":{"href":"javascript:alert(1)"}}]}]}]}),&[],&BTreeSet::new()).is_err());
    }
}
