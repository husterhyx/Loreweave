use super::*;
use memory::context::{fits, tokens};
pub(in crate::mcp_service) fn schema(name: &str, p: &mut serde_json::Map<String, Value>) {
    let s = json!({"type":"string"});
    if matches!(name, "get_context" | "list_events" | "get_timeline") {
        p.insert("eventId".into(), s.clone());
    }
    let importance = json!({"type":"string","enum":IMPORTANCE});
    let progress = json!({"type":"string","enum":PROGRESS});
    if matches!(name, "list_events" | "get_timeline") {
        p.insert("plotId".into(), s.clone());
        for key in ["unplanned", "includeSchedules"] {
            p.insert(key.into(), json!({"type":"boolean"}));
        }
        p.insert("importance".into(), importance.clone());
        p.insert("progress".into(), progress.clone());
        p.insert("changesOnly".into(), json!({"type":"boolean"}));
        for k in [
            "timelineId",
            "person",
            "participantId",
            "placeId",
            "parentId",
            "knownDigest",
        ] {
            p.insert(k.into(), s.clone());
        }
        p.insert(
            "status".into(),
            json!({"type":"string","enum":["confirmed","candidate"]}),
        );
        p.insert(
            "limit".into(),
            json!({"type":"integer","minimum":1,"maximum":50}),
        );
        p.insert(
            "maxTokens".into(),
            json!({"type":"integer","minimum":500,"maximum":6000}),
        );
    }
    if name == "manage_timeline" {
        for k in ["timelineId", "plotId", "group", "description"] {
            p.insert(k.into(), s.clone());
        }
        p.insert("action".into(),json!({"type":"string","enum":["createTimeline","updateTimeline","createPlot","updatePlot"]}));
        p.insert(
            "mode".into(),
            json!({"type":"string","enum":["free","date","day","order","custom"]}),
        );
        p.insert(
            "periods".into(),
            json!({"type":"array","items":s,"maxItems":32}),
        );
        p.insert("color".into(),json!({"type":"string","enum":["violet","blue","teal","green","amber","orange","rose","pink","slate"]}));
    }
    if name == "propose_events" {
        let many = json!({"type":"array","items":s,"maxItems":100});
        let props = json!({"requirement":{"type":"object","description":"Optional pre-event requirement. Same rule as branch conditions. Does not change reachability."},"title":s,"eventId":s,"expectedRevision":s,"timelineId":s,"description":s,"outcome":s,
       "people":many,"participantIds":{"type":"array","items":s,"maxItems":100,"description":"Align with people. Character/group IDs or empty strings."},"tags":many,"place":s,"placeId":s,"documentIds":many,"parentId":s,"start":s,"end":s,"duration":s,"rank":{"type":"integer"},
       "importance":importance,"progress":progress,"plotIds":many,
        "schedules":{"type":"array","description":"Replace all local times. [] for library only. before/after use relativeTo on same clock. at=HH:mm.","items":{"type":"object","required":["timelineId"],"additionalProperties":false,"properties":{"timelineId":s,"start":s,"end":s,"duration":s,"at":s,"position":{"type":"string","enum":["before","after","first","last","waiting"]},"relativeTo":s,"inheritedFrom":s}}},
       "sources":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["documentId","sourceRevision"],
       "properties":{"documentId":s,"sourceRevision":s,"excerpt":s,"role":{"type":"string","enum":["primary","recall","mention","note"]}}}},
       "relations":{"type":"array","items":{"type":"object","additionalProperties":false,"required":["kind","target"],
       "properties":{"kind":{"type":"string","enum":["before","after","same","parallel","causes"]},"target":s}}}});
        p.insert("items".into(),json!({"type":"array","minItems":1,"maxItems":10,"items":{"type":"object","properties":props,"additionalProperties":false}}));
    }
}
impl Event {
    fn matches(&self, b: &Board, a: &Value, anchored: bool) -> bool {
        let q = a["query"].as_str().unwrap_or_default().to_lowercase();
        a["eventId"].as_str().is_none_or(|k| k == self.id)
            && a["documentId"]
                .as_str()
                .is_none_or(|k| anchored || self.docs().any(|id| id == k))
            && a["participantId"]
                .as_str()
                .is_none_or(|k| self.participant_ids.iter().any(|v| v == k))
            && a["placeId"].as_str().is_none_or(|k| self.place_id == k)
            && a["person"]
                .as_str()
                .is_none_or(|k| self.people.iter().any(|v| v == k))
            && a["timelineId"].as_str().is_none_or(|k| self.on(k))
            && a["plotId"]
                .as_str()
                .is_none_or(|k| self.plot_ids.iter().any(|id| id == k))
            && a["unplanned"].as_bool().is_none_or(|waiting| {
                let slots = self.slots();
                waiting
                    == (slots.is_empty()
                        || slots.iter().any(|s| {
                            a["timelineId"]
                                .as_str()
                                .is_none_or(|id| s.timeline_id == id)
                                && s.waiting()
                        }))
            })
            && a["importance"]
                .as_str()
                .is_none_or(|k| self.importance == k)
            && a["parentId"].as_str().is_none_or(|k| self.parent_id == k)
            && a["progress"].as_str().map_or_else(
                || self.active() || a["eventId"].is_string() || a["status"].is_string(),
                |k| self.progress == k,
            )
            && (q.is_empty() || self.search(b, a["timelineId"].as_str()).contains(&q))
    }
    fn search(&self, b: &Board, line: Option<&str>) -> String {
        let mut text = format!(
            "{} {} {} {} {} {}",
            self.title,
            self.description,
            self.outcome,
            self.place,
            self.people.join(" "),
            self.tags.join(" ")
        );
        for p in b.plots.iter().filter(|p| self.plot_ids.contains(&p.id)) {
            text.push_str(&format!(" {} {}", p.name, p.group));
        }
        for s in self
            .slots()
            .iter()
            .filter(|s| line.is_none_or(|id| s.timeline_id == id))
        {
            if let Some(c) = b.clocks.iter().find(|c| c.id == s.timeline_id) {
                text.push_str(&format!(
                    " {} {} {} {} {}",
                    c.name, s.start, s.at, s.end, s.duration
                ));
                if c.mode == "day" && !s.start.is_empty() {
                    text.push_str(&format!(" 第{}天 第 {} 天", s.start, s.start));
                }
            }
        }
        text.to_lowercase()
    }
    fn schedule_details(&self, times: &planning::SimultaneousTimes) -> Value {
        Value::Array(
            self.slots()
                .iter()
                .map(|s| {
                    let mut v = json!(s);
                    let fields = v.as_object_mut().unwrap();
                    fields.remove("sequence");
                    fields.remove("rank");
                    fields.retain(|_, v| v != "");
                    if let Some(from) = times.from(self, &s.timeline_id) {
                        v["inheritedFrom"] = json!(from)
                    } else if s.waiting() {
                        v["position"] = json!("waiting")
                    }
                    v
                })
                .collect(),
        )
    }
    fn brief(&self) -> Value {
        self.summary_on(None)
    }
    fn summary_on(&self, line: Option<&str>) -> Value {
        let mut v = json!({"eventId":self.id,"title":self.title,"timelineId":self.timeline_id,"start":self.start,"end":self.end,"duration":self.duration,"rank":self.rank,"parentId":self.parent_id,"progress":self.progress,"importance":self.importance});
        if let Some(slot) = line.and_then(|id| self.slot(id)) {
            v["timelineId"] = json!(slot.timeline_id);
            v["start"] = json!(slot.start);
            v["end"] = json!(slot.end);
            v["duration"] = json!(slot.duration);
            v["rank"] = json!(slot.rank);
            v["at"] = json!(slot.at);
        } else if !self.at.is_empty() {
            v["at"] = json!(self.at);
        }
        if self.minor {
            v["minor"] = json!(true)
        }
        let n = world::change_count(self);
        if n > 0 {
            v["changeCount"] = json!(n)
        }
        if !self.plot_ids.is_empty() {
            v["plotIds"] = json!(self.plot_ids)
        }
        if self.timeline_id.is_empty()
            || self
                .slots()
                .iter()
                .any(|s| line.is_none_or(|id| s.timeline_id == id) && s.waiting())
        {
            v["unplanned"] = json!(true)
        }
        if !self.extra_times.is_empty() {
            v["scheduleCount"] = json!(self.extra_times.len() + 1)
        }
        v.as_object_mut()
            .unwrap()
            .retain(|_, v| !v.is_null() && v != "");
        v
    }
}
fn validate_filters(c: &Connection, b: &Board, a: &Value) -> Result<()> {
    for (field, role) in [
        ("participantId", DocumentRole::Participant),
        ("placeId", DocumentRole::Place),
        ("documentId", DocumentRole::Any),
    ] {
        if let Some(id) = a[field].as_str() {
            role.check(c, field, id)?;
        }
    }
    if a["timelineId"]
        .as_str()
        .is_some_and(|id| !b.clocks.iter().any(|clock| clock.id == id))
    {
        return Err("INVALID_ARGUMENT: timelineId 在当前项目中不存在".into());
    }
    if a["plotId"]
        .as_str()
        .is_some_and(|id| !b.plots.iter().any(|p| p.id == id))
    {
        return Err("INVALID_ARGUMENT: plotId 在当前项目中不存在".into());
    }
    // Check identity before filtering by status. A pending event has an event ID
    // distinct from the proposal ID. An empty parent selects top-level events.
    for field in ["eventId", "parentId"] {
        if let Some(id) = a[field].as_str() {
            if field == "parentId" && id.is_empty() {
                continue;
            }
            if b.get(id).is_none() && !b.pending.iter().any(|p| p.event.id == id) {
                return Err(format!(
                    "INVALID_ARGUMENT: {field} 在当前项目中找不到对应事件，请使用 eventId"
                ));
            }
        }
    }
    Ok(())
}

pub(in crate::mcp_service) fn read(c: &Connection, a: &Value, name: &str) -> Result<Value> {
    let (b, route) = Board::for_query(c, a, false)?;
    validate_filters(c, &b, a)?;
    let candidate = a["status"] == "candidate";
    let timeline = name == "get_timeline";
    let line = a["timelineId"].as_str();
    let list = if candidate {
        b.pending_on(line).into_iter().map(|p| &p.event).collect()
    } else if let Some(line) = line {
        b.line_order(line)?
    } else {
        b.ordered()?
    };
    let document = a["documentId"].as_str();
    let event = a["eventId"].as_str();
    let mut usage = if !candidate && (document.is_some() || (timeline && event.is_some())) {
        time::event_uses(c, document, event)?
    } else {
        BTreeMap::new()
    };
    if let Some(line) = line {
        usage.retain(|_, anchors| {
            anchors.retain(|a| a["timelineId"] == line);
            !anchors.is_empty()
        });
    }
    let times = if candidate {
        planning::SimultaneousTimes::default()
    } else {
        planning::SimultaneousTimes::new(&b)
    };
    let rows: Vec<_> = list
        .into_iter()
        .filter(|e| times.view(e).matches(&b, a, usage.contains_key(&e.id)))
        .collect();
    let limit = a["limit"].as_u64().unwrap_or(10) as usize;
    let offset = a["offset"].as_u64().unwrap_or(0) as usize;
    let budget = a["maxTokens"].as_u64().unwrap_or(2000) as usize;
    let mut out = json!({"items":[],"total":rows.len(),"status":if candidate{"candidate"}else{"confirmed"},"omittedDetails":0,"estimatedTokens":9999,"digest":"0".repeat(64)});
    if let Some(v) = route {
        out["route"] = v;
    }
    let mut omitted = 0;
    let requested = a["includeSchedules"] == true;
    let mut cache = Cache::default();
    for e in rows.iter().skip(offset).take(limit) {
        let resolved = times.view(e);
        let mut v = resolved.summary_on(line);
        if let Some(from) = times.from(e, line.unwrap_or(&e.timeline_id)) {
            v["inheritedFrom"] = json!(from)
        }
        v["revision"] = json!(e.revision());
        if (candidate && e.violates_own_constraints(&b))
            || line.map_or_else(|| times.conflict(e), |l| times.conflict_on(e, l))
        {
            v["timeConflict"] = json!(true);
        }
        if let Some(anchors) = usage.get(&e.id) {
            v["timeAnchorsCount"] = json!(anchors.len());
        }
        if !e.sources.is_empty() {
            let mut stale = 0;
            for s in &e.sources {
                if cache.state(c, s)?.0 != "current" {
                    stale += 1;
                }
            }
            v["sourcesCount"] = json!(e.sources.len());
            if stale > 0 {
                v["staleSources"] = json!(stale)
            }
        }

        if a["includeChanges"] == true {
            v["changes"] = json!(world::public_changes(e));
            if let Some(rule)=&e.requirement {if !branches::audit::private(&b,rule){v["requirement"]=json!(rule)}}
        }
        if requested {
            v["schedules"] = resolved.schedule_details(&times);
        }
        let mut next = out.clone();
        next["items"].as_array_mut().unwrap().push(v);
        if requested
            && out["items"].as_array().unwrap().is_empty()
            && !fits(&next, budget.saturating_sub(40))
        {
            // Keep identity, revision and the whole requested array even when
            // a large plot list or duplicate primary time would crowd it out.
            next["items"][0].as_object_mut().unwrap().retain(|k, _| {
                matches!(
                    k.as_str(),
                    "eventId"
                        | "title"
                        | "revision"
                        | "schedules"
                        | "changes"
                        | "timeConflict"
                        | "unplanned"
                )
            });
            omitted += 1;
        }
        if !fits(&next, budget.saturating_sub(40)) {
            if out["items"].as_array().unwrap().is_empty() {
                return Err("INVALID_ARGUMENT: increase maxTokens".into());
            }
            break;
        }
        out = next;
    }
    let mut append = |out: &mut Value, key: &str, v: Value| {
        let prev = out[key].clone();
        out[key] = v;
        if !fits(out, budget.saturating_sub(40)) {
            if prev.is_null() {
                out.as_object_mut().unwrap().remove(key);
            } else {
                out[key] = prev;
            }
            omitted += 1;
        }
    };
    if timeline {
        append(
            &mut out,
            "clocks",
            json!(b
                .clocks
                .iter()
                .filter(|t| a["timelineId"].as_str().is_none_or(|k| t.id == k))
                .collect::<Vec<_>>()),
        );
    }
    if timeline && !b.plots.is_empty() {
        append(
            &mut out,
            "plots",
            json!(b
                .plots
                .iter()
                .filter(|p| a["plotId"].as_str().is_none_or(|id| p.id == id))
                .map(|p| json!({"id":p.id,"name":p.name,"group":p.group}))
                .collect::<Vec<_>>()),
        );
    }
    let n = out["items"].as_array().unwrap().len();
    for (i, e) in rows.iter().skip(offset).take(n).enumerate() {
        let mut extras = vec![];
        if !requested && (a["eventId"].is_string() || !e.moves.is_empty()) {
            extras.push(("schedules", times.view(e).schedule_details(&times)));
        }
        if let Some(anchors) = usage.get(&e.id).filter(|_| timeline) {
            extras.push(("timeAnchors", json!(anchors)));
        }
        if timeline || a["eventId"].is_string() {
            if !e.people.is_empty() {
                extras.push(("people", json!(e.people)))
            }
            if !e.participant_ids.is_empty() {
                extras.push(("participantIds", json!(e.participant_ids)));
            }
            if !e.place_id.is_empty() {
                extras.push(("placeId", json!(e.place_id)));
            }
            if !e.relations.is_empty() {
                extras.push(("relations", json!(e.relations)))
            }
        }
        if a["eventId"].is_string() {
            for k in [
                "sources",
                "description",
                "outcome",
                "place",
                "tags",
                "documentIds",
                "memoryIds",
            ] {
                let mut val = json!(e)[k].take();
                if val == "" || val.as_array().is_some_and(Vec::is_empty) {
                    continue;
                }
                if k == "sources" {
                    for (j, s) in e.sources.iter().enumerate() {
                        let state = cache.state(c, s)?.0;
                        val[j] = json!({"documentId":s.document_id,"sourceRevision":s.source_revision,"role":s.role,"state":state,"excerpt":s.excerpt.chars().take(160).collect::<String>(),"truncated":s.excerpt.chars().count()>160});
                    }
                }
                extras.push((k, val))
            }
        }
        for (k, v) in extras {
            if k == "participantIds" && !out["items"][i]["people"].is_array() {
                omitted += 1;
                continue;
            }
            out["items"][i][k] = v;
            if !fits(&out, budget.saturating_sub(40)) {
                out["items"][i].as_object_mut().unwrap().remove(k);
                omitted += 1;
            }
        }
    }
    if offset + n < rows.len() {
        out["nextOffset"] = json!(offset + n)
    }
    out["omittedDetails"] = json!(omitted);
    let digest = doc::hash(&out);
    let delta = page_delta(a, name, &out, &digest);
    if a["knownDigest"] == digest {
        return Ok(json!({"unchanged":true,"digest":digest}));
    }
    if let Some(mut smaller) = delta {
        smaller["estimatedTokens"] = json!(tokens(&smaller.to_string()) + 2);
        if fits(&smaller, budget) && smaller.to_string().len() < out.to_string().len() {
            return Ok(smaller);
        }
    }
    out["digest"] = json!(digest);
    out["estimatedTokens"] = json!(tokens(&out.to_string()));
    if !fits(&out, budget) {
        return Err("INVALID_ARGUMENT: increase maxTokens".into());
    }
    Ok(out)
}

impl Board {
    pub(in crate::mcp_service) fn linked(&self, id: &str) -> Option<Value> {
        self.events
            .iter()
            .find(|e| e.memory_ids.iter().any(|k| k == id))
            .map(Event::brief)
    }
    pub(in crate::mcp_service) fn dependencies(
        &self,
        c: &Connection,
        index: &time::Index,
    ) -> Result<BTreeMap<String, Vec<Value>>> {
        let anchors = index.event_documents();
        let times = planning::SimultaneousTimes::new(self);
        let mut setting_hashes = BTreeMap::<String, Option<String>>::new();
        let mut result = BTreeMap::<String, Vec<Value>>::new();
        let hashes: BTreeMap<_, _> = self.events.iter().map(|e| (&*e.id, e.revision())).collect();
        for e in self.events.iter().filter(|e| e.active()) {
            let mut v = json!({});
            v["revision"] = json!(hashes[&*e.id]);
            let related = e
                .related()
                .filter_map(|id| hashes.get(id))
                .collect::<Vec<_>>();
            if !related.is_empty() {
                v["relationsDigest"] = json!(doc::hash(&json!(related)))
            }
            // A profile edit affects checks for the event's source chapters, even
            // when the participant is only mentioned by a local name in the story.
            let mut profiles = vec![];
            for id in e
                .participant_ids
                .iter()
                .chain(std::iter::once(&e.place_id))
                .filter(|id| !id.is_empty())
            {
                if !setting_hashes.contains_key(id) {
                    let digest = super::super::reads::lookup(c, id)?
                        .map(|d| doc::hash(&json!([d.title, d.setting])));
                    setting_hashes.insert(id.clone(), digest);
                }
                profiles.push(setting_hashes[id].clone());
            }
            if !profiles.is_empty() {
                v["settingsDigest"] = json!(doc::hash(&json!(profiles)));
            }
            let anchored = anchors.get(e.id.as_str());
            let docs = e
                .docs()
                .map(String::as_str)
                .chain(anchored.into_iter().flat_map(|d| d.keys().copied()))
                .collect::<BTreeSet<_>>();
            let resolved = times.view(e);
            for id in docs {
                let line = anchored.and_then(|d| d.get(id).copied());
                let mut item = resolved.summary_on(line);
                if let Some(line) = line {
                    item["timeAnchor"] = json!(true);
                    if !e.on(line) {
                        item["needsReview"] = json!(true)
                    }
                }
                if let Some(from) = times.from(e, line.unwrap_or(&e.timeline_id)) {
                    item["inheritedFrom"] = json!(from)
                }
                if line.map_or_else(|| times.conflict(e), |l| times.conflict_on(e, l)) {
                    item["timeConflict"] = json!(true)
                }
                item.as_object_mut()
                    .unwrap()
                    .extend(v.as_object().unwrap().clone());
                result.entry(id.to_owned()).or_default().push(item);
            }
        }
        Ok(result)
    }
    pub(in crate::mcp_service) fn context(
        &self,
        c: &Connection,
        focus: &BTreeSet<&str>,
        linked: &BTreeSet<String>,
        keys: &BTreeSet<String>,
        args: &Value,
        time: &Value,
    ) -> Result<Vec<Value>> {
        let id = args["eventId"].as_str();
        let line = args["time"]["timelineId"].as_str();
        let current: BTreeSet<_> = time["segments"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|row| row["times"].as_array().into_iter().flatten())
            .filter(|v| v.get("reason").is_none())
            .filter_map(|v| v["eventId"].as_str())
            .collect();
        let times = planning::SimultaneousTimes::new(self);
        let mut picked = vec![];
        let mut cache = Cache::default();
        for e in self.events.iter().filter(|e| e.active()) {
            let mut resolved = times.view(e);
            let direct = Some(e.id.as_str()) == id;
            let score = if direct {
                100
            } else if current.contains(e.id.as_str()) {
                80
            } else if e.docs().any(|d| focus.contains(d.as_str())) {
                30
            } else if e.docs().any(|d| linked.contains(d)) {
                20
            } else {
                let text = resolved.search(self, line);
                if !keys.iter().any(|k| text.contains(k)) {
                    continue;
                }
                10
            };
            let local = line.filter(|k| e.on(k));
            let shared = self
                .anchor_times
                .get(&e.id)
                .and_then(|lines| lines.get(local.unwrap_or(&e.timeline_id)));
            if shared.is_some_and(|t| t.varies) {
                continue;
            }
            if let Some(t) = shared {
                resolved.to_mut().update_slot(t.slot.clone());
            }
            let mut v = resolved.summary_on(local);
            if let Some(from) = times.from(e, local.unwrap_or(&e.timeline_id)) {
                v["inheritedFrom"] = json!(from)
            }
            if shared.is_some_and(|t| t.conflict)
                || local.map_or_else(|| times.conflict(e), |l| times.conflict_on(e, l))
            {
                v["timeConflict"] = json!(true);
            }
            if !e.people.is_empty() {
                v["people"] = json!(e.people.iter().take(5).collect::<Vec<_>>())
            }
            if !e.outcome.is_empty() {
                v["outcome"] = json!(e.outcome.chars().take(100).collect::<String>())
            }
            for s in &e.sources {
                if cache.state(c, s)?.0 != "current" {
                    v["needsReview"] = json!(true);
                    break;
                }
            }
            let priority = match e.importance.as_str() {
                "core" => 3,
                "major" => 2,
                "normal" => 1,
                _ => 0,
            };
            picked.push((std::cmp::Reverse(score + priority), v))
        }
        picked.sort_by_key(|p| p.0);
        Ok(picked.into_iter().map(|p| p.1).collect())
    }
}

// Only cache page fingerprints. Any change to membership, order or metadata requires
// the full page, so callers never have to infer inserts, moves or deletions.
fn page_delta(a: &Value, name: &str, out: &Value, digest: &str) -> Option<Value> {
    use std::collections::VecDeque;
    struct Page {
        key: String,
        digest: String,
        rows: Vec<String>,
    }
    static RECENT: parking_lot::Mutex<VecDeque<Page>> = parking_lot::Mutex::new(VecDeque::new());
    if a["changesOnly"] != true || a["status"] == "candidate" {
        return None;
    }
    let rows = out["items"].as_array()?;
    let mut meta = out.clone();
    meta["items"] = json!(rows.iter().map(|r| &r["eventId"]).collect::<Vec<_>>());
    let mut query = a.clone();
    query.as_object_mut()?.remove("knownDigest");
    let key = doc::hash(&json!([name, query, meta]));
    let hashes: Vec<_> = rows.iter().map(doc::hash).collect();
    let mut recent = RECENT.lock();
    let previous = recent
        .iter()
        .find(|p| p.key == key && p.digest == a["knownDigest"])
        .map(|p| p.rows.clone());
    if !recent.iter().any(|p| p.key == key && p.digest == digest) {
        if recent.len() >= 96 {
            recent.pop_front();
        }
        recent.push_back(Page {
            key,
            digest: digest.into(),
            rows: hashes.clone(),
        });
    }
    drop(recent);
    let old = previous?;
    let changed = rows
        .iter()
        .enumerate()
        .filter_map(|(i, r)| (hashes[i] != old[i]).then_some(r))
        .collect::<Vec<_>>();
    Some(json!({"delta":true,"digest":digest,"items":changed}))
}
