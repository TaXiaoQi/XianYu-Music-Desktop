// 曲库根目录维护：登记/移除/统计与目录列表统一在共享 core
// （xianyu_core::music::library）；桌面端保留路径安全校验与旧 UNC 别名清理。

use std::path::PathBuf;

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::LibraryFolder;
use crate::music::utils::{legacy_unc_path, normalize_path};
use crate::security::path_validator;

use super::common::run_with_db;

const FOLDER_ACCESS_DENIED_TEXT: &str = "无法访问所选文件夹，请检查路径是否存在以及读取权限";

#[tauri::command]
pub async fn get_library_folders(
    db_state: State<'_, DbState>,
) -> Result<Vec<LibraryFolder>, CommandError> {
    run_with_db(&db_state, |conn| {
        xianyu_core::music::library::get_library_folders(conn).map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn add_library_folder(
    path: String,
    db_state: State<'_, DbState>,
) -> Result<(), CommandError> {
    let validated = path_validator::validate_path(&path, None)
        .map_err(CommandError::invalid_argument)?;
    let normalized = normalize_path(&validated.to_string_lossy());
    let pooled = db_state.conn.clone();

    let outcome = tauri::async_runtime::spawn_blocking(move || -> Result<(), CommandError> {
        let root = PathBuf::from(&normalized);
        if !root.is_dir() || std::fs::read_dir(&root).is_err() {
            return Err(CommandError::not_found(FOLDER_ACCESS_DENIED_TEXT));
        }
        let guard = pooled
            .lock()
            .map_err(|e| CommandError::internal(e.to_string()))?;
        if let Some(alias) = legacy_unc_path(&normalized) {
            guard
                .execute("DELETE FROM library_folders WHERE path = ?1", [alias])
                .map_err(|e| CommandError::internal(e.to_string()))?;
        }
        xianyu_core::music::library::add_library_folder(&guard, normalized)
            .map_err(CommandError::from)
    });
    outcome
        .await
        .map_err(|e| CommandError::internal(e.to_string()))??;
    Ok(())
}

#[tauri::command]
pub async fn remove_library_folder(
    path: String,
    db_state: State<'_, DbState>,
) -> Result<(), CommandError> {
    let validated = path_validator::validate_path(&path, None)
        .map_err(CommandError::invalid_argument)?;
    let normalized = normalize_path(&validated.to_string_lossy());

    run_with_db(&db_state, move |conn| {
        if let Some(alias) = legacy_unc_path(&normalized) {
            if alias != normalized {
                let _ = conn.execute("DELETE FROM library_folders WHERE path = ?1", [alias]);
            }
        }
        xianyu_core::music::library::remove_library_folder(conn, normalized)
            .map(|_| ())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}
