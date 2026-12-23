//! Shared desktop and MCP rules. All writes run inside the document transaction.
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const BASES: [&str; 6] = ["general", "character", "place", "group", "item", "concept"];
const BASE_NAMES: [&str; BASES.len()] =
    ["通用", "人物", "地点", "组织与群体", "物品", "规则与概念"];

// Keep a reference to the actual field. Only search results on the requested page
// need an excerpt. Context queries only need to know what matched.
pub enum Hit<'a> {
    Type { custom: &'a str, base: &'static str },
    Alias(&'a str),
    Summary(&'a str),
    Attribute(&'a Attribute),
}

pub fn find_match<'a>(profile: Option<&'a Profile>, query: &str) -> Option<Hit<'a>> {
    if query.is_empty() {
        return None;
    }
    let (base, custom) = profile.map_or(("general", ""), |p| (p.base.as_str(), p.custom.as_str()));
    let label = BASE_NAMES[BASES.iter().position(|b| *b == base)?];
    let has = |s: &str| s.to_lowercase().contains(query);
    // Match the whole API identifier so a short fragment such as "it" does
    // not turn every item in a project into a search hit.
    if base == query || label.contains(query) || has(custom) {
        return Some(Hit::Type {
            custom,
            base: label,
        });
    }
    let p = profile?;
    if let Some(alias) = p.aliases.iter().find(|a| has(&a.name)) {
        return Some(Hit::Alias(&alias.name));
    }
    if has(&p.summary) {
        return Some(Hit::Summary(&p.summary));
    }
    p.attributes
        .iter()
        .find(|a| has(&a.key) || has(&a.value))
        .map(Hit::Attribute)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Alias {
    pub name: String,
    #[serde(default)]
    pub auto: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Attribute {
    pub key: String,
    pub value: String,
    #[serde(
        default,
        rename = "showOnHover",
        skip_serializing_if = "std::ops::Not::not"
    )]
    pub show_on_hover: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub base: String,
    #[serde(default)]
    pub custom: String,
    pub summary: String,
    #[serde(default)]
    pub aliases: Vec<Alias>,
    #[serde(default)]
    pub attributes: Vec<Attribute>,
    #[serde(
        default,
        rename = "coverAssetId",
        skip_serializing_if = "Option::is_none"
    )]
    pub cover_asset_id: Option<String>,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn types(c: &Connection) -> Result<BTreeMap<String, String>, String> {
    let mut q = c
        .prepare("SELECT name,base FROM setting_types")
        .map_err(err)?;
    let rows = q
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}
#[tauri::command]
pub fn list_setting_types(project_id: String) -> Result<BTreeMap<String, String>, String> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    types(&crate::project_store::open_database(&project_id)?)
}

#[tauri::command(async)]
pub fn list_setting_type_colors(project_id: String) -> Result<BTreeMap<String, String>, String> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let db = crate::project_store::open_database(&project_id)?;
    let mut q = db
        .prepare("SELECT name,color FROM setting_type_colors")
        .map_err(err)?;
    let rows = q
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(err)?;
    rows.collect::<rusqlite::Result<_>>().map_err(err)
}

// An ordinary autosave never carries a color, so it cannot overwrite a choice
// made while editing another document of the same type.
pub fn save_type_color(
    c: &Connection,
    profile: Option<&Profile>,
    color: &str,
) -> Result<(), String> {
    let name = profile
        .map(|p| p.custom.as_str())
        .filter(|s| !s.is_empty())
        .ok_or("INVALID_ARGUMENT: 仅自定义类型可设置颜色")?;
    match color {
        "violet" => c.execute("DELETE FROM setting_type_colors WHERE name=?1", [name]),
        "slate" | "blue" | "teal" | "green" | "amber" | "orange" | "rose" | "pink" => c.execute(
            "INSERT OR REPLACE INTO setting_type_colors(name,color) VALUES(?1,?2)",
            params![name, color],
        ),
        _ => return Err("INVALID_ARGUMENT: 请选择有效的类型颜色".into()),
    }
    .map_err(err)?;
    Ok(())
}

pub fn filter(c: &Connection, a: &serde_json::Value) -> Result<Option<String>, String> {
    let Some(t) = a["settingType"].as_str() else {
        return Ok(None);
    };
    if a["kind"].as_str().is_some_and(|k| k != "setting")
        || !(BASES.contains(&t) || types(c)?.contains_key(t))
    {
        return Err(
            "INVALID_ARGUMENT: settingType requires kind=setting and a valid base or custom type"
                .into(),
        );
    }
    Ok(Some(t.into()))
}
impl Profile {
    pub fn from_mcp(value: &serde_json::Value, previous: Option<&Self>) -> Result<Self, String> {
        if value.get("coverAssetId").is_some() {
            return Err("INVALID_ARGUMENT: 封面由作者在桌面端设置".into());
        }
        let mut p: Self =
            serde_json::from_value(value.clone()).map_err(|e| format!("INVALID_ARGUMENT: {e}"))?;
        if let Some(old) = previous {
            p.cover_asset_id.clone_from(&old.cover_asset_id);
            // Legacy clients omit this field. Preserve by key even when rows move.
            for (index, a) in p.attributes.iter_mut().enumerate() {
                if value["attributes"][index].get("showOnHover").is_none() {
                    a.show_on_hover = old
                        .attributes
                        .iter()
                        .any(|o| o.key == a.key && o.show_on_hover);
                }
            }
        }
        Ok(p)
    }

    pub fn for_mcp(&self) -> serde_json::Value {
        serde_json::json!({
            "base":self.base,"custom":self.custom,"summary":self.summary,"aliases":self.aliases,
            "attributes": self.attributes.iter().map(|a| serde_json::json!({
                "key":a.key,"value":a.value,"showOnHover":a.show_on_hover
            })).collect::<Vec<_>>()
        })
    }

    // Validate the final count in save(), so a swap works in either order.
    pub fn patch_hover(&mut self, changes: &[serde_json::Value]) -> Result<(), String> {
        let mut seen = HashSet::new();
        for change in changes {
            let key = change["key"].as_str().ok_or("INVALID_ARGUMENT: key")?;
            if !seen.insert(key) {
                return Err(format!("INVALID_ARGUMENT: 重复的悬浮属性「{key}」"));
            }
            let attr = self
                .attributes
                .iter_mut()
                .find(|a| a.key == key)
                .ok_or_else(|| {
                    format!("INVALID_ARGUMENT: 未找到属性「{key}」，请先读取设定资料")
                })?;
            attr.show_on_hover = change["showOnHover"]
                .as_bool()
                .ok_or("INVALID_ARGUMENT: showOnHover")?;
        }
        Ok(())
    }

    fn validate(&self, title: &str) -> Result<(), String> {
        let valid = |s: &str, n: usize| !s.is_empty() && s.trim() == s && s.chars().count() <= n;
        if !BASES.contains(&self.base.as_str()) || !valid(&self.summary, 300) {
            return Err("INVALID_ARGUMENT: 请选择主类型并填写 1–300 字的简短介绍".into());
        }
        if !self.custom.is_empty()
            && (!valid(&self.custom, 32)
                || BASES.contains(&self.custom.as_str())
                || BASE_NAMES.contains(&self.custom.as_str()))
        {
            return Err("INVALID_ARGUMENT: 自定义类型名称无效或与基础类型重复".into());
        }
        let mut seen = HashSet::from([title]);
        if self.aliases.len() > 64
            || self
                .aliases
                .iter()
                .any(|a| !valid(&a.name, 100) || !seen.insert(&a.name))
        {
            return Err("INVALID_ARGUMENT: 别名不能为空、超过 100 字或与本设定名称及其他别名重复，最多 64 个".into());
        }
        let mut keys = HashSet::new();
        if self.attributes.iter().filter(|a| a.show_on_hover).count() > 4 {
            return Err("INVALID_ARGUMENT: 最多选择 4 项属性用于悬浮显示".into());
        }
        if self.attributes.len() > 64
            || self
                .attributes
                .iter()
                .any(|a| !valid(&a.key, 60) || !valid(&a.value, 500) || !keys.insert(&a.key))
        {
            return Err("INVALID_ARGUMENT: 属性名和内容必填，名称不能重复，最多 64 项".into());
        }
        Ok(())
    }
}

// Legacy documents may still lack a profile. Their title reserves the same namespace.
pub fn save(
    c: &Connection,
    id: &str,
    kind: &str,
    title: &str,
    profile: Option<&Profile>,
    creating: bool,
) -> Result<(), String> {
    if kind != "setting" {
        return if profile.is_some() {
            Err("INVALID_ARGUMENT: 仅设定文档可填写设定资料".into())
        } else {
            Ok(())
        };
    }
    if let Some(p) = profile {
        p.validate(title)?;
    } else if creating {
        return Err("INVALID_ARGUMENT: setting.base and setting.summary required".into());
    }
    let mut names = BTreeMap::from([(title, true)]);
    if let Some(p) = profile {
        for a in &p.aliases {
            names.insert(&a.name, a.auto);
        }
    }
    let mut q=c.prepare("SELECT d.title, s.profile FROM documents d LEFT JOIN setting_profiles s ON d.id=s.document_id WHERE d.kind='setting' AND d.id<>?1").map_err(err)?;
    let mut rows = q.query([id]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let owner: String = row.get(0).map_err(err)?;
        let check = |word: &str, auto: bool| -> Result<(), String> {
            if names.get(word).is_some_and(|own| auto || *own) {
                Err(format!("INVALID_ARGUMENT: 「{word}」与设定《{owner}》的名称或别名冲突，请更名或关闭对应别名自动关联"))
            } else {
                Ok(())
            }
        };
        check(&owner, true)?;
        if let Some(raw) = row.get::<_, Option<String>>(1).map_err(err)? {
            for a in serde_json::from_str::<Profile>(&raw).map_err(err)?.aliases {
                check(&a.name, a.auto)?;
            }
        }
    }
    if let Some(p) = profile {
        if !p.custom.is_empty() {
            if types(c)?.get(&p.custom).is_some_and(|base| base != &p.base) {
                return Err("INVALID_ARGUMENT: 同名自定义类型已有不同的基础类型".into());
            }
            c.execute(
                "INSERT OR IGNORE INTO setting_types(name,base) VALUES(?1,?2)",
                params![p.custom, p.base],
            )
            .map_err(err)?;
        }
        c.execute(
            "INSERT OR REPLACE INTO setting_profiles(document_id,profile) VALUES(?1,?2)",
            params![id, serde_json::to_string(p).map_err(err)?],
        )
        .map_err(err)?;
    }
    Ok(())
}
