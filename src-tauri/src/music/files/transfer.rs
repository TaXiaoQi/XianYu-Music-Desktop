// 文件移动 / 删除 / 目录创建与曲库路径同步：逻辑统一在共享 core
// （xianyu_core::music::files）；桌面端保留“在文件夹中显示”的 OS 适配。

use std::process::Command;

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::security::path_validator;

pub use xianyu_core::music::files::{BatchMoveMusicFilesResult, MovedMusicFilePath};

#[tauri::command]
pub fn batch_move_music_files(
    paths: Vec<String>,
    target_folder: String,
    db_state: State<'_, DbState>,
) -> Result<BatchMoveMusicFilesResult, CommandError> {
    let validated_target = path_validator::validate_path(&target_folder, None)
        .map_err(CommandError::invalid_argument)?;
    if !validated_target.exists() || !validated_target.is_dir() {
        return Err(CommandError::not_found("目标文件夹不存在"));
    }
    let mut conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    let json = xianyu_core::music::files::batch_move_music_files(&mut conn, paths, target_folder)?;
    serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))
}

#[tauri::command]
pub fn move_music_file(
    old_path: String,
    new_path: String,
    db_state: State<'_, DbState>,
) -> Result<(), CommandError> {
    let mut conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    xianyu_core::music::files::move_music_file(&mut conn, old_path, new_path)
}

#[tauri::command]
pub fn show_in_folder(path: String) -> Result<(), CommandError> {
    let validated = path_validator::validate_path(&path, None)
        .map_err(CommandError::invalid_argument)?;
    let path_str = validated.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        Command::new("explorer")
            .args(["/select,", &path_str])
            .spawn()
            .map_err(|e| CommandError::io(format!("Failed to open folder: {}", e)))?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .args(["-R", &path_str])
            .spawn()
            .map_err(|e| CommandError::io(format!("Failed to open folder: {}", e)))?;
    }
    #[cfg(target_os = "linux")]
    {
        if let Some(parent) = validated.parent() {
            Command::new("xdg-open")
                .arg(parent)
                .spawn()
                .map_err(|e| CommandError::io(format!("Failed to open folder: {}", e)))?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn delete_music_file(path: String) -> Result<(), CommandError> {
    xianyu_core::music::files::delete_music_file(path)
}

#[tauri::command]
pub fn delete_folder(path: String) -> Result<(), CommandError> {
    xianyu_core::music::files::delete_folder(path)
}

#[tauri::command]
pub fn create_folder(parent_path: String, folder_name: String) -> Result<String, CommandError> {
    xianyu_core::music::files::create_folder(parent_path, folder_name)
}

#[tauri::command]
pub fn move_file_to_folder(
    source_path: String,
    target_folder: String,
    db_state: State<'_, DbState>,
) -> Result<(), CommandError> {
    let mut conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    xianyu_core::music::files::move_file_to_folder(&mut conn, source_path, target_folder)
}

#[tauri::command]
pub fn is_directory(path: String) -> bool {
    xianyu_core::music::files::is_directory(path)
}
