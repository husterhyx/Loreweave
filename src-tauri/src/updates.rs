use parking_lot::Mutex;
use serde::Serialize;
use std::time::{Duration, Instant};
use tauri::{ipc::Channel, utils::config::BundleType, AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio_util::sync::CancellationToken;

const DOWNLOAD_ERROR: &str = "下载失败，请检查网络后重试。";
const RELEASE_ERROR: &str = "发布信息已变化或与此安装版不符，请重新检查更新。";
const VERIFY_ERROR: &str = "安装包签名或版本验证失败，已丢弃下载内容。请勿运行未经验证的安装包。";
const MAX_BYTES: u64 = 128 * 1024 * 1024;

// Only the public key is compiled into the application. Never accept a key,
// executable path or download URL from the webview.
pub fn public_key() -> &'static str {
    option_env!("LOREWEAVE_UPDATER_PUBLIC_KEY")
        .unwrap_or("")
        .trim()
}

#[tauri::command]
pub fn can_install_update() -> bool {
    cfg!(all(windows, target_arch = "x86_64", not(debug_assertions)))
        && !public_key().is_empty()
        && matches!(
            tauri::utils::platform::bundle_type(),
            Some(BundleType::Nsis)
        )
}

#[derive(Default)]
pub struct Downloads(Mutex<Download>);

#[derive(Default)]
enum Download {
    #[default]
    Idle,
    Fetching(CancellationToken),
    Ready(Box<Update>, Vec<u8>),
}

#[derive(Serialize, Clone)]
#[serde(tag = "stage", rename_all = "camelCase")]
pub enum Progress {
    Downloading { received: u64, total: Option<u64> },
    Verifying,
}

fn validate_release(update: &Update, expected: &str) -> Result<(), &'static str> {
    // Only stable, canonical Windows releases at this repository's exact asset URL.
    let url = format!("https://github.com/husterhyx/Loreweave/releases/download/v{expected}/Loreweave_{expected}_x64-setup.exe");
    if update.version != expected
        || !expected.bytes().all(|b| b.is_ascii_digit() || b == b'.')
        || update.download_url.as_str() != url
        || update.signature.trim().is_empty()
    {
        return Err(RELEASE_ERROR);
    }
    Ok(())
}

async fn fetch_update(
    app: &AppHandle,
    version: &str,
    progress: Channel<Progress>,
) -> Result<Download, &'static str> {
    let updater = app
        .updater_builder()
        .configure_client(|builder| builder.https_only(true))
        .timeout(Duration::from_secs(25))
        .build()
        .map_err(|_| RELEASE_ERROR)?;
    let update = updater
        .check()
        .await
        .map_err(|_| "无法读取更新清单，请检查网络后重试。")?
        .ok_or(RELEASE_ERROR)?;
    validate_release(&update, version)?;

    // Bound the buffer even if the CDN omits Content-Length. Verify exactly
    // these bytes with Tauri, and keep them in Rust until explicit confirmation.
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .user_agent(concat!("Loreweave/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|_| DOWNLOAD_ERROR)?
        .get(update.download_url.clone())
        .send()
        .await
        .map_err(|_| DOWNLOAD_ERROR)?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(DOWNLOAD_ERROR);
    }
    let total = response.content_length();
    if total.is_some_and(|n| n == 0 || n > MAX_BYTES) {
        return Err(RELEASE_ERROR);
    }
    let mut bytes = Vec::with_capacity(total.unwrap_or_default() as usize);
    let mut next = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|_| DOWNLOAD_ERROR)? {
        let received = bytes.len() as u64 + chunk.len() as u64;
        if received > MAX_BYTES {
            return Err(RELEASE_ERROR);
        }
        bytes.extend_from_slice(&chunk);
        if Instant::now() >= next || Some(received) == total {
            let _ = progress.send(Progress::Downloading { received, total });
            next = Instant::now() + Duration::from_millis(100);
        }
    }
    let _ = progress.send(Progress::Verifying);
    update.verify(&bytes).map_err(|_| VERIFY_ERROR)?;
    Ok(Download::Ready(Box::new(update), bytes))
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, Downloads>,
    version: String,
    progress: Channel<Progress>,
) -> Result<(), &'static str> {
    if !can_install_update() {
        return Err("此版本仅支持手动更新。");
    }
    let token = CancellationToken::new();
    {
        let mut slot = state.0.lock();
        if matches!(*slot, Download::Fetching(_)) {
            return Err("已有更新正在下载。");
        }
        *slot = Download::Fetching(token.clone());
    }
    let result = token
        .run_until_cancelled(fetch_update(&app, &version, progress))
        .await;
    let mut slot = state.0.lock();
    *slot = Download::Idle;
    if token.is_cancelled() {
        return Err("已取消下载。");
    }
    *slot = result.ok_or("已取消下载。")??;
    Ok(())
}

#[tauri::command]
pub fn cancel_update(state: State<'_, Downloads>) {
    if let Download::Fetching(token) = &*state.0.lock() {
        token.cancel();
    }
}

#[tauri::command]
pub async fn install_update(
    state: State<'_, Downloads>,
    version: String,
) -> Result<(), &'static str> {
    let slot = state.0.lock();
    let Download::Ready(update, bytes) = &*slot else {
        return Err("请先下载并验证安装包。");
    };
    validate_release(update, &version)?;
    // Hold the same lock as project and MCP writes through the handoff. Tauri
    // re-verifies the bytes and exits only if launching the installer succeeds.
    let _guard = crate::cloud_sync::DATA_LOCK
        .try_lock()
        .ok_or("项目正在读写，请稍后重试。")?;
    if crate::cloud_sync::sync_running() {
        return Err("请等待云同步结束后再升级。");
    }
    update
        .install(bytes)
        .map_err(|_| "未能启动已验证的安装包，请检查磁盘空间或系统权限后重试。")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use tauri::test::{mock_builder, mock_context, noop_assets};

    fn updater(key: &str) -> tauri_plugin_updater::Updater {
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let plugin = config["plugins"]["updater"].clone();
        assert_eq!(plugin["requireSignedVersion"], true);
        assert_eq!(plugin["windows"]["installMode"], "passive");
        let mut ctx = mock_context(noop_assets());
        ctx.config_mut().plugins.0.insert("updater".into(), plugin);
        mock_builder()
            .plugin(tauri_plugin_updater::Builder::new().pubkey(key).build())
            .build(ctx)
            .unwrap()
            .updater()
            .unwrap()
    }

    #[test]
    fn only_newer_matching_stable_windows_assets_are_accepted() {
        let updater = updater("unused");
        let mut manifest = json!({
            "version": "0.1.0",
            "url": "https://github.com/husterhyx/Loreweave/releases/download/v2.0.2/Loreweave_2.0.2_x64-setup.exe",
            "signature": "fixture",
        });
        // The Tauri mock application is version 0.1.0.
        assert!(updater.restore_update(manifest.clone()).unwrap().is_none());
        manifest["version"] = json!("2.0.2");
        let mut update = updater.restore_update(manifest).unwrap().unwrap();
        validate_release(&update, "2.0.2").unwrap();
        assert!(validate_release(&update, "2.0.3").is_err());
        update.download_url.set_host(Some("example.org")).unwrap();
        assert!(validate_release(&update, "2.0.2").is_err());
        update.version = "2.0.2-beta".into();
        update.download_url = "https://github.com/husterhyx/Loreweave/releases/download/v2.0.2-beta/Loreweave_2.0.2-beta_x64-setup.exe".parse().unwrap();
        assert!(validate_release(&update, "2.0.2-beta").is_err());
    }

    #[test]
    #[ignore = "run after signing the Windows bundle"]
    fn signed_bundle() {
        let dir = std::path::PathBuf::from(std::env::var_os("LOREWEAVE_UPDATE_DIR").unwrap());
        let version = env!("CARGO_PKG_VERSION");
        let mut manifest: Value =
            serde_json::from_slice(&std::fs::read(dir.join("latest.json")).unwrap()).unwrap();
        let mut bytes =
            std::fs::read(dir.join(format!("Loreweave_{version}_x64-setup.exe"))).unwrap();
        let key =
            std::env::var("LOREWEAVE_TEST_PUBLIC_KEY").unwrap_or_else(|_| public_key().to_owned());
        assert!(!key.is_empty());
        let updater = updater(&key);
        let update = updater.restore_update(manifest.clone()).unwrap().unwrap();
        validate_release(&update, version).unwrap();
        update.verify(&bytes).unwrap();
        manifest["version"] = json!("99.0.0");
        let mismatch = updater.restore_update(manifest).unwrap().unwrap();
        assert!(matches!(
            mismatch.verify(&bytes),
            Err(tauri_plugin_updater::Error::SignedVersionMismatch { .. })
        ));
        bytes[0] ^= 1;
        assert!(update.verify(&bytes).is_err());
    }
}
