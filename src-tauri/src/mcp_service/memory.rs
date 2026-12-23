//! Local project data. The desktop and MCP share validation and source tracking.
use super::{doc, err, reads, store, string, Result};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::LazyLock;

pub(super) mod context;
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::{benchmark, exercise};

// The desktop's project picker and MCP both start with this exact layout.
// Do not infer a new layout when loading an existing project.
static PRESETS: LazyLock<BTreeMap<String, Value>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/lib/workbenchPresets.json"))
        .expect("invalid workbench presets")
});
const KINDS: &[&str] = &[
    "principle",
    "decision",
    "preference",
    "rejected",
    "question",
    "summary",
    "event",
];
const AUTO: &[&str] = &["summary", "event", "question"];

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Profile {
    pub(super) project_type: String,
    #[serde(default)]
    custom_name: String,
    #[serde(default)]
    brief: String,
    #[serde(default)]
    auto_accept: BTreeSet<String>,
    // Extension space for optional modules, independent of type.
    #[serde(default)]
    modules: BTreeMap<String, Value>,
}
impl Default for Profile {
    fn default() -> Self {
        Self {
            project_type: "general".into(),
            custom_name: String::new(),
            brief: String::new(),
            auto_accept: BTreeSet::new(),
            modules: BTreeMap::new(),
        }
    }
}
impl Profile {
    // Missing data on existing projects still uses the original opt-in defaults.
    pub(crate) fn for_new_project() -> Self {
        Self {
            auto_accept: AUTO.iter().map(|kind| (*kind).to_owned()).collect(),
            ..Self::default()
        }
    }

    pub(super) fn from_mcp(args: &Value) -> Result<Self> {
        let mut profile = Self::for_new_project();
        if let Some(kind) = args["projectType"].as_str() {
            profile.project_type = kind.into();
        }
        profile.custom_name = args["customName"].as_str().unwrap_or_default().into();
        profile.brief = args["brief"].as_str().unwrap_or_default().into();
        if profile.project_type != "custom" && !profile.custom_name.trim().is_empty() {
            return Err("INVALID_ARGUMENT: customName requires projectType=custom".into());
        }
        let mut profile = profile.validated().map_err(|e| format!("INVALID_ARGUMENT: {e}"))?;
        profile.modules.insert("workbench".into(), PRESETS[&profile.project_type].clone());
        Ok(profile)
    }

    pub(crate) fn validated(mut self) -> Result<Self> {
        self.custom_name = self.custom_name.trim().into();
        self.brief = self.brief.trim().into();
        if self.brief.chars().count() > 500 {
            return Err("创作说明（brief）不能超过 500 个字符".into());
        }
        if self.custom_name.chars().count() > 32
            || (self.project_type == "custom" && self.custom_name.is_empty())
        {
            return Err("自定义类型名称（customName）应为 1 至 32 个字符".into());
        }
        if !PRESETS.contains_key(&self.project_type) || self.auto_accept.iter().any(|k| !AUTO.contains(&k.as_str())) {
            return Err("请检查项目类型或自动接受范围".into());
        }
        if self.project_type != "custom" {
            self.custom_name.clear();
        }
        Ok(self)
    }
    pub(crate) fn save(&self, c: &Connection) -> Result<()> {
        c.execute(
            "INSERT OR REPLACE INTO project_profile VALUES(1,?1)",
            [json!(self).to_string()],
        )
        .map_err(err)?;
        Ok(())
    }
    pub(crate) fn load(c: &Connection) -> Result<Self> {
        let raw: Option<String> = c
            .query_row(
                "SELECT data FROM project_profile WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        raw.map(|s| serde_json::from_str(&s).map_err(err))
            .transpose()
            .map(Option::unwrap_or_default)
    }
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: String,
    kind: String,
    text: String,
    status: String,
    author: String,
    tags: Vec<String>,
    document_id: Option<String>,
    source_revision: Option<String>,
    fingerprint: Option<String>,
    excerpt: Option<String>,
    replaces: Option<String>,
    // Exact predecessor version seen at proposal time.
    replaces_revision: Option<String>,
    created_at: i64,
    updated_at: i64,
    #[serde(default)]
    scope: BTreeMap<String, Value>,
}
impl Entry {
    fn revision(&self) -> String {
        doc::hash(&json!(self))
    }
    fn persist(&self, c: &Connection) -> Result<()> {
        c.execute(
            "INSERT OR REPLACE INTO project_memories(id,data) VALUES(?1,?2)",
            [&self.id, &json!(self).to_string()],
        )
        .map_err(err)?;
        Ok(())
    }
    fn transition(&mut self, c: &Connection, status: &str) -> Result<()> {
        self.status = status.into();
        self.updated_at = now().max(self.updated_at + 1);
        self.persist(c)
    }
}

pub(super) fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Serialize, Deserialize)]
struct Library {
    profile: Profile,
    entries: Vec<Entry>,
}
impl Library {
    fn load(c: &Connection) -> Result<Self> {
        let profile = Profile::load(c)?;
        let mut stmt = c
            .prepare("SELECT data FROM project_memories ORDER BY id")
            .map_err(err)?;
        let mut entries = vec![];
        for row in stmt.query_map([], |r| r.get::<_, String>(0)).map_err(err)? {
            entries.push(serde_json::from_str(&row.map_err(err)?).map_err(err)?);
        }
        Ok(Self { profile, entries })
    }
    fn find(&self, id: &str) -> Result<usize> {
        self.entries
            .iter()
            .position(|m| m.id == id)
            .ok_or("NOT_FOUND: memory".into())
    }
    fn view(&self, c: &Connection) -> Result<Value> {
        let mut sources = Sources::new(c);
        let mut v = json!(self);
        let board=super::events::Board::load(c)?;
        v["revision"] = json!(doc::hash(&v));
        for (i, m) in self.entries.iter().enumerate() {
            if let Some(event)=board.linked(&m.id){v["entries"][i]["event"]=event;}
            v["entries"][i]["sourceState"] = json!(sources.state(m)?);
            v["entries"][i]["revision"] = json!(m.revision());
        }
        Ok(v)
    }
}

pub(super) fn snapshot(c: &Connection) -> Result<Value> {
    Ok(json!(Library::load(c)?))
}
pub(super) fn restore(c: &Connection, v: &Value) -> Result<()> {
    let lib: Library = serde_json::from_value(v.clone()).map_err(err)?;
    lib.profile.save(c)?;
    c.execute("DELETE FROM project_memories", []).map_err(err)?;
    for m in lib.entries {
        m.persist(c)?;
    }
    Ok(())
}

// Only text, title, semantic links, flags and stable asset identities affect freshness.
pub(super) struct Source {
    pub body: bool,
    pub fingerprint: String,
    pub revision: String,
    pub text: String,
    pub links: BTreeSet<String>,
    pub flag_ids: BTreeSet<String>,
    pub title: String,
}
pub(super) fn source_parts(body: &Value) -> (String, Vec<Value>) {
    let mut text = String::new();
    let mut refs = vec![];
    for (i, b) in body["content"].as_array().into_iter().flatten().enumerate() {
        if i > 0 {
            text.push('\n')
        }
        reads::render(b, i, &mut text, &mut refs, reads::RenderMode::Source);
    }
    (text, refs)
}
impl Source {
    pub(super) fn load(c: &Connection, id: &str) -> Result<Option<Self>> {
        let Some(d) = reads::lookup(c, id)? else {
            return Ok(None);
        };
        let body = super::events::branches::flags::public_tree(&d.content);
        let (text, mut refs) = source_parts(&body);
        // Anchors have their own scope-sensitive review dependency. Their presence
        // alone does not invalidate source excerpts, memories or ordinary links.
        refs.retain(|r|r.get("anchorId").is_none());
        let mut flag_ids: BTreeSet<String> = refs.iter().filter(|r| r.get("phase").is_some())
            .filter_map(|r|r["targetId"].as_str().map(str::to_owned)).collect();
        if d.kind=="flag" { flag_ids.insert(d.id.clone()); }
        let links = refs
            .iter()
            .filter_map(|r| r["targetId"].as_str().map(str::to_owned))
            .collect();
        Ok(Some(Self {
            body: d.kind == "body",
            fingerprint: if let Some(p)=&d.setting{doc::hash(&json!([d.title,text,refs,p]))}else{doc::hash(&json!([d.title, text, refs]))},
            revision: d.revision,
            text,
            links,
            flag_ids,
            title: d.title,
        }))
    }
}
struct Sources<'a> {
    c: &'a Connection,
    cache: BTreeMap<String, Option<Source>>,
}
impl<'a> Sources<'a> {
    fn new(c: &'a Connection) -> Self {
        Self {
            c,
            cache: BTreeMap::new(),
        }
    }
    fn get(&mut self, id: &str) -> Result<Option<&Source>> {
        if !self.cache.contains_key(id) {
            self.cache.insert(id.into(), Source::load(self.c, id)?);
        }
        Ok(self.cache[id].as_ref())
    }
    fn state(&mut self, m: &Entry) -> Result<&'static str> {
        let Some(id) = &m.document_id else {
            return Ok("none");
        };
        Ok(match self.get(id)? {
            None => "missing",
            Some(s) if Some(&s.fingerprint) == m.fingerprint.as_ref() => "current",
            _ => "stale",
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    kind: String,
    text: String,
    #[serde(default)]
    tags: Vec<String>,
    document_id: Option<String>,
    source_revision: Option<String>,
    excerpt: Option<String>,
    replaces: Option<String>,
    replaces_revision: Option<String>,
}
fn check_parent(lib: &Library, m: &Entry) -> Result<Option<usize>> {
    if let Some(id) = &m.replaces {
        let i = lib.find(id)?;
        let old = &lib.entries[i];
        if old.status != "confirmed"
            || Some(old.revision()) != m.replaces_revision
            || old.kind != m.kind
            || (m.kind == "summary" && old.document_id != m.document_id)
        {
            return Err("VERSION_CONFLICT: 被替代的记忆或类型已变化，请重新读取".into());
        }
        Ok(Some(i))
    } else {
        Ok(None)
    }
}
fn confirm(c: &Connection, lib: &mut Library, m: &mut Entry) -> Result<()> {
    let parent = check_parent(lib, m)?;
    if m.kind == "summary"
        && lib.entries.iter().enumerate().any(|(i, e)| {
            Some(i) != parent
                && e.kind == "summary"
                && e.document_id == m.document_id
                && e.status == "confirmed"
        })
    {
        return Err("VERSION_CONFLICT: 该文档已有摘要，请指定替代版本".into());
    }
    if let Some(i) = parent {
        lib.entries[i].transition(c, "superseded")?;
    }
    m.transition(c, "confirmed")
}
fn insert(c: &Connection, lib: &mut Library, d: Draft, ai: bool) -> Result<Value> {
    let text = d.text.trim();
    if !KINDS.contains(&d.kind.as_str())
        || text.is_empty()
        || text.chars().count() > 1200
        || d.tags.len() > 12
        || d.tags
            .iter()
            .any(|s| s.trim().is_empty() || s.chars().count() > 32)
        || d.excerpt.as_ref().is_some_and(|s| s.chars().count() > 240)
        || d.replaces.is_some() != d.replaces_revision.is_some()
    {
        return Err("INVALID_ARGUMENT: 请检查类型、内容（1–1200 字）、标签或版本".into());
    }
    let fingerprint = if let Some(id) = &d.document_id {
        let s = Source::load(c, id)?.ok_or("NOT_FOUND: source document")?;
        if Some(&s.revision) != d.source_revision.as_ref() {
            return Err("VERSION_CONFLICT: 来源文档已变化，请重新读取".into());
        }
        if let Some(q) = &d.excerpt {
            if q.trim().is_empty() || !s.text.contains(q) {
                return Err("INVALID_ARGUMENT: 摘录与原文不符".into());
            }
        }
        Some(s.fingerprint)
    } else {
        if d.source_revision.is_some()
            || d.excerpt.is_some()
            || matches!(d.kind.as_str(), "summary" | "event")
        {
            return Err("INVALID_ARGUMENT: 需要来源文档及其版本".into());
        }
        None
    };
    let at = now();
    let mut m = Entry {
        id: uuid::Uuid::new_v4().to_string(),
        kind: d.kind,
        text: text.into(),
        tags: d.tags,
        status: "candidate".into(),
        author: if ai { "mcp" } else { "author" }.into(),
        created_at: at,
        updated_at: at,
        document_id: d.document_id,
        source_revision: d.source_revision,
        excerpt: d.excerpt,
        fingerprint,
        replaces: d.replaces,
        replaces_revision: d.replaces_revision,
        scope: BTreeMap::new(),
    };
    check_parent(lib, &m)?;
    if m.kind == "summary"
        && m.replaces.is_none()
        && lib.entries.iter().any(|e| {
            e.kind == "summary" && e.status == "confirmed" && e.document_id == m.document_id
        })
    {
        return Err(
            "VERSION_CONFLICT: provide replaces and replacesRevision for the current summary"
                .into(),
        );
    }
    if !ai || (AUTO.contains(&m.kind.as_str()) && lib.profile.auto_accept.contains(&m.kind)) {
        confirm(c, lib, &mut m)?;
    } else {
        m.persist(c)?;
    }
    let result = json!({"id":m.id,"status":m.status,"revision":m.revision()});
    lib.entries.push(m);
    Ok(result)
}

pub(super) fn propose(c: &Connection, args: &Value, restricted: bool) -> Result<Value> {
    let mut lib = Library::load(c)?;
    if restricted {
        lib.profile.auto_accept.clear();
    }
    let mut items = vec![];
    for input in args["items"].as_array().ok_or("INVALID_ARGUMENT: items")? {
        items.push(insert(
            c,
            &mut lib,
            serde_json::from_value(input.clone()).map_err(err)?,
            true,
        )?);
    }
    Ok(json!(items))
}

fn database(id: &str) -> Result<Connection> {
    if crate::cloud_sync::project_deleted(id)? {
        return Err("NOT_FOUND: project".into());
    }
    store::open_database(id)
}

// Limit passive checks to confirmed entries whose source was saved or deleted.
// Return short titles only, never the whole library and history on each save.
#[tauri::command(async)]
pub(crate) fn stale_memories(
    project_id: String,
    document_ids: Option<Vec<String>>,
) -> Result<Vec<Value>> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = database(&project_id)?;
    let mut sources = Sources::new(&c);
    let mut out = vec![];
    let mut stmt = c
        .prepare(
            "SELECT data FROM project_memories WHERE json_extract(data,'$.status')='confirmed'
        AND json_extract(data,'$.documentId') IS NOT NULL
        AND (?1 IS NULL OR json_extract(data,'$.documentId') IN (SELECT value FROM json_each(?1)))",
        )
        .map_err(err)?;
    let ids = document_ids.map(|v| json!(v).to_string());
    for row in stmt
        .query_map([ids], |row| row.get::<_, String>(0))
        .map_err(err)?
    {
        let m: Entry = serde_json::from_str(&row.map_err(err)?).map_err(err)?;
        let state = sources.state(&m)?;
        if matches!(state, "stale" | "missing") {
            out.push(json!({"id":m.id,"kind":m.kind,"documentId":m.document_id,"status":"confirmed","sourceState":state,"text":m.text.chars().take(100).collect::<String>()}));
        }
    }
    Ok(out)
}

#[tauri::command(async)]
pub(crate) fn project_library(project_id: String) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = database(&project_id)?;
    Library::load(&c)?.view(&c)
}

#[tauri::command]
pub(crate) fn save_library(
    project_id: String,
    expected_revision: String,
    action: Value,
) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let mut c = database(&project_id)?;
    let tx = c.transaction().map_err(err)?;
    let mut lib = Library::load(&tx)?;
    if doc::hash(&json!(lib)) != expected_revision {
        return Err("VERSION_CONFLICT: 项目记忆已变化，请刷新后重试".into());
    }
    match string(&action, "type")? {
        "profile" => serde_json::from_value::<Profile>(action["profile"].clone())
            .map_err(err)?
            .validated()?
            .save(&tx)?,
        "add" => {
            let d: Draft = serde_json::from_value(action["draft"].clone()).map_err(err)?;
            insert(&tx, &mut lib, d, false)?;
            if let Some(id) = action["candidateId"].as_str() {
                let i = lib.find(id)?;
                if lib.entries[i].status != "candidate" {
                    return Err("VERSION_CONFLICT: candidate".into());
                }
                lib.entries[i].transition(&tx, "archived")?;
            }
        }
        op => {
            let i = lib.find(string(&action, "id")?)?;
            let mut m = lib.entries[i].clone();
            match op {
                "accept" if m.status == "candidate" => {
                    if matches!(Sources::new(&tx).state(&m)?, "missing" | "stale") {
                        return Err("请先复核变化的来源并编辑记忆".into());
                    }
                    confirm(&tx, &mut lib, &mut m)?;
                }
                // Linked events keep referring to this exact memory ID. A review
                // can refresh its source, but must not fork or edit the event.
                "confirmSource" if m.status == "confirmed" && m.kind == "event" => {
                    if super::events::Board::load(&tx)?.linked(&m.id).is_none() {
                        return Err("VERSION_CONFLICT: 事件关联已变化，请重新打开".into());
                    }
                    let source = Source::load(&tx, m.document_id.as_deref().ok_or("缺少来源文档")?)?
                        .ok_or("来源文档已删除")?;
                    if source.revision != string(&action, "sourceRevision")?
                        || m.excerpt.as_ref().is_some_and(|q| !source.text.contains(q))
                    {
                        return Err("VERSION_CONFLICT: 原文版本或摘录已变化，请重新核对".into());
                    }
                    m.fingerprint = Some(source.fingerprint);
                    m.source_revision = Some(source.revision);
                    m.transition(&tx, "confirmed")?;
                }
                "archive" if matches!(m.status.as_str(), "candidate" | "confirmed") => {
                    m.transition(&tx, "archived")?
                }
                "delete" => {
                    if lib
                        .entries
                        .iter()
                        .any(|e| e.status == "candidate" && e.replaces.as_ref() == Some(&m.id))
                    {
                        return Err("请先处理待确认的替代版本".into());
                    }
                    tx.execute("DELETE FROM project_memories WHERE id=?1", [&m.id])
                        .map_err(err)?;
                }
                _ => return Err("INVALID_ARGUMENT: memory action".into()),
            }
        }
    }
    let view = Library::load(&tx)?.view(&tx)?;
    tx.commit().map_err(err)?;
    Ok(view)
}

pub(super) fn schema(name: &str, props: &mut serde_json::Map<String, Value>) {
    let s = json!({"type":"string"});
    let kind = json!({"type":"string","enum":KINDS});
    match name {
        "create_project" => {
            props.insert("projectType".into(), json!({
                "type":"string","enum":PRESETS.keys().collect::<Vec<_>>(),"default":"general",
                "description":"Selects the desktop workbench preset. game = game script, screen = film/TV."
            }));
            props.insert("customName".into(), json!({
                "type":"string","maxLength":32,"description":"Type label, required only for projectType=custom."
            }));
            props.insert("brief".into(), json!({
                "type":"string","maxLength":500,"description":"Optional creative brief for get_context."
            }));
        }
        "propose_memory" => {
            props.insert("items".into(),json!({"type":"array","minItems":1,"maxItems":10,"items":{
                "type":"object","additionalProperties":false,"required":["kind","text"],
                "properties":{"kind":kind,"text":s,"tags":{"type":"array","maxItems":12,"items":s},
                "documentId":s,"sourceRevision":s,"excerpt":s,"replaces":s,"replacesRevision":s}
            }}));
        }
        "list_memories" => {
            props.insert("kind".into(), kind);
            props.insert(
                "status".into(),
                json!({"type":"string","enum":["candidate","confirmed","superseded","archived"]}),
            );
            props.insert(
                "limit".into(),
                json!({"type":"integer","minimum":1,"maximum":10}),
            );
            props.insert("memoryId".into(), s);
        }
        "get_context" => {
            props.insert("task".into(), s.clone());
            props.insert("knownDigest".into(), s.clone());
            props.insert(
                "focusDocumentIds".into(),
                json!({"type":"array","maxItems":10,"items":s}),
            );
            props.insert(
                "maxTokens".into(),
                json!({"type":"integer","minimum":500,"maximum":6000}),
            );
        }
        _ => {}
    }
}
pub(super) fn read(id: &str, args: &Value, name: &str) -> Result<Value> {
    let c = store::open_database(id)?;
    let lib = Library::load(&c)?;
    if name == "get_context" {
        return context::build(&c, &lib, args);
    }
    let board=super::events::Board::load(&c)?;
    let mut sources = Sources::new(&c);
    let q = args["query"].as_str().unwrap_or("").to_lowercase();
    let mut items = vec![];
    let mut entries = lib
        .entries
        .iter()
        .filter(|m| {
            args["kind"].as_str().is_none_or(|k| k == m.kind)
                && args["memoryId"].as_str().is_none_or(|id| id == m.id)
                && args["status"].as_str().is_none_or(|s| s == m.status)
                && args["documentId"]
                    .as_str()
                    .is_none_or(|d| Some(d) == m.document_id.as_deref())
                && (m.text.to_lowercase().contains(&q)
                    || m.tags.iter().any(|t| t.to_lowercase().contains(&q)))
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|m| std::cmp::Reverse(m.updated_at));
    let total = entries.len();
    let start = args["offset"].as_u64().unwrap_or_default() as usize;
    for e in entries
        .into_iter()
        .skip(start)
        .take(args["limit"].as_u64().unwrap_or(10) as usize)
    {
        let mut item = json!({"id":e.id,"kind":e.kind,"status":e.status,"text":e.text,"tags":e.tags,"author":e.author,
            "revision":e.revision(),"replaces":e.replaces,"documentId":e.document_id,"sourceState":sources.state(e)?,
            "sourceRevision":e.source_revision,"excerpt":e.excerpt});
        if let Some(event)=board.linked(&e.id){item["event"]=event;}
        item.as_object_mut()
            .unwrap()
            .retain(|_, v| !v.is_null() && !v.as_array().is_some_and(Vec::is_empty));
        items.push(item);
    }
    let next = start.saturating_add(items.len());
    Ok(json!({"items":items,"total":total,"nextOffset":(next<total).then_some(next)}))
}
