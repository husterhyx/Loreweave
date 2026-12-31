use super::*;
use crate::mcp_service::events;
use crate::setting::{self, Hit};
use std::cmp::Reverse;

// Deterministic estimate, not a provider tokenizer. Count JSON punctuation and
// multi-byte text conservatively. Byte cap remains independent of this estimate.
pub(crate) fn tokens(raw: &str) -> usize {
    raw.chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() {
                1
            } else if ch.is_ascii() {
                2
            } else {
                4
            }
        })
        .sum::<usize>()
        .div_ceil(3)
}
pub(crate) fn fits(v: &Value, limit: usize) -> bool {
    let raw = v.to_string();
    raw.len() <= 32768 && tokens(&raw) <= limit
}

// Match CJK text by adjacent characters, Latin text by complete words.
// Numeric fragments of chapter numbers must not connect unrelated scenes.
fn terms(text: &str) -> BTreeSet<String> {
    let mut result = BTreeSet::new();
    let mut previous = None;
    for ch in text.chars() {
        if ch.is_alphabetic() && !ch.is_ascii() {
            if let Some(last) = previous {
                result.insert(format!("{last}{ch}"));
            }
            previous = Some(ch);
        } else {
            previous = None;
        }
    }
    result.extend(
        text.split(|c: char| !c.is_ascii_alphabetic())
            .filter(|s| s.len() >= 3)
            .map(str::to_owned),
    );
    result
}
fn group(kind: &str) -> &'static str {
    match kind {
        "question" => "openQuestions",
        "rejected" => "rejected",
        "summary" | "event" => "story",
        _ => "rules",
    }
}

pub(super) fn build(c: &Connection, lib: &Library, args: &Value) -> Result<Value> {
    let mut sources = Sources::new(c);
    let mut focus = BTreeSet::new();
    let mut linked = BTreeSet::new();
    let mut docs = vec![];
    let mut query = format!(
        "{} {}",
        args["task"].as_str().unwrap_or(""),
        args["query"].as_str().unwrap_or("")
    )
    .to_lowercase();
    if query.len() > 4096 {
        return Err("INVALID_ARGUMENT: shorten query".into());
    }
    for id in args["focusDocumentIds"].as_array().into_iter().flatten() {
        let id = id.as_str().ok_or("INVALID_ARGUMENT: documentId")?;
        if !focus.insert(id) {
            continue;
        }
        let s = sources.get(id)?.ok_or("NOT_FOUND: focus document")?;
        linked.extend(s.links.iter().cloned());
        query.push(' ');
        query.push_str(&s.title.to_lowercase());
        docs.push(json!({"documentId":id,"title":s.title,"revision":s.revision}));
    }
    let (board, route, time) = events::time::context(c, args, true)?;
    if let Some(id) = args["eventId"].as_str() {
        linked.extend(board.setting_links(id).cloned());
    }
    // Bounded profiles from explicit links or search, never inferred links.
    let mut settings = Vec::new();
    let search = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    if !focus.is_empty() || !linked.is_empty() || !search.is_empty() {
        let legacy_match = setting::find_match(None, &search).is_some();
        let mut q = c.prepare(
            "SELECT d.id,d.title,s.profile FROM documents d LEFT JOIN setting_profiles s ON d.id=s.document_id
             WHERE d.kind='setting' AND (s.profile IS NOT NULL OR ?1) ORDER BY d.id"
        ).map_err(super::err)?;
        let mut rows = q.query([legacy_match]).map_err(super::err)?;
        while let Some(row) = rows.next().map_err(super::err)? {
            let id: String = row.get(0).map_err(super::err)?;
            let title: String = row.get(1).map_err(super::err)?;
            let raw: Option<String> = row.get(2).map_err(super::err)?;
            let profile: Option<setting::Profile> = raw
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(super::err)?;
            let priority = if focus.contains(id.as_str()) {
                0
            } else if linked.contains(&id) {
                1
            } else {
                match setting::find_match(profile.as_ref(), &search) {
                    Some(Hit::Type { .. }) => 2,
                    Some(_) => 3,
                    None if !search.is_empty() && title.to_lowercase().contains(&search) => 3,
                    None => continue,
                }
            };
            let mut item = json!({"documentId":id,"title":title,"type":"general",
                "match":(["focus","reference","search","search"][priority])});
            if let Some(p) = profile {
                item["type"] = json!(if p.custom.is_empty() {
                    p.base
                } else {
                    p.custom
                });
                item["summary"] = json!(p.summary);
            }
            settings.push((priority, item));
        }
        settings.sort_by_key(|v| v.0);
    }
    let keywords = terms(&query);
    let mut ranked = vec![];
    let mut stale = 0;
    let mut conflict_keys = BTreeMap::<String, Vec<&str>>::new();
    let mut polarity = BTreeMap::<String, (Option<&str>, Option<&str>)>::new();
    for m in lib.entries.iter().filter(|m| m.status == "confirmed") {
        if board.excluded_memory(&m.id) || (m.kind == "event" && board.linked(&m.id).is_some()) {
            continue;
        }
        let direct = m
            .document_id
            .as_deref()
            .is_some_and(|id| focus.contains(id));
        let related = m.document_id.as_ref().is_some_and(|id| linked.contains(id));
        let global = m.tags.is_empty()
            && m.document_id.is_none()
            && matches!(m.kind.as_str(), "principle" | "preference" | "decision");
        let tagged = m.tags.iter().any(|t| query.contains(&t.to_lowercase()));
        let content = m.text.to_lowercase();
        let hits = if keywords.is_empty() {
            0
        } else if keywords.len() <= 32 {
            keywords
                .iter()
                .filter(|t| content.contains(t.as_str()))
                .take(20)
                .count()
        } else {
            terms(&content).intersection(&keywords).take(20).count()
        };
        let relevant = direct || related || tagged || global || hits > 0;
        if !relevant {
            continue;
        }
        if matches!(sources.state(m)?, "stale" | "missing") {
            stale += 1;
            continue;
        }
        let score = if direct {
            120
        } else if tagged {
            100
        } else if related {
            85
        } else if hits > 0 {
            65
        } else {
            40
        };
        let priority = if matches!(
            m.kind.as_str(),
            "decision" | "principle" | "question" | "rejected"
        ) {
            15
        } else {
            0
        };
        let medium = match lib.profile.project_type.as_str() {
            "game" if related || m.kind == "event" => 6,
            "novel" if m.kind == "summary" => 6,
            "animation" | "screen" | "comic"
                if matches!(m.kind.as_str(), "event" | "preference") =>
            {
                6
            }
            _ => 0,
        };
        ranked.push((Reverse(score + hits + priority + medium), &m.id, m));
        for tag in &m.tags {
            if let Some(key) = tag.strip_prefix("互斥:") {
                conflict_keys.entry(key.into()).or_default().push(&m.id)
            }
        }
        let p = polarity.entry(content).or_default();
        match m.kind.as_str() {
            "rejected" => p.1 = Some(&m.id),
            "decision" | "principle" => p.0 = Some(&m.id),
            _ => {}
        }
    }
    ranked.sort_by_key(|(s, id, _)| (*s, *id));
    let conflicts = conflict_keys
        .into_values()
        .filter(|v| v.len() > 1)
        .chain(
            polarity
                .into_values()
                .filter_map(|(a, b)| Some(vec![a?, b?])),
        )
        .collect::<Vec<_>>();
    let limit = args["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let mut out = json!({"projectType":lib.profile.project_type, "omitted":0,"stale":stale,
        "conflictCount":conflicts.len(),"estimatedTokens":9999,"digest":"0".repeat(64)});
    if let Some(v) = route {
        out["route"] = v;
    }
    if !time.is_null() {
        out["time"] = time;
        if !fits(&out, limit.saturating_sub(40)) {
            return Err("INVALID_ARGUMENT: narrow time selection or increase maxTokens".into());
        }
    }
    let events = board.context(c, &focus, &linked, &keywords, args, &out["time"])?;
    let relations = if args["includeRelations"] == true && out["route"]["routeRequired"] != true {
        events::world::rows(c, &board, args, &out["time"])?
    } else {
        vec![]
    };
    if !lib.profile.custom_name.is_empty() {
        out["customName"] = json!(lib.profile.custom_name)
    }
    // Reserve space only when the caller asked for structured facts.
    let mut omitted_relations = 0;
    if !relations.is_empty() {
        out["omittedRelations"] = json!(999999);
    }
    let mut omitted = 0;
    let mut seen = BTreeSet::new();
    let mut first_skipped = None;
    let mut next_event = None;
    // Keep rules and evidence whole. Reserve space for a follow-up identifier.
    let mut append = |key: &str, item: Value| {
        if out.get(key).is_none() {
            out[key] = json!([])
        }
        out[key].as_array_mut().unwrap().push(item);
        if !fits(
            &out,
            limit.saturating_sub(if key == "events" || next_event.is_some() {
                95
            } else {
                60
            }),
        ) {
            let a = out[key].as_array_mut().unwrap();
            let skipped = a.pop().unwrap();
            if a.is_empty() {
                out.as_object_mut().unwrap().remove(key);
            }
            omitted += 1;
            if key == "events" && next_event.is_none() {
                next_event = Some(skipped["eventId"].clone());
            }
            if key == "guidance" {
                out["guidanceOmitted"] = json!(true);
                out["guidanceHint"] = json!("Increase maxTokens and retry get_context before drafting or editing.");
            } else if key == "relations" {
                omitted_relations += 1;
            } else if matches!(key, "openQuestions" | "rejected" | "story" | "rules")
                && first_skipped.is_none()
                && skipped["id"].is_string()
            {
                first_skipped = Some(skipped["id"].clone())
            }
        }
    };
    // The project brief may contain author reservations. Never truncate it
    // or let optional material (including the focus event) crowd it out.
    if !lib.profile.brief.is_empty() {
        append("guidance", json!(&lib.profile.brief));
    }
    let mut events = events.into_iter().peekable();
    if events
        .peek()
        .is_some_and(|e| e["eventId"] == args["eventId"])
    {
        append("events", events.next().unwrap());
    }
    for fact in relations {
        append("relations", fact)
    }
    for ids in conflicts {
        append("conflicts", json!(ids));
    }
    for item in docs {
        append("focus", item);
    }
    for (_, s) in settings.iter().take(5) {
        append("settings", s.clone());
    }
    for e in events {
        append("events", e);
    }
    for (_, _, m) in ranked {
        if !seen.insert((&m.kind, &m.text, &m.document_id)) {
            continue;
        }
        let mut item = json!({"id":m.id,"kind":m.kind,"text":m.text});
        if let Some(id) = &m.document_id {
            item["documentId"] = json!(id);
        }
        append(group(&m.kind), item);
    }
    if omitted_relations > 0 {
        out["omittedRelations"] = json!(omitted_relations);
    } else {
        out.as_object_mut().unwrap().remove("omittedRelations");
    }
    out["omitted"] = json!(omitted + settings.len().saturating_sub(5));
    if let Some(id) = first_skipped {
        out["nextMemoryId"] = id;
    }
    if let Some(id) = next_event {
        out["nextEventId"] = id;
    }
    let digest = doc::hash(&out);
    if args["knownDigest"] == digest {
        let mut same = json!({"unchanged":true,"digest":digest});
        if out["guidanceOmitted"] == true {
            same["guidanceOmitted"] = json!(true);
            same["guidanceHint"] = out["guidanceHint"].clone();
        }
        return Ok(same);
    }
    out["digest"] = json!(digest);
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    if !fits(&out, limit) {
        return Err("INVALID_ARGUMENT: increase maxTokens".into());
    }
    Ok(out)
}
