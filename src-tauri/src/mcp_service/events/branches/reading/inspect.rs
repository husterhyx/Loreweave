//! One in-memory draft and one ordered chapter scan for all named routes.
//! The draft is never stored. Leaf ordinals refer only to this exact JSON tree.
use super::*;

struct Selection<'a> {
    node: &'a Value,
    scope: Value,
    source: &'static str,
}

// Like the editor's route labels, ignore checkbox order without rewriting
// the first scope (whose order is still used for display).
fn same_scope(a: &Value, b: &Value) -> bool {
    if a == b || (a["kind"] == "common" && b.is_null()) {
        return true;
    }
    if a["kind"] != "routes" || b["kind"] != "routes" {
        return false;
    }
    fn ids(scope: &Value) -> Option<BTreeSet<&str>> {
        scope["ids"].as_array()?.iter().map(Value::as_str).collect()
    }
    matches!((ids(a), ids(b)), (Some(left), Some(right)) if left == right)
}

fn locate(doc: &Value, first: usize, last: usize) -> Result<Selection<'_>> {
    struct Search<'a> {
        at: usize,
        first: usize,
        last: usize,
        selected: Option<Selection<'a>>,
    }
    impl<'a> Search<'a> {
        fn visit(&mut self, n: &'a Value, base: &Value, source: &'static str) -> Result<()> {
            let kind = string_at(n, "type");
            let scope = node_scope(n, base);
            let source = if kind == "doc" {
                "document"
            } else if local_scope(n).is_some() || n["attrs"]["storyScope"].is_object() {
                "local"
            } else {
                source
            };
            if let Some(children) = n["content"].as_array().filter(|items| !items.is_empty()) {
                let mut inherited = &scope;
                let mut origin = source;
                for child in children {
                    if self.at > self.last {
                        break;
                    }
                    if kind == "doc" {
                        if let Some(scene) = scene_scope(child, &scope) {
                            inherited = scene;
                            origin = if std::ptr::eq(scene, &scope) {
                                "document"
                            } else {
                                "scene"
                            };
                        }
                    }
                    self.visit(child, inherited, origin)?;
                }
            } else {
                // A Shift+Enter break can lack the marks of both adjacent
                // runs. Like a plain blank paragraph it carries no route.
                if kind == "hardBreak"
                    || (kind == "paragraph" && !n["attrs"]["sceneBoundary"].is_object())
                {
                    return Ok(());
                }
                if kind == "storyCue" && self.selected.is_some() {
                    return invalid("选区跨过选择或定位点，请分段核对");
                }
                let content = matches!(kind, "text" | "image");
                if let Some(selected) = &mut self.selected {
                    if !same_scope(&selected.scope, &scope) {
                        return invalid("选区包含不同的剧情范围，请分段核对");
                    }
                    if selected.source != source {
                        selected.source = "mixed";
                    }
                } else if content && self.at == self.first {
                    let scope = if scope.is_null() {
                        json!({"kind":"common"})
                    } else {
                        scope
                    };
                    self.selected = Some(Selection {
                        node: n,
                        scope,
                        source,
                    });
                }
                if content {
                    self.at += 1;
                }
            }
            Ok(())
        }
    }
    let mut search = Search {
        first,
        last,
        at: 0,
        selected: None,
    };
    search.visit(doc, &Value::Null, "document")?;
    if first > last || search.at <= last {
        return invalid("原文位置已改变，请重新选择");
    }
    search
        .selected
        .ok_or_else(|| "请选择正文中的文字或图片".into())
}

// One possible forward destination, not a simulated alternative playthrough.
// A cross-chapter landing also needs readable content after the point.
struct PendingJump {
    node: String,
    document: String,
    point: Option<String>, // "" = chapter start, None = waiting for readable content
    local: bool,
}

// Compare by identity within the immutable editor snapshot. Two identical
// sentences may lie on opposite sides of a jump, even in the same paragraph.
pub(super) struct Probe<'a> {
    node: &'a Value,
    // Only a landing chapter needs a rendered page to validate readability.
    pub(super) render: bool,
    seen: Option<bool>,
    skipped: bool,
    jump: Option<Value>,
    pending: Vec<PendingJump>,
}
impl Probe<'_> {
    pub(super) fn finished(&self) -> bool {
        self.seen.is_some() || self.skipped
    }
    fn awaits_start(&self, doc: &str) -> bool {
        self.pending
            .iter()
            .any(|j| j.document == doc && j.point.as_deref() == Some(""))
    }
    pub(super) fn needs_leaf(&self, doc: &str, n: &Value) -> bool {
        self.render || std::ptr::eq(self.node, n) || self.awaiting_content(doc)
    }
    fn awaiting_content(&self, doc: &str) -> bool {
        self.pending
            .iter()
            .any(|j| j.point.is_none() && j.document == doc)
    }
    pub(super) fn readable(&mut self, doc: &str, node: &Value) {
        if !self.finished() && self.awaiting_content(doc) && has_text(node) {
            self.pending
                .retain(|j| j.document != doc || j.point.is_some());
        }
    }
    pub(super) fn visited(&mut self, doc: &str, n: &Value, visible: bool) {
        if visible && n["type"] != "storyCue" {
            self.readable(doc, n);
        }
        if std::ptr::eq(self.node, n) {
            self.seen = Some(visible);
        }
    }
    pub(super) fn skipped(&mut self, n: &Value) {
        if std::ptr::eq(self.node, n) {
            self.skipped = true;
        }
    }
    pub(super) fn jumping(&mut self, node: &str, option: &str, from: &str, to: &str, point: &str) {
        if !self.finished() {
            self.jump = Some(
                json!({"nodeId":node,"optionId":option,"documentId":from,"targetId":to,"pointId":point}),
            );
        }
    }
    pub(super) fn unresolved_jump(&mut self, node: &str, from: &str, jumps: &Value) {
        if self.finished() {
            return;
        }
        for dest in jumps.as_object().into_iter().flat_map(|m| m.values()) {
            let document = string_at(dest, "documentId");
            self.pending.push(PendingJump {
                node: node.into(),
                document: document.into(),
                point: Some(string_at(dest, "pointId").into()),
                local: document == from,
            });
        }
    }
    // Only retire a destination actually encountered on the visible path.
    // A missing, hidden or skipped point never proves the paths have joined.
    pub(super) fn arrive(&mut self, doc: &str, point: &str) {
        if self.finished() {
            return;
        }
        self.pending.retain_mut(|j| {
            if j.document != doc || j.point.as_deref() != Some(point) {
                return true;
            }
            j.point = None;
            !j.local
        });
    }
    pub(super) fn landed(&mut self, attrs: &Value) {
        if let Some(jump) = &mut self.jump {
            if let Some(label) = attrs["label"].as_str().filter(|s| !s.trim().is_empty()) {
                jump["pointLabel"] = json!(label);
            }
        }
    }
}

fn has_text(page: &Value) -> bool {
    use crate::mcp_service::reads::{render, RenderMode};
    let mut text = String::new();
    render(page, 0, &mut text, &mut vec![], RenderMode::Reading);
    !text.trim().is_empty()
}

fn finish(row: &mut Value, reader: &Reader) {
    let probe = reader.probe.as_ref().unwrap();
    let problem = reader
        .result
        .problem
        .as_ref()
        .and_then(|p| p["message"].as_str());
    let unknown = !matches!(row["status"].as_str(), Some("reached" | "blocked"));
    let reading = if let Some(jump) = probe.pending.first() {
        row["unanswered"] = json!(jump.node);
        "unknown"
    } else if let Some(reason) = problem {
        row["warning"] = json!(reason);
        if probe.skipped {
            row["jump"] = json!(probe.jump);
        }
        "unknown"
    } else if probe.skipped {
        row["jump"] = json!(probe.jump);
        if reader.jump.is_some() {
            row["warning"] = json!("跳转目标已移除或定位点不存在");
            "unknown"
        } else {
            "jump"
        }
    } else if let Some(visible) = probe.seen {
        if unknown {
            "unknown"
        } else if visible {
            "visible"
        } else {
            "hidden"
        }
    } else {
        row["warning"] = json!("未能确认阅读位置");
        "unknown"
    };
    row["reading"] = json!(reading);
}

pub(in super::super) fn compare(c: &Connection, b: &Board, request: &Value) -> Result<Value> {
    let revision = doc::hash(&json!(b));
    if request["revision"] != revision {
        return Err(conflict());
    }
    let target = string(request, "documentId")?;
    let draft = &request["draft"];
    if draft["type"] != "doc" {
        return invalid("请选择正文");
    }
    let index = |k: &str| {
        request[k]
            .as_u64()
            .and_then(|x| usize::try_from(x).ok())
            .ok_or("原文位置无效")
    };
    let selection = locate(draft, index("first")?, index("last")?)?;
    let graph = Graph::new(b, false)?;
    let mut results = vec![];
    let mut readers = vec![];
    for route in &b.branches.routes {
        let i = results.len();
        if graph.validate(&route.choices).is_err() {
            results.push(
                json!({"routeId":route.id,"status":"unknown","reading":"unknown","evidence":[],
                "warning":"路线保存的选择已失效，请在剧情结构中核对"}),
            );
            continue;
        }
        let run = graph.run(route.choices.clone(), true);
        let (status, evidence) = graph.explain_scope(&run, route, &selection.scope);
        results.push(json!({"routeId":route.id,"status":status,"evidence":evidence}));
        readers.push((
            i,
            Reader {
                b,
                graph: &graph,
                run,
                author: true,
                trial: false,
                fixed: Some(&route.id),
                answers: Choices::new(),
                seeding: false,
                history: None,
                result: Reading::default(),
                doc_id: String::new(),
                prior: false,
                jump: None,
                jump_from: String::new(),
                probe: Some(Probe {
                    node: selection.node,
                    render: false,
                    seen: None,
                    skipped: false,
                    jump: None,
                    pending: vec![],
                }),
            },
        ));
    }
    let mut statement = c.prepare(CHAPTERS).map_err(err)?;
    let mut chapters = statement.query([]).map_err(err)?;
    let mut found = false;
    let mut ids = BTreeSet::new();
    while let Some(row) = chapters.next().map_err(err)? {
        let id: String = row.get(0).map_err(err)?;
        ids.insert(id.clone());
        let here = id == target;
        found |= here;
        let saved;
        let doc = if here {
            draft
        } else {
            let destination = readers.iter().any(|(_, r)| {
                r.jump.as_ref().is_some_and(|(dest, _)| dest == &id)
                    || r.probe.as_ref().unwrap().awaits_start(&id)
            });
            let raw: String = row.get(2).map_err(err)?;
            if !destination && !raw.contains("storyCue") {
                continue;
            }
            saved = doc::parse(&raw);
            &saved
        };
        readers.retain_mut(|(i, reader)| {
            if let Some(reached) = reader.enter(&id) {
                reader.doc_id.clone_from(&id);
                let probe = reader.probe.as_mut().unwrap();
                probe.render = reached;
                if reader.jump.is_none() {
                    probe.arrive(&id, "");
                }
                let filtered = reader.filter(doc, &Value::Null);
                if reached {
                    reader.check_destination(
                        filtered.is_some(),
                        filtered.as_ref().is_some_and(has_text),
                    );
                }
                reader.check_forward(&ids);
            } else if here && !reader.stopped() {
                reader.probe.as_mut().unwrap().skipped = true;
            }
            // A jump over the selection must actually land on readable content.
            if reader.stopped()
                || (found
                    && (reader.jump.is_none() || reader.probe.as_ref().unwrap().seen.is_some()))
            {
                finish(&mut results[*i], reader);
                false
            } else {
                true
            }
        });
        if found && readers.is_empty() {
            break;
        }
    }
    if !found {
        return invalid("正文已移除，请刷新后重新选择");
    }
    for (i, reader) in &readers {
        finish(&mut results[*i], reader);
    }
    Ok(
        json!({"revision":revision,"scope":selection.scope,"source":selection.source,"rows":results}),
    )
}
