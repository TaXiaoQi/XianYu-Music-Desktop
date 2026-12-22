// 歌曲自定义背景图：存储与数据库映射统一在共享 core
// （xianyu_core::music::files）；桌面端只解析应用数据根目录。

use std::path::PathBuf;

use tauri::{AppHandle, Manager, State};

use crate::database::DbState;
use crate::error::CommandError;
use crate::security::path_validator;

/// 背景图根目录（Core 会在其下创建 `song_backgrounds` 子目录）。
fn background_store_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("song_backgrounds"))
}

#[tauri::command]
pub fn save_song_background(
    app: AppHandle,
    song_path: String,
    background_path: String,
    db_state: State<'_, DbState>,
) -> Result<String, CommandError> {
    let validated = path_validator::validate_path(&background_path, None)
        .map_err(CommandError::invalid_argument)?;
    if !validated.is_file() {
        return Err(CommandError::not_found("背景图片文件不存在"));
    }
    let root = background_store_root(&app);
    let conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    xianyu_core::music::files::save_song_background(
        &conn,
        &root,
        song_path,
        validated.to_string_lossy().into_owned(),
    )
}

#[tauri::command]
pub fn get_song_background(
    song_path: String,
    db_state: State<'_, DbState>,
) -> Result<Option<String>, CommandError> {
    let conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    xianyu_core::music::files::get_song_background(&conn, song_path)
}

#[tauri::command]
pub fn clear_song_background(
    app: AppHandle,
    song_path: String,
    db_state: State<'_, DbState>,
) -> Result<(), CommandError> {
    let root = background_store_root(&app);
    let conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    xianyu_core::music::files::clear_song_background(&conn, &root, song_path)
}
