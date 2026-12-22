// 全库扫描：逐个根目录调用 Core 扫描器（保留桌面端进度事件），
// 扫描完成后从 Core 曲库缓存读取最新列表。

use tauri::{AppHandle, State};

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::scanner::{scan_single_directory_internal, ScanOptions};
use crate::music::types::LibrarySong;

#[tauri::command]
pub async fn scan_library(
    minimum_duration_seconds: Option<u32>,
    minimum_file_size_bytes: Option<u64>,
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<Vec<LibrarySong>, CommandError> {
    let pooled = db_state.conn.clone();
    let scan_opts = ScanOptions::from_minimum_duration_seconds(minimum_duration_seconds)
        .with_minimum_file_size_bytes(minimum_file_size_bytes);

    let outcome = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<LibrarySong>, String> {
        let root_paths: Vec<String> = {
            let guard = pooled.lock().map_err(|e| e.to_string())?;
            xianyu_core::music::library::get_library_folders(&guard)
                .map_err(|e| e.to_string())?
                .into_iter()
                .map(|folder| folder.path)
                .collect()
        };

        let grand_total = root_paths.len();
        for (index, root) in root_paths.into_iter().enumerate() {
            let _ = scan_single_directory_internal(
                root,
                pooled.clone(),
                Some(app.clone()),
                index + 1,
                grand_total.max(1),
                scan_opts.clone(),
            );
        }

        let guard = pooled.lock().map_err(|e| e.to_string())?;
        xianyu_core::music::library::get_library_songs_cached(&guard).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| CommandError::internal(e.to_string()))??;

    Ok(outcome)
}
