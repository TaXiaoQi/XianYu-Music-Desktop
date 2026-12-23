// 远程音乐源同步：扫描/缓存/解析/写库统一在共享 core
// （xianyu_core::music::remote_scanner）；桌面端只保留 Tauri 进度事件与路径适配。

use super::cache;
use super::types::{RemoteSourceCredentials, RemoteSyncProgress, RemoteSyncResult};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager};

/// 同步进度事件名（前端订阅）。
const PROGRESS_EVENT: &str = "remote-sync-progress";

pub(crate) use xianyu_core::music::remote_scanner::song_from_cached_remote_file;

fn publish_sync_progress(
    app: &AppHandle,
    source_id: &str,
    phase: &str,
    current: usize,
    total: usize,
    message: impl Into<String>,
    done: bool,
    failed: bool,
) {
    let payload = RemoteSyncProgress {
        source_id: source_id.to_string(),
        phase: phase.to_string(),
        current,
        total,
        message: message.into(),
        done,
        failed,
    };
    let _ = app.emit(PROGRESS_EVENT, payload);
}

/// 同步一个远程音源：调用 Core 扫描/缓存/解析，并把进度转成 Tauri 事件。
pub(crate) async fn sync_source(
    app: AppHandle,
    db_conn: Arc<Mutex<rusqlite::Connection>>,
    source: RemoteSourceCredentials,
) -> Result<RemoteSyncResult, String> {
    let cache_root = cache::cache_directory(&app)?;
    let covers_dir = crate::music::covers::get_cover_cache_dir(&app);
    let db_path = app
        .path()
        .app_data_dir()
        .map(|dir| dir.join("library.db").to_string_lossy().into_owned())
        .unwrap_or_default();
    let source_id = source.id.clone();

    xianyu_core::music::remote_scanner::sync_source_with_options(
        &cache_root,
        &db_path,
        db_conn,
        source,
        Some(&covers_dir),
        cache::MAX_REMOTE_CACHE_BYTES,
        |phase, current, total, message| {
            let done = phase == "complete";
            let failed = phase == "error";
            publish_sync_progress(
                &app,
                &source_id,
                phase,
                current,
                total,
                message,
                done,
                failed,
            );
        },
    )
    .await
    .map_err(|e| e.to_string())
}
