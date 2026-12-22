//! 音乐扫描入口（桌面适配层）。
//!
//! 扫描/解析/差异/写库/进度节流逻辑统一在共享 core
//! （`xianyu_core::music::scanner`）；本文件只保留 Tauri command 包装、
//! 桌面事件发射（`library-scan-progress` / `library-scan-batch`）与
//! 头像/封面缓存目录适配。

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::{GeneratedFolder, Song};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};
use xianyu_core::music::scanner::{AvatarSaver, ScanProgressSink};

pub use xianyu_core::music::scanner::{
    apply_scan_changes, group_songs_as_generated_folders, parse_song_from_file,
    scan_folder_recursive, split_artist_names as split_into_artist_names, ScanOptions,
};

/// 扫描进度事件通道名（前端按字符串订阅，取值冻结）。
const EVENT_PROGRESS: &str = "library-scan-progress";
/// 扫描增量事件通道名（前端按字符串订阅，取值冻结）。
const EVENT_BATCH: &str = "library-scan-batch";

#[derive(Serialize, Clone)]
#[serde(rename_all = "snake_case")]
struct ScanFrame {
    failed: bool,
    done: bool,
    message: Option<String>,
    folder_total: usize,
    folder_index: usize,
    folder_path: String,
    total: usize,
    current: usize,
    phase: &'static str,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "snake_case")]
struct BatchDelta {
    folder_total: usize,
    folder_index: usize,
    folder_path: String,
    deleted_paths: Vec<String>,
    songs: Vec<Song>,
}

struct TauriScanSink {
    app: AppHandle,
    folder_index: usize,
    folder_total: usize,
}

impl ScanProgressSink for TauriScanSink {
    fn on_progress(
        &self,
        phase: &'static str,
        current: usize,
        total: usize,
        folder_path: &str,
        folder_index: usize,
        folder_total: usize,
        message: Option<String>,
        done: bool,
        failed: bool,
    ) {
        let _ = self.app.emit(
            EVENT_PROGRESS,
            ScanFrame {
                failed,
                done,
                message,
                folder_total,
                folder_index,
                folder_path: folder_path.to_string(),
                total,
                current,
                phase,
            },
        );
    }

    fn on_batch(&self, songs: Vec<Song>, deleted_paths: Vec<String>, folder_path: &str) {
        let _ = self.app.emit(
            EVENT_BATCH,
            BatchDelta {
                folder_total: self.folder_total,
                folder_index: self.folder_index,
                folder_path: folder_path.to_string(),
                deleted_paths,
                songs,
            },
        );
    }
}

struct TauriAvatarSaver {
    cache_dir: PathBuf,
}

impl AvatarSaver for TauriAvatarSaver {
    fn save(&self, bytes: &[u8]) -> Option<String> {
        crate::music::covers::save_artist_avatar_auto(bytes, &self.cache_dir)
    }
}

/// 扫描单个音乐文件夹并入库（兼容既有桌面调用签名）。
pub fn scan_single_directory_internal(
    folder_path: String,
    db_conn: Arc<Mutex<rusqlite::Connection>>,
    app: Option<AppHandle>,
    folder_index: usize,
    folder_total: usize,
    options: ScanOptions,
) -> Result<Vec<Song>, String> {
    let (sink, avatar_saver, cover_cache_dir) = match app.as_ref() {
        Some(handle) => {
            let cache_dir = crate::music::covers::get_cover_cache_dir(handle);
            (
                Some(Arc::new(TauriScanSink {
                    app: handle.clone(),
                    folder_index,
                    folder_total,
                }) as Arc<dyn ScanProgressSink>),
                Some(Arc::new(TauriAvatarSaver {
                    cache_dir: cache_dir.clone(),
                }) as Arc<dyn AvatarSaver>),
                Some(cache_dir),
            )
        }
        None => (None, None, None),
    };

    xianyu_core::music::scanner::scan_single_directory_internal(
        folder_path,
        db_conn,
        sink,
        avatar_saver,
        folder_index,
        folder_total,
        options,
        cover_cache_dir,
    )
    .map_err(|e| e.to_string())
}

/// 扫描单个音乐文件夹并入库。
#[tauri::command]
pub async fn scan_music_folder(
    folder_path: String,
    minimum_duration_seconds: Option<u32>,
    minimum_file_size_bytes: Option<u64>,
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<Vec<Song>, CommandError> {
    let handle = db_state.conn.clone();
    let options = ScanOptions::from_minimum_duration_seconds(minimum_duration_seconds)
        .with_minimum_file_size_bytes(minimum_file_size_bytes);

    let pending = tauri::async_runtime::spawn_blocking(move || {
        scan_single_directory_internal(folder_path, handle, Some(app), 1, 1, options)
    });
    pending
        .await
        .map_err(|error| CommandError::internal(error.to_string()))?
        .map_err(CommandError::from)
}

/// 批量解析音频路径清单并返回解析结果（不写库）。
#[tauri::command]
pub async fn parse_audio_files(
    paths: Vec<String>,
    minimum_duration_seconds: Option<u32>,
    minimum_file_size_bytes: Option<u64>,
) -> Result<Vec<Song>, CommandError> {
    let decoded = tauri::async_runtime::spawn_blocking(move || {
        xianyu_core::music::scanner::parse_audio_files(
            paths,
            minimum_duration_seconds,
            minimum_file_size_bytes,
        )
    })
    .await
    .map_err(|error| CommandError::internal(error.to_string()))?;
    decoded
}

/// 递归收集文件夹内全部支持路径并解析（不写库）。
#[tauri::command]
pub async fn parse_music_folder(
    folder_path: String,
    minimum_duration_seconds: Option<u32>,
    minimum_file_size_bytes: Option<u64>,
) -> Result<Vec<Song>, CommandError> {
    let pending = tauri::async_runtime::spawn_blocking(move || {
        xianyu_core::music::scanner::parse_music_folder(
            folder_path,
            minimum_duration_seconds,
            minimum_file_size_bytes,
        )
    });
    pending
        .await
        .map_err(|error| CommandError::internal(error.to_string()))?
}

/// 扫描并把解析结果按子文件夹组织成播放列表。
#[tauri::command]
pub async fn scan_folder_as_playlists(
    root_path: String,
    minimum_duration_seconds: Option<u32>,
    minimum_file_size_bytes: Option<u64>,
    app: AppHandle,
    db_state: State<'_, DbState>,
) -> Result<Vec<GeneratedFolder>, CommandError> {
    let songs = scan_music_folder(
        root_path,
        minimum_duration_seconds,
        minimum_file_size_bytes,
        app,
        db_state,
    )
    .await?;
    Ok(group_songs_as_generated_folders(songs))
}

/// 查询某文件夹（含子目录）下路径最小的第一首歌。
#[tauri::command]
pub async fn get_folder_first_song(
    folder_path: String,
    db_state: State<'_, DbState>,
) -> Result<Option<String>, CommandError> {
    let handle = db_state.conn.clone();
    let pending = tauri::async_runtime::spawn_blocking(move || {
        let guard = handle
            .lock()
            .map_err(|error| CommandError::internal(error.to_string()))?;
        Ok(xianyu_core::music::scanner::find_first_song_in_folder(
            &guard,
            &folder_path,
        ))
    });
    pending
        .await
        .map_err(|error| CommandError::internal(error.to_string()))?
}
