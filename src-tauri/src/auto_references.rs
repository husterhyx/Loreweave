//! Shared name matching for new MCP text and older chapters when a setting is saved.
use crate::{project_store::Document, setting::Profile};
use std::collections::BTreeSet;
pub(crate) mod backfill;
type Result<T> = std::result::Result<T, String>;
use aho_corasick::{AhoCorasick, MatchKind};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) fn apply(
    documents: &[Document],
    source: &str,
    content: &mut Value,
    changed: Option<&[bool]>,
) -> Result<()> {
    let Some(blocks) = content.get_mut("content").and_then(Value::as_array_mut) else {
        return Ok(());
    };
    let Some(matcher) = Matcher::new(
        documents
            .iter()
            .filter(|d| d.kind == "setting" && d.id != source),
    )?
    else {
        return Ok(());
    };
    let mut run = Run::default();
    for (index, block) in blocks.iter_mut().enumerate() {
        if changed.is_none_or(|mask| mask.get(index) == Some(&true)) {
            matcher.link_block(block, &mut run);
        }
    }
    Ok(())
}

// Fast rejection only. A hit must still be verified in the decoded tree.
pub(crate) fn literal_filter<'a>(names: impl IntoIterator<Item = &'a str>) -> Result<AhoCorasick> {
    // Escaped Unicode and slashes may hide part of a name. Ordinary newlines,
    // quoted speech and escaped asset paths should not force a full parse.
    let mut needles = vec![r"\u".to_owned(), r"\/".to_owned()];
    for name in names {
        needles.push(name.to_owned());
        let quoted = json!(name).to_string();
        let escaped = &quoted[1..quoted.len() - 1];
        if escaped != name {
            needles.push(escaped.to_owned());
        }
    }
    AhoCorasick::new(needles).map_err(|e| e.to_string())
}

fn names<'a>(
    title: &'a str,
    profile: Option<&'a Profile>,
) -> impl Iterator<Item = (&'a str, bool)> {
    std::iter::once((title, true))
        .chain(
            profile
                .into_iter()
                .flat_map(|p| &p.aliases)
                .map(|a| (a.name.as_str(), a.auto)),
        )
        .filter(|(name, _)| !name.trim().is_empty())
}

struct Matcher<'a> {
    matcher: AhoCorasick,
    ids: Vec<&'a str>,
}

// Reverse matching records the ordinal of each new reference among links to
// this setting only. Undo never needs to store a copy of the author's prose.
#[derive(Default)]
struct Run<'a> {
    only: Option<(&'a str, &'a BTreeSet<&'a str>)>,
    seen: usize,
    added: Vec<usize>,
}

impl<'a> Matcher<'a> {
    fn new(documents: impl Iterator<Item = &'a Document>) -> Result<Option<Self>> {
        // Match the editor's rules for ambiguous titles and search-only aliases.
        let mut terms = BTreeMap::new();
        for doc in documents {
            for (name, auto) in names(&doc.title, doc.setting.as_ref()) {
                terms
                    .entry(name)
                    .and_modify(|v| *v = None)
                    .or_insert(auto.then_some(doc.id.as_str()));
            }
        }
        let (names, ids): (Vec<_>, Vec<_>) = terms
            .into_iter()
            .filter_map(|(name, id)| id.map(|id| (name, id)))
            .unzip();
        if names.is_empty() {
            return Ok(None);
        }
        let matcher = AhoCorasick::builder()
            .match_kind(MatchKind::LeftmostLongest)
            .build(names)
            .map_err(|e| format!("无法匹配设定名称: {e}"))?;
        Ok(Some(Self { matcher, ids }))
    }

    fn link_block(&self, block: &mut Value, run: &mut Run) {
        if block["type"] == "codeBlock" {
            return;
        }
        let Some(children) = block.get_mut("content").and_then(Value::as_array_mut) else {
            return;
        };
        let mut linked = Vec::with_capacity(children.len());
        for mut child in std::mem::take(children) {
            if child["type"] != "text" {
                self.link_block(&mut child, run);
                linked.push(child);
                continue;
            }
            if let Some((target, _)) = run.only {
                if has_reference(&child, target) {
                    run.seen += 1;
                }
            }
            if child["marks"].as_array().is_some_and(|marks| {
                marks.iter().any(|m| {
                    matches!(
                        m["type"].as_str(),
                        Some(
                            "documentReference"
                                | "manualLink"
                                | "ignoreReference"
                                | "link"
                                | "code"
                                | "flagReference"
                        )
                    )
                })
            }) {
                linked.push(child);
                continue;
            }
            // Clone only the formatting, never the entire paragraph for each occurrence.
            let Some(Value::String(original)) = child.get_mut("text") else {
                linked.push(child);
                continue;
            };
            let text = std::mem::take(original);
            let piece = |slice: &str| {
                let mut part = child.clone();
                part["text"] = json!(slice);
                part
            };
            let mut cursor = 0;
            for hit in self.matcher.find_iter(&text) {
                let id = self.ids[hit.pattern().as_usize()];
                if let Some((target, added)) = run.only {
                    if id != target || !added.contains(&text[hit.start()..hit.end()]) {
                        continue;
                    }
                    run.added.push(run.seen);
                    run.seen += 1;
                }
                if hit.start() > cursor {
                    linked.push(piece(&text[cursor..hit.start()]));
                }
                let mut span = piece(&text[hit.start()..hit.end()]);
                let mark = json!({"type":"documentReference","attrs":{"targetId":id}});
                if let Some(marks) = span["marks"].as_array_mut() {
                    marks.push(mark);
                } else {
                    span["marks"] = Value::Array(vec![mark]);
                }
                linked.push(span);
                cursor = hit.end();
            }
            if cursor == 0 {
                child["text"] = Value::String(text);
                linked.push(child);
            } else if cursor < text.len() {
                linked.push(piece(&text[cursor..]));
            }
        }
        *children = linked;
    }
}

fn has_reference(node: &Value, target: &str) -> bool {
    node["marks"].as_array().is_some_and(|marks| {
        marks
            .iter()
            .any(|m| m["type"] == "documentReference" && m["attrs"]["targetId"] == target)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setting(id: &str, title: &str) -> Document {
        Document {
            id: id.into(),
            title: title.into(),
            kind: "setting".into(),
            ..Default::default()
        }
    }

    #[test]
    fn literal_longest_match_respects_scope_and_existing_marks() {
        let mut person = setting("a", "阿禾");
        person.setting = Some(
            serde_json::from_value(json!({
                "base":"character","summary":"守灯人",
                "aliases":[{"name":"小禾","auto":true},{"name":"父亲"},{"name":"同名","auto":true}]
            }))
            .unwrap(),
        );
        let docs = [
            person,
            setting("b", "阿禾先生"),
            setting("c", "同名"),
            setting("d", "A+B"),
            setting("self", "自己"),
        ];
        let marks = json!([{"type":"bold"},{"type":"storyRoute","attrs":{"routeId":"a"}}]);
        let mut content = json!({"type":"doc","content":[
            {"type":"paragraph","content":[{"type":"text","text":"阿禾"}]},
            {"type":"blockquote","content":[{"type":"paragraph","content":[
                {"type":"text","text":"🌙阿禾先生、小禾与A+B。父亲同名自己","marks":marks},
                {"type":"flagToken","attrs":{"targetId":"flag","tokenId":"token"}}
            ]}]},
            {"type":"codeBlock","content":[{"type":"text","text":"阿禾"}]},
            {"type":"paragraph","content":(["ignoreReference","documentReference","manualLink","link","code","flagReference"].map(|kind|
                json!({"type":"text","text":"阿禾","marks":[{"type":kind}]})
            ))}
        ]});
        let original = content.clone();
        let run =
            |v: &mut Value| apply(&docs, "self", v, Some(&[false, true, true, true])).unwrap();
        run(&mut content);
        for i in [0, 2, 3] {
            assert_eq!(content["content"][i], original["content"][i]);
        }
        let nodes = content["content"][1]["content"][0]["content"]
            .as_array()
            .unwrap();
        assert_eq!(nodes.len(), 8);
        for (i, id) in [(1, "b"), (3, "a"), (5, "d")] {
            assert_eq!(nodes[i]["marks"][2]["attrs"]["targetId"], id);
        }
        for n in &nodes[..7] {
            assert_eq!(
                &n["marks"].as_array().unwrap()[..2],
                marks.as_array().unwrap()
            );
        }
        assert_eq!(nodes[6]["text"], "。父亲同名自己");
        assert_eq!(nodes[7], original["content"][1]["content"][0]["content"][1]);
        let once = content.clone();
        run(&mut content);
        assert_eq!(content, once);
    }
}
