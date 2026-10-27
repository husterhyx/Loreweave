//! Shared, deterministic protocol and durable replica store. No desktop dependencies.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub type Result<T> = std::result::Result<T, String>;
pub const VERSION: &str = "1.1.0";
pub const CAPABILITIES: &[&str] = &["entities-v1", "assets-sha256", "history", "epoch"];
pub const RETENTION_MS: i64 = 30 * 86400 * 1000;
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn hash(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub fn safe_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}
pub fn valid_hash(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    pub modified_ms: i64,
    pub counter: i64,
    pub device_id: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: String,
    pub hash: String,
    pub extension: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entity {
    pub operation_id: String,
    pub project_id: String,
    pub id: String,
    pub kind: String,
    pub version: Version,
    pub deleted: bool,
    pub payload: Value,
    #[serde(default)]
    pub assets: Vec<Asset>,
}
impl Entity {
    pub fn key(&self) -> String {
        format!("{}/{}/{}", self.project_id, self.kind, self.id)
    }
    fn tombstone(&self) -> Self {
        let mut e = self.clone();
        if e.deleted {
            if e.kind == "document" {
                e.payload["content"] = Value::String(String::new());
            }
            e.assets.clear();
        }
        e
    }
    pub fn validate(&self) -> Result<()> {
        if !safe_id(&self.project_id)
            || !safe_id(&self.id)
            || !safe_id(&self.operation_id)
            || !safe_id(&self.version.device_id)
        {
            return Err("Invalid identifier".into());
        }
        if !["project", "directory", "document"].contains(&self.kind.as_str())
            || self.version.modified_ms < 0
            || self.version.counter < 0
        {
            return Err("Invalid entity version/type".into());
        }
        if self.kind == "project" && self.id != self.project_id {
            return Err("Project identity mismatch".into());
        }
        if !self.payload.is_object() {
            return Err("Invalid payload".into());
        }
        if self.kind == "project" {
            if self.payload["name"]
                .as_str()
                .is_none_or(|v| v.trim().is_empty() || v.chars().count() > 500)
            {
                return Err("Invalid project name".into());
            }
        } else {
            if self.payload["title"]
                .as_str()
                .is_none_or(|v| v.trim().is_empty() || v.chars().count() > 20)
            {
                return Err("Invalid title".into());
            }
            if !["setting", "body", "note", "flag"]
                .contains(&self.payload["kind"].as_str().unwrap_or_default())
            {
                return Err("Invalid document kind".into());
            }
            if self.payload["sortOrder"].as_i64().is_none() {
                return Err("Invalid sort order".into());
            }
        }
        if let Some(id) = self.payload["directoryId"].as_str() {
            if !safe_id(id) {
                return Err("Invalid directory id".into());
            }
        }
        if self.kind == "document" && self.payload["content"].as_str().is_none() {
            return Err("Invalid document content".into());
        }
        for a in &self.assets {
            if !safe_id(&a.id)
                || !valid_hash(&a.hash)
                || !["png", "jpg", "jpeg", "gif", "webp", "avif"].contains(&a.extension.as_str())
            {
                return Err("Invalid asset".into());
            }
        }
        if serde_json::to_vec(self).map_err(err)?.len() > 8 * 1024 * 1024 {
            return Err("Document exceeds 8 MB sync limit".into());
        }
        Ok(())
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Handshake {
    pub server_version: String,
    pub protocol_version: u32,
    pub minimum_client_version: String,
    pub capabilities: Vec<String>,
    pub epoch: String,
    pub server_time: i64,
}
pub fn compatible(h: &Handshake, client: &str, minimum_server: &str) -> Result<()> {
    if h.protocol_version != 1 {
        return Err("同步协议不兼容，请更新客户端或服务端".into());
    }
    if semver::Version::parse(client).map_err(err)?
        < semver::Version::parse(&h.minimum_client_version).map_err(err)?
    {
        return Err("客户端版本过旧，请更新客户端".into());
    }
    if semver::Version::parse(&h.server_version).map_err(err)?
        < semver::Version::parse(minimum_server).map_err(err)?
    {
        return Err("服务端版本过旧，请在 VPS 管理菜单中更新".into());
    }
    if CAPABILITIES
        .iter()
        .any(|c| !h.capabilities.iter().any(|v| v == c))
    {
        return Err("服务端缺少必要同步能力，请更新服务端".into());
    }
    Ok(())
}
#[derive(Serialize, Deserialize)]
pub struct Push {
    pub epoch: String,
    pub entities: Vec<Entity>,
}
#[derive(Serialize, Deserialize)]
pub struct Page {
    pub epoch: String,
    pub cursor: i64,
    pub entities: Vec<Entity>,
    pub more: bool,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub id: String,
    pub saved_at: i64,
    pub entity: Entity,
}

pub struct Store {
    pub conn: Connection,
}
impl Store {
    pub fn open_readonly(path: &Path) -> Result<Self> {
        let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(err)?;
        let schema: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(err)?;
        if schema != 1 {
            return Err("备份数据库版本不受当前程序支持".into());
        }
        Ok(Self { conn })
    }
    pub fn open(path: &Path) -> Result<Self> {
        let conn = Connection::open(path).map_err(err)?;
        let schema: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .map_err(err)?;
        if schema > 1 {
            return Err("同步数据库由更高版本创建，请更新程序后再打开".into());
        }
        conn.busy_timeout(std::time::Duration::from_secs(10))
            .map_err(err)?;
        conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS entities(key TEXT PRIMARY KEY,json TEXT NOT NULL,pending INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE IF NOT EXISTS operations(id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,key TEXT NOT NULL,json TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS history(id TEXT PRIMARY KEY,saved_at INTEGER NOT NULL,json TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,json TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS history_age ON history(saved_at);
            PRAGMA user_version=1;").map_err(err)?;
        let s = Self { conn };
        for key in ["epoch", "device"] {
            if s.meta(key)?.is_none() {
                s.set_meta(key, &uuid::Uuid::new_v4().to_string())?;
            }
        }
        Ok(s)
    }
    pub fn meta(&self, key: &str) -> Result<Option<String>> {
        self.conn
            .query_row("SELECT value FROM meta WHERE key=?1", [key], |r| r.get(0))
            .optional()
            .map_err(err)
    }
    pub fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute("INSERT INTO meta VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key,value]).map_err(err)?;
        Ok(())
    }
    pub fn get(&self, key: &str) -> Result<Option<Entity>> {
        self.conn
            .query_row("SELECT json FROM entities WHERE key=?1", [key], |r| {
                r.get::<_, String>(0)
            })
            .optional()
            .map_err(err)?
            .map(|s| serde_json::from_str(&s).map_err(err))
            .transpose()
    }
    pub fn all(&self) -> Result<Vec<Entity>> {
        self.read_entities("SELECT json FROM entities ORDER BY key")
    }
    pub fn pending(&self) -> Result<Vec<Entity>> {
        self.read_entities("SELECT json FROM outbox ORDER BY seq")
    }
    pub fn enqueue_all(&self) -> Result<()> {
        self.conn.execute("INSERT OR IGNORE INTO outbox(id,json) SELECT json_extract(json,'$.operationId'),json FROM entities",[]).map_err(err)?;
        Ok(())
    }
    fn read_entities(&self, sql: &str) -> Result<Vec<Entity>> {
        let mut q = self.conn.prepare(sql).map_err(err)?;
        let rows = q.query_map([], |r| r.get::<_, String>(0)).map_err(err)?;
        rows.map(|s| serde_json::from_str(&s.map_err(err)?).map_err(err))
            .collect()
    }
    pub fn ack(&self, e: &Entity) -> Result<()> {
        // Never acknowledge a newer edit made while the request was in flight.
        self.conn
            .execute("DELETE FROM outbox WHERE id=?1", [&e.operation_id])
            .map_err(err)?;
        self.conn.execute("UPDATE entities SET pending=0 WHERE key=?1 AND json_extract(json,'$.operationId')=?2", params![e.key(),e.operation_id]).map_err(err)?;
        Ok(())
    }
    pub fn next_version(&self) -> Result<Version> {
        let wall = now_ms();
        let previous: i64 = self
            .meta("clock")?
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let counter: i64 = self
            .meta("counter")?
            .and_then(|v| v.parse().ok())
            .unwrap_or(0)
            + 1;
        self.set_meta("clock", &wall.max(previous + 1).to_string())?;
        self.set_meta("counter", &counter.to_string())?;
        Ok(Version {
            modified_ms: wall.max(previous + 1),
            counter,
            device_id: self.meta("device")?.unwrap(),
        })
    }
    pub fn accept(&mut self, e: &Entity, pending: bool) -> Result<bool> {
        let changed = self.accept_inner(e, pending)?;
        {
            // Cascades are deterministic operations so out-of-order/offline descendants
            // cannot retain hidden document bodies indefinitely after a parent deletion.
            let all = self.all()?;
            for child in all.iter().filter(|c| !c.deleted && c.kind != "project") {
                let ancestor = all
                    .iter()
                    .filter(|p| {
                        p.deleted
                            && p.project_id == child.project_id
                            && (p.kind == "project"
                                || (p.kind == "directory"
                                    && child.payload["directoryId"].as_str() == Some(&p.id)))
                    })
                    .max_by(|a, b| a.version.cmp(&b.version));
                if let Some(parent) = ancestor.filter(|p| p.version >= child.version) {
                    let mut deletion = child.clone();
                    deletion.deleted = true;
                    deletion.version = parent.version.clone();
                    deletion.operation_id = hash(
                        format!(
                            "cascade:{}:{}:{}",
                            parent.operation_id,
                            child.key(),
                            child.operation_id
                        )
                        .as_bytes(),
                    );
                    self.accept_inner(&deletion, pending)?;
                }
            }
        }
        Ok(changed)
    }
    fn accept_inner(&mut self, e: &Entity, pending: bool) -> Result<bool> {
        e.validate()?;
        let raw = serde_json::to_string(e).map_err(err)?;
        let canonical = serde_json::to_string(&e.tombstone()).map_err(err)?;
        let fingerprint = hash(canonical.as_bytes());
        let tx = self.conn.transaction().map_err(err)?;
        let seen: Option<String> = tx
            .query_row(
                "SELECT fingerprint FROM operations WHERE id=?1",
                [&e.operation_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        if let Some(previous) = seen {
            return if previous == fingerprint {
                Ok(false)
            } else {
                Err("Operation ID reused with different content".into())
            };
        }
        let old: Option<String> = tx
            .query_row("SELECT json FROM entities WHERE key=?1", [e.key()], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        let wins = match old.as_ref() {
            Some(s) => {
                let previous: Entity = serde_json::from_str(s).map_err(err)?;
                (&e.version, &e.operation_id) > (&previous.version, &previous.operation_id)
            }
            None => true,
        };
        let saved_at = now_ms();
        // Retain both rejected versions and replaced versions. Replays are deduplicated above.
        let history = if wins { old.as_ref() } else { Some(&raw) };
        if let Some(s) = history {
            let previous: Entity = serde_json::from_str(s).map_err(err)?;
            tx.execute(
                "INSERT OR IGNORE INTO history VALUES(?1,?2,?3)",
                params![previous.operation_id, saved_at, s],
            )
            .map_err(err)?;
        }
        if e.deleted {
            tx.execute(
                "INSERT OR IGNORE INTO history VALUES(?1,?2,?3)",
                params![e.operation_id, saved_at, raw],
            )
            .map_err(err)?;
        }
        if wins {
            tx.execute("INSERT INTO entities VALUES(?1,?2,?3) ON CONFLICT(key) DO UPDATE SET json=excluded.json,pending=excluded.pending", params![e.key(),canonical,pending]).map_err(err)?;
            tx.execute("INSERT INTO changes(key,json) VALUES(?1,'{}')", [e.key()])
                .map_err(err)?;
        }
        if pending {
            tx.execute(
                "INSERT INTO outbox(id,json) VALUES(?1,?2)",
                params![e.operation_id, raw],
            )
            .map_err(err)?;
        }
        tx.execute("INSERT INTO meta VALUES('clock',?1) ON CONFLICT(key) DO UPDATE SET value=CAST(MAX(CAST(value AS INTEGER),CAST(excluded.value AS INTEGER)) AS TEXT)",[e.version.modified_ms.to_string()]).map_err(err)?;
        tx.execute(
            "INSERT INTO operations VALUES(?1,?2)",
            params![e.operation_id, fingerprint],
        )
        .map_err(err)?;
        tx.execute(
            "DELETE FROM history WHERE saved_at<?1",
            [saved_at - RETENTION_MS],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(wins)
    }
    pub fn page(&self, cursor: i64, limit: usize) -> Result<Page> {
        let mut q = self.conn.prepare("SELECT c.seq,e.json FROM changes c JOIN entities e ON e.key=c.key WHERE c.seq>?1 ORDER BY c.seq LIMIT ?2").map_err(err)?;
        let rows = q
            .query_map(params![cursor, limit as i64 + 1], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
            })
            .map_err(err)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(err)?;
        let mut more = rows.len() > limit;
        let mut next = cursor;
        let mut entities = Vec::new();
        let mut bytes = 0;
        for (seq, s) in rows.into_iter().take(limit) {
            if !entities.is_empty() && bytes + s.len() > 16 * 1024 * 1024 {
                more = true;
                break;
            }
            bytes += s.len();
            next = seq;
            entities.push(serde_json::from_str(&s).map_err(err)?);
        }
        Ok(Page {
            epoch: self.meta("epoch")?.unwrap(),
            cursor: next,
            entities,
            more,
        })
    }
    pub fn history(&self) -> Result<Vec<History>> {
        let mut q = self.conn.prepare("SELECT id,saved_at,json FROM history WHERE saved_at>=?1 ORDER BY saved_at DESC LIMIT 1000").map_err(err)?;
        let rows = q
            .query_map([now_ms() - RETENTION_MS], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(err)?;
        rows.map(|r| {
            let (id, saved_at, s) = r.map_err(err)?;
            Ok(History {
                id,
                saved_at,
                entity: serde_json::from_str(&s).map_err(err)?,
            })
        })
        .collect()
    }
    pub fn history_entity(&self, id: &str) -> Result<Entity> {
        let s: String = self
            .conn
            .query_row(
                "SELECT json FROM history WHERE id=?1 AND saved_at>=?2",
                params![id, now_ms() - RETENTION_MS],
                |r| r.get(0),
            )
            .map_err(err)?;
        serde_json::from_str(&s).map_err(err)
    }
    pub fn snapshot(&self, destination: &Path) -> Result<()> {
        let mut target = Connection::open(destination).map_err(err)?;
        let backup = rusqlite::backup::Backup::new(&self.conn, &mut target).map_err(err)?;
        backup
            .run_to_completion(128, std::time::Duration::from_millis(5), None)
            .map_err(err)
    }
}

/// Materialized hierarchy is a deterministic projection, never a fresh edit.
pub fn visible(entities: &[Entity]) -> Vec<Entity> {
    let mut map: BTreeMap<String, Entity> = entities.iter().map(|e| (e.key(), e.clone())).collect();
    let mut children = entities.to_vec();
    children.sort_by(|a, b| b.version.cmp(&a.version));
    for e in children
        .iter()
        .filter(|e| !e.deleted && e.kind != "project")
    {
        let mut ancestors = vec![format!("{}/project/{}", e.project_id, e.project_id)];
        if let Some(d) = e.payload["directoryId"].as_str() {
            ancestors.push(format!("{}/directory/{}", e.project_id, d));
        }
        if ancestors.iter().any(|k| {
            map.get(k)
                .is_none_or(|p| p.deleted && p.version >= e.version)
        }) {
            continue;
        }
        for key in ancestors {
            if let Some(p) = map.get_mut(&key) {
                if p.deleted {
                    p.deleted = false;
                    p.version = e.version.clone();
                }
            }
        }
    }
    let snapshot = map.clone();
    map.retain(|_, e| {
        if e.deleted {
            return false;
        }
        if e.kind == "project" {
            return true;
        }
        if snapshot
            .get(&format!("{}/project/{}", e.project_id, e.project_id))
            .is_none_or(|p| p.deleted)
        {
            return false;
        }
        if let Some(d) = e.payload["directoryId"].as_str() {
            if snapshot
                .get(&format!("{}/directory/{}", e.project_id, d))
                .is_none_or(|p| p.deleted)
            {
                return false;
            }
        }
        // A promoted parent must not revive children older than the original deletion.
        for p in entities.iter().filter(|p| {
            p.project_id == e.project_id
                && p.deleted
                && (p.kind == "project"
                    || (p.kind == "directory" && e.payload["directoryId"].as_str() == Some(&p.id)))
        }) {
            if p.version >= e.version {
                return false;
            }
        }
        true
    });
    map.into_values().collect()
}
