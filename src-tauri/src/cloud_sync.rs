use crate::project_store;
use loreweave_sync_core::*;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};

pub static DATA_LOCK: parking_lot::ReentrantMutex<()> = parking_lot::ReentrantMutex::new(());
static RUNNING: AtomicBool = AtomicBool::new(false);
pub fn sync_running() -> bool {
    RUNNING.load(Ordering::SeqCst)
}
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);
pub fn root() -> Result<PathBuf> {
    #[cfg(test)]
    {
        let p = project_store::projects_root()?.join(".sync-state");
        fs::create_dir_all(p.join("assets")).map_err(err)?;
        Ok(p)
    }
    #[cfg(not(test))]
    {
        let base = std::env::var_os("APPDATA").ok_or("APPDATA unavailable")?;
        let p = PathBuf::from(base)
            .join("Loreweave")
            .join(if cfg!(debug_assertions) {
                "sync-development"
            } else {
                "sync"
            });
        fs::create_dir_all(p.join("assets")).map_err(err)?;
        Ok(p)
    }
}
fn store() -> Result<Store> {
    Store::open(&root()?.join("index.sqlite"))
}
fn credential() -> Result<keyring::Entry> {
    keyring::Entry::new(
        "Loreweave",
        if cfg!(debug_assertions) {
            "cloud-development"
        } else {
            "cloud"
        },
    )
    .map_err(err)
}

/// Triggers write a durable outbox in exactly the business transaction.
pub fn install_journal(c: &Connection) -> Result<()> {
    c.execute_batch("SAVEPOINT install_sync_journal")
        .map_err(err)?;
    match install_journal_inner(c) {
        Ok(()) => c.execute_batch("RELEASE install_sync_journal").map_err(err),
        Err(e) => {
            let _ =
                c.execute_batch("ROLLBACK TO install_sync_journal; RELEASE install_sync_journal");
            Err(e)
        }
    }
}
fn install_journal_inner(c: &Connection) -> Result<()> {
    // Reopening a migrated project should not open the replica database or
    // request a write lock just to INSERT OR IGNORE its existing device row.
    if c.query_row("SELECT count(*) FROM sqlite_master WHERE (type='trigger' AND name='sync_documents_insert') OR (type='table' AND name IN ('sync_context','sync_journal'))",[],|r|r.get::<_,i64>(0)).map_err(err)? == 3
        && c.query_row("SELECT EXISTS(SELECT 1 FROM sync_context WHERE id=1)",[],|r|r.get::<_,bool>(0)).map_err(err)? {
        return Ok(());
    }
    let s = store()?;
    let device = s.meta("device")?.unwrap();
    c.execute_batch(include_str!("../migrations/007_sync_journal.sql"))
        .map_err(err)?;
    c.execute(
        "INSERT OR IGNORE INTO sync_context(id,enabled,device) VALUES(1,1,?1)",
        [device],
    )
    .map_err(err)?;
    if c.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type='trigger' AND name='sync_documents_insert'",
        [],
        |r| r.get::<_, i64>(0),
    )
    .map_err(err)?
        > 0
    {
        return Ok(());
    }
    for (table, kind, columns) in [
        (
            "documents",
            "document",
            vec![
                ("title", "title"),
                ("kind", "kind"),
                ("icon", "icon"),
                ("iconColor", "icon_color"),
                ("content", "content"),
                ("directoryId", "directory_id"),
                ("sortOrder", "sort_order"),
            ],
        ),
        (
            "directories",
            "directory",
            vec![
                ("title", "title"),
                ("kind", "kind"),
                ("sortOrder", "sort_order"),
            ],
        ),
    ] {
        for (event, row, deleted) in [
            ("insert", "NEW", 0),
            ("update", "NEW", 0),
            ("delete", "OLD", 1),
        ] {
            let fields = columns
                .iter()
                .map(|(key, col)| format!("'{key}',{row}.{col}"))
                .collect::<Vec<_>>()
                .join(",");
            let trigger=format!("CREATE TRIGGER sync_{table}_{event} AFTER {event} ON {table} WHEN (SELECT enabled FROM sync_context WHERE id=1)=1 BEGIN
                UPDATE sync_context SET clock=MAX(clock+1,CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)) WHERE id=1;
                INSERT INTO sync_journal(operation_id,kind,entity_id,modified_ms,deleted,payload) VALUES(lower(hex(randomblob(16))),'{kind}',{row}.id,(SELECT clock FROM sync_context WHERE id=1),{deleted},json_object({fields})); END;");
            c.execute_batch(&trigger).map_err(err)?;
        }
        let fields = columns
            .iter()
            .map(|(key, col)| format!("'{key}',{col}"))
            .collect::<Vec<_>>()
            .join(",");
        let timestamp = if table == "documents" {
            "updated_at"
        } else {
            "created_at"
        };
        c.execute_batch(&format!("INSERT INTO sync_journal(operation_id,kind,entity_id,modified_ms,deleted,payload) SELECT lower(hex(randomblob(16))),'{kind}',id,COALESCE(MAX(0,CAST((julianday({timestamp})-2440587.5)*86400000 AS INTEGER)),0),0,json_object({fields}) FROM {table};")).map_err(err)?;
    }
    Ok(())
}
pub fn record_project(id: &str, name: &str, deleted: bool) -> Result<()> {
    let mut s = store()?;
    let e = Entity {
        operation_id: uuid::Uuid::new_v4().to_string(),
        project_id: id.into(),
        id: id.into(),
        kind: "project".into(),
        version: s.next_version()?,
        deleted,
        payload: json!({"name":name}),
        assets: vec![],
    };
    s.accept(&e, true)?;
    Ok(())
}
pub fn project_deleted(id: &str) -> Result<bool> {
    let s = store()?;
    Ok(s.get(&format!("{id}/project/{id}"))?
        .is_some_and(|e| e.deleted)
        && !visible(&s.all()?)
            .iter()
            .any(|e| e.kind == "project" && e.id == id))
}
fn normalize_content(content: &str, project_id: &str) -> Result<(String, Vec<Asset>)> {
    let Ok(mut value) = serde_json::from_str::<Value>(content) else {
        return Ok((content.into(), vec![]));
    };
    let path = project_store::project_path(project_id)?.join("assets");
    let mut assets = BTreeMap::new();
    fn visit(v: &mut Value, path: &Path, assets: &mut BTreeMap<String, Asset>) -> Result<()> {
        if let Some(obj) = v.as_object_mut() {
            if obj.get("type").and_then(Value::as_str) == Some("image") {
                if let Some(attrs) = obj.get_mut("attrs").and_then(Value::as_object_mut) {
                    // Legacy documents may only contain a local source URL.
                    let id = attrs
                        .get("assetId")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(str::to_owned)
                        .or_else(|| {
                            attrs
                                .get("src")
                                .and_then(Value::as_str)
                                .filter(|src| {
                                    src.starts_with("asset:")
                                        || src.contains("asset.localhost/")
                                        || src.starts_with("file:")
                                        || src.starts_with("loreweave-asset:")
                                })
                                .and_then(|src| src.rsplit('/').next())
                                .and_then(|name| name.rsplit_once('.'))
                                .map(|(id, _)| id.to_string())
                                .filter(|id| safe_id(id))
                        });
                    if let Some(id) = id {
                        if !safe_id(&id) {
                            return Err("Invalid image identity".into());
                        }
                        let mut found = None;
                        if path.is_dir() {
                            for entry in fs::read_dir(path).map_err(err)? {
                                let p = entry.map_err(err)?.path();
                                if p.file_stem().and_then(|s| s.to_str()) == Some(&id) {
                                    found = Some(p);
                                    break;
                                }
                            }
                        }
                        let p = found.ok_or_else(|| format!("图片素材缺失：{id}"))?;
                        let bytes = fs::read(&p).map_err(err)?;
                        let digest = hash(&bytes);
                        let target = root()?.join("assets").join(&digest);
                        if !target.exists() {
                            fs::write(target, bytes).map_err(err)?;
                        }
                        let extension = p
                            .extension()
                            .and_then(|s| s.to_str())
                            .ok_or("Invalid image extension")?
                            .to_string();
                        assets.insert(
                            id.clone(),
                            Asset {
                                id: id.clone(),
                                hash: digest,
                                extension,
                            },
                        );
                        attrs.insert("assetId".into(), json!(id));
                        attrs.insert("src".into(), json!(format!("loreweave-asset:{id}")));
                    } else if let Some(src) = attrs.get("src").and_then(Value::as_str) {
                        if !src.starts_with("https://")
                            && !src.starts_with("http://")
                            && !src.is_empty()
                        {
                            return Err("图片缺少可同步的素材标识，请重新插入图片".into());
                        }
                    }
                }
            }
            for child in obj.values_mut() {
                visit(child, path, assets)?;
            }
        } else if let Some(items) = v.as_array_mut() {
            for child in items {
                visit(child, path, assets)?;
            }
        }
        Ok(())
    }
    visit(&mut value, &path, &mut assets)?;
    Ok((
        serde_json::to_string(&value).map_err(err)?,
        assets.into_values().collect(),
    ))
}
fn collect() -> Result<()> {
    let mut s = store()?;
    for entry in fs::read_dir(project_store::projects_root()?).map_err(err)? {
        let entry = entry.map_err(err)?;
        if !entry.path().join("project.json").is_file() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        if !safe_id(&id) {
            return Err("Invalid project identity".into());
        }
        if s.get(&format!("{id}/project/{id}"))?.is_none() {
            let name = fs::read_to_string(entry.path().join("project.json")).map_err(err)?;
            let e = Entity {
                operation_id: uuid::Uuid::new_v4().to_string(),
                project_id: id.clone(),
                id: id.clone(),
                kind: "project".into(),
                version: Version {
                    modified_ms: 0,
                    counter: 0,
                    device_id: s.meta("device")?.unwrap(),
                },
                deleted: false,
                payload: json!({"name":name}),
                assets: vec![],
            };
            s.accept(&e, true)?;
        }
        let c = project_store::open_database(&id)?;
        let mut q=c.prepare("SELECT seq,operation_id,kind,entity_id,modified_ms,deleted,payload FROM sync_journal ORDER BY seq").map_err(err)?;
        let rows = q
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, bool>(5)?,
                    r.get::<_, String>(6)?,
                ))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        for (seq, operation_id, kind, entity_id, modified_ms, deleted, raw) in rows {
            let mut payload: Value = serde_json::from_str(&raw).map_err(err)?;
            let mut assets = vec![];
            if kind == "document" {
                let (content, a) =
                    normalize_content(payload["content"].as_str().unwrap_or(""), &id)?;
                payload["content"] = json!(content);
                assets = a;
            }
            let e = Entity {
                operation_id,
                project_id: id.clone(),
                id: entity_id,
                kind,
                version: Version {
                    modified_ms,
                    counter: seq,
                    device_id: s.meta("device")?.unwrap(),
                },
                deleted,
                payload,
                assets,
            };
            s.accept(&e, true)?;
            c.execute("DELETE FROM sync_journal WHERE seq=?1", [seq])
                .map_err(err)?;
        }
    }
    Ok(())
}
pub fn prepare_local() -> Result<()> {
    collect()
}

fn unique_title(e: &Entity, used: &mut HashSet<(String, String)>) -> String {
    let kind = e.payload["kind"].as_str().unwrap_or("body").to_string();
    let title = e.payload["title"].as_str().unwrap_or("未命名").to_string();
    if used.insert((kind.clone(), title.clone())) {
        return title;
    }
    // Stable ID order makes all replicas choose the same names, even with user-made suffixes.
    for n in 0..10000 {
        let suffix = format!(
            "-{}{}",
            e.id.chars().take(6).collect::<String>(),
            if n == 0 { String::new() } else { n.to_string() }
        );
        let result = format!(
            "{}{}",
            title
                .chars()
                .take(20 - suffix.chars().count())
                .collect::<String>(),
            suffix
        );
        if used.insert((kind.clone(), result.clone())) {
            return result;
        }
    }
    unreachable!()
}
fn references(content: &str) -> HashSet<String> {
    fn walk(v: &Value, out: &mut HashSet<String>) {
        if let Some(obj) = v.as_object() {
            if ["documentReference", "manualLink", "flagToken", "flagReference"]
                .contains(&obj.get("type").and_then(Value::as_str).unwrap_or(""))
            {
                if let Some(id) = v["attrs"]["targetId"].as_str() {
                    out.insert(id.into());
                }
            }
            for v in obj.values() {
                walk(v, out);
            }
        } else if let Some(a) = v.as_array() {
            for v in a {
                walk(v, out);
            }
        }
    }
    let mut out = HashSet::new();
    if let Ok(v) = serde_json::from_str::<Value>(content) {
        walk(&v, &mut out);
    }
    out
}
fn materialize() -> Result<()> {
    let s = store()?;
    let all = s.all()?;
    let live = visible(&all);
    for p in all.iter().filter(|e| e.kind == "project") {
        let path = project_store::project_path(&p.id)?;
        let Some(project) = live.iter().find(|e| e.kind == "project" && e.id == p.id) else {
            crate::mcp_service::changes::forget(&p.id)?;
            continue;
        };
        fs::create_dir_all(path.join("assets")).map_err(err)?;
        fs::write(
            path.join("project.json"),
            project.payload["name"].as_str().unwrap_or("未命名项目"),
        )
        .map_err(err)?;
        let mut c = Connection::open(path.join("loreweave.sqlite")).map_err(err)?;
        project_store::migrate(&c)?;
        let tx = c.transaction().map_err(err)?;
        tx.execute("UPDATE sync_context SET enabled=0 WHERE id=1", [])
            .map_err(err)?;
        tx.execute_batch(
            "DELETE FROM document_references; DELETE FROM documents; DELETE FROM directories;",
        )
        .map_err(err)?;
        let mut directory_names = HashSet::new();
        let mut document_names = HashSet::new();
        for e in live
            .iter()
            .filter(|e| e.project_id == p.id && e.kind == "directory")
        {
            tx.execute(
                "INSERT INTO directories(id,title,kind,sort_order) VALUES(?1,?2,?3,?4)",
                params![
                    e.id,
                    unique_title(e, &mut directory_names),
                    e.payload["kind"].as_str(),
                    e.payload["sortOrder"].as_i64().unwrap_or(0)
                ],
            )
            .map_err(err)?;
        }
        let docs = live
            .iter()
            .filter(|e| e.project_id == p.id && e.kind == "document")
            .collect::<Vec<_>>();
        for e in &docs {
            for a in &e.assets {
                let source = root()?.join("assets").join(&a.hash);
                let target = path
                    .join("assets")
                    .join(format!("{}.{}", a.id, a.extension));
                if !source.is_file() {
                    return Err("素材缺失，同步稍后重试".into());
                }
                fs::copy(source, target).map_err(err)?;
            }
            tx.execute("INSERT INTO documents(id,title,kind,icon,icon_color,content,directory_id,sort_order,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,datetime(?9 / 1000,'unixepoch'))",params![e.id,unique_title(e,&mut document_names),e.payload["kind"].as_str(),e.payload["icon"].as_str().unwrap_or("file-text"),e.payload["iconColor"].as_str().unwrap_or("#d7d4dc"),e.payload["content"].as_str().unwrap_or(""),e.payload["directoryId"].as_str(),e.payload["sortOrder"].as_i64().unwrap_or(0),e.version.modified_ms]).map_err(err)?;
        }
        // The table was emptied and rebuilt. Only now are absent IDs deletions.
        crate::mcp_service::reviews::prune_checks(&tx)?;
        for e in docs.iter() {
            for id in references(e.payload["content"].as_str().unwrap_or("")) {
                if docs.iter().any(|d| d.id == id) {
                    tx.execute(
                        "INSERT OR IGNORE INTO document_references VALUES(?1,?2)",
                        params![e.id, id],
                    )
                    .map_err(err)?;
                }
            }
        }
        let clock = all
            .iter()
            .filter(|e| e.project_id == p.id)
            .map(|e| e.version.modified_ms)
            .max()
            .unwrap_or(0);
        tx.execute(
            "UPDATE sync_context SET enabled=1,clock=MAX(clock,?1) WHERE id=1",
            [clock],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
    }
    Ok(())
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub address: String,
    pub enabled: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub settings: Settings,
    pub running: bool,
    pub pending: usize,
    pub last_success: Option<i64>,
    pub error: Option<String>,
    pub epoch_changed: bool,
}
fn settings(s: &Store) -> Result<Settings> {
    s.meta("settings")?
        .map(|v| serde_json::from_str(&v).map_err(err))
        .unwrap_or(Ok(Settings::default()))
}
fn validate_address(address: &str) -> Result<String> {
    let url =
        reqwest::Url::parse(address.trim()).map_err(|_| "请输入有效 HTTPS 地址".to_string())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.host_str().is_none()
    {
        return Err("仅支持不含账号、查询参数的 HTTPS 地址".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}
fn client() -> Result<reqwest::blocking::Client> {
    reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(45))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法创建 HTTPS 连接".into())
}
fn request(
    c: &reqwest::blocking::Client,
    cfg: &Settings,
    token: &str,
    method: reqwest::Method,
    path: &str,
) -> reqwest::blocking::RequestBuilder {
    c.request(method, format!("{}{path}", cfg.address))
        .bearer_auth(token)
        .header("x-loreweave-version", VERSION)
}
fn response(
    r: std::result::Result<reqwest::blocking::Response, reqwest::Error>,
) -> Result<reqwest::blocking::Response> {
    let r = r.map_err(|_| "连接失败或超时，请检查服务器和网络".to_string())?;
    if !r.status().is_success() {
        return Err(match r.status().as_u16() {
            401 => "Token 无效或已轮换".into(),
            426 => "版本不兼容，请更新客户端或服务端".into(),
            409 => "服务器状态已变化，请重新连接并对账".into(),
            code => format!("服务器请求失败（{code}）"),
        });
    }
    Ok(r)
}
fn handshake(c: &reqwest::blocking::Client, cfg: &Settings, token: &str) -> Result<Handshake> {
    let h: Handshake =
        response(request(c, cfg, token, reqwest::Method::GET, "/api/v1/handshake").send())?
            .json()
            .map_err(|_| "服务器握手格式无效".to_string())?;
    compatible(&h, VERSION, VERSION)?;
    if (h.server_time - now_ms()).abs() > 300_000 {
        return Err("设备与服务器时间相差超过 5 分钟，请校时后同步".into());
    }
    Ok(h)
}
fn download_assets(
    c: &reqwest::blocking::Client,
    cfg: &Settings,
    token: &str,
    entities: &[Entity],
) -> Result<()> {
    for e in entities {
        e.validate()?;
        for a in &e.assets {
            let target = root()?.join("assets").join(&a.hash);
            if target.is_file() && hash(&fs::read(&target).map_err(err)?) == a.hash {
                continue;
            }
            let r = response(
                request(
                    c,
                    cfg,
                    token,
                    reqwest::Method::GET,
                    &format!("/api/v1/assets/{}", a.hash),
                )
                .send(),
            )?;
            let mut bytes = Vec::new();
            r.take(20 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(err)?;
            if bytes.len() > 20 * 1024 * 1024 || hash(&bytes) != a.hash {
                return Err("下载素材校验失败".into());
            }
            fs::write(&target, bytes).map_err(err)?;
        }
    }
    Ok(())
}
fn sync_inner() -> Result<()> {
    let (cfg, pending, cursor, old_epoch) = {
        let _guard = DATA_LOCK.lock();
        collect()?;
        let s = store()?;
        (
            settings(&s)?,
            s.pending()?,
            s.meta("cursor")?.unwrap_or("0".into()),
            s.meta("remote_epoch")?,
        )
    };
    if !cfg.enabled {
        return Ok(());
    }
    let token = credential()?
        .get_password()
        .map_err(|_| "请重新填写同步 Token".to_string())?;
    let c = client()?;
    let h = handshake(&c, &cfg, &token)?;
    if old_epoch.as_ref().is_some_and(|v| v != &h.epoch)
        || store()?.meta("new_epoch")?.is_some_and(|v| !v.is_empty())
    {
        let _g = DATA_LOCK.lock();
        store()?.set_meta("new_epoch", &h.epoch)?;
        return Err("服务器已恢复备份或更换，请选择重新对账方式".into());
    }
    {
        let _g = DATA_LOCK.lock();
        store()?.set_meta("remote_epoch", &h.epoch)?;
    }
    for batch in pending.chunks(1) {
        for e in batch {
            for a in &e.assets {
                let bytes = fs::read(root()?.join("assets").join(&a.hash)).map_err(err)?;
                response(
                    request(
                        &c,
                        &cfg,
                        &token,
                        reqwest::Method::PUT,
                        &format!("/api/v1/assets/{}", a.hash),
                    )
                    .body(bytes)
                    .send(),
                )?;
            }
        }
        let winners: Vec<Entity> = response(
            request(&c, &cfg, &token, reqwest::Method::POST, "/api/v1/push")
                .json(&Push {
                    epoch: h.epoch.clone(),
                    entities: batch.to_vec(),
                })
                .send(),
        )?
        .json()
        .map_err(err)?;
        download_assets(&c, &cfg, &token, &winners)?;
        let _g = DATA_LOCK.lock();
        collect()?;
        let mut s = store()?;
        for e in &winners {
            s.accept(e, false)?;
        }
        for e in batch {
            s.ack(e)?;
        }
        materialize()?;
    }
    let mut cursor: i64 = cursor.parse().map_err(err)?;
    loop {
        let page: Page = response(
            request(&c, &cfg, &token, reqwest::Method::GET, "/api/v1/pull")
                .query(&[("cursor", cursor.to_string()), ("epoch", h.epoch.clone())])
                .send(),
        )?
        .json()
        .map_err(err)?;
        if page.epoch != h.epoch || page.cursor < cursor || (page.more && page.cursor == cursor) {
            return Err("远端同步游标无效".into());
        }
        download_assets(&c, &cfg, &token, &page.entities)?;
        {
            let _g = DATA_LOCK.lock();
            collect()?;
            let mut s = store()?;
            for e in &page.entities {
                s.accept(e, false)?;
            }
            materialize()?;
            s.set_meta("cursor", &page.cursor.to_string())?;
        }
        cursor = page.cursor;
        if !page.more {
            break;
        }
    }
    {
        let _g = DATA_LOCK.lock();
        store()?.set_meta("last_success", &now_ms().to_string())?;
    }
    Ok(())
}
#[tauri::command]
pub fn cloud_status() -> Result<Status> {
    let _g = DATA_LOCK.lock();
    let s = store()?;
    let mut pending = s.pending()?.len();
    for entry in fs::read_dir(project_store::projects_root()?).map_err(err)? {
        let p = entry.map_err(err)?.path().join("loreweave.sqlite");
        if p.is_file() {
            let c = Connection::open(p).map_err(err)?;
            if let Ok(count) = c.query_row("SELECT COUNT(*) FROM sync_journal", [], |r| {
                r.get::<_, i64>(0)
            }) {
                pending += count as usize;
            }
        }
    }
    Ok(Status {
        settings: settings(&s)?,
        running: sync_running(),
        pending,
        last_success: s.meta("last_success")?.and_then(|v| v.parse().ok()),
        error: LAST_ERROR.lock().map_err(err)?.clone(),
        epoch_changed: s.meta("new_epoch")?.is_some_and(|v| !v.is_empty()),
    })
}
#[tauri::command]
pub fn cloud_configure(mut config: Settings, token: Option<String>) -> Result<Status> {
    if RUNNING.load(Ordering::SeqCst) {
        return Err("请等待本次同步结束后修改配置".into());
    }
    let _g = DATA_LOCK.lock();
    let s = store()?;
    let old = settings(&s)?;
    config.address = if config.address.trim().is_empty() && !config.enabled {
        String::new()
    } else {
        validate_address(&config.address)?
    };
    if let Some(token) = token.filter(|s| !s.is_empty()) {
        if token.len() < 32 || token.contains(char::is_whitespace) {
            return Err("Token 格式无效".into());
        }
        credential()?
            .set_password(&token)
            .map_err(|_| "无法保存到 Windows 凭据管理器".to_string())?;
    }
    if config.enabled {
        credential()?
            .get_password()
            .map_err(|_| "请填写 Token".to_string())?;
    }
    if old.address != config.address && s.meta("remote_epoch")?.is_some() {
        s.set_meta("new_epoch", "address-changed")?;
    }
    s.set_meta("settings", &serde_json::to_string(&config).map_err(err)?)?;
    cloud_status()
}
#[tauri::command]
pub async fn cloud_test(config: Settings, token: Option<String>) -> Result<Handshake> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut cfg = config;
        cfg.address = validate_address(&cfg.address)?;
        let token = token
            .filter(|s| !s.is_empty())
            .map(Ok)
            .unwrap_or_else(|| credential()?.get_password().map_err(err))?;
        handshake(&client()?, &cfg, &token)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn cloud_sync_now() -> Result<Status> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return cloud_status();
    }
    let result = tauri::async_runtime::spawn_blocking(sync_inner)
        .await
        .map_err(err)
        .and_then(|r| r);
    RUNNING.store(false, Ordering::SeqCst);
    *LAST_ERROR.lock().map_err(err)? = result.err();
    cloud_status()
}
#[tauri::command]
pub async fn cloud_history() -> Result<Vec<History>> {
    tauri::async_runtime::spawn_blocking(|| {
        let cfg = {
            let _g = DATA_LOCK.lock();
            settings(&store()?)?
        };
        let token = credential()?.get_password().map_err(err)?;
        let c = client()?;
        handshake(&c, &cfg, &token)?;
        response(request(&c, &cfg, &token, reqwest::Method::GET, "/api/v1/history").send())?
            .json()
            .map_err(err)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
pub async fn cloud_restore(id: String) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let (cfg, epoch) = {
            let _g = DATA_LOCK.lock();
            let s = store()?;
            (settings(&s)?, s.meta("remote_epoch")?.ok_or("请先同步")?)
        };
        let token = credential()?.get_password().map_err(err)?;
        let c = client()?;
        let h = handshake(&c, &cfg, &token)?;
        if h.epoch != epoch {
            return Err("服务器已恢复备份，请先重新对账".into());
        }
        response(
            request(
                &c,
                &cfg,
                &token,
                reqwest::Method::POST,
                &format!("/api/v1/history/{id}/restore"),
            )
            .json(&json!({"epoch":epoch}))
            .send(),
        )?;
        Ok(())
    })
    .await
    .map_err(err)?
}
fn prepare_cloud_reset(s: &mut Store, remote: &[Entity]) -> Result<()> {
    let remote_projects: HashSet<_> = remote.iter().filter(|e| e.kind == "project").map(|e| e.id.as_str()).collect();
    let old = s.all()?;
    s.conn.execute_batch("DELETE FROM entities; DELETE FROM changes; DELETE FROM operations; DELETE FROM outbox;").map_err(err)?;
    // Only absent projects need local placeholders. Existing cloud projects may
    // legitimately retain a zero timestamp from migration.
    for mut e in old.into_iter().filter(|e| e.kind == "project" && !remote_projects.contains(e.id.as_str())) {
        e.deleted = true;
        e.version = Version { modified_ms: 0, counter: 0, device_id: "reset".into() };
        e.operation_id = uuid::Uuid::new_v4().to_string();
        s.accept(&e, false)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn cloud_reconcile(mode: String) -> Result<()> {
    if RUNNING.swap(true, Ordering::SeqCst) {
        return Err("同步正在运行".into());
    }
    let result=tauri::async_runtime::spawn_blocking(move || -> Result<()> {
        if !["cloud","merge"].contains(&mode.as_str()) { return Err("Invalid reconciliation mode".into()); }
        let cfg={let _g=DATA_LOCK.lock();settings(&store()?)?}; let token=credential()?.get_password().map_err(err)?; let c=client()?; let h=handshake(&c,&cfg,&token)?;
        // Download the complete replacement before changing local state.
        let mut remote=vec![]; let mut cursor=0;
        loop { let page:Page=response(request(&c,&cfg,&token,reqwest::Method::GET,"/api/v1/pull").query(&[("cursor",cursor.to_string()),("epoch",h.epoch.clone())]).send())?.json().map_err(err)?; if page.epoch!=h.epoch || (page.more && page.cursor<=cursor) { return Err("远端状态变化，请重试".into()); } download_assets(&c,&cfg,&token,&page.entities)?; cursor=page.cursor; remote.extend(page.entities); if !page.more {break;} }
        let _g=DATA_LOCK.lock(); collect()?; let mut s=store()?;
        let backup=root()?.join(format!("before-reconcile-{}.sqlite",now_ms())); s.snapshot(&backup)?;
        if mode=="cloud" {
            prepare_cloud_reset(&mut s, &remote)?;
        }
        for e in remote { s.accept(&e,false)?; }
        if mode=="merge" { s.enqueue_all()?; }
        materialize()?; s.set_meta("cursor",&cursor.to_string())?; s.set_meta("remote_epoch",&h.epoch)?; s.set_meta("new_epoch","")?;
        Ok(())
    }).await.map_err(err).and_then(|r|r);
    RUNNING.store(false, Ordering::SeqCst);
    result
}

#[cfg(test)]
pub fn exercise_local_replica() {
    let p = project_store::create_project("同步集成测试".into()).unwrap();
    let mut doc =
        project_store::create_document(p.id.clone(), "正文".into(), "body".into(), None).unwrap();
    doc.content=json!({"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"本机"}]}]}).to_string();
    project_store::save_document(p.id.clone(), doc.clone()).unwrap();
    collect().unwrap();
    let key = format!("{}/document/{}", p.id, doc.id);
    let mut s = store().unwrap();
    let original = s.get(&key).unwrap().unwrap();
    // Cloud replacement must accept migrated project metadata with timestamp zero.
    let mut reset = Store::open(&root().unwrap().join("reset-test.sqlite")).unwrap();
    let mut project = s.all().unwrap().into_iter().find(|e| e.kind == "project" && e.id == p.id).unwrap();
    project.version = Version { modified_ms: 0, counter: 0, device_id: "a".into() };
    let mut absent = project.clone();
    absent.id = uuid::Uuid::new_v4().to_string();
    absent.project_id = absent.id.clone();
    absent.operation_id = uuid::Uuid::new_v4().to_string();
    reset.accept(&project, true).unwrap();
    reset.accept(&absent, true).unwrap();
    prepare_cloud_reset(&mut reset, &[project.clone()]).unwrap();
    reset.accept(&project, false).unwrap();
    assert!(!reset.get(&project.key()).unwrap().unwrap().deleted);
    assert!(reset.get(&absent.key()).unwrap().unwrap().deleted);
    assert_eq!(original.payload["content"], doc.content);
    let mut c = project_store::open_database(&p.id).unwrap();
    let before: i64 = c
        .query_row("SELECT COUNT(*) FROM sync_journal", [], |r| r.get(0))
        .unwrap();
    {
        let tx = c.transaction().unwrap();
        tx.execute(
            "UPDATE documents SET title='回滚标题' WHERE id=?1",
            [&doc.id],
        )
        .unwrap();
        tx.rollback().unwrap();
    }
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM sync_journal", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        before
    );
    let previous = crate::mcp::runtime().lock().settings.clone();
    crate::mcp::runtime().lock().settings = crate::mcp::Settings {
        enabled: true,
        projects: [(p.id.clone(), "read".into())].into(),
        ..Default::default()
    };
    let memory = crate::mcp_service::memory::project_library(p.id.clone()).unwrap();
    let rev = project_store::list_documents(p.id.clone()).unwrap()[0].revision.clone();
    crate::mcp_service::memory::save_library(p.id.clone(),memory["revision"].as_str().unwrap().into(),
        json!({"type":"add","draft":{"kind":"summary","text":"本地专属摘要","documentId":doc.id,"sourceRevision":rev}})).unwrap();
    crate::mcp_service::reviews::save_review(p.id.clone(),json!({"type":"add","documentId":doc.id,"sourceRevision":rev,"text":"本地专属批注"})).unwrap();
    let timeline = crate::mcp_service::events::project_timeline(p.id.clone()).unwrap();
    crate::mcp_service::events::save_timeline(p.id.clone(), timeline["revision"].as_str().unwrap().into(),
        json!({"type":"save","event":{"title":"本地专属事件","sources":[{"documentId":doc.id,"sourceRevision":rev}]}})).unwrap();
    let checkpoint = crate::mcp_service::execute("get_changes", &json!({"projectId":p.id})).unwrap();
    let mut remote = original.clone();
    remote.operation_id = uuid::Uuid::new_v4().to_string();
    remote.version.modified_ms += 1;
    remote.version.device_id = "remote".into();
    remote.payload["content"] = json!("远程更新");
    s.accept(&remote, false).unwrap();
    materialize().unwrap();
    let library = crate::mcp_service::memory::project_library(p.id.clone()).unwrap();
    assert_eq!(library["entries"][0]["text"],"本地专属摘要");
    assert_eq!(library["entries"][0]["sourceState"],"stale");
    assert_eq!(crate::mcp_service::memory::stale_memories(p.id.clone(), Some(vec![doc.id.clone()])).unwrap().len(),1);
    assert!(crate::mcp_service::memory::stale_memories(p.id.clone(), Some(vec![])).unwrap().is_empty());
    let board = crate::mcp_service::reviews::project_reviews(p.id.clone()).unwrap();
    assert_eq!(board["threads"][0]["text"],"本地专属批注");
    assert_eq!(board["threads"][0]["stale"],true);
    let timeline = crate::mcp_service::events::project_timeline(p.id.clone()).unwrap();
    assert_eq!(timeline["events"][0]["title"],"本地专属事件");
    assert_eq!(timeline["events"][0]["sources"][0]["state"],"stale");
    assert!(s.all().unwrap().iter().all(|e|!e.payload.to_string().contains("本地专属事件")));
    assert!(s.all().unwrap().iter().all(|e|!e.payload.to_string().contains("本地专属批注")));
    assert!(s.all().unwrap().iter().all(|e|!e.payload.to_string().contains("本地专属摘要")));
    let changes = crate::mcp_service::execute("get_changes", &json!({"projectId":p.id,"cursor":checkpoint["cursor"]})).unwrap();
    crate::mcp::runtime().lock().settings = previous;
    assert_eq!(changes["items"],json!([{"type":"document","id":doc.id,"changes":["updated"]}]));
    assert_eq!(
        project_store::list_documents(p.id.clone()).unwrap()[0].content,
        "远程更新"
    );
    assert_eq!(
        c.query_row("SELECT COUNT(*) FROM sync_journal", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let local=project_store::create_document(p.id.clone(),"本机设定".into(),"setting".into(),None).unwrap();
    collect().unwrap();
    let replica=s.get(&format!("{}/document/{}",p.id,local.id)).unwrap().unwrap();
    assert!(!replica.payload.to_string().contains("测试资料"));
    let mut duplicate = remote.clone();
    duplicate.id = "00000000-0000-4000-8000-000000000000".to_string();
    duplicate.operation_id = uuid::Uuid::new_v4().to_string();
    s.accept(&duplicate, false).unwrap();
    materialize().unwrap();
    let names = project_store::list_documents(p.id.clone())
        .unwrap()
        .into_iter()
        .map(|d| d.title)
        .collect::<HashSet<_>>();
    assert_eq!(names.len(), 3);
    let retained=project_store::list_documents(p.id.clone()).unwrap().into_iter().find(|d|d.id==local.id).unwrap();
    assert_eq!(retained.setting,local.setting);
    // A local save after a remote version gets a strictly greater logical wall clock.
    project_store::save_document(p.id.clone(), doc.clone()).unwrap();
    collect().unwrap();
    let newer = s.get(&key).unwrap().unwrap();
    assert!(newer.version > remote.version);
    assert!(!s.accept(&remote, false).unwrap());
    // Image payloads contain stable IDs, not the absolute local asset path.
    let image =
        project_store::import_image_bytes(p.id.clone(), include_bytes!("../icons/32x32.png").to_vec(), "png".into()).unwrap();
    doc.content=json!({"type":"doc","content":[{"type":"image","attrs":{"assetId":image.id,"src":image.path}}]}).to_string();
    project_store::save_document(p.id.clone(), doc).unwrap();
    collect().unwrap();
    let entity = s.get(&key).unwrap().unwrap();
    assert_eq!(entity.assets.len(), 1);
    assert!(!entity.payload.to_string().contains(&image.path));
    project_store::delete_project(p.id.clone()).unwrap();
    assert!(project_deleted(&p.id).unwrap());
    assert!(!project_store::list_projects()
        .unwrap()
        .iter()
        .any(|item| item.id == p.id));
}

#[cfg(all(test, target_os = "windows"))]
#[test]
fn windows_credential_roundtrip_uses_an_isolated_entry() {
    let name = format!("test-{}", uuid::Uuid::new_v4());
    let entry = keyring::Entry::new("Loreweave-tests", &name).unwrap();
    let value = uuid::Uuid::new_v4().to_string();
    entry.set_password(&value).unwrap();
    let readback = entry.get_password();
    entry.delete_credential().unwrap();
    assert_eq!(readback.unwrap(), value);
    assert!(matches!(entry.get_password(), Err(keyring::Error::NoEntry)));
}
