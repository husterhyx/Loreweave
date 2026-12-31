use crate::auto_references;
pub(crate) mod changes;
pub(crate) mod desktop;
mod reads;
pub(crate) mod history;
pub(crate) mod events;
pub(crate) mod reviews;
pub(crate) mod review_cache;
pub(crate) mod memory;

use crate::{document_service as doc, project_store as store};
use events::branches::passages::scenes;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn string<'a>(v: &'a Value, key: &str) -> Result<&'a str> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("INVALID_ARGUMENT: {key} is required"))
}
fn title(v: &Value, key: &str) -> Result<String> {
    let s = string(v, key)?.trim();
    if s.is_empty() || s.chars().count() > 20 {
        return Err("INVALID_ARGUMENT: title must contain 1–20 characters".into());
    }
    Ok(s.into())
}
fn kind(v: &Value) -> Result<&str> {
    let k = string(v, "kind")?;
    if !["body", "setting", "note", "flag"].contains(&k) {
        return Err("INVALID_ARGUMENT: invalid kind".into());
    }
    Ok(k)
}
fn validate_arguments(schema: &Value, value: &Value) -> Result<()> {
    if schema == true {
        return Ok(());
    }
    let matches = |t: &str| match t {
        "string" => value.is_string(),
        "integer" => value.as_u64().is_some(),
        "number" => value.is_number(),
        "boolean" => value.is_boolean(),
        "object" => value.is_object(),
        "array" => value.is_array(),
        "null" => value.is_null(),
        _ => false,
    };
    let valid = if let Some(t) = schema["type"].as_str() {
        matches(t)
    } else {
        schema["type"]
            .as_array()
            .is_some_and(|a| a.iter().any(|t| t.as_str().is_some_and(matches)))
    };
    if !valid {
        return Err("INVALID_ARGUMENT: parameter has the wrong type".into());
    }
    if let Some(choices) = schema["enum"].as_array() {
        if !choices.contains(value) {
            return Err(format!(
                "INVALID_ARGUMENT: expected one of {}",
                schema["enum"]
            ));
        }
    }
    let size = value
        .as_u64()
        .or_else(|| value.as_array().map(|a| a.len() as u64));
    if let Some(n) = size {
        if ["minimum", "minItems"]
            .iter()
            .any(|k| schema[*k].as_u64().is_some_and(|min| n < min))
            || ["maximum", "maxItems"]
                .iter()
                .any(|k| schema[*k].as_u64().is_some_and(|max| n > max))
        {
            return Err("INVALID_ARGUMENT: parameter out of bounds".into());
        }
    }
    if let Some(o) = value.as_object() {
        if let Some(required) = schema["required"].as_array() {
            for key in required {
                let key = key.as_str().unwrap();
                if !o.contains_key(key) {
                    return Err(format!("INVALID_ARGUMENT: {key} is required"));
                }
            }
        }
        for (key, v) in o {
            if let Some(s) = schema["properties"].get(key) {
                validate_arguments(s, v).map_err(|error| {
                    error.replacen("INVALID_ARGUMENT: ", &format!("INVALID_ARGUMENT: {key}: "), 1)
                })?;
            } else if schema["additionalProperties"] == false {
                return Err(format!("INVALID_ARGUMENT: unexpected parameter {key}"));
            }
        }
    }
    if let Some(a) = value.as_array() {
        if let Some(s) = schema.get("items") {
            for v in a {
                validate_arguments(s, v)?;
            }
        }
    }
    Ok(())
}
pub fn is_write(name: &str) -> bool {
    !matches!(
        name,
        "list_projects"
            | "get_project"
            | "list_icons"
            | "list_documents"
            | "list_directories"
            | "read_document"
            | "read_documents"
            | "get_changes"
            | "get_branches" | "get_relations" | "list_events" | "get_timeline" | "get_context" | "list_memories" | "list_reviews" | "get_review_context"
            | "search_documents"
            | "get_references"
            | "list_recovery"
    )
}
fn time_query_schema() -> Value {
    let position = json!({"type":"integer","minimum":0});
    json!({"type":"object","additionalProperties":false,"properties":{
        "timelineId":{"type":"string"},"blockIndex":position,"offset":position,
        "endBlockIndex":position,"endOffset":position
    }})
}

pub fn tools() -> &'static [rmcp::model::Tool] {
    static TOOLS: std::sync::OnceLock<Vec<rmcp::model::Tool>> = std::sync::OnceLock::new();
    TOOLS.get_or_init(build_tools)
}

fn build_tools() -> Vec<rmcp::model::Tool> {
    // Keep the decision rule on the tools themselves. Some clients omit parameter descriptions.
    const PAYOFF_GUIDE: &str = concat!(
        "For payoffs, follow the author's intent. Read get_references(flagReport=true, includePlans=true, includeExcerpts=true) ",
        "and the scene on the relevant route. Judge each earlier setup by what the reader learns here. ",
        "Choose setupIds only for promises this scene advances or answers. A mention alone is insufficient. ",
        "Never select all by default. Use stage=true for partial answers, false for full resolution. ",
        "Split mixed outcomes into separate markers. Verify the effective bindings with get_references."
    );
    const HOVER_GUIDE: &str = concat!(
        "For settings, choose showOnHover=true for 1-3 short, frequently needed attributes based on the story ",
        "(e.g. role, affiliation, location or limits). Max 4 total, fewer or none if uncertain. ",
        "Avoid spoilers, secrets, long text and summary repeats. Respect the author's choices. ",
        "New setting names and newly enabled auto aliases also link earlier body chapters. ",
        "Check autoLinks counts and reread affected chapters before editing."
    );
    const REFERENCE_GUIDE: &str = concat!(
        "New and replaced blocks automatically link existing setting titles and auto aliases. ",
        "Preserve documentReference, manualLink and ignoreReference marks when editing."
    );
    const PLAN_GUIDE: &str = concat!(
        "In a Flag document, top-level flagPlan blocks set shared defaults. ",
        "Match setupIds only to promises the planned reveal addresses. ",
        "Use stage=true for a partial answer, false for full resolution. ",
        "Use insert_flag or update_flag for individual occurrences."
    );
    let definitions=[
        ("list_memories","Filter project memories; latest first, up to 10. Check status and sourceState.",vec!["projectId"]),
        ("get_review_context","Review queue by check (default consistency). documentId inherits the chapter route unless routeId/choices supplied. Optional excerpt or changedOnly. Project visibleOnly with routeId/choices limits chapters to preview. inspection=issues|coverage|flags or issueId gets local findings. Never marks complete.",vec!["projectId"]),
        ("list_events","Filter confirmed active events. documentId includes sources and time anchors. eventId adds detail.",vec!["projectId"]),
        ("get_branches","Preview DAG. findNodeId/findEventId searches choices, explore checks bounded coverage (maxPaths). routeId loads saved choices, choices overrides by nodeId. Only reached nodes take effect. knownDigest covers whole result.",vec!["projectId"]),
        ("manage_branches","Full write. Project revision. Upsert groups, nodes, links, routes, overrides atomically. Stable local IDs. No deletion.",vec!["projectId","operationId","expectedRevision","patch"]),
        ("get_relations","Initial facts or snapshot at time or eventId, never both. settingId filters both ends. viewerId for known secrets. compareEventId compares to after that event. Check timeResolved. knownResultDigest checks all pages, knownDigest only this page.",vec!["projectId"]),
        ("propose_relations","Project revision. Upsert initial facts or changes on eventId. Reuse fact id to inherit protection, format and options. subject/target are setting IDs, knowledge targets a secret ID. Default after.",vec!["projectId","operationId","expectedRevision","items"]),
        ("get_timeline","Ordered events. documentId includes sources and time anchors. changesOnly + knownDigest may return rows to replace by eventId.",vec!["projectId"]),
        ("propose_time_anchors","Insert body time changes. Unicode offsets within semantic block. Use value, confirmed eventId, or endOf anchor ID. Optional exclusive end makes a range. Reviewed by default.",vec!["projectId","operationId","documentId","expectedRevision","items"]),
        ("manage_timeline","Full write only. Use get_project revision. Create with name, update by timelineId or plotId. No deletion.",vec!["projectId","operationId","expectedRevision","action"]),
        ("propose_events","Up to 10 new events (title) or patches (eventId,expectedRevision). Sources need documentId and sourceRevision. Pending unless direct writes enabled.",vec!["projectId","operationId","items"]),
        ("list_reviews","Filter by routeId/issueId. Compact threads or one reviewId with replies from replyOffset.",vec!["projectId"]),
        ("submit_review","Items: finding (documentId,sourceRevision,text; exact excerpt for replacement), reply (reviewId,expectedRevision,text), or completed check (documentId,sourceRevision,completed=true,check; excerpt limits coverage).",vec!["projectId","operationId","items"]),
        ("propose_memory","Submit 1-10 proposals. For document sources (required for summary/event) include sourceRevision. To replace, supply replaces ID and replacesRevision.",vec!["projectId","operationId","items"]),
        ("get_context","Writing context with confirmed memories and sources. Check guidance before editing. If guidanceOmitted, retry with larger maxTokens first. For author-reserved passages offer suggestions only. Use time or eventId, never both. Default ~2000 tokens. Reuse knownDigest.",vec!["projectId"]),
        ("list_projects","Prefer view=compact to discover projects without computing revisions.",vec![]),
        ("get_project","Project type, revision and counts. includeSettingTypes adds settingTypes (custom name to base).",vec!["projectId"]),
        ("list_icons","Browse shared document icons by query or group. Includes palette values and defaults. Use id for icon, color id or palette hex for iconColor.",vec![]),
        ("update_document_icons","Project revision. Preview with preview=true. To apply set preview=false and supply a new operationId. Atomic, one recovery record. onlyDefault=true skips customized documents. Use list_icons or default.",vec!["projectId","expectedRevision","preview","items"]),
        ("list_documents","Prefer view=compact for IDs/titles/kinds. Omit view for full metadata and revisions.",vec!["projectId"]),
        ("list_directories","List directories. get_project supplies collection revision.",vec!["projectId"]),
        ("read_document","setting for profile and per-attribute showOnHover flags, text to read, semantic for refs, Flag bindings and scenes (blockIndex to exclusive endBlockIndex), outline for headings. Default full TipTap. includeSecrets reveals protected plans. offset>0 needs expectedRevision.",vec!["projectId","documentId"]),
        ("read_documents","1-10 docs, semantic by default. Per-item time errors. Resume nextOffset with revision, unread docs at nextIndex. 64 KiB.",vec!["projectId","documents"]),
        ("get_changes","No cursor: baseline. Pass cursor for net changes incl. timeContextChanged; pageToken alone to continue. Save final cursor. CURSOR_INVALID: recheck and rebaseline.",vec!["projectId"]),
        ("search_documents","Prefer view=compact. Body: blockIndex. Setting type/alias/summary/attribute: settingMatch + snippet.",vec!["projectId","query"]),
        ("get_references","Links and Flag tokens. Use the Flag documentId with flagReport=true, includePlans=true and includeExcerpts=true to compare earlier setups with the reveal on one route (routeId or choices). Follow nextOffset. Read the scene if excerpts are insufficient. Check each marker's effective setupIds, stage and issue after writes. compareRoutes summarizes multiple paths.",vec!["projectId","documentId"]),
        ("create_project","Create a project with an optional projectType and brief. Requires separate permission. Grants read/write to the new project.",vec!["name","operationId"]),
        ("rename_project","Rename project using its project revision.",vec!["projectId","name","expectedRevision","operationId"]),
        ("delete_project","Delete project and preserve recovery data. Requires project revision.",vec!["projectId","expectedRevision","operationId"]),
        ("create_directory","Create directory. Requires project revision.",vec!["projectId","title","kind","expectedRevision","operationId"]),
        ("rename_directory","Rename directory. Requires project revision.",vec!["projectId","directoryId","title","expectedRevision","operationId"]),
        ("delete_directory","Project revision. Nonempty: cascade=true deletes contents and unlinks their references and Flag tokens atomically.",vec!["projectId","directoryId","expectedRevision","operationId"]),
        ("reorder_directories","Reorder all directories of one kind. ids must be complete. Requires project revision.",vec!["projectId","kind","ids","expectedRevision","operationId"]),
        ("create_document","Project revision. For kind=setting supply setting {base,summary}. Optional icon and iconColor from list_icons. Optional content is TipTap JSON. Body passages and scenes as in edit_document.",vec!["projectId","title","kind","expectedRevision","operationId"]),
        ("update_document","Document revision. Patch metadata including icon and iconColor from list_icons (default to reset); Flag renames update token titles. For settings, call read_document(mode=setting) first. Use hoverAttributes to toggle existing keys only. Omit other keys to preserve them. Only uncheck on request. Supplying setting replaces the entire profile.",vec!["projectId","documentId","expectedRevision","operationId"]),
        ("edit_document","Document revision. Apply edits, passages, scenes in order atomically. Supply one or more. Use semantic block positions. A 1:1 replacement preserves a scene boundary. For protected scene openings read full and change only text leaves.",vec!["projectId","documentId","expectedRevision","operationId"]),
        ("move_document","Move document to same-kind directory, or null for root. Requires document revision.",vec!["projectId","documentId","directoryId","expectedRevision","operationId"]),
        ("delete_document","Delete document and unlink it in other documents atomically. Requires document revision.",vec!["projectId","documentId","expectedRevision","operationId"]),
        ("reorder_documents","Reorder all documents in a kind/directory. ids must be complete. Requires project revision.",vec!["projectId","kind","ids","expectedRevision","operationId"]),
        ("insert_reference","Append linked text to inline-capable blockIndex. targetId must exist. Requires document revision.",vec!["projectId","documentId","targetId","blockIndex","expectedRevision","operationId"]),
        ("remove_reference","Remove links to targetId while keeping their text. Requires document revision.",vec!["projectId","documentId","targetId","expectedRevision","operationId"]),
        ("insert_flag","Append a setup or payoff at the end of a body block. Omitted payoff fields inherit. Use setupIds=[] to defer an uncertain match.",vec!["projectId","documentId","targetId","phase","blockIndex","expectedRevision","operationId"]),
        ("update_flag","Patch one body marker by tokenId and document revision. Check stored overrides with read_document(mode=semantic). Keep existing choices if evidence is unclear. Omitted fields stay unchanged. Changing planId, targetId or phase resets setupIds and stage before applying the patch.",vec!["projectId","documentId","tokenId","expectedRevision","operationId"]),
        ("remove_flag","Remove one Flag token by tokenId. Requires document revision.",vec!["projectId","documentId","tokenId","expectedRevision","operationId"]),
        ("list_recovery","List recovery records for an authorized project.",vec!["projectId"]),
        ("restore_operation","Restore prior operation, or asCopy=true to recover a separate project. New operationId required.",vec!["projectId","restoreId","operationId"]),
    ];
    definitions.into_iter().map(|(name,description,required)| {
        let description = match name {
            "insert_flag" | "update_flag" => format!("{description} {PAYOFF_GUIDE}"),
            "create_document" => format!("{description} {HOVER_GUIDE} {PLAN_GUIDE} {REFERENCE_GUIDE}"),
            "update_document" => format!("{description} {HOVER_GUIDE}"),
            "edit_document" => format!("{description} {PLAN_GUIDE} {REFERENCE_GUIDE}"),
            _ => description.to_owned(),
        };
        let mut properties=serde_json::Map::new();
        for key in ["projectId","documentId","targetId","tokenId","restoreId","name","title","kind","expectedRevision","operationId","query","phase","icon","iconColor"] {properties.insert(key.into(),json!({"type":"string"}));}
        properties.insert("directoryId".into(),json!({"type":["string","null"]}));
        for key in ["offset","limit","blockIndex"] {properties.insert(key.into(),json!({"type":"integer","minimum":0}));}
        for key in ["cascade","asCopy"] {properties.insert(key.into(),json!({"type":"boolean"}));}
        properties.insert("ids".into(),json!({"type":"array","items":{"type":"string"}}));
        properties.insert("settingType".into(),json!({"type":"string","description":"general|character|place|group|item|concept (includes subtypes), or custom name"}));
        properties.insert("includeSummary".into(),json!({"type":"boolean"}));
        properties.insert("includeSettingTypes".into(),json!({"type":"boolean"}));
        if matches!(name, "create_document" | "update_document") {
            properties.insert("setting".into(), json!({
                "type":"object","required":["base","summary"],"additionalProperties":false,
                "properties":{
                    "base":{"type":"string","enum":crate::setting::BASES},
                    "summary":{"type":"string"},"custom":{"type":"string"},
                    "aliases":{"type":"array","items":{"type":"object","description":"{name,auto?:boolean}"}},
                    "attributes":{"type":"array","maxItems":64,"items":{
                        "type":"object","required":["key","value"],"additionalProperties":false,
                        "properties":{
                            "key":{"type":"string"},"value":{"type":"string"},
                            "showOnHover":{"type":"boolean","description":"Show in the hover card. Omit to preserve the same key's selection. New keys default to false."}
                        }
                    }}
                }
            }));
        }
        if name == "update_document" {
            properties.insert("undoAutoLinks".into(),json!({
                "type":"string","description":"Pass the setting's autoLinks.batchId alone with required fields to undo only this batch. Keeps the setting and existing links. Fails if a chapter changed."
            }));
            properties.insert("hoverAttributes".into(), json!({
                "type":"array","minItems":1,"maxItems":64,
                "description":"Patch hover visibility by exact attribute key, once per key. Do not send setting together. At most 4 checked after the patch.",
                "items":{"type":"object","required":["key","showOnHover"],"additionalProperties":false,
                    "properties":{"key":{"type":"string"},"showOnHover":{"type":"boolean"}}
                }
            }));
        }
        properties.insert("content".into(),json!({"type":"object"}));
        properties.insert("edits".into(),json!({"type":"array","minItems":1,"items":{"type":"object","required":["index","deleteCount","blocks"],"properties":{"index":{"type":"integer","minimum":0},"deleteCount":{"type":"integer","minimum":0},"blocks":{"type":"array","items":{"type":"object"}}},"additionalProperties":false}}));
        if matches!(name,"create_document"|"edit_document"){
            properties.insert("passages".into(),events::branches::passages::schema(name));
            properties.insert("scenes".into(),scenes::schema());
        }
        if matches!(name,"read_document"|"read_documents") {
            let modes = if name=="read_documents" {json!(["text","semantic","outline"])} else {json!(["full","text","semantic","outline","setting"])};
            properties.insert("mode".into(),json!({"type":"string","enum":modes}));
        }
        if name=="read_documents" {
            properties.insert("documents".into(),json!({"type":"array","minItems":1,"maxItems":10,
                "items":{"type":"object","required":["documentId"],"additionalProperties":false,"properties":{
                    "documentId":{"type":"string"},"offset":{"type":"integer","minimum":0},
                    "limit":{"type":"integer","minimum":1,"maximum":200},"expectedRevision":{"type":"string"}
                }}}));
        }
        if name=="get_changes" {
            properties.insert("cursor".into(),json!({"type":"string"}));
            properties.insert("pageToken".into(),json!({"type":"string"}));
            properties.insert("limit".into(),json!({"type":"integer","minimum":1,"maximum":200}));
        }
        properties.insert("view".into(),json!({"type":"string","enum":["compact","full"]}));
        memory::schema(name,&mut properties);
        reviews::schema(name,&mut properties);
        events::schema(name,&mut properties);
        events::world::schema(name,&mut properties);
        if matches!(name,"get_references"|"get_branches"|"get_context"|"get_relations"|"list_events"|"get_timeline"|"get_review_context") {
            properties.insert("routeId".into(),json!({"type":"string"}));
            properties.insert("choices".into(),json!({"type":"object","additionalProperties":{"type":"string"},"description":"choice node ID to option ID"}));
        }
        if name=="manage_branches"{
            properties.insert("patch".into(),json!({"type":"object","description":"Partial arrays. groups[{id,name}], nodes[{id,groupId,kind:choice|event|merge|condition|ending,title,eventId?,options?:[{id,label}],condition?}], links[{from,to,optionId?}], routes[{id,name,choices}], overrides[{routeId,eventId,timelineId,start,at?,end?}]. Rules {kind:all|any|not,items}, {kind:choice,nodeId,optionId}, {kind:event,eventId}, {kind:manual,label,value:yes|no|unknown}, {kind:fact,factId,op:eq|gte|lte|exists,value?}, {kind:pending}."}));
        }
        if matches!(name,"get_references"|"get_relations"|"get_review_context"){properties.insert("compareRoutes".into(),json!({"type":"array","items":{"type":"string"},"minItems":1,"maxItems":64}));}
        if name=="get_branches"{
            for k in ["findEventId","findNodeId"]{properties.insert(k.into(),json!({"type":"string"}));}
            properties.insert("explore".into(),json!({"type":"boolean"}));
            properties.insert("maxPaths".into(),json!({"type":"integer","minimum":1,"maximum":4096}));
            properties.insert("reading".into(),json!({"type":"object","additionalProperties":false,"required":["mode"],
                "description":"Visible chapters in reading order or projected text by documentId (offset in characters). trial stops at next choice. Use choices to answer.",
                "properties":{"mode":{"type":"string","enum":["preview","trial"]},"documentId":{"type":"string"},"startId":{"type":"string"}}}));
            for k in ["groupId","knownDigest"]{properties.insert(k.into(),json!({"type":"string"}));}
            for k in ["includeSecrets","includeLinks"]{properties.insert(k.into(),json!({"type":"boolean"}));}
            properties.insert("maxTokens".into(),json!({"type":"integer","minimum":500,"maximum":6000}));
        }
        if name=="get_references"{
            properties.insert("flagReport".into(), json!({"type":"boolean","description":"Check in reading order. An incomplete route cannot establish final closure."}));
            properties.insert("includePlans".into(), json!({"type":"boolean","description":"Preview only. items[].plan holds shared defaults. Explicit body overrides take precedence."}));
            properties.insert("includeExcerpts".into(), json!({"type":"boolean","description":"Include nearby text for each marker. Compare what was promised with what was revealed."}));
            properties.insert("includeSecrets".into(), json!({"type":"boolean"}));
            properties.insert("maxTokens".into(),json!({"type":"integer","minimum":500,"maximum":6000}));
            properties.insert("knownDigest".into(),json!({"type":"string"}));
            properties.insert("reading".into(),json!({"type":"object","description":"Preview the route or use trial to stop at the next unanswered choice.","required":["mode"],"properties":{"mode":{"type":"string","enum":["trial","preview"]},"startId":{"type":"string"}},"additionalProperties":false}));
        }
        if matches!(name,"read_document"|"read_documents"){properties.insert("includeSecrets".into(),json!({"type":"boolean"}));}
        if matches!(name,"insert_flag"|"update_flag") {
            properties.get_mut("targetId").unwrap()["description"] = json!("Flag document ID. documentId identifies the body chapter.");
            properties.get_mut("phase").unwrap()["description"] = json!("setup raises a question or expectation. payoff advances or answers it.");
            properties.insert("planId".into(),json!({"type":["string","null"],"description":"Optional same-phase plan ID within this Flag. Use null to unlink."}));
            properties.insert("setupIds".into(),json!({
                "type":["array","null"],"items":{"type":"string"},"maxItems":256,
                "description":concat!(
                    "Payoff only. Use the key of each supported setup from the same Flag (plan ID or unplanned tokenId). ",
                    "Use [] to defer an uncertain match. null follows the first established match on this route, ",
                    "then plan defaults, then a unique pending setup."
                )
            }));
            properties.insert("stage".into(),json!({
                "type":["boolean","null"],
                "description":concat!(
                    "Payoff only. true leaves the selected setups open for a later answer. ",
                    "false closes them here, even before the ending. null follows the plan (default final)."
                )
            }));
        }
        let mut time=time_query_schema();
        if name=="propose_time_anchors"{
            time["required"]=json!(["timelineId","blockIndex"]);
            time["properties"].as_object_mut().unwrap().extend(json!({"value":{"type":"string"},"eventId":{"type":"string"},"phase":{"enum":["before","during","after"],"type":"string"},"detail":{"type":"string"},"endOf":{"type":"string"},"inline":{"type":"boolean"}}).as_object().unwrap().clone());
            properties.insert("items".into(),json!({"type":"array","minItems":1,"maxItems":10,"items":time}));
        }else{
            if matches!(name,"get_context"|"get_relations"){
                time["properties"]["documentId"]=json!({"type":"string"});
                time["required"]=json!(["documentId"]);
            }
            time["description"]=json!("Body only. Semantic block and Unicode offset (default 0), end exclusive.");
            if name=="read_documents"{properties.get_mut("documents").unwrap()["items"]["properties"]["time"]=time;}
            else {properties.insert("time".into(),time);}
        }
        if name=="list_icons" { properties.insert("group".into(),json!({"type":"string"})); }
        if name=="update_document_icons" {
            properties.insert("preview".into(),json!({"type":"boolean"}));
            properties.insert("onlyDefault".into(),json!({"type":"boolean","default":true}));
            properties.insert("items".into(),json!({"type":"array","minItems":1,"maxItems":100,"items":{
                "type":"object","required":["documentId"],"additionalProperties":false,
                "properties":{"documentId":{"type":"string"},"icon":{"type":"string"},"iconColor":{"type":"string"}}
            }}));
        }
        let optional:&[&str]=match name {
            "list_recovery"=> &["offset","limit"],
            "list_icons"=> &["query","group","offset","limit"],
            "update_document_icons"=> &["operationId","onlyDefault"],
            "get_branches"=> &["findEventId","findNodeId","explore","maxPaths","groupId","offset","includeSecrets","includeLinks","knownDigest","maxTokens","reading"],
            "get_relations"=> &["compareRoutes","time","eventId","phase","timelineId","compareEventId","settingId","viewerId","includeSecrets","includeHistory","offset","maxTokens","knownDigest","knownResultDigest"],
            "propose_relations"=> &["eventId"],
            "manage_timeline"=> &["name","timelineId","plotId","group","description","mode","color","periods"],
            "list_events"|"get_timeline"=> &["eventId","timelineId","plotId","unplanned","includeSchedules","includeChanges","person","participantId","placeId","parentId","documentId","importance","status","progress","query","offset","limit","maxTokens","knownDigest","changesOnly"],
            "list_reviews"=> &["issueId","reviewId","replyOffset","documentId","status","limit","offset"],
            "get_review_context"=> &["visibleOnly","checkEnding","inspection","compareRoutes","issueId","includeSecrets","check","documentId","excerpt","changedOnly","maxTokens","knownDigest","offset","query"],
            "get_context"=> &["time","includeRelations","settingId","viewerId","includeSecrets","eventId","task","focusDocumentIds","query","maxTokens","knownDigest"],
            "list_memories"=> &["kind","query","status","documentId","memoryId","limit","offset"],
            "list_projects" => &["offset","limit","view"],
            "create_project" => &["projectType","customName","brief"],
            "get_project" => &["includeSettingTypes"],
            "list_directories" => &["offset","limit"],
            "list_documents"|"search_documents"=> &["offset","limit","kind","view","settingType","includeSummary"],
            "get_references"=> &["compareRoutes","flagReport","includePlans","includeExcerpts","includeSecrets","maxTokens","knownDigest","reading","offset"],
            "read_document"=> &["includeSecrets","eventId","phase","timelineId","includeRelations","time","offset","limit","expectedRevision","mode"],
            "read_documents"=> &["mode","includeSecrets"],
            "get_changes"=> &["cursor","pageToken","limit"],
            "create_document"=> &["directoryId","content","setting","passages","scenes","icon","iconColor"],
            "edit_document"=> &["edits","passages","scenes"],
            "update_document"=> &["title","icon","iconColor","setting","hoverAttributes","undoAutoLinks"],
            "delete_directory"=> &["cascade"], "reorder_documents"=> &["directoryId"],
            "insert_flag"|"update_flag"=> &["phase","targetId","planId","setupIds","stage"], "restore_operation"=> &["asCopy"], _=>&[]
        };
        properties.retain(|key,_|matches!(key.as_str(),"routeId"|"choices")||required.contains(&key.as_str())||optional.contains(&key.as_str()));
        serde_json::from_value(json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":!is_write(name),"destructiveHint":name.starts_with("delete_"),"idempotentHint":true,"openWorldHint":false}})).unwrap()
    }).collect()
}
fn permission(id: &str, name: &str) -> Result<()> {
    let r = crate::mcp::runtime().lock();
    if !r.settings.enabled {
        return Err("PERMISSION_DENIED: MCP is disabled".into());
    }
    match r.settings.projects.get(id).map(String::as_str) {
        Some("write") => Ok(()),
        Some("suggest") if matches!(name,"submit_review"|"propose_memory"|"propose_events"|"propose_relations"|"propose_time_anchors") => Ok(()),
        Some("read" | "suggest") if !is_write(name) => Ok(()),
        _ => Err("PERMISSION_DENIED: project is not authorized for this operation".into()),
    }
}
pub(crate) fn check_project_data(c: &rusqlite::Connection) -> Result<()> {
    events::snapshot(c)?;
    reviews::snapshot(c)?;
    memory::snapshot(c)?;
    Ok(())
}

pub fn snapshot(id: &str) -> Result<Value> {
    let project = store::list_projects()?.into_iter().find(|p| p.id == id);
    let Some(project) = project else {
        return Ok(Value::Null);
    };
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    // Project revisions omit per-document hashes. Keep complete recovery data
    // without parsing every chapter twice on every write. Document checks and
    // returned metadata still use the individually versioned read path.
    let c = store::open_database(id)?;
    let mut docs = store::document_rows(&c)?;
    docs.sort_by(|a, b| a.id.cmp(&b.id));
    let mut dirs = store::list_directories(id.into())?;
    dirs.sort_by(|a, b| a.id.cmp(&b.id));
    let library = memory::snapshot(&c)?;
    let reviews = reviews::snapshot(&c)?;
    let mut value=json!({"project":project,"documents":docs,"directories":dirs,"library":library,"reviews":reviews,"timeline":events::snapshot(&c)?});
    let types=crate::setting::types(&c)?;
    if !types.is_empty(){value["settingTypes"]=json!(types);}
    Ok(value)
}
fn describe_project_type(result: &mut Value, snapshot: &Value) {
    let profile = &snapshot["library"]["profile"];
    result["projectType"] = profile["projectType"].clone();
    if profile["projectType"] == "custom" {
        result["customName"] = profile["customName"].clone();
    }
}
fn snapshot_revision(s: &Value) -> String {
    let mut v = s.clone();
    // Old projects and recovery snapshots may still contain checks for deleted
    // documents. Compare both sides consistently without writing on a read.
    if let (Some(docs), Some(checks)) = (
        s["documents"].as_array(),
        v.get_mut("reviews").and_then(|r| r.get_mut("checks")).and_then(Value::as_array_mut),
    ) {
        if !checks.is_empty() {
            let live: BTreeSet<_> = docs.iter().filter_map(|d| d["id"].as_str()).collect();
            checks.retain(|check| check["documentId"].as_str().is_some_and(|id| live.contains(id)));
        }
    }
    if let Some(a) = v["documents"].as_array_mut() {
        for d in a {
            if let Some(o) = d.as_object_mut() {
                o.remove("updatedAt");
                o.remove("revision");
            }
        }
    }
    doc::hash(&v)
}
fn page(mut items: Vec<Value>, args: &Value) -> Value {
    let total = items.len();
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(50).clamp(1, 200) as usize;
    let items = items.drain(..).skip(offset).take(limit).collect::<Vec<_>>();
    let next = (offset.saturating_add(items.len()) < total).then_some(offset + items.len());
    json!({"items":items,"total":total,"nextOffset":next})
}
fn document(id: &str, did: &str) -> Result<store::Document> {
    reads::lookup(&store::open_database(id)?, did)?.ok_or("NOT_FOUND: document".into())
}
fn metadata(d: &store::Document) -> Value {
    let mut value=json!({"id":d.id,"title":d.title,"kind":d.kind,"revision":d.revision,"directoryId":d.directory_id,
        "sortOrder":d.sort_order,"icon":d.icon,"iconColor":d.icon_color,"updatedAt":d.updated_at});
    if d.kind=="setting" {
        value["settingType"]=json!(d.setting.as_ref().map_or("general",|p| if p.custom.is_empty(){&p.base}else{&p.custom}));
    }
    value
}
fn journal() -> Result<Connection> {
    let c = Connection::open(crate::mcp::root()?.join("operations.sqlite")).map_err(err)?;
    c.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, request_hash TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT, result_json TEXT, state TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch()));").map_err(err)?;
    history::prepare(&c)?;
    Ok(c)
}
#[cfg(test)]
pub fn history(project: Option<&str>) -> Result<Value> {
    history::page(project,None,0,200,false)
}
pub fn clear_history() -> Result<()> {
    let _g = crate::cloud_sync::DATA_LOCK.lock();
    let c = journal()?;
    // Keep incomplete operations and recent idempotency keys; only expire old completed records.
    let expired = {
        let mut q=c.prepare("SELECT id FROM operations WHERE state='completed' AND created_at < unixepoch()-30*86400").map_err(err)?;
        let rows = q
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        rows
    };
    for id in expired {
        if uuid::Uuid::parse_str(&id).is_ok() {
            let file = crate::mcp::root()?.join(format!("{id}.loreweave"));
            if file.is_file() {
                std::fs::remove_file(file).map_err(err)?;
            }
        }
    }
    c.execute(
        "DELETE FROM operations WHERE state='completed' AND created_at < unixepoch()-30*86400",
        [],
    )
    .map_err(err)?;
    Ok(())
}
#[cfg(test)]
pub fn execute(name: &str, args: &Value) -> Result<Value> {
    execute_with_delta(name, args, &mut None)
}

pub(crate) fn execute_with_delta(name: &str, args: &Value, delta: &mut Option<desktop::Delta>) -> Result<Value> {
    let _g = crate::cloud_sync::DATA_LOCK.lock();
    let tool = tools()
        .iter()
        .find(|t| t.name == name)
        .ok_or("INVALID_ARGUMENT: unknown tool")?;
    let mut schema = Value::Object((*tool.input_schema).clone());
    if name == "read_documents" {
        // Validate each time selector in reads::batch alongside its document's bounds.
        // All other fields remain subject to the published batch schema.
        schema["properties"]["documents"]["items"]["properties"]["time"] = Value::Bool(true);
    }
    validate_arguments(&schema, args)?;
    if name == "list_icons" {
        if !crate::mcp::runtime().lock().settings.enabled { return Err("PERMISSION_DENIED".into()); }
        return Ok(crate::icons::list(args));
    }
    if name == "list_projects" {
        let settings = crate::mcp::runtime().lock().settings.clone();
        if !settings.enabled {
            return Err("PERMISSION_DENIED".into());
        }
        let mut items = Vec::new();
        for p in store::list_projects()? {
            if let Some(access) = settings.projects.get(&p.id) {
                let mut item = json!({"id":p.id,"name":p.name,"permission":access});
                if args["view"] != "compact" {
                    item["revision"] = json!(snapshot_revision(&snapshot(&p.id)?));
                }
                items.push(item);
            }
        }
        return Ok(page(items, args));
    }
    let id = args["projectId"].as_str().unwrap_or("");
    if name == "create_project" {
        let s = crate::mcp::runtime().lock().settings.clone();
        if !s.enabled || !s.allow_create {
            return Err("PERMISSION_DENIED: project creation is disabled".into());
        }
    } else {
        permission(id, name)?;
    }
    if name=="update_document_icons" && args["preview"]==true {
        let before = snapshot(id)?;
        if before.is_null() { return Err("NOT_FOUND: project".into()); }
        let revision = snapshot_revision(&before);
        if args["expectedRevision"] != revision { return Err("VERSION_CONFLICT: reread current state".into()); }
        let mut preview = crate::icons::plan(&before,args)?;
        preview["projectRevision"] = json!(revision);
        return Ok(preview);
    }
    if is_write(name) {
        return write(name, args, delta);
    }
    if name == "list_recovery" {
        return history::page(Some(id),None,args["offset"].as_u64().unwrap_or(0) as usize,args["limit"].as_u64().unwrap_or(200) as usize,false);
    }
    if !matches!(name, "get_project" | "list_directories") {
        if !store::project_path(id)?.join("project.json").is_file()
            || crate::cloud_sync::project_deleted(id)?
        {
            return Err("NOT_FOUND: project".into());
        }
        return match name {
            "get_context" | "list_memories" => memory::read(id,args,name),
            "get_branches" => events::branches::read(&store::open_database(id)?,args),
            "get_relations" => events::world::read(&store::open_database(id)?,args),
            "list_events" | "get_timeline" => events::read(&store::open_database(id)?,args,name),
            "get_review_context" => {
                let reader = review_cache::Reader::open(id)?;
                drop(_g);
                reader.query(args)
            }
            "list_reviews" => reviews::read(&store::open_database(id)?,args,name),
            "get_changes" => changes::query(id, args),
            _ => reads::execute(name, id, args),
        };
    }
    let s = snapshot(id)?;
    if s.is_null() {
        return Err("NOT_FOUND: project".into());
    }
    match name {
        "get_project" => {
            let mut result = json!({"project":s["project"],"revision":snapshot_revision(&s),
                "documentCount":s["documents"].as_array().unwrap().len(),
                "directoryCount":s["directories"].as_array().unwrap().len()});
            describe_project_type(&mut result, &s);
            if args["includeSettingTypes"] == true {
                result["settingTypes"] = s.get("settingTypes").cloned().unwrap_or_else(|| json!({}));
            }
            Ok(result)
        }
        "list_directories" => {
            let mut r = page(s["directories"].as_array().unwrap().clone(), args);
            r["revision"] = json!(snapshot_revision(&s));
            Ok(r)
        }
        _ => Err("INVALID_ARGUMENT: unknown tool".into()),
    }
}
fn flag_occurrences(v: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    if v["type"] == "flagToken" {
        out.push(v["attrs"].clone());
    }
    if let Some(a) = v["content"].as_array() {
        for c in a {
            out.extend(flag_occurrences(c));
        }
    }
    out
}

fn write(name: &str, args: &Value, delta: &mut Option<desktop::Delta>) -> Result<Value> {
    let op = string(args, "operationId")?;
    if uuid::Uuid::parse_str(op).is_err() {
        return Err("INVALID_ARGUMENT: operationId must be a UUID".into());
    }
    let request_hash = doc::hash(&json!([name, args]));
    let j = journal()?;
    if let Some((hash, state, result)) = j
        .query_row(
            "SELECT request_hash,state,result_json FROM operations WHERE id=?1",
            [op],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(err)?
    {
        if hash != request_hash {
            return Err("INVALID_ARGUMENT: operationId was used for different arguments".into());
        }
        if state != "completed" && state != "committed" {
            return Err("RECOVERY_REQUIRED: earlier attempt was interrupted; inspect recovery record; do not repeat with a new ID".into());
        }
        return serde_json::from_str(result.as_deref().unwrap_or("null")).map_err(err);
    }
    let id = args["projectId"].as_str().unwrap_or("");
    let before = if id.is_empty() {
        Value::Null
    } else {
        snapshot(id)?
    };
    if name != "create_project" && name != "restore_operation" {
        if before.is_null() {
            return Err("NOT_FOUND: project".into());
        }
        if !matches!(name,"propose_memory"|"submit_review"|"propose_events") {
            let actual = if let Some(did) = args["documentId"].as_str() {
                document(id, did)?.revision
            } else {
                snapshot_revision(&before)
            };
            if string(args, "expectedRevision")? != actual {
                return Err("VERSION_CONFLICT: reread current state".into());
            }
        }
    }
    if name == "restore_operation" {
        let old = string(args, "restoreId")?;
        let owner: String = j
            .query_row(
                "SELECT project_id FROM operations WHERE id=?1",
                [old],
                |r| r.get(0),
            )
            .map_err(|_| "NOT_FOUND: recovery record")?;
        if owner != id {
            return Err("PERMISSION_DENIED".into());
        }
    }
    // Reject bad project metadata before recording a potentially interrupted file operation.
    let creation = if name == "create_project" {
        let project_name = string(args, "name")?.trim();
        if project_name.is_empty() {
            return Err("INVALID_ARGUMENT: name is required".into());
        }
        Some((project_name, memory::Profile::from_mcp(args)?))
    } else {
        None
    };
    // Durable prepare precedes file-backed project changes. An interrupted request is never replayed.
    let before_json=before.to_string();
    j.execute("INSERT INTO operations(id,project_id,name,request_hash,before_json,state) VALUES(?1,?2,?3,?4,?5,'prepared')",params![op,id,name,request_hash,before_json]).map_err(err)?;
    let result = (|| -> Result<Value> {
        if let Some((project_name, profile)) = creation {
            let p = store::create_project_store(project_name.into(), Some(profile))?;
            let mut s = crate::mcp::runtime().lock().settings.clone();
            s.projects.insert(p.id.clone(), "write".into());
            crate::mcp::save_settings(s)?;
            return Ok(json!({"project":p}));
        }
        match name {
            "rename_project" => {
                Ok(json!({"project":store::rename_project(id.into(),string(args,"name")?.into())?}))
            }
            "delete_project" => {
                store::export_project(
                    id.into(),
                    crate::mcp::root()?
                        .join(format!("{op}.loreweave"))
                        .to_string_lossy()
                        .into(),
                )?;
                store::delete_project(id.into())?;
                Ok(
                    json!({"deleted":true,"documentCount":before["documents"].as_array().unwrap().len()}),
                )
            }
            "restore_operation" => restore(
                string(args, "restoreId")?,
                args["asCopy"].as_bool().unwrap_or(false),
            ),
            _ => mutate_database(name, id, args, op, &request_hash, &before),
        }
    })();
    match result {
        Ok(mut v) => {
            let result_id = v["project"]["id"].as_str().unwrap_or(id).to_string();
            let after = snapshot(&result_id)?;
            if name == "create_project" {
                describe_project_type(&mut v, &after);
            }
            v["operationId"] = json!(op);
            v["projectRevision"] = json!(snapshot_revision(&after));
            if let Some(did) = v["documentId"].as_str().or(args["documentId"].as_str()) {
                if let Ok(d) = document(&result_id, did) {
                    v["document"] = metadata(&d);
                }
            }
            let after_json=after.to_string();
            let tx=j.unchecked_transaction().map_err(err)?;
            tx.execute("UPDATE operations SET project_id=?2,after_json=?3,result_json=?4,state='completed' WHERE id=?1",params![op,result_id,after_json,v.to_string()]).map_err(err)?;
            history::summarize(&tx,op,&before,after["project"]["name"].as_str().unwrap_or(""),before_json.len()+after_json.len())?;
            tx.commit().map_err(err)?;
            if !matches!(name, "create_project" | "rename_project" | "delete_project" | "restore_operation"
                | "submit_review" | "propose_memory" | "propose_events" | "manage_branches" | "manage_timeline" | "propose_relations") {
                *delta = desktop::Delta::between(&before, &after);
            }
            Ok(v)
        }
        Err(e) => {
            // DB mutations roll back. Project/filesystem failures keep their prepare record for recovery.
            if !matches!(
                name,
                "create_project" | "rename_project" | "delete_project" | "restore_operation"
            ) {
                j.execute(
                    "DELETE FROM operations WHERE id=?1 AND state='prepared'",
                    [op],
                )
                .map_err(err)?;
            }
            Err(e)
        }
    }
}
fn mutate_database(
    name: &str,
    id: &str,
    a: &Value,
    op: &str,
    _hash: &str,
    before: &Value,
) -> Result<Value> {
    // Reuse the locked operation snapshot. Metadata edits need at most one row.
    let (documents, assets) = if name == "create_document" && a["kind"] == "setting"
        && a.get("content").is_none() && a.get("passages").is_none() {
        // An empty setting has no inline targets or assets to validate.
        (Vec::new(), BTreeSet::new())
    } else if matches!(name, "update_document" | "move_document") {
        let item = before["documents"].as_array().and_then(|docs| docs.iter().find(|d| d["id"] == a["documentId"]))
            .ok_or("NOT_FOUND: document")?;
        (vec![store::Document::deserialize(item).map_err(err)?], BTreeSet::new())
    } else if matches!(name,"delete_document"|"delete_directory"|"update_document_icons"|"manage_branches"|"propose_relations"|"manage_timeline"|"propose_memory"|"submit_review"|"propose_events"|"propose_time_anchors") {
        (Vec::new(), BTreeSet::new())
    } else {
        let assets = store::list_image_assets(id.into())?.into_iter().map(|a| a.id).collect();
        let docs = before["documents"].as_array().ok_or("NOT_FOUND: project")?
            .iter().map(|d| store::Document::deserialize(d).map_err(err))
            .collect::<Result<Vec<_>>>()?;
        (docs, assets)
    };
    let get_document = |did: &str| {
        documents
            .iter()
            .find(|d| d.id == did)
            .cloned()
            .ok_or_else(|| "NOT_FOUND: document".to_string())
    };
    let mut c = store::open_database(id)?;
    c.execute(
        "ATTACH DATABASE ?1 AS mcp_log",
        [crate::mcp::root()?
            .join("operations.sqlite")
            .to_string_lossy()
            .to_string()],
    )
    .map_err(err)?;
    let tx = c.transaction().map_err(err)?;
    let mut result = json!({"ok":true,"operationId":op});
    match name {
        "update_document_icons" => {
            result = crate::icons::plan(before,a)?;
            if result["changed"]==0 {return Err("NO_CHANGES: no eligible documents, preview first".into());}
            for item in result["items"].as_array().unwrap() {
                if item["status"]!="changed" { continue; }
                let count = tx.execute("UPDATE documents SET icon=?1,icon_color=?2,updated_at=CURRENT_TIMESTAMP WHERE id=?3",
                    params![item["after"]["icon"].as_str(),item["after"]["iconColor"].as_str(),item["documentId"].as_str()]).map_err(err)?;
                if count!=1 { return Err("VERSION_CONFLICT: reread current state".into()); }
            }
        }
        "propose_memory" => {
            let restricted = crate::mcp::runtime().lock().settings.projects.get(id).is_none_or(|p| p != "write");
            result["items"] = memory::propose(&tx, a, restricted)?;
        }
        "propose_time_anchors" => {
            let full=crate::mcp::runtime().lock().settings.projects.get(id).is_some_and(|p|p=="write");
            result["time"]=events::time::propose(&tx,a,full)?;
        }
        "propose_relations" => {
            let full=crate::mcp::runtime().lock().settings.projects.get(id).is_some_and(|p|p=="write");
            result["relations"]=events::world::propose(&tx,a,full)?;
        }
        "manage_branches" => events::branches::manage(&tx,a,&mut result)?,
        "manage_timeline" => events::manage(&tx,a,&mut result)?,
        "propose_events" => {
            let direct = crate::mcp::runtime().lock().settings.projects.get(id).is_some_and(|p| p == "write");
            result["items"] = events::propose(&tx, a, direct)?;
        }
        "submit_review" => result["items"] = reviews::submit(&tx, a)?,
        "create_directory" => {
            let t = title(a, "title")?;
            let k = kind(a)?;
            let did = uuid::Uuid::new_v4().to_string();
            tx.execute("INSERT INTO directories(id,title,kind,sort_order) SELECT ?1,?2,?3,COALESCE(MAX(sort_order),-1)+1 FROM directories WHERE kind=?3",params![did,t,k]).map_err(err)?;
            result["directoryId"] = json!(did);
        }
        "rename_directory" => {
            let changed = tx
                .execute(
                    "UPDATE directories SET title=?1 WHERE id=?2",
                    params![title(a, "title")?, string(a, "directoryId")?],
                )
                .map_err(err)?;
            if changed != 1 {
                return Err("NOT_FOUND: directory".into());
            }
        }
        "delete_directory" => {
            let did = string(a, "directoryId")?;
            let exists: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM directories WHERE id=?1)",
                    [did],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if !exists {
                return Err("NOT_FOUND: directory".into());
            }
            let count: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM documents WHERE directory_id=?1",
                    [did],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if count > 0 && a["cascade"] != true {
                return Err(
                    "INVALID_ARGUMENT: cascade=true required for a nonempty directory".into(),
                );
            }
            store::mutations::delete(&tx, store::mutations::Target::Directory(did))?;
            result["documentCount"] = json!(count);
        }
        "reorder_directories" | "reorder_documents" => {
            let k = kind(a)?;
            let ids: Vec<String> = serde_json::from_value(a["ids"].clone()).map_err(err)?;
            let directory = a["directoryId"].as_str();
            let sql = if name == "reorder_directories" {
                "SELECT id FROM directories WHERE kind=?1 AND (?2 IS NULL OR 1=1)"
            } else {
                "SELECT id FROM documents WHERE kind=?1 AND directory_id IS ?2"
            };
            let mut q = tx.prepare(sql).map_err(err)?;
            let existing = q
                .query_map(params![k, directory], |r| r.get::<_, String>(0))
                .map_err(err)?
                .collect::<std::result::Result<BTreeSet<_>, _>>()
                .map_err(err)?;
            if existing.len() != ids.len() || existing != ids.iter().cloned().collect() {
                return Err("INVALID_ARGUMENT: ids must contain every item exactly once".into());
            }
            for (i, did) in ids.iter().enumerate() {
                tx.execute(
                    if name == "reorder_directories" {
                        "UPDATE directories SET sort_order=?1 WHERE id=?2"
                    } else {
                        "UPDATE documents SET sort_order=?1 WHERE id=?2"
                    },
                    params![i as i64, did],
                )
                .map_err(err)?;
            }
        }
        "create_document" => {
            let k = kind(a)?;
            let t = title(a, "title")?;
            let did = uuid::Uuid::new_v4().to_string();
            let dir = a["directoryId"].as_str();
            validate_directory(&tx, dir, k)?;
            unique_title(&tx, "", &t, k)?;
            let profile = a.get("setting").map(|v|crate::setting::Profile::from_mcp(v,None)).transpose()?;
            crate::setting::save(&tx,&did,k,&t,profile.as_ref(),true)?;
            let mut content = a
                .get("content")
                .cloned()
                .unwrap_or(json!({"type":"doc","content":[{"type":"paragraph"}]}));
            if content["attrs"]["routeId"].is_string() || events::branches::marked(&content) {
                return Err("INVALID_ARGUMENT: use passages for routes and choices".into());
            }
            if events::time::contains(&content)||content["attrs"].get("timeMode").is_some_and(|x|!x.is_null()){return Err("INVALID_ARGUMENT: use propose_time_anchors".into())}
            doc::validate(&content, &documents, &assets)?;
            if let Some(ops) = a.get("passages") {
                events::branches::passages::apply(&tx, &did, k, &mut content, ops, &mut result)?;
            }
            auto_references::apply(&documents, &did, &mut content, None)?;
            events::branches::flags::validate(&tx,&documents,&did,k,&content)?;
            let base = profile.as_ref().map(|p| p.base.as_str());
            let (icon,color) = crate::icons::resolve(a,k,base,(crate::icons::default_icon(k,base),crate::icons::default_color()))?;
            tx.execute("INSERT INTO documents(id,title,kind,content,icon,icon_color,directory_id,sort_order) SELECT ?1,?2,?3,?4,?5,?7,?6,COALESCE(MAX(sort_order),-1)+1 FROM documents WHERE kind=?3 AND directory_id IS ?6",params![did,t,k,content.to_string(),icon,dir,color]).map_err(err)?;
            doc::sync_references(&tx, &did, &content.to_string())?;
            if k == "setting" {
                let setting = store::Document { id: did.clone(), title: t, kind: k.into(), setting: profile, ..Default::default() };
                if let Some(batch) = auto_references::backfill::apply(&tx,&setting,None,Some(op))? {
                    result["autoLinks"] = json!(batch);
                }
            }
            result["documentId"] = json!(did);
        }
        "delete_document" => {
            let did = string(a, "documentId")?;
            store::mutations::delete(&tx, store::mutations::Target::Document(did))?;
        }
        "move_document" => {
            let did = string(a, "documentId")?;
            let d = get_document(did)?;
            let dir = a["directoryId"].as_str();
            validate_directory(&tx, dir, &d.kind)?;
            tx.execute("UPDATE documents SET directory_id=?1,sort_order=(SELECT COALESCE(MAX(sort_order),-1)+1 FROM documents WHERE kind=?2 AND directory_id IS ?1) WHERE id=?3",params![dir,d.kind,did]).map_err(err)?;
        }
        "update_document" if a.get("undoAutoLinks").is_some() => {
            if ["title","icon","iconColor","setting","hoverAttributes"].iter().any(|key| a.get(*key).is_some()) {
                return Err("INVALID_ARGUMENT: undoAutoLinks must be used without metadata changes".into());
            }
            let batch = string(a, "undoAutoLinks")?;
            auto_references::backfill::undo(&tx,string(a,"documentId")?,batch,false)?;
            result["undoneAutoLinks"] = json!(batch);
        }
        "update_document" => {
            let did = string(a, "documentId")?;
            let original = documents.iter().find(|d| d.id == did).ok_or("NOT_FOUND: document")?;
            let mut d = original.clone();
            if a.get("title").is_some() {
                d.title = title(a, "title")?;
            }
            if let Some(changes) = a["hoverAttributes"].as_array() {
                if a.get("setting").is_some() {
                    return Err("INVALID_ARGUMENT: hoverAttributes 与 setting 不能同时提交".into());
                }
                d.setting.as_mut().ok_or("INVALID_ARGUMENT: 悬浮显示需要已有设定资料")?
                    .patch_hover(changes)?;
            } else if let Some(v) = a.get("setting") {
                d.setting = Some(crate::setting::Profile::from_mcp(v, d.setting.as_ref())?);
            }
            if a.get("setting").is_some() || a.get("hoverAttributes").is_some() || a.get("title").is_some() {
                crate::setting::save(&tx, did, &d.kind, &d.title, d.setting.as_ref(), false)?;
            }
            let (icon, color) = crate::icons::resolve(a, &d.kind, d.setting.as_ref().map(|p|p.base.as_str()), (&d.icon, &d.icon_color))?;
            unique_title(&tx, did, &d.title, &d.kind)?;
            // Metadata changes leave the original body and reference index untouched.
            tx.execute("UPDATE documents SET title=?1,icon=?2,icon_color=?3,updated_at=CURRENT_TIMESTAMP WHERE id=?4",
                params![d.title, icon, color, did]).map_err(err)?;
            if d.kind == "setting" && (d.title != original.title || a.get("setting").is_some()) {
                if let Some(batch) = auto_references::backfill::apply(&tx,&d,Some(original),Some(op))? {
                    result["autoLinks"] = json!(batch);
                }
            }
            if d.kind == "flag" && d.title != original.title {
                store::mutations::rename_flag_links(&tx, did, &d.title)?;
            }
        }
        _ => {
            let did = string(a, "documentId")?;
            let d = get_document(did)?;
            let mut content = doc::parse(&d.content);
            match name {
                "edit_document" => {
                    if a.get("edits").is_none() && a.get("passages").is_none() && a.get("scenes").is_none() {
                        return Err("INVALID_ARGUMENT: supply edits, passages or scenes".into());
                    }
                    // Edits use successive block indices. Track the surviving replacements so
                    // that a later insertion or deletion cannot cause old paragraphs to relink.
                    let mut changed = vec![false; content["content"].as_array().map_or(0, Vec::len)];
                    for edit in a["edits"].as_array().into_iter().flatten() {
                        let index =
                            edit["index"].as_u64().ok_or("INVALID_ARGUMENT: index")? as usize;
                        let count = edit["deleteCount"]
                            .as_u64()
                            .ok_or("INVALID_ARGUMENT: deleteCount")?
                            as usize;
                        let replacements = edit["blocks"]
                            .as_array()
                            .ok_or("INVALID_ARGUMENT: blocks")?;
                        let blocks = content["content"]
                            .as_array_mut()
                            .ok_or("INVALID_ARGUMENT: document blocks")?;
                        if index > blocks.len() || count > blocks.len() - index {
                            return Err("INVALID_ARGUMENT: block range".into());
                        }
                        let previous = &blocks[index..index + count];
                        let one_to_one = count == replacements.len();
                        if !one_to_one {
                            if previous.iter().any(events::branches::marked) {
                                return Err("INVALID_ARGUMENT: protected story markup; edit marked blocks one-for-one".into());
                            }
                            if previous.iter().any(events::time::contains) {
                                return Err("INVALID_ARGUMENT: protected time anchor".into());
                            }
                        }
                        let mut next = replacements.clone();
                        for (i, b) in next.iter_mut().enumerate() {
                            let old = one_to_one.then(|| &previous[i]);
                            if scenes::prepare_block(old, b)? { continue; }
                            if old.is_some_and(events::time::contains) || events::time::contains(b) {
                                return Err("INVALID_ARGUMENT: protected time anchor; edit other blocks or ask the author".into());
                            }
                            doc::validate(
                                &json!({"type":"doc","content":[b]}),
                                &documents,
                                &assets,
                            )?;
                        }
                        changed.splice(index..index + count, std::iter::repeat_n(true, next.len()));
                        blocks.splice(index..index + count, next);
                    }
                    if let Some(ops) = a.get("passages") {
                        events::branches::passages::apply(&tx, did, &d.kind, &mut content, ops, &mut result)?;
                    }
                    if changed.contains(&true) {
                        auto_references::apply(&documents, did, &mut content, Some(&changed))?;
                    }
                }
                "insert_reference" | "insert_flag" => {
                    let target = get_document(string(a, "targetId")?)?;
                    let index = a["blockIndex"]
                        .as_u64()
                        .ok_or("INVALID_ARGUMENT: blockIndex")?
                        as usize;
                    let block = content["content"]
                        .as_array_mut()
                        .and_then(|v| v.get_mut(index))
                        .ok_or("INVALID_ARGUMENT: blockIndex")?;
                    if !matches!(
                        block["type"].as_str(),
                        Some("paragraph" | "heading" | "callout")
                    ) {
                        return Err("INVALID_ARGUMENT: block cannot contain inline content".into());
                    }
                    if block.get("content").is_none() {
                        block["content"] = json!([]);
                    }
                    let mut node = if name == "insert_reference" {
                        json!({"type":"text","text":target.title,"marks":[{"type":"manualLink","attrs":{"targetId":target.id}}]})
                    } else {
                        if target.kind != "flag"
                            || !matches!(a["phase"].as_str(), Some("setup" | "payoff"))
                        {
                            return Err("INVALID_ARGUMENT: invalid flag target or phase".into());
                        }
                        json!({"type":"flagToken","attrs":{"targetId":target.id,"title":target.title,"phase":a["phase"],"tokenId":uuid::Uuid::new_v4().to_string()}})
                    };
                    if name=="insert_flag"{
                        result["tokenId"]=node["attrs"]["tokenId"].clone();
                        patch_flag(&mut node["attrs"],a);
                        let marks=block["content"].as_array().and_then(|a|a.last()).and_then(|n|n["marks"].as_array()).and_then(|ms|ms.iter().find(|m|m["type"]=="storyRoute"));
                        if let Some(mark)=marks{node["marks"]=json!([mark]);}
                    }
                    block["content"].as_array_mut().unwrap().push(node);
                }
                "remove_reference" => {
                    remove_links(&mut content, string(a, "targetId")?);
                }
                "update_flag" | "remove_flag" => {
                    let token = string(a, "tokenId")?;
                    let target = if let Some(target_id) = a["targetId"].as_str() {
                        let target = get_document(target_id)?;
                        if target.kind != "flag" {
                            return Err("INVALID_ARGUMENT: target must be a Flag".into());
                        }
                        Some(target)
                    } else {
                        None
                    };
                    if a.get("phase").is_some()
                        && !matches!(a["phase"].as_str(), Some("setup" | "payoff"))
                    {
                        return Err("INVALID_ARGUMENT: phase".into());
                    }
                    if flag_occurrences(&content).iter().filter(|v|v["tokenId"]==token).count()>1 {return Err("INVALID_ARGUMENT: ambiguous tokenId".into())}
                    if !change_flag(
                        &mut content,
                        token,
                        name == "remove_flag",
                        target.as_ref(),
                        a,
                    ) {
                        return Err("NOT_FOUND: Flag token".into());
                    }
                }
                _ => return Err("INVALID_ARGUMENT: unsupported mutation".into()),
            }
            if matches!(name,"insert_flag"|"update_flag"|"edit_document") {events::branches::flags::validate(&tx,&documents,did,&d.kind,&content)?;}
            // Existing legacy/dangling nodes remain untouched; validate newly supplied blocks above.
            unique_title(&tx, &d.id, &d.title, &d.kind)?;
            let encoded = content.to_string();
            tx.execute("UPDATE documents SET title=?1,icon=?2,icon_color=?3,content=?4,updated_at=CURRENT_TIMESTAMP WHERE id=?5",params![d.title,d.icon,d.icon_color,encoded,d.id]).map_err(err)?;
            doc::sync_references(&tx, &d.id, &encoded)?;
        }
    }
    if let Some(ops) = a.get("scenes") {
        let did = result["documentId"].as_str().or_else(|| a["documentId"].as_str())
            .ok_or("INVALID_ARGUMENT: scenes require a document")?.to_owned();
        scenes::apply(&tx, &did, ops, &mut result)?;
    }
    if let Some(ops) = a.get("passages") {
        let did = result["documentId"].as_str().or_else(|| a["documentId"].as_str())
            .ok_or("INVALID_ARGUMENT: passages require a document")?;
        events::branches::passages::check_jumps(&tx, did, ops, &result)?;
    }
    // Record a durable commit marker in the same transaction as business data and sync triggers.
    tx.execute(
        "UPDATE mcp_log.operations SET state='committed', result_json=?2 WHERE id=?1",
        params![op, result.to_string()],
    )
    .map_err(err)?;
    tx.commit().map_err(err)?;
    Ok(result)
}
fn validate_directory(c: &Connection, id: Option<&str>, kind: &str) -> Result<()> {
    if let Some(id) = id {
        let exists: bool = c
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM directories WHERE id=?1 AND kind=?2)",
                params![id, kind],
                |r| r.get(0),
            )
            .map_err(err)?;
        if !exists {
            return Err("INVALID_ARGUMENT: directory must exist and have matching kind".into());
        }
    }
    Ok(())
}
fn unique_title(c: &Connection, id: &str, title: &str, kind: &str) -> Result<()> {
    let duplicate: bool = c
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM documents WHERE id!=?1 AND title=?2 AND kind=?3)",
            params![id, title, kind],
            |r| r.get(0),
        )
        .map_err(err)?;
    if duplicate {
        Err("INVALID_ARGUMENT: duplicate document title".into())
    } else {
        Ok(())
    }
}
fn remove_links(v: &mut Value, target: &str) {
    if let Some(m) = v["marks"].as_array_mut() {
        m.retain(|x| {
            !(matches!(x["type"].as_str(), Some("manualLink" | "documentReference"))
                && x["attrs"]["targetId"] == target)
        });
    }
    if let Some(a) = v["content"].as_array_mut() {
        for c in a {
            remove_links(c, target);
        }
    }
}
fn patch_flag(attrs: &mut Value, patch: &Value) {
    let fields = attrs.as_object_mut().unwrap();
    if let Some(plan) = patch.get("planId") {
        if fields.get("planId").and_then(Value::as_str) != plan.as_str() {
            for key in ["setupIds", "stage", "stageExplicit"] {
                fields.remove(key);
            }
        }
        fields.insert("planId".into(), plan.clone());
    }
    if let Some(ids) = patch.get("setupIds") {
        fields.insert("setupIds".into(), ids.clone());
    }
    if let Some(value) = patch.get("stage") {
        fields.remove("stageExplicit");
        if value.is_null() {
            fields.remove("stage");
        } else {
            fields.insert("stage".into(), value.clone());
            // Older desktop versions wrote false even when inheriting a plan.
            if value == false
                && fields.get("planId").is_some_and(Value::is_string)
                && patch.get("phase").or_else(|| fields.get("phase")).is_some_and(|p| p == "payoff")
            {
                fields.insert("stageExplicit".into(), json!(true));
            }
        }
    }
}
fn change_flag(
    v: &mut Value,
    token: &str,
    remove: bool,
    target: Option<&store::Document>,
    patch: &Value,
) -> bool {
    let mut found = false;
    if let Some(a) = v["content"].as_array_mut() {
        a.retain_mut(|c| {
            if c["type"] == "flagToken" && c["attrs"]["tokenId"] == token {
                found = true;
                if remove {
                    return false;
                }
                if target.is_some_and(|d|c["attrs"]["targetId"]!=d.id) || patch.get("phase").is_some_and(|p|*p!=c["attrs"]["phase"]) {
                    for key in ["planId","setupIds","stage","stageExplicit"] {c["attrs"].as_object_mut().unwrap().remove(key);}
                }
                patch_flag(&mut c["attrs"],patch);
                if let Some(d) = target {
                    c["attrs"]["targetId"] = json!(d.id);
                    c["attrs"]["title"] = json!(d.title);
                }
                if let Some(p) = patch["phase"].as_str() {
                    c["attrs"]["phase"] = json!(p);
                }
            }
            found |= change_flag(c, token, remove, target, patch);
            true
        });
    }
    found
}

pub fn restore(op: &str, as_copy: bool) -> Result<Value> {
    let _g = crate::cloud_sync::DATA_LOCK.lock();
    let j = journal()?;
    let (id, before, after): (String, String, Option<String>) = j
        .query_row(
            "SELECT project_id,before_json,after_json FROM operations WHERE id=?1",
            [op],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|_| "NOT_FOUND: recovery record")?;
    let before: Value = serde_json::from_str(&before).map_err(err)?;
    if before.is_null() {
        return Err(
            "RECOVERY_CONFLICT: no previous project; delete the newly created project instead"
                .into(),
        );
    }
    let current = snapshot(&id)?;
    if !as_copy {
        let after = after
            .ok_or("RECOVERY_CONFLICT: interrupted operation can only be recovered as a copy")?;
        let expected: Value = serde_json::from_str(&after).map_err(err)?;
        let mut actual = current.clone();
        if expected.get("timeline").is_none() {
            if let Some(o) = actual.as_object_mut() { o.remove("timeline"); }
        }
        if expected.get("reviews").is_none() {
            if let Some(o) = actual.as_object_mut() { o.remove("reviews"); }
        }
        if expected.get("library").is_none() {
            if let Some(o) = actual.as_object_mut() { o.remove("library"); }
        }
        if snapshot_revision(&actual) != snapshot_revision(&expected) {
            return Err("RECOVERY_CONFLICT: later edits exist; recover as a copy".into());
        }
    }
    let destination = if as_copy {
        store::create_project_store(
            format!("{}（恢复副本）", before["project"]["name"].as_str().unwrap_or("项目")),
            None,
        )?
        .id
    } else {
        id.clone()
    };
    if as_copy {
        let source = store::project_path(&id)?.join("assets");
        let target = store::project_path(&destination)?.join("assets");
        if source.is_dir() {
            for e in std::fs::read_dir(source).map_err(err)? {
                let e = e.map_err(err)?;
                if e.file_type().map_err(err)?.is_file() {
                    std::fs::copy(e.path(), target.join(e.file_name())).map_err(err)?;
                }
            }
        }
    }
    let mut c = store::open_database(&destination)?;
    let tx = c.transaction().map_err(err)?;
    tx.execute_batch(
        "DELETE FROM document_references; DELETE FROM documents; DELETE FROM directories; DELETE FROM setting_profiles; DELETE FROM setting_types;",
    )
    .map_err(err)?;
    if let Some(types)=before["settingTypes"].as_object(){
        for (name,base) in types{tx.execute("INSERT INTO setting_types VALUES(?1,?2)",params![name,base.as_str()]).map_err(err)?;}
    }
    tx.execute("DELETE FROM setting_type_colors WHERE name NOT IN (SELECT name FROM setting_types)", []).map_err(err)?;
    for d in before["directories"]
        .as_array()
        .ok_or("Invalid recovery snapshot")?
    {
        tx.execute(
            "INSERT INTO directories(id,title,kind,sort_order) VALUES(?1,?2,?3,?4)",
            params![
                d["id"].as_str(),
                d["title"].as_str(),
                d["kind"].as_str(),
                d["sortOrder"].as_i64()
            ],
        )
        .map_err(err)?;
    }
    for d in before["documents"]
        .as_array()
        .ok_or("Invalid recovery snapshot")?
    {
        tx.execute(
            "INSERT INTO documents(id,title,kind,icon,icon_color,content,directory_id,sort_order,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,COALESCE(?9,CURRENT_TIMESTAMP))",
            params![
                d["id"].as_str(), d["title"].as_str(), d["kind"].as_str(), d["icon"].as_str(),
                d["iconColor"].as_str(), d["content"].as_str(), d["directoryId"].as_str(),
                d["sortOrder"].as_i64(), d["updatedAt"].as_str(),
            ],
        ).map_err(err)?;
    }
    for d in before["documents"].as_array().unwrap() {
        if let Some(p)=d.get("setting").filter(|v|v.is_object()){
            tx.execute("INSERT INTO setting_profiles VALUES(?1,?2)",params![d["id"].as_str(),p.to_string()]).map_err(err)?;
        }
        doc::sync_references(
            &tx,
            d["id"].as_str().unwrap(),
            d["content"].as_str().unwrap_or(""),
        )?;
    }
    if let Some(timeline) = before.get("timeline") { events::restore(&tx, timeline)?; }
    if let Some(reviews) = before.get("reviews") { reviews::restore(&tx, reviews)?; }
    if let Some(library) = before.get("library") {
        memory::restore(&tx, library)?;
    }
    tx.commit().map_err(err)?;
    if !as_copy {
        store::rename_project(
            destination.clone(),
            before["project"]["name"]
                .as_str()
                .unwrap_or("恢复项目")
                .into(),
        )?;
        if current.is_null() {
            let mut s = crate::mcp::runtime().lock().settings.clone();
            s.projects.remove(&id);
            crate::mcp::save_settings(s)?;
        }
    }
    Ok(json!({"project":{"id":destination},"restoredFrom":op,"asCopy":as_copy}))
}

pub fn restore_from_ui(op: &str, as_copy: bool) -> Result<Value> {
    let _g = crate::cloud_sync::DATA_LOCK.lock();
    let id: String = journal()?
        .query_row("SELECT project_id FROM operations WHERE id=?1", [op], |r| {
            r.get(0)
        })
        .map_err(|_| "NOT_FOUND: recovery record")?;
    write(
        "restore_operation",
        &json!({"projectId":id,"restoreId":op,"asCopy":as_copy,"operationId":uuid::Uuid::new_v4().to_string()}),
        &mut None,
    )
}

#[cfg(test)]
mod setting_tests;
#[cfg(test)]
mod flag_stage_tests;
#[cfg(test)]
mod icon_tests;
#[cfg(test)]
pub fn exercise_mcp() {
    let _guard = crate::cloud_sync::DATA_LOCK.lock();
    let p = store::create_project("MCP 集成测试".into()).unwrap();
    let hidden = store::create_project("不授权项目".into()).unwrap();
    let mut settings = crate::mcp::Settings {
        enabled: true,
        allow_create: true,
        ..Default::default()
    };
    settings.projects.insert(p.id.clone(), "write".into());
    crate::mcp::save_settings(settings).unwrap();
    assert!(execute("get_project", &json!({"projectId":hidden.id}))
        .unwrap_err()
        .contains("PERMISSION_DENIED"));
    assert_eq!(
        execute("list_projects", &json!({})).unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert!(execute(
        "create_project",
        &json!({"name":"bad","projectId":hidden.id,"operationId":uuid::Uuid::new_v4().to_string()})
    )
    .unwrap_err()
    .contains("unexpected parameter"));
    crate::mcp::runtime()
        .lock()
        .settings
        .projects
        .insert(p.id.clone(), "read".into());
    assert!(execute("delete_project", &json!({"projectId":p.id,"expectedRevision":"stale","operationId":uuid::Uuid::new_v4().to_string()})).unwrap_err().contains("PERMISSION_DENIED"));
    crate::mcp::runtime()
        .lock()
        .settings
        .projects
        .insert(p.id.clone(), "write".into());
    let operation = |name: &str, mut args: Value| {
        args["projectId"] = json!(p.id);
        args["operationId"] = json!(uuid::Uuid::new_v4().to_string());
        if args.get("expectedRevision").is_none() {
            args["expectedRevision"] = json!(if let Some(did) = args["documentId"].as_str() {
                doc::revision(&document(&p.id, did).unwrap())
            } else {
                snapshot_revision(&snapshot(&p.id).unwrap())
            });
        }
        execute(name, &args).unwrap_or_else(|e| panic!("{name}: {e}"))
    };
    let d = operation(
        "create_document",
        json!({"title":"第一章","kind":"body","content":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"中文故事"}]}]}}),
    );
    let did = d["documentId"].as_str().unwrap();
    let f = operation("create_document", json!({"title":"伏笔","kind":"flag"}));
    let fid = f["documentId"].as_str().unwrap();
    operation(
        "insert_reference",
        json!({"documentId":did,"targetId":fid,"blockIndex":0}),
    );
    operation(
        "insert_flag",
        json!({"documentId":did,"targetId":fid,"blockIndex":0,"phase":"setup"}),
    );
    let refs = execute(
        "get_references",
        &json!({"projectId":p.id,"documentId":did}),
    )
    .unwrap();
    assert_eq!(refs["flags"].as_array().unwrap().len(), 1);
    assert_eq!(
        store::list_backlinks(p.id.clone(), fid.into())
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        execute(
            "search_documents",
            &json!({"projectId":p.id,"query":"中文"})
        )
        .unwrap()["total"],
        1
    );
    let linked = document(&p.id, did).unwrap();
    let rename = operation("update_document", json!({"documentId":fid,"title":"钥匙之谜"}));
    let renamed = document(&p.id, did).unwrap();
    assert!(renamed.content.contains("钥匙之谜"));
    assert_ne!(linked.revision, renamed.revision);
    let removed = operation("delete_document", json!({"documentId":fid}));
    let cleaned = document(&p.id, did).unwrap();
    assert!(!doc::references(&cleaned.content).contains(fid));
    assert!(cleaned.content.contains("中文故事"));
    assert!(store::list_backlinks(p.id.clone(), fid.into()).unwrap().is_empty());
    restore_from_ui(removed["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(document(&p.id, did).unwrap().revision, renamed.revision);
    assert_eq!(store::list_backlinks(p.id.clone(), fid.into()).unwrap().len(), 1);
    restore_from_ui(rename["operationId"].as_str().unwrap(), false).unwrap();
    let stale = document(&p.id, did).unwrap();
    assert_eq!(stale.revision, linked.revision);
    let args = json!({"projectId":p.id,"documentId":did,"title":"新标题","expectedRevision":doc::revision(&stale),"operationId":uuid::Uuid::new_v4().to_string()});
    let result = execute("update_document", &args).unwrap();
    assert_eq!(result, execute("update_document", &args).unwrap());
    assert!(store::save_document_versioned(p.id.clone(), stale, None)
        .unwrap_err()
        .contains("VERSION_CONFLICT"));
    let mut bad = args.clone();
    bad["operationId"] = json!(uuid::Uuid::new_v4().to_string());
    assert!(execute("update_document", &bad)
        .unwrap_err()
        .contains("VERSION_CONFLICT"));
    let before = document(&p.id, did).unwrap();
    let cursor = execute("get_changes", &json!({"projectId":p.id})).unwrap()["cursor"].clone();
    let check = || execute("get_changes", &json!({"projectId":p.id,"cursor":cursor}));
    let edit = operation(
        "edit_document",
        json!({"documentId":did,"edits":[{"index":1,"deleteCount":0,"blocks":[{"type":"paragraph","content":[{"type":"text","text":"新增段落"}]}]}]}),
    );
    assert_eq!(check().unwrap()["items"][0]["changes"], json!(["updated"]));
    assert_eq!(
        doc::parse(&before.content)["content"][0],
        doc::parse(&document(&p.id, did).unwrap().content)["content"][0]
    );
    restore_from_ui(edit["operationId"].as_str().unwrap(), false).unwrap();
    assert_eq!(check().unwrap()["total"], 0);
    assert_eq!(document(&p.id, did).unwrap().content, before.content);
    operation(
        "update_document",
        json!({"documentId":did,"title":"后续修改"}),
    );
    assert!(restore(edit["operationId"].as_str().unwrap(), false)
        .unwrap_err()
        .contains("RECOVERY_CONFLICT"));
    let copy = restore_from_ui(edit["operationId"].as_str().unwrap(), true).unwrap();
    assert_ne!(copy["project"]["id"], p.id);
    changes::check_paging(&p.id, copy["project"]["id"].as_str().unwrap(), did);
    let dir = operation("create_directory", json!({"title":"章节","kind":"body"}));
    operation(
        "move_document",
        json!({"documentId":did,"directoryId":dir["directoryId"]}),
    );
    operation(
        "reorder_documents",
        json!({"kind":"body","directoryId":dir["directoryId"],"ids":[did]}),
    );
    let del = operation(
        "delete_directory",
        json!({"directoryId":dir["directoryId"],"cascade":true}),
    );
    assert!(document(&p.id, did).is_err());
    restore_from_ui(del["operationId"].as_str().unwrap(), false).unwrap();
    assert!(document(&p.id, did).is_ok());
    setting_tests::exercise(&p.id,&operation);
    icon_tests::exercise(&p.id,&operation);
    flag_stage_tests::exercise(&p.id, &operation);
    let draft_before_deletion = document(&p.id, did).unwrap();
    let before_delete = execute("get_changes", &json!({"projectId":p.id})).unwrap();
    let deleted = operation("delete_project", json!({}));
    assert!(snapshot(&p.id).unwrap().is_null());
    assert!(
        store::save_document_versioned(p.id.clone(), draft_before_deletion, None)
            .unwrap_err()
            .contains("VERSION_CONFLICT")
    );
    restore_from_ui(deleted["operationId"].as_str().unwrap(), false).unwrap();
    assert!(!snapshot(&p.id).unwrap().is_null());
    assert!(execute("get_project", &json!({"projectId":p.id}))
        .unwrap_err()
        .contains("PERMISSION_DENIED"));
    crate::mcp::runtime()
        .lock()
        .settings
        .projects
        .insert(p.id.clone(), "write".into());
    assert!(execute(
        "get_changes",
        &json!({"projectId":p.id,"cursor":before_delete["cursor"]})
    )
    .unwrap_err()
    .starts_with("CURSOR_INVALID"));
    memory::exercise(&p.id, did, &hidden.id);
    reviews::tests::exercise(&p.id, &hidden.id);
    events::tests::exercise(&p.id, &hidden.id);
    events::tests::exercise_time(&p.id);
    changes::check_time_changes(&p.id);
    drop(_guard);
    crate::mcp::exercise_http(&p.id);
}
