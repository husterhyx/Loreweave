//! The desktop picker and MCP read the same IDs, defaults and theme colors.
use serde_json::{json, Value};
use std::{collections::HashSet, sync::OnceLock};

fn catalog() -> &'static Value {
    static DATA: OnceLock<Value> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("../../src/lib/icon-catalog.json")).unwrap()
    })
}

pub fn default_icon(kind: &str, base: Option<&str>) -> &'static str {
    let defaults = &catalog()["defaults"];
    let key = if kind == "setting" {
        base.unwrap_or(kind)
    } else {
        kind
    };
    defaults[key]
        .as_str()
        .or_else(|| defaults[kind].as_str())
        .unwrap_or("file-text")
}

pub fn default_color() -> &'static str {
    catalog()["colors"][0]["value"].as_str().unwrap()
}

pub fn list(args: &Value) -> Value {
    let query = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    let group = args["group"].as_str();
    let data = catalog();
    let mut groups = Vec::new();
    let mut items = Vec::new();
    for icon in data["icons"].as_array().unwrap() {
        let g = icon["group"].as_str().unwrap();
        if !groups.contains(&g) {
            groups.push(g);
        }
        if group.is_some_and(|filter| filter != g) {
            continue;
        }
        let terms = ["id", "label", "keywords", "group"]
            .map(|k| icon[k].as_str().unwrap())
            .join(" ");
        if query.split_whitespace().all(|term| terms.contains(term)) {
            items.push(icon);
        }
    }
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(40).clamp(1, 100) as usize;
    let total = items.len();
    let next = offset.saturating_add(limit);
    json!({"items":items.into_iter().skip(offset).take(limit).collect::<Vec<_>>(),
        "total":total,"nextOffset":(next<total).then_some(next),"groups":groups,
        "colors":data["colors"], "defaults":data["defaults"]})
}

// Only validate fields explicitly supplied. Other metadata may be from a different client version.
pub fn resolve(
    args: &Value,
    kind: &str,
    base: Option<&str>,
    current: (&str, &str),
) -> Result<(String, String), String> {
    let icon = match args["icon"].as_str() {
        None => current.0,
        Some("default") => default_icon(kind, base),
        Some(id)
            if catalog()["icons"]
                .as_array()
                .unwrap()
                .iter()
                .any(|i| i["id"] == id) =>
        {
            id
        }
        _ => return Err("INVALID_ARGUMENT: unknown icon, see list_icons".into()),
    };
    let color = match args["iconColor"].as_str() {
        None => current.1,
        Some(raw) => catalog()["colors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == raw || c["value"].as_str().unwrap().eq_ignore_ascii_case(raw))
            .ok_or("INVALID_ARGUMENT: unknown iconColor, see list_icons")?["value"]
            .as_str()
            .unwrap(),
    };
    Ok((icon.into(), color.into()))
}

pub fn plan(snapshot: &Value, args: &Value) -> Result<Value, String> {
    let docs = snapshot["documents"]
        .as_array()
        .ok_or("NOT_FOUND: project")?;
    let mut seen = HashSet::new();
    let mut items = Vec::new();
    let mut changed = 0;
    for patch in args["items"]
        .as_array()
        .ok_or("INVALID_ARGUMENT: missing items")?
    {
        let id = patch["documentId"]
            .as_str()
            .ok_or("INVALID_ARGUMENT: documentId")?;
        if !seen.insert(id) {
            return Err("INVALID_ARGUMENT: duplicate documentId".into());
        }
        if patch.get("icon").is_none() && patch.get("iconColor").is_none() {
            return Err("INVALID_ARGUMENT: icon or iconColor required".into());
        }
        let d = docs
            .iter()
            .find(|d| d["id"] == id)
            .ok_or_else(|| format!("NOT_FOUND: document {id}"))?;
        let kind = d["kind"].as_str().unwrap();
        let base = d["setting"]["base"].as_str();
        let current = (
            d["icon"].as_str().unwrap_or(""),
            d["iconColor"].as_str().unwrap_or(""),
        );
        let (icon, color) = resolve(patch, kind, base, current)?;
        let custom = (!current.0.is_empty() && current.0 != default_icon(kind, base))
            || (!current.1.is_empty() && !current.1.eq_ignore_ascii_case(default_color()));
        let status = if args["onlyDefault"] != false && custom {
            "skippedCustom"
        } else if current == (icon.as_str(), color.as_str()) {
            "unchanged"
        } else {
            changed += 1;
            "changed"
        };
        let before = json!({"icon":current.0,"iconColor":current.1});
        let after = if status == "changed" {
            json!({"icon":icon,"iconColor":color})
        } else {
            before.clone()
        };
        items.push(json!({"documentId":id,"title":d["title"],"status":status,"before":before,"after":after}));
    }
    Ok(json!({"items":items,"changed":changed,"preview":args["preview"]}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_has_distinct_ids_and_valid_defaults() {
        let rows = catalog()["icons"].as_array().unwrap();
        let ids: HashSet<_> = rows.iter().map(|i| i["id"].as_str().unwrap()).collect();
        assert_eq!(ids.len(), rows.len());
        for v in catalog()["defaults"].as_object().unwrap().values() {
            assert!(ids.contains(v.as_str().unwrap()));
        }
        assert_eq!(default_icon("setting", Some("character")), "user");
        assert_eq!(default_icon("setting", Some("place")), "map-pin");
        assert_eq!(list(&json!({"query":"宝剑"}))["items"][0]["id"], "sword");
        assert_eq!(list(&json!({"limit":5}))["nextOffset"], 5);
    }
}
