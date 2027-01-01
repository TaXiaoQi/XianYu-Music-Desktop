// 桌面端存储管理命令薄壳：只把 AppHandle 路径注入共享 Core `storage_manager`，
// 目录统计/去重/安全闸与封面索引联动全部由 Core 执行；IO 扫描放后台阻塞线程池。

use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};
use xianyu_core::music::storage_manager::{
    self, ClearAllResult, ClearResult, StoragePaths, StorageReport, VacuumResult,
};

use crate::database::DbState;
use crate::error::CommandError;

/// 桌面端已确认的精确目录；不存在的分类由 Core 自动忽略（不返回空行）。
/// 刻意不注入系统临时目录根或 app_cache_dir 根目录，避免误碰 WebView 缓存。
fn build_storage_paths(app: &AppHandle) -> Result<StoragePaths, CommandError> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    let stream_dir = crate::player::stream_cache::get_cache_dir_str();
    Ok(StoragePaths {
        stream_cache_dir: if stream_dir.trim().is_empty() {
            None
        } else {
            Some(stream_dir)
        },
        remote_audio_dir: Some(path_string(cache_dir.join("remote-audio"))),
        video_background_dir: Some(path_string(cache_dir.join("video-background"))),
        // 与 crate::music::covers::get_cover_cache_dir 同一目录（不附带建目录副作用）。
        cover_cache_dir: Some(path_string(data_dir.join("covers"))),
        online_images_dir: None,
        artwork_cache_dir: None,
        sheet_cache_dir: None,
        temp_dir: None,
        opened_dir: None,
        snapshot_path: None,
        db_path: Some(path_string(data_dir.join("library.db"))),
    })
}

fn path_string(path: PathBuf) -> String {
    path.to_string_lossy().into_owned()
}

#[tauri::command]
pub async fn storage_report(app: AppHandle) -> Result<StorageReport, CommandError> {
    let paths = build_storage_paths(&app)?;
    tauri::async_runtime::spawn_blocking(move || storage_manager::storage_report(&paths))
        .await
        .map_err(|e| CommandError::internal(e.to_string()))?
}

#[tauri::command]
pub async fn clear_storage_category(
    app: AppHandle,
    category_id: String,
) -> Result<ClearResult, CommandError> {
    let paths = build_storage_paths(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        storage_manager::clear_storage_category(&paths, &category_id)
    })
    .await
    .map_err(|e| CommandError::internal(e.to_string()))?
}

#[tauri::command]
pub async fn clear_all_storage_caches(app: AppHandle) -> Result<ClearAllResult, CommandError> {
    let paths = build_storage_paths(&app)?;
    tauri::async_runtime::spawn_blocking(move || storage_manager::clear_all_storage_caches(&paths))
        .await
        .map_err(|e| CommandError::internal(e.to_string()))?
}

/// 压缩曲库数据库：复用宿主 DbState 连接锁（避免与 App 查询连接争用导致 database is locked）。
#[tauri::command]
pub async fn vacuum_library_db(
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<VacuumResult, CommandError> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::internal(e.to_string()))?
        .join("library.db");
    let conn_arc = db_state.conn.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<VacuumResult, CommandError> {
        let before_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        {
            let conn = conn_arc
                .lock()
                .map_err(|_| CommandError::io("数据库锁异常"))?;
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
            conn.execute_batch("VACUUM;")
                .map_err(|e| CommandError::io(format!("数据库 VACUUM 失败: {e}")))?;
            let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
        let after_bytes = std::fs::metadata(&db_path).map(|m| m.len()).unwrap_or(0);
        Ok(VacuumResult {
            before_bytes,
            after_bytes,
            saved_bytes: before_bytes.saturating_sub(after_bytes),
        })
    })
    .await
    .map_err(|e| CommandError::internal(e.to_string()))?
}
