use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Path, Query, Request, State},
    http::StatusCode,
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use clap::{Parser, Subcommand};
use loreweave_sync_core::*;
use serde::Deserialize;
use std::{
    fs,
    path::{Path as FsPath, PathBuf},
    sync::{Arc, Mutex},
};
use subtle::ConstantTimeEq;

#[derive(Parser)]
#[command(version)]
struct Args {
    #[arg(
        long,
        env = "LOREWEAVE_DATA_DIR",
        default_value = "/var/lib/loreweave-sync"
    )]
    data_dir: PathBuf,
    #[command(subcommand)]
    command: Command,
}
#[derive(Subcommand)]
enum Command {
    Serve {
        #[arg(long, env = "LOREWEAVE_LISTEN", default_value = "127.0.0.1:32110")]
        listen: String,
        #[arg(long, env = "LOREWEAVE_TOKEN_HASH_FILE")]
        token_hash_file: PathBuf,
    },
    Backup {
        destination: PathBuf,
    },
    Verify,
    NewEpoch,
    Metadata,
}
#[derive(Clone)]
struct App {
    store: Arc<Mutex<Store>>,
    root: PathBuf,
    token_hash: String,
}
#[derive(Debug)]
struct ApiError(StatusCode, String);
impl From<String> for ApiError {
    fn from(s: String) -> Self {
        Self(StatusCode::BAD_REQUEST, s)
    }
}
impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({"error":self.1}))).into_response()
    }
}
type Api<T> = std::result::Result<T, ApiError>;
fn lock(app: &App) -> Api<std::sync::MutexGuard<'_, Store>> {
    app.store.lock().map_err(|_| {
        ApiError(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Storage unavailable".into(),
        )
    })
}

async fn auth(State(app): State<App>, req: Request, next: Next) -> Response {
    let token = req
        .headers()
        .get("authorization")
        .and_then(|s| s.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .unwrap_or("");
    if token.is_empty()
        || !bool::from(
            hash(token.as_bytes())
                .as_bytes()
                .ct_eq(app.token_hash.as_bytes()),
        )
    {
        return ApiError(StatusCode::UNAUTHORIZED, "Token 无效或已轮换".into()).into_response();
    }
    let client = req
        .headers()
        .get("x-loreweave-version")
        .and_then(|s| s.to_str().ok())
        .unwrap_or("");
    let h = Handshake {
        server_version: VERSION.into(),
        protocol_version: 1,
        minimum_client_version: VERSION.into(),
        capabilities: CAPABILITIES.iter().map(|s| s.to_string()).collect(),
        epoch: String::new(),
        server_time: now_ms(),
    };
    if let Err(e) = compatible(&h, client, VERSION) {
        return ApiError(StatusCode::UPGRADE_REQUIRED, e).into_response();
    }
    next.run(req).await
}
async fn handshake(State(app): State<App>) -> Api<Json<Handshake>> {
    Ok(Json(Handshake {
        server_version: VERSION.into(),
        protocol_version: 1,
        minimum_client_version: VERSION.into(),
        capabilities: CAPABILITIES.iter().map(|s| s.to_string()).collect(),
        epoch: lock(&app)?.meta("epoch")?.unwrap(),
        server_time: now_ms(),
    }))
}
fn check_epoch(s: &Store, epoch: &str) -> Api<()> {
    if s.meta("epoch")?.as_deref() != Some(epoch) {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "服务器已恢复备份，请重新对账".into(),
        ));
    }
    Ok(())
}
async fn push(State(app): State<App>, Json(push): Json<Push>) -> Api<Json<Vec<Entity>>> {
    if push.entities.len() > 100 {
        return Err("Batch exceeds 100 entities".to_string().into());
    }
    let mut s = lock(&app)?;
    check_epoch(&s, &push.epoch)?;
    for e in &push.entities {
        e.validate()?;
        if e.version.modified_ms > now_ms() + 300_000 {
            return Err("修改时间超前，请校准设备时间".to_string().into());
        }
        for a in &e.assets {
            if !app.root.join("assets").join(&a.hash).is_file() {
                return Err("素材尚未上传".to_string().into());
            }
        }
    }
    let mut winners = Vec::new();
    for e in push.entities {
        s.accept(&e, false)?;
        winners.push(s.get(&e.key())?.unwrap());
    }
    Ok(Json(winners))
}
#[derive(Deserialize)]
struct Pull {
    #[serde(default)]
    cursor: i64,
    epoch: String,
}
async fn pull(State(app): State<App>, Query(q): Query<Pull>) -> Api<Json<Page>> {
    let s = lock(&app)?;
    check_epoch(&s, &q.epoch)?;
    if q.cursor < 0 {
        return Err("Invalid cursor".to_string().into());
    }
    Ok(Json(s.page(q.cursor, 100)?))
}
async fn upload(
    State(app): State<App>,
    Path(digest): Path<String>,
    bytes: Bytes,
) -> Api<StatusCode> {
    if !valid_hash(&digest)
        || hash(&bytes) != digest
        || bytes.is_empty()
        || bytes.len() > 20 * 1024 * 1024
    {
        return Err("素材校验失败".to_string().into());
    }
    let _guard = lock(&app)?;
    let target = app.root.join("assets").join(&digest);
    if !target.exists() {
        let temp = app
            .root
            .join("assets")
            .join(format!("{}.tmp", uuid::Uuid::new_v4()));
        fs::write(&temp, bytes).map_err(err)?;
        fs::rename(temp, target).map_err(err)?;
    }
    Ok(StatusCode::NO_CONTENT)
}
async fn asset(State(app): State<App>, Path(digest): Path<String>) -> Api<impl IntoResponse> {
    if !valid_hash(&digest) {
        return Err("Invalid asset hash".to_string().into());
    }
    let bytes = fs::read(app.root.join("assets").join(digest))
        .map_err(|_| ApiError(StatusCode::NOT_FOUND, "素材不存在".into()))?;
    Ok((
        [
            ("content-type", "application/octet-stream"),
            ("cache-control", "private, max-age=31536000, immutable"),
        ],
        bytes,
    ))
}
async fn history(State(app): State<App>) -> Api<Json<Vec<History>>> {
    Ok(Json(lock(&app)?.history()?))
}
#[derive(Deserialize)]
struct Restore {
    epoch: String,
}
async fn restore(
    State(app): State<App>,
    Path(id): Path<String>,
    Json(req): Json<Restore>,
) -> Api<Json<Entity>> {
    let mut s = lock(&app)?;
    check_epoch(&s, &req.epoch)?;
    let mut e = s.history_entity(&id)?;
    e.deleted = false;
    e.version = s.next_version()?;
    e.operation_id = uuid::Uuid::new_v4().to_string();
    s.accept(&e, false)?;
    if e.kind == "project" || e.kind == "directory" {
        // Directory deletion emits child tombstones; restore the most recent retained child payloads.
        let histories = s.history()?;
        for child in s.all()?.into_iter().filter(|c| {
            c.deleted
                && c.project_id == e.project_id
                && c.kind != "project"
                && (e.kind == "project" || c.payload["directoryId"].as_str() == Some(&e.id))
        }) {
            if let Some(h) = histories.iter().find(|h| {
                h.entity.key() == child.key()
                    && (h.entity.kind != "document"
                        || h.entity.payload["content"]
                            .as_str()
                            .is_some_and(|s| !s.is_empty()))
            }) {
                let mut child = h.entity.clone();
                child.deleted = false;
                child.version = s.next_version()?;
                child.operation_id = uuid::Uuid::new_v4().to_string();
                s.accept(&child, false)?;
            }
        }
    }
    Ok(Json(e))
}
fn router(app: App) -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .merge(
            Router::new()
                .route("/api/v1/handshake", get(handshake))
                .route("/api/v1/push", post(push))
                .route("/api/v1/pull", get(pull))
                .route("/api/v1/assets/{hash}", put(upload).get(asset))
                .route("/api/v1/history", get(history))
                .route("/api/v1/history/{id}/restore", post(restore))
                .route_layer(middleware::from_fn_with_state(app.clone(), auth)),
        )
        .layer(DefaultBodyLimit::max(24 * 1024 * 1024))
        .with_state(app)
}
fn copy_assets(source: &FsPath, dest: &FsPath) -> Result<()> {
    fs::create_dir_all(dest).map_err(err)?;
    for entry in fs::read_dir(source).map_err(err)? {
        let entry = entry.map_err(err)?;
        let name = entry.file_name();
        if valid_hash(&name.to_string_lossy()) {
            fs::copy(entry.path(), dest.join(name)).map_err(err)?;
        }
    }
    Ok(())
}
#[tokio::main]
async fn main() -> Result<()> {
    let args = Args::parse();
    if matches!(args.command, Command::Metadata) {
        println!(
            "{}",
            serde_json::json!({"version":VERSION,"protocolVersion":1,"minimumClientVersion":VERSION})
        );
        return Ok(());
    }
    fs::create_dir_all(args.data_dir.join("assets")).map_err(err)?;
    let lease = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(args.data_dir.join("service.lock"))
        .map_err(err)?;
    fs2::FileExt::try_lock_exclusive(&lease)
        .map_err(|_| "服务正在运行，请先停止服务再维护".to_string())?;
    let store = if matches!(args.command, Command::Verify) {
        Store::open_readonly(&args.data_dir.join("sync.sqlite"))?
    } else {
        Store::open(&args.data_dir.join("sync.sqlite"))?
    };
    match args.command {
        Command::Serve {
            listen,
            token_hash_file,
        } => {
            let address: std::net::SocketAddr = listen.parse().map_err(err)?;
            if !address.ip().is_loopback() {
                return Err("服务必须监听本机，由 HTTPS 反向代理公开".into());
            }
            let token_hash = fs::read_to_string(token_hash_file)
                .map_err(err)?
                .trim()
                .to_string();
            if !valid_hash(&token_hash) {
                return Err("Invalid token digest".into());
            }
            let app = App {
                store: Arc::new(Mutex::new(store)),
                root: args.data_dir,
                token_hash,
            };
            let listener = tokio::net::TcpListener::bind(address).await.map_err(err)?;
            axum::serve(listener, router(app))
                .with_graceful_shutdown(async {
                    let _ = tokio::signal::ctrl_c().await;
                })
                .await
                .map_err(err)?;
        }
        Command::Backup { destination } => {
            if destination.exists() {
                return Err("备份目标已存在".into());
            }
            fs::create_dir_all(&destination).map_err(err)?;
            store.snapshot(&destination.join("sync.sqlite"))?;
            copy_assets(&args.data_dir.join("assets"), &destination.join("assets"))?;
            let mut checksums = BTreeMap::new();
            checksums.insert(
                "sync.sqlite".to_string(),
                hash(&fs::read(destination.join("sync.sqlite")).map_err(err)?),
            );
            for a in fs::read_dir(destination.join("assets")).map_err(err)? {
                let a = a.map_err(err)?;
                checksums.insert(
                    format!("assets/{}", a.file_name().to_string_lossy()),
                    hash(&fs::read(a.path()).map_err(err)?),
                );
            }
            fs::write(destination.join("manifest.json"),serde_json::to_vec_pretty(&serde_json::json!({"format":"loreweave-sync-backup","version":VERSION,"createdAt":now_ms(),"checksums":checksums})).map_err(err)?).map_err(err)?;
        }
        Command::Verify => {
            let integrity: String = store
                .conn
                .query_row("PRAGMA integrity_check", [], |r| r.get(0))
                .map_err(err)?;
            if integrity != "ok" {
                return Err(integrity);
            }
            for e in store
                .all()?
                .into_iter()
                .chain(store.history()?.into_iter().map(|h| h.entity))
            {
                e.validate()?;
                for a in e.assets {
                    let bytes =
                        fs::read(args.data_dir.join("assets").join(&a.hash)).map_err(err)?;
                    if hash(&bytes) != a.hash {
                        return Err("素材校验失败".into());
                    }
                }
            }
        }
        Command::NewEpoch => store.set_meta("epoch", &uuid::Uuid::new_v4().to_string())?,
        Command::Metadata => unreachable!(),
    }
    Ok(())
}
use std::collections::BTreeMap;

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    fn setup() -> (tempfile::TempDir, App) {
        let d = tempfile::tempdir().unwrap();
        fs::create_dir(d.path().join("assets")).unwrap();
        let app = App {
            store: Arc::new(Mutex::new(
                Store::open(&d.path().join("sync.sqlite")).unwrap(),
            )),
            root: d.path().into(),
            token_hash: hash(b"test-token"),
        };
        (d, app)
    }
    fn req(method: &str, url: &str, body: Value) -> Request {
        Request::builder()
            .method(method)
            .uri(url)
            .header("authorization", "Bearer test-token")
            .header("x-loreweave-version", "1.1.1")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    }
    use serde_json::{json, Value};
    #[tokio::test]
    async fn rejects_authentication_and_incompatible_client_before_writes() {
        let (_d, app) = setup();
        let router = router(app.clone());
        let mut r = req("GET", "/api/v1/handshake", json!(null));
        r.headers_mut().remove("authorization");
        assert_eq!(router.clone().oneshot(r).await.unwrap().status(), 401);
        let mut r = req("POST", "/api/v1/push", json!({}));
        r.headers_mut()
            .insert("x-loreweave-version", "1.0.0".parse().unwrap());
        assert_eq!(router.oneshot(r).await.unwrap().status(), 426);
        assert!(lock(&app).unwrap().all().unwrap().is_empty());
    }
    #[tokio::test]
    async fn push_retry_pull_history_restore_and_epoch_guard() {
        let (_d, app) = setup();
        let router = router(app.clone());
        let epoch = lock(&app).unwrap().meta("epoch").unwrap().unwrap();
        let mut e = Entity {
            operation_id: "op1".into(),
            project_id: "p".into(),
            id: "doc".into(),
            kind: "document".into(),
            version: Version {
                modified_ms: 1,
                counter: 0,
                device_id: "a".into(),
            },
            deleted: false,
            payload: json!({"title":"chapter","kind":"body","sortOrder":0,"content":"old"}),
            assets: vec![],
        };
        for _ in 0..2 {
            let r = router
                .clone()
                .oneshot(req(
                    "POST",
                    "/api/v1/push",
                    json!({"epoch":epoch,"entities":[e]}),
                ))
                .await
                .unwrap();
            assert_eq!(r.status(), 200);
        }
        e.operation_id = "op2".into();
        e.version.modified_ms = 2;
        e.payload["content"] = json!("new");
        assert_eq!(
            router
                .clone()
                .oneshot(req(
                    "POST",
                    "/api/v1/push",
                    json!({"epoch":epoch,"entities":[e]})
                ))
                .await
                .unwrap()
                .status(),
            200
        );
        let r = router
            .clone()
            .oneshot(req(
                "GET",
                &format!("/api/v1/pull?cursor=0&epoch={epoch}"),
                json!(null),
            ))
            .await
            .unwrap();
        let page: Page =
            serde_json::from_slice(&r.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(page.cursor, 2);
        assert_eq!(
            router
                .clone()
                .oneshot(req(
                    "POST",
                    "/api/v1/history/op1/restore",
                    json!({"epoch":epoch})
                ))
                .await
                .unwrap()
                .status(),
            200
        );
        assert_eq!(
            lock(&app).unwrap().get(&e.key()).unwrap().unwrap().payload["content"],
            "old"
        );
        lock(&app)
            .unwrap()
            .set_meta("epoch", "replacement")
            .unwrap();
        assert_eq!(
            router
                .oneshot(req(
                    "POST",
                    "/api/v1/push",
                    json!({"epoch":epoch,"entities":[e]})
                ))
                .await
                .unwrap()
                .status(),
            409
        );
    }
    #[tokio::test]
    async fn assets_are_verified_and_missing_assets_prevent_document_commit() {
        let (_d, app) = setup();
        let router = router(app.clone());
        let epoch = lock(&app).unwrap().meta("epoch").unwrap().unwrap();
        let digest = hash(b"image");
        let make = |bytes: &'static str| {
            Request::builder()
                .method("PUT")
                .uri(format!("/api/v1/assets/{digest}"))
                .header("authorization", "Bearer test-token")
                .header("x-loreweave-version", "1.1.0")
                .body(Body::from(bytes))
                .unwrap()
        };
        assert_eq!(
            router.clone().oneshot(make("bad")).await.unwrap().status(),
            400
        );
        let e = Entity {
            operation_id: "op".into(),
            project_id: "p".into(),
            id: "doc".into(),
            kind: "document".into(),
            version: Version {
                modified_ms: 1,
                counter: 0,
                device_id: "a".into(),
            },
            deleted: false,
            payload: json!({"title":"chapter","kind":"body","sortOrder":0,"content":"image"}),
            assets: vec![Asset {
                id: "image".into(),
                hash: digest.clone(),
                extension: "png".into(),
            }],
        };
        assert_eq!(
            router
                .clone()
                .oneshot(req(
                    "POST",
                    "/api/v1/push",
                    json!({"epoch":epoch,"entities":[e]})
                ))
                .await
                .unwrap()
                .status(),
            400
        );
        assert!(lock(&app).unwrap().all().unwrap().is_empty());
        assert_eq!(
            router
                .clone()
                .oneshot(make("image"))
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            router
                .oneshot(req(
                    "POST",
                    "/api/v1/push",
                    json!({"epoch":epoch,"entities":[e]})
                ))
                .await
                .unwrap()
                .status(),
            200
        );
    }
}
