//! Project-local review threads. Only desktop actions may change decisions or apply text.
use super::{
    doc, err,
    memory::{
        self,
        context::{fits, tokens},
        now, Source,
    },
    reads, store, string, Result,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize, Deserialize, Default)]
struct Board {
    threads: Vec<Thread>,
    checks: Vec<Check>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    audit: BTreeMap<String, Value>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Check {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    route: String,
    document_id: String,
    check: String,
    excerpt: String,
    fingerprint: String,
    revision: String,
    at: i64,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Thread {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    route_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    issue_id: String,
    id: String,
    document_id: String,
    source_revision: String,
    fingerprint: String,
    excerpt: String,
    prefix: String,
    suffix: String,
    kind: String,
    text: String,
    author: String,
    status: String,
    created_at: i64,
    evidence_id: Option<String>,
    evidence_hash: Option<String>,
    replacement: Option<String>,
    applied: Option<String>,
    replies: Vec<Value>,
    #[serde(default)]
    scope: BTreeMap<String, Value>,
    #[serde(default)]
    group_id: Option<String>,
}
impl Thread {
    fn revision(&self) -> String {
        doc::hash(&json!(self))
    }
    fn anchor(&self) -> &str {
        self.applied.as_deref().unwrap_or(&self.excerpt)
    }
    fn compact(&self, stale: bool) -> Value {
        let mut v = json!({"reviewId":self.id,"revision":self.revision(),"documentId":self.document_id,
            "status":self.status,"kind":self.kind,"text":self.text.chars().take(100).collect::<String>(),
            "stale":stale,"replyCount":self.replies.len()});
        if !self.route_id.is_empty() {
            v["routeId"] = json!(self.route_id)
        }
        if !self.issue_id.is_empty() {
            v["issueId"] = json!(self.issue_id)
        }
        if let Some(last) = self
            .replies
            .iter()
            .rev()
            .find(|r| r["author"] == "author" && r["rechecked"] != true)
        {
            v["decision"] = json!(last["text"]
                .as_str()
                .unwrap_or("")
                .chars()
                .take(100)
                .collect::<String>());
        }
        v
    }
}
impl Board {
    fn load(c: &Connection) -> Result<Self> {
        let data = c
            .query_row("SELECT data FROM project_reviews WHERE id=1", [], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map_err(err)?;
        data.map(|s| serde_json::from_str(&s).map_err(err))
            .unwrap_or_else(|| Ok(Self::default()))
    }
    fn save(&self, c: &Connection) -> Result<()> {
        c.execute(
            "INSERT OR REPLACE INTO project_reviews VALUES(1,?1)",
            [serde_json::to_string(self).map_err(err)?],
        )
        .map_err(err)?;
        Ok(())
    }
    fn find(&self, a: &Value) -> Result<usize> {
        let id = string(a, "reviewId")?;
        let i = self
            .threads
            .iter()
            .position(|t| t.id == id)
            .ok_or("NOT_FOUND: review")?;
        if string(a, "expectedRevision")? != self.threads[i].revision() {
            return Err("VERSION_CONFLICT: 讨论已更新，请刷新后重试".into());
        }
        Ok(i)
    }
}
pub(super) fn audit_state(c: &Connection) -> Result<BTreeMap<String, Value>> {
    Ok(Board::load(c)?.audit)
}

pub(super) fn snapshot(c: &Connection) -> Result<Value> {
    Ok(json!(Board::load(c)?))
}

// Run in the caller's transaction once the final set of documents is known.
// Deleted sources leave useful discussion history, but no check can be current.
pub(crate) fn prune_checks(c: &Connection) -> Result<()> {
    let mut board = Board::load(c)?;
    let count = board.checks.len();
    if count == 0 {
        return Ok(());
    }
    let mut exists = c
        .prepare_cached("SELECT 1 FROM documents WHERE id=?1")
        .map_err(err)?;
    let mut kept = Vec::with_capacity(count);
    for check in board.checks {
        if exists.exists([&check.document_id]).map_err(err)? {
            kept.push(check);
        }
    }
    if kept.len() != count {
        board.checks = kept;
        board.save(c)?;
    }
    Ok(())
}

pub(super) fn restore(c: &Connection, v: &Value) -> Result<()> {
    serde_json::from_value::<Board>(v.clone())
        .map_err(err)?
        .save(c)?;
    prune_checks(c)
}

pub(super) fn schema(name: &str, p: &mut serde_json::Map<String, Value>) {
    let s = json!({"type":"string"});
    match name {
        "submit_review" => {
            p.insert(
                "items".into(),
                json!({"type":"array","minItems":1,"maxItems":20,
                "items":{"type":"object","additionalProperties":false,"properties":{
                    "documentId":s,"sourceRevision":s,"excerpt":s,"kind":s,"text":s,"replacement":s,
                    "evidenceId":s,"evidenceRevision":s,"reviewId":s,"expectedRevision":s,
                    "routeId":s,"issueId":s,"choices":{"type":"object","additionalProperties":{"type":"string"}},"completed":{"type":"boolean"},"check":s
                }}}),
            );
        }
        "list_reviews" => {
            for k in ["reviewId", "status", "issueId", "routeId"] {
                p.insert(k.into(), s.clone());
            }
            p.insert("replyOffset".into(), json!({"type":"integer","minimum":0}));
            p.insert(
                "limit".into(),
                json!({"type":"integer","minimum":1,"maximum":20}),
            );
        }
        "get_review_context" => {
            p.insert("issueId".into(), s.clone());
            p.insert("checkEnding".into(), json!({"type":"boolean"}));
            p.insert(
                "inspection".into(),
                json!({"type":"string","enum":["issues","coverage","compare","flags"]}),
            );
            p.insert("includeSecrets".into(), json!({"type":"boolean"}));
            for k in ["check", "excerpt", "knownDigest"] {
                p.insert(k.into(), s.clone());
            }
            p.insert("changedOnly".into(), json!({"type":"boolean"}));
            p.insert("visibleOnly".into(), json!({"type":"boolean"}));
            p.insert(
                "maxTokens".into(),
                json!({"type":"integer","minimum":500,"maximum":6000}),
            );
        }
        _ => (),
    }
}
fn bounded<'a>(a: &'a Value, k: &str, max: usize) -> Result<&'a str> {
    string(a, k).and_then(|s| {
        if s.trim().is_empty() || s.chars().count() > max {
            Err(format!("INVALID_ARGUMENT: {k} must be 1–{max} characters"))
        } else {
            Ok(s)
        }
    })
}
fn check_name(a: &Value) -> Result<&str> {
    if a.get("check").is_some() {
        bounded(a, "check", 64)
    } else {
        Ok("consistency")
    }
}
fn excerpt(a: &Value, source: &Source) -> Result<String> {
    if a.get("excerpt").is_none() {
        return Ok(String::new());
    }
    let q = bounded(a, "excerpt", 4000)?;
    if !source.text.contains(q) {
        return Err("VERSION_CONFLICT: 所选内容与已保存的原文不符".into());
    }
    Ok(q.into())
}
pub(super) fn unique(text: &str, q: &str) -> Option<usize> {
    if q.is_empty() {
        return None;
    }
    let i = text.find(q)?;
    (text.rfind(q) == Some(i)).then_some(i)
}
pub(super) fn context(text: &str, q: &str) -> (String, String) {
    let Some(i) = unique(text, q) else {
        return Default::default();
    };
    let before = &text[..i];
    (
        before
            .chars()
            .skip(before.chars().count().saturating_sub(16))
            .collect(),
        text[i + q.len()..].chars().take(16).collect(),
    )
}

// Real fingerprints are hashes. An author can acknowledge a missing source
// without detaching its ID; restoring it later will trigger a fresh review.
fn fingerprint(source: Option<&Source>) -> &str {
    source.map_or("missing", |s| &s.fingerprint)
}

// Whole-document reviews follow the chapter binding. Inline marks only
// override it for queries with an explicit manuscript position.
fn body_route(c: &Connection, id: &str) -> Result<Option<String>> {
    c.query_row(
        "SELECT CASE WHEN json_valid(content) THEN json_extract(content,'$.attrs.routeId') END
         FROM documents WHERE id=?1 AND kind='body' AND instr(content,'\"routeId\"')",
        [id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .map_err(err)
    .map(|route| route.flatten().filter(|id| !id.is_empty()))
}

struct Index<'a> {
    route: Option<Value>,
    scoped: BTreeMap<String, Index<'a>>,
    flag_selector: Value,
    flag_hashes: Option<Value>,
    visible_links: Option<BTreeMap<String, super::events::branches::ReviewLinks>>,
    c: &'a Connection,
    sources: BTreeMap<String, Option<Source>>,
    memories: BTreeMap<String, Vec<Value>>,
    global: String,
    events: BTreeMap<String, Vec<Value>>,
    times: super::events::time::Index,
    relation_hashes: BTreeMap<String, String>,
}
impl<'a> Index<'a> {
    fn incomplete(&self) -> bool {
        self.route.as_ref().is_some_and(|s| s["incomplete"] == true)
    }
    fn new(c: &'a Connection) -> Result<Self> {
        Self::routed(c, &Value::Null)
    }
    fn routed(c: &'a Connection, a: &Value) -> Result<Self> {
        let (board, route) = super::events::Board::for_query(c, a, false)?;
        let mut memories = BTreeMap::<String, Vec<Value>>::new();
        for m in memory::snapshot(c)?["entries"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["status"] == "confirmed")
        {
            if board.excluded_memory(m["id"].as_str().unwrap_or_default())
                || (m["kind"] == "event"
                    && board.linked(m["id"].as_str().unwrap_or_default()).is_some())
            {
                continue;
            }
            let key = m["documentId"].as_str().unwrap_or_default();
            // Tagged, unbound memories are available via get_context for a specific topic.
            if key.is_empty()
                && (m["tags"].as_array().is_some_and(|a| !a.is_empty())
                    || !matches!(
                        m["kind"].as_str(),
                        Some("principle" | "decision" | "preference")
                    ))
            {
                continue;
            }
            memories.entry(key.into()).or_default().push(m.clone());
        }
        let times = if route.is_some() {
            super::events::time::Index::load(c, &board)?
        } else {
            super::events::time::Index::dependencies(c, &board)?
        };
        let mut flag_selector = json!({});
        for field in ["routeId", "choices"] {
            if let Some(value) = a.get(field) {
                flag_selector[field] = value.clone();
            }
        }
        Ok(Self {
            flag_selector,
            flag_hashes: None,
            visible_links: None,
            c,
            sources: BTreeMap::new(),
            events: board.dependencies(c, &times)?,
            relation_hashes: super::events::world::fingerprints(c, &board, &times)?,
            times,
            global: if let Some(branches) = board.branch_digest() {
                doc::hash(&json!([memories.get(""), branches, route, a["choices"]]))
            } else {
                doc::hash(&json!(memories.get("")))
            },
            memories,
            route,
            scoped: BTreeMap::new(),
        })
    }
    fn get(&mut self, id: &str) -> Result<Option<&Source>> {
        if !self.sources.contains_key(id) {
            let mut source = Source::load(self.c, id)?;
            if let Some(s) = source.as_mut().filter(|s| s.body && self.route.is_some()) {
                if self.visible_links.is_none() {
                    self.visible_links = Some(super::events::branches::review_links(self.c, &self.flag_selector)?);
                }
                let visible = self.visible_links.as_ref().and_then(|map| map.get(id));
                s.links.retain(|key| visible.is_some_and(|v| v.links.contains(key)));
                s.flag_ids.retain(|key| visible.is_some_and(|v| v.flags.contains(key)));
            }
            self.sources.insert(id.into(), source);
        }
        Ok(self.sources[id].as_ref())
    }
    fn source(&mut self, id: &str) -> Result<&Source> {
        self.get(id)?.ok_or("NOT_FOUND: document".into())
    }
    fn changed(&mut self, t: &Thread) -> Result<(bool, bool)> {
        let source = fingerprint(self.get(&t.document_id)?) != t.fingerprint;
        let evidence = match &t.evidence_id {
            Some(id) => Some(fingerprint(self.get(id)?)) != t.evidence_hash.as_deref(),
            None => false,
        };
        Ok((source, evidence))
    }
    fn stale(&mut self, t: &Thread) -> Result<bool> {
        Ok(self.changed(t)? != (false, false))
    }
    fn for_document(&mut self, id: &str) -> Result<&mut Self> {
        // Completion writes and project-wide queues use the same dependency
        // set as a subsequent single-document review, once per distinct route.
        if self.route.is_none() {
            if let Some(route) = self.times.review_routes.get(id) {
                let index = match self.scoped.entry(route.clone()) {
                    std::collections::btree_map::Entry::Occupied(entry) => entry.into_mut(),
                    std::collections::btree_map::Entry::Vacant(entry) => {
                        entry.insert(Self::routed(self.c, &json!({"routeId":route}))?)
                    }
                };
                return Ok(index);
            }
        }
        Ok(self)
    }

    fn flag_dependency(&mut self, id: &str) -> Result<Option<String>> {
        if self.source(id)?.flag_ids.is_empty() {
            return Ok(None);
        }
        if self.flag_hashes.is_none() {
            self.flag_hashes = Some(super::events::branches::flags::review_dependencies(
                self.c,
                &self.flag_selector,
            )?);
        }
        let hashes = self.flag_hashes.as_ref().unwrap();
        let keys = self.sources[id]
            .as_ref()
            .unwrap()
            .flag_ids
            .iter()
            .map(|fid| (fid, hashes.get(fid)))
            .collect::<Vec<_>>();
        Ok(Some(doc::hash(&json!(keys))))
    }

    // The check follows directly linked settings, confirmed memories and explicit evidence.
    fn scoped_signature(&mut self, b: &Board, id: &str, excerpt: &str) -> Result<String> {
        let mut links = self.source(id)?.links.clone();
        links.insert(id.into());
        links.extend(
            b.threads
                .iter()
                .filter(|t| {
                    t.document_id == id
                        && (t.route_id.is_empty() || self.flag_selector["routeId"] == t.route_id)
                })
                .filter_map(|t| t.evidence_id.clone()),
        );
        let mut deps = vec![json!(self.global)];
        if let Some(flags) = self.flag_dependency(id)? {
            deps.push(json!(flags));
        }
        // Only the reviewed chapter is projected. Explicit excerpts, evidence
        // and optimistic write guards continue to use the original source.
        let page = self.visible_links.as_ref().and_then(|map| map.get(id))
            .filter(|_| excerpt.is_empty());
        let projected = page.map(|p| p.fingerprint.clone());
        if let Some(time) = self.times.fingerprint(
            self.c,
            id,
            &self.sources[id].as_ref().unwrap().text,
            excerpt,
            page.map(|p| &p.anchors),
        )? {
            deps.push(json!(time))
        }
        for t in b.threads.iter().filter(|t| {
            t.document_id == id
                && (t.route_id.is_empty() || self.flag_selector["routeId"] == t.route_id)
        }) {
            if t.author == "author" || t.replies.iter().any(|r| r["author"] == "author") {
                deps.push(json!([
                    t.id,
                    t.status,
                    t.replies
                        .iter()
                        .filter(|r| r["author"] == "author")
                        .collect::<Vec<_>>()
                ]));
            }
        }
        for key in links {
            let hash = match &projected {
                Some(hash) if key == id => Some(hash.clone()),
                _ => self.get(&key)?.map(|s| s.fingerprint.clone()),
            };
            if let Some(hash) = self.relation_hashes.get(&key) {
                deps.push(json!(hash))
            }
            if let Some(events) = self.events.get(&key) {
                deps.push(json!(events));
            }
            deps.push(json!([key, hash, self.memories.get(&key)]))
        }
        Ok(doc::hash(&json!(deps)))
    }
}

fn selector(a: &Value, inherited: Option<&str>) -> String {
    let id = a["routeId"].as_str().or(inherited).unwrap_or("");
    if let Some(choices) = a.get("choices") {
        format!("choices:{}", doc::hash(&json!([id, choices])))
    } else {
        id.into()
    }
}
fn add(c: &Connection, b: &mut Board, a: &Value, author: &str) -> Result<Value> {
    let text = bounded(a, "text", 2000)?;
    if a.get("reviewId").is_some() {
        let i = b.find(a)?;
        let t = &mut b.threads[i];
        if a.as_object().unwrap().keys().any(|k| {
            !matches!(
                k.as_str(),
                "text" | "reviewId" | "expectedRevision" | "type"
            )
        }) {
            return Err("INVALID_ARGUMENT: reply fields".into());
        }
        t.replies
            .push(json!({"author":author,"text":text,"at":now()}));
        return Ok(json!({"reviewId":t.id,"revision":t.revision()}));
    }
    let id = string(a, "documentId")?;
    let s = Source::load(c, id)?.ok_or("NOT_FOUND: document")?;
    if string(a, "sourceRevision")? != s.revision {
        return Err("VERSION_CONFLICT: document".into());
    }
    let route_id = a["routeId"].as_str().unwrap_or_default();
    let issue_id = a["issueId"].as_str().unwrap_or_default();
    if !route_id.is_empty() {
        super::events::Board::for_query(c, &json!({"routeId":route_id}), false)?;
    }
    if a.get("choices").is_some() {
        return Err("INVALID_ARGUMENT: choices only for completed".into());
    }
    if !issue_id.is_empty() {
        super::events::branches::audit::validate_issue(c, issue_id, route_id)?;
    }
    let q = excerpt(a, &s)?;
    let kind = if a.get("kind").is_some() {
        bounded(a, "kind", 32)?
    } else {
        "疑似冲突"
    };
    let replacement = if a.get("replacement").is_some() {
        if q.is_empty() {
            return Err("INVALID_ARGUMENT: replacement requires excerpt".into());
        }
        Some(bounded(a, "replacement", 4000)?.to_owned())
    } else {
        None
    };
    let evidence_id = a["evidenceId"].as_str();
    let evidence_hash = if let Some(eid) = evidence_id {
        let e = Source::load(c, eid)?.ok_or("NOT_FOUND: evidence")?;
        if string(a, "evidenceRevision")? != e.revision {
            return Err("VERSION_CONFLICT: evidence".into());
        }
        Some(e.fingerprint)
    } else {
        None
    };
    if author == "ai" {
        if let Some(t) = b.threads.iter().find(|t| {
            t.author == author
                && t.route_id == route_id
                && t.issue_id == issue_id
                && t.document_id == id
                && t.excerpt == q
                && t.kind == kind
                && t.fingerprint == s.fingerprint
                && t.evidence_id.as_deref() == evidence_id
                && t.evidence_hash == evidence_hash
                && (t.text == text || (!q.is_empty() && t.status == "ignored"))
        }) {
            return Ok(json!({"reviewId":t.id,"duplicate":true,"revision":t.revision()}));
        }
    }
    let (prefix, suffix) = context(&s.text, &q);
    let t = Thread {
        route_id: route_id.into(),
        issue_id: issue_id.into(),
        id: uuid::Uuid::new_v4().to_string(),
        document_id: id.into(),
        source_revision: s.revision,
        fingerprint: s.fingerprint,
        excerpt: q,
        prefix,
        suffix,
        kind: kind.into(),
        text: text.into(),
        author: author.into(),
        status: "pending".into(),
        created_at: now(),
        evidence_id: evidence_id.map(str::to_owned),
        evidence_hash,
        replacement,
        applied: None,
        replies: vec![],
        scope: BTreeMap::new(),
        group_id: None,
    };
    let result = json!({"reviewId":t.id,"revision":t.revision()});
    b.threads.push(t);
    Ok(result)
}
pub(super) fn submit(c: &Connection, a: &Value) -> Result<Value> {
    let mut board = Board::load(c)?;
    let mut out = vec![];
    let mut completed = vec![];
    for item in a["items"].as_array().ok_or("INVALID_ARGUMENT: items")? {
        if item["completed"] == true {
            if item.as_object().unwrap().keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "documentId"
                        | "sourceRevision"
                        | "check"
                        | "excerpt"
                        | "completed"
                        | "routeId"
                        | "choices"
                )
            }) {
                return Err("INVALID_ARGUMENT: separate findings from completion".into());
            }
            completed.push(item);
            out.push(json!({"completed":true}));
        } else {
            out.push(add(c, &mut board, item, "ai")?)
        }
    }
    let mut index = Index::new(c)?;
    for item in completed {
        let id = string(item, "documentId")?;
        let s = index.source(id)?;
        let revision = string(item, "sourceRevision")?;
        if s.revision != revision {
            return Err("VERSION_CONFLICT: document".into());
        }
        let check = check_name(item)?;
        let q = excerpt(item, s)?;
        let explicit = item.get("routeId").is_some() || item.get("choices").is_some();
        let mut selected;
        let scope = if explicit {
            selected = Index::routed(c, item)?;
            &mut selected
        } else {
            let inherited = index.for_document(id)?;
            if inherited.route.is_none() && body_route(c, id)?.is_some() {
                return Err("INVALID_ARGUMENT: 正文路线待确定，请指定审阅路线".into());
            }
            inherited
        };
        if scope.incomplete() {
            return Err("INVALID_ARGUMENT: 请补齐路线选择，确认未定事件和结局条件后再登记完成".into());
        }
        let route = selector(&scope.flag_selector, None);
        let fingerprint = scope.scoped_signature(&board, id, &q)?;
        board.checks.retain(|x| {
            x.document_id != id || x.check != check || x.excerpt != q || x.route != route
        });
        board.checks.push(Check {
            route,
            document_id: id.into(),
            check: check.into(),
            excerpt: q,
            fingerprint,
            revision: revision.into(),
            at: now(),
        })
    }
    board.save(c)?;
    Ok(json!(out))
}

pub(super) fn read(c: &Connection, a: &Value, name: &str) -> Result<Value> {
    let b = Board::load(c)?;
    let visible = a["visibleOnly"] == true;
    if visible
        && (name != "get_review_context"
            || a.get("documentId").is_some()
            || (a.get("routeId").is_none() && a.get("choices").is_none()))
    {
        return Err(
            "INVALID_ARGUMENT: visibleOnly 仅用于指定 routeId 或 choices 的项目审阅队列".into(),
        );
    }
    if name == "get_review_context"
        && (a.get("inspection").is_some()
            || a.get("issueId").is_some()
            || a.get("compareRoutes").is_some()
            || a.get("checkEnding").is_some())
    {
        if visible {
            return Err("INVALID_ARGUMENT: visibleOnly 不能用于综合检查".into());
        }
        let mut request = a.clone();
        if request.get("inspection").is_none() {
            request["inspection"] = json!("issues")
        }
        if request["inspection"] == "flags" && a.get("documentId").is_some() {
            request["flagId"] = request
                .as_object_mut()
                .unwrap()
                .remove("documentId")
                .unwrap()
        }
        return super::events::branches::audit::query(c, &request);
    }
    let mut request = a.clone();
    if name == "get_review_context" && a.get("routeId").is_none() && a.get("choices").is_none() {
        if let Some(id) = a["documentId"].as_str() {
            if let Some(route) = body_route(c, id)? {
                if route == "?" {
                    return Err("INVALID_ARGUMENT: 正文路线待确定，请指定审阅路线".into());
                }
                request["routeId"] = json!(route);
            }
        }
    }
    let mut index = Index::routed(c, &request)?;
    if name == "list_reviews" {
        if let Some(id) = a["reviewId"].as_str() {
            if a.get("issueId").is_some() || a.get("routeId").is_some() {
                return Err("INVALID_ARGUMENT: reviewId 不能与路线或问题筛选混用".into());
            }
            let t = b
                .threads
                .iter()
                .find(|t| t.id == id)
                .ok_or("NOT_FOUND: review")?;
            let offset = a["replyOffset"].as_u64().unwrap_or_default() as usize;
            let mut v = json!(t);
            v["revision"] = json!(t.revision());
            v["stale"] = json!(index.stale(t)?);
            v["replies"] = json!(t.replies.iter().skip(offset).take(5).collect::<Vec<_>>());
            v["replyCount"] = json!(t.replies.len());
            if offset.saturating_add(5) < t.replies.len() {
                v["nextReplyOffset"] = json!(offset + 5)
            }
            return Ok(v);
        }
        if let Some(route) = a["routeId"].as_str() {
            super::events::Board::for_query(c, &json!({"routeId":route}), false)?;
        }
        let mut prior = BTreeSet::new();
        if let Some(id) = a["issueId"].as_str() {
            let docs: BTreeSet<_> = b
                .threads
                .iter()
                .filter(|t| !t.issue_id.is_empty() && t.issue_id != id)
                .map(|t| t.document_id.as_str())
                .collect();
            if !docs.is_empty() {
                prior = super::events::branches::audit::prior_issue_keys(c, id, docs)?;
            }
        }
        let mut items = vec![];
        for t in b.threads.iter().rev().filter(|t| {
            a["routeId"].as_str().is_none_or(|r| r == t.route_id)
                && a["issueId"]
                    .as_str()
                    .is_none_or(|i| i == t.issue_id || prior.contains(&t.issue_id))
                && a["documentId"]
                    .as_str()
                    .is_none_or(|id| id == t.document_id)
                && a["status"].as_str().is_none_or(|s| s == t.status)
        }) {
            items.push(t.compact(index.stale(t)?))
        }
        let mut page = a.clone();
        if !a["limit"].is_number() {
            page["limit"] = json!(10)
        }
        return Ok(super::page(items, &page));
    }
    let check = check_name(a)?;
    let mut selection = String::new();
    let query = a["query"].as_str().unwrap_or("").to_lowercase();
    if query.len() > 1024 {
        return Err("INVALID_ARGUMENT: query too long".into());
    }
    let ids = if let Some(id) = a["documentId"].as_str() {
        selection = excerpt(a, index.source(id)?)?;
        vec![id.to_string()]
    } else if a.get("excerpt").is_some() {
        return Err("INVALID_ARGUMENT: specify documentId for excerpt".into());
    } else if visible {
        super::events::branches::visible_chapters(c, &request, &query)?
    } else {
        c.prepare("SELECT id FROM documents ORDER BY id")
            .map_err(err)?
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?
    };
    let mut queue = vec![];
    let checks: BTreeMap<_, _> = b
        .checks
        .iter()
        .filter(|x| {
            x.check == check
                && x.excerpt == selection
                && x.route
                    == selector(
                        &request,
                        if request.get("choices").is_none() {
                            index
                                .times
                                .review_routes
                                .get(&x.document_id)
                                .map(String::as_str)
                        } else {
                            None
                        },
                    )
        })
        .map(|x| (&x.document_id, x))
        .collect();
    let mut full_keys = Vec::new();
    let checked: BTreeSet<_> = b.checks.iter().filter(|x| x.check == check && x.excerpt == selection)
        .map(|x| x.document_id.as_str()).collect();
    for id in ids {
        if !visible && !query.is_empty() {
            let s = index.source(&id)?;
            if !s.title.to_lowercase().contains(&query) && !s.text.to_lowercase().contains(&query) {
                continue;
            }
        }
        let scope = index.for_document(&id)?;
        let signature = scope.scoped_signature(&b, &id, &selection)?;
        let state = match checks.get(&id) {
            None if checked.contains(id.as_str()) =>
            {
                "recheck"
            }
            None => "unchecked",
            Some(x) if !scope.incomplete() && x.fingerprint == signature => "current",
            _ => "recheck",
        };
        if state != "current" || a["changedOnly"] != true {
            full_keys.push(signature);
            queue.push((id, state))
        }
    }
    let budget = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let result_digest = doc::hash(&json!([
        check,
        request.get("routeId"),
        request.get("choices"),
        visible,
        &queue,
        full_keys
    ]));
    let mut out = json!({"resultDigest":result_digest,"check":check,"scope":if selection.is_empty(){"document"}else{"selection"},
        "total":queue.len(),"documents":[],"omittedDetails":0,"estimatedTokens":9999,"digest":"0".repeat(64)});
    if let Some(route) = &index.route {
        out["route"] = route.clone();
    }
    if visible {
        out["visibleOnly"] = json!(true);
    }
    let mut details = vec![];
    let mut seen_events = BTreeSet::new();
    let mut count = 0;
    for (id, state) in queue.iter().skip(offset).take(20) {
        let index = index.for_document(id)?;
        let s = index.source(id)?;
        let mut item = json!({"documentId":id,"revision":s.revision,"title":s.title,"state":state});
        if let Some(entry) = checks.get(id) {
            item["checkedAt"] = json!(entry.at);
        }
        let mut next = out.clone();
        next["documents"].as_array_mut().unwrap().push(item);
        if !fits(&next, budget.saturating_sub(45)) || (count > 0 && !fits(&next, budget * 2 / 3)) {
            break;
        }
        out = next;
        count += 1;
        let mut links = s.links.clone();
        let scoped_route = index.flag_selector["routeId"].clone();
        for t in b.threads.iter().rev().filter(|t| {
            t.document_id == *id && (t.route_id.is_empty() || scoped_route == t.route_id)
        }) {
            if let Some(e) = &t.evidence_id {
                links.insert(e.clone());
            }
            details.push(("reviews", t.compact(index.stale(t)?)));
        }
        for key in std::iter::once(id).chain(links.iter()) {
            for event in index.events.get(key).into_iter().flatten() {
                if seen_events.insert(event["eventId"].to_string()) {
                    details.push(("events", event.clone()));
                }
            }
            if let Some(src) = index.get(key)? {
                if key != id {
                    details.push(("evidence", json!({"documentId":key,"title":src.title})))
                }
                let fingerprint = src.fingerprint.clone();
                for m in index
                    .memories
                    .get(key)
                    .into_iter()
                    .flatten()
                    .filter(|m| m["fingerprint"] == fingerprint)
                {
                    details.push((
                        "memories",
                        json!({"id":m["id"],"documentId":key,"text":m["text"]}),
                    ))
                }
            }
        }
    }
    if offset.saturating_add(count) < queue.len() {
        out["nextOffset"] = json!(offset + count)
    }
    for m in index
        .memories
        .get("")
        .into_iter()
        .flatten()
        .filter(|_| count > 0)
    {
        details.push(("memories", json!({"id":m["id"],"text":m["text"]})))
    }
    let mut seen = BTreeSet::new();
    let mut omitted = 0;
    // Another chapter can change inherited time or Flag matches while the
    // body revision and its unchecked/recheck status both remain unchanged.
    let mut flag_keys = vec![];
    for (id, _) in queue.iter().skip(offset).take(count) {
        if index.source(id)?.flag_ids.is_empty() {
            continue;
        }
        if let Some(key) = index.for_document(id)?.flag_dependency(id)? {
            flag_keys.push((id, key));
        }
    }
    let time_keys = queue
        .iter()
        .skip(offset)
        .take(count)
        .map(|(id, _)| {
            (
                index.times.document_digest(id),
                index.relation_hashes.get(id),
            )
        })
        .collect::<Vec<_>>();
    let signature = if flag_keys.is_empty() {
        doc::hash(&json!([&queue, selection, &details, time_keys]))
    } else {
        doc::hash(&json!([&queue, selection, &details, time_keys, flag_keys]))
    };
    for (key, item) in details {
        if !seen.insert(item.to_string()) {
            continue;
        }
        if out.get(key).is_none() {
            out[key] = json!([])
        }
        out[key].as_array_mut().unwrap().push(item);
        if !fits(&out, budget.saturating_sub(10)) {
            out[key].as_array_mut().unwrap().pop();
            omitted += 1;
        }
    }
    out["omittedDetails"] = json!(omitted);
    let digest = doc::hash(&json!([signature, out]));
    if a["knownDigest"] == digest {
        return Ok(json!({"unchanged":true,"digest":digest,"resultDigest":result_digest}));
    }
    out["digest"] = json!(digest);
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    if !fits(&out, budget) {
        return Err("INVALID_ARGUMENT: increase maxTokens".into());
    }
    Ok(out)
}

// Restrict automated changes to one unique run of text. No flattening or
// serializing through plain text, so adjacent images, tokens and styles survive.
fn replace_run(v: &mut Value, from: &str, to: &str) -> bool {
    if v["type"] == "text" {
        if v["marks"].as_array().into_iter().flatten().any(|m| {
            matches!(
                m["type"].as_str(),
                Some("documentReference" | "manualLink" | "flagReference")
            )
        }) {
            return false;
        }
        if let Some(s) = v["text"].as_str().filter(|s| s.contains(from)) {
            v["text"] = json!(s.replacen(from, to, 1));
            return true;
        }
    }
    v["content"]
        .as_array_mut()
        .into_iter()
        .flatten()
        .any(|n| replace_run(n, from, to))
}
fn change(c: &Connection, b: &mut Board, i: usize, a: &Value, undo: bool) -> Result<Value> {
    let t = &b.threads[i];
    let id = t.document_id.clone();
    let d = reads::lookup(c, &id)?.ok_or("NOT_FOUND: 原文已删除")?;
    let source = Source::load(c, &id)?.unwrap();
    let from = t.anchor().to_owned();
    let to = if undo {
        if t.applied.is_none() {
            return Err("没有可撤销的修改".into());
        }
        t.excerpt.clone()
    } else {
        if t.applied.is_some()
            || t.replacement.is_none()
            || !matches!(t.status.as_str(), "pending" | "deferred")
        {
            return Err("建议不可应用".into());
        }
        if Index::new(c)?.stale(t)? {
            return Err("VERSION_CONFLICT: 原文或依据已变化，请复核".into());
        }
        bounded(a, "replacement", 4000)?.to_string()
    };
    if d.revision != string(a, "documentRevision")?
        || (d.revision != t.source_revision
            && (!undo || context(&source.text, &from) != (t.prefix.clone(), t.suffix.clone())))
        || unique(&source.text, &from).is_none()
    {
        return Err("VERSION_CONFLICT: 版本变化或无法唯一定位，请手动核对".into());
    }
    let mut body = doc::parse(&d.content);
    if to == from || to.contains(['\r', '\n']) || !replace_run(&mut body, &from, &to) {
        return Err("无法安全替换跨格式、链接或多段内容，请手动处理".into());
    }
    let raw = body.to_string();
    c.execute(
        "UPDATE documents SET content=?1,updated_at=CURRENT_TIMESTAMP WHERE id=?2",
        params![raw, id],
    )
    .map_err(err)?;
    doc::sync_references(c, &id, &raw)?;
    let updated = Source::load(c, &id)?.unwrap();
    if unique(&updated.text, &to).is_none() {
        return Err("修改后无法唯一定位以供撤销，请扩大替换的原文范围".into());
    }
    let start = unique(&source.text, &from).unwrap();
    for (j, other) in b.threads.iter_mut().enumerate() {
        if other.document_id != id || (j != i && other.source_revision != d.revision) {
            continue;
        }
        if j != i {
            let q = other.anchor();
            let Some(pos) = unique(&source.text, q) else {
                continue;
            };
            if pos < start + from.len() && pos + q.len() > start {
                continue;
            }
            if unique(&updated.text, q).is_none() {
                continue;
            }
        } else {
            other.applied = (!undo).then_some(to.clone());
            other.status = if undo { "pending" } else { "accepted" }.into();
            other.replies.push(json!({"author":"author","at":now(),"text":if undo{"已撤销修改"}else{"已接受修改"},"from":from,"to":to}));
        }
        other.source_revision = updated.revision.clone();
        other.fingerprint = updated.fingerprint.clone();
        (other.prefix, other.suffix) = context(&updated.text, other.anchor());
    }
    Ok(json!(reads::lookup(c, &id)?))
}
// Only desktop decisions can acknowledge changes. Never rebase the original
// undo context of an accepted edit, even when its excerpt still exists.
fn flag_leave(c: &Connection, a: &Value) -> Result<Value> {
    let id = string(a, "flagId")?;
    let key = string(a, "key")?;
    let route = string(a, "routeId")?;
    if route != "*" {
        super::events::Board::for_query(c, &json!({"routeId":route}), false)?;
    }
    let d = reads::lookup(c, id)?.ok_or("NOT_FOUND: Flag")?;
    if d.kind != "flag" || d.revision != string(a, "documentRevision")? {
        return Err("VERSION_CONFLICT: 请重新读取伏笔计划".into());
    }
    let mut tree = doc::parse(&d.content);
    let plan = tree["content"]
        .as_array_mut()
        .and_then(|blocks| {
            blocks.iter_mut().find(|n| {
                n["type"] == "flagPlan" && n["attrs"]["id"] == key && n["attrs"]["phase"] == "setup"
            })
        })
        .ok_or("请先在 Flag 文档建立对应的铺垫计划")?;
    let mut leaves = plan["attrs"]["leaves"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    if route != "*" && leaves.iter().any(|v| v["routeId"] == "*") {
        return Err("请先撤销全部路线的留白".into());
    }
    if route == "*" && a["remove"] != true && leaves.iter().any(|v| v["routeId"] != "*") {
        return Err("已有单独的路线留白，请在伏笔计划中调整以保留原有说明".into());
    }
    leaves.retain(|v| v["routeId"] != route);
    if a["remove"] != true {
        leaves.push(json!({"routeId":route,"reason":bounded(a,"reason",500)?}))
    }
    plan["attrs"]["leaves"] = json!(leaves);
    let raw = tree.to_string();
    c.execute(
        "UPDATE documents SET content=?1,updated_at=CURRENT_TIMESTAMP WHERE id=?2",
        params![raw, id],
    )
    .map_err(err)?;
    doc::sync_references(c, id, &raw)?;
    Ok(json!(reads::lookup(c, id)?))
}
fn decide(c: &Connection, b: &mut Board, a: &Value) -> Result<()> {
    let i = b.find(a)?;
    let t = &mut b.threads[i];
    let keep = a["type"] == "recheck";
    let (status, text) = if keep {
        (t.status.clone(), "已复核，保留原处理状态")
    } else {
        if t.applied.is_some() {
            return Err("请先撤销已应用的修改".into());
        }
        let status = string(a, "status")?;
        if !matches!(status, "pending" | "deferred" | "resolved" | "ignored") {
            return Err("INVALID_ARGUMENT: status".into());
        }
        (status.into(), bounded(a, "text", 500)?)
    };
    let source = Source::load(c, &t.document_id)?;
    let evidence = t
        .evidence_id
        .as_ref()
        .map(|id| Source::load(c, id))
        .transpose()?
        .flatten();
    let version = |s: &Option<Source>| json!(s.as_ref().map(|s| &s.revision));
    if a.get("documentRevision") != Some(&version(&source))
        || (t.evidence_id.is_some() && a.get("evidenceRevision") != Some(&version(&evidence)))
    {
        return Err("VERSION_CONFLICT: 原文或依据已变化，请刷新后重新核对".into());
    }
    let current = fingerprint(source.as_ref());
    let proof = t
        .evidence_id
        .as_ref()
        .map(|_| fingerprint(evidence.as_ref()).to_owned());
    let stale = t.fingerprint != current || t.evidence_hash != proof;
    if stale != (a["reviewed"] == true) || (keep && !stale) {
        return Err("VERSION_CONFLICT: 复核状态已变化，请刷新后重试".into());
    }
    t.fingerprint = current.into();
    t.evidence_hash = proof;
    if t.applied.is_none() {
        if let Some(s) = source {
            t.source_revision = s.revision;
            (t.prefix, t.suffix) = context(&s.text, &t.excerpt);
        }
    }
    t.status = status;
    let mut reply = json!({"author":"author","text":text,"at":now(),"status":t.status});
    if keep {
        reply["rechecked"] = json!(true);
    }
    t.replies.push(reply);
    Ok(())
}

fn view(c: &Connection, b: &Board) -> Result<Value> {
    let mut index = Index {
        route: None,
        flag_selector: Value::Null,
        flag_hashes: None,
        visible_links: None,
        scoped: BTreeMap::new(),
        c,
        sources: BTreeMap::new(),
        memories: BTreeMap::new(),
        global: String::new(),
        events: BTreeMap::new(),
        relation_hashes: Default::default(),
        times: Default::default(),
    };
    let mut rows = vec![];
    for t in b.threads.iter().rev() {
        let mut v = json!(t);
        v["revision"] = json!(t.revision());
        let (source, evidence) = index.changed(t)?;
        v["stale"] = json!(source || evidence);
        if source || evidence {
            v["sourceChanged"] = json!(source);
            v["evidenceChanged"] = json!(evidence);
        }
        v["located"] =
            json!(index
                .get(&t.document_id)?
                .is_some_and(|s| unique(&s.text, t.anchor()).is_some()));
        rows.push(v)
    }
    Ok(json!({"threads":rows,"checked":b.checks.len(),"auditRevision":doc::hash(&json!(b.audit))}))
}
#[tauri::command(async)]
pub(crate) fn project_reviews(project_id: String) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let c = store::open_database(&project_id)?;
    view(&c, &Board::load(&c)?)
}
#[tauri::command]
pub(crate) fn save_review(project_id: String, action: Value) -> Result<Value> {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    if crate::cloud_sync::project_deleted(&project_id)? {
        return Err("NOT_FOUND: project".into());
    }
    let mut c = store::open_database(&project_id)?;
    let tx = c.transaction().map_err(err)?;
    let mut b = Board::load(&tx)?;
    let mut document = Value::Null;
    let mut selected = action["reviewId"].clone();
    match string(&action, "type")? {
        "add" | "reply" => selected = add(&tx, &mut b, &action, "author")?["reviewId"].clone(),
        "flagLeave" => document = flag_leave(&tx, &action)?,
        "audit" => {
            let route = action["routeId"].as_str().unwrap_or("");
            if !route.is_empty() {
                super::events::Board::for_query(&tx, &json!({"routeId":route}), false)?;
            }
            let decision = string(&action, "decision")?;
            let key = if matches!(decision, "finish" | "writing") {
                format!("finish:{route}")
            } else {
                let id = string(&action, "issueId")?;
                if !matches!(decision, "intentional" | "deferred" | "ignored" | "reopen")
                    || id.len() > 128
                {
                    return Err("INVALID_ARGUMENT: action".into());
                }
                format!("issue:{id}:{route}")
            };
            if matches!(decision, "writing" | "reopen") {
                b.audit.remove(&key);
            } else {
                b.audit.insert(key,json!({"decision":decision,"fingerprint":action["fingerprint"],"reason":action["reason"],"at":now()}));
            }
        }
        "status" | "recheck" => decide(&tx, &mut b, &action)?,
        "apply" | "undo" => {
            let i = b.find(&action)?;
            document = change(&tx, &mut b, i, &action, action["type"] == "undo")?;
        }
        _ => return Err("INVALID_ARGUMENT: action".into()),
    }
    b.save(&tx)?;
    let mut result = view(&tx, &b)?;
    result["document"] = document;
    result["selected"] = selected;
    tx.commit().map_err(err)?;
    Ok(result)
}
#[cfg(test)]
pub(crate) mod tests;
