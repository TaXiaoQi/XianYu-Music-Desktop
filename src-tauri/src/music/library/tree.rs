// 文件夹视图与层级树：查询逻辑统一在共享 core
// （xianyu_core::music::library）；桌面端保留路径安全校验。

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::FolderNode;
use crate::music::utils::normalize_path;
use crate::security::path_validator;

use super::common::run_with_db;
use super::FolderSongSortMode;

#[tauri::command]
pub async fn get_library_song_paths_for_folder_view(
    folder_path: String,
    query: Option<String>,
    sort_mode: FolderSongSortMode,
    db_state: State<'_, DbState>,
) -> Result<Vec<String>, CommandError> {
    let validated = path_validator::validate_path(&folder_path, None)
        .map_err(CommandError::invalid_argument)?;
    let normalized_folder = normalize_path(&validated.to_string_lossy());

    run_with_db(&db_state, move |conn| {
        xianyu_core::music::library::get_library_song_paths_for_folder_view(
            conn,
            normalized_folder,
            query,
            sort_mode,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_library_hierarchy(
    db_state: State<'_, DbState>,
) -> Result<Vec<FolderNode>, CommandError> {
    run_with_db(&db_state, |conn| {
        xianyu_core::music::library::get_library_hierarchy(conn).map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_folder_children(
    folder_path: String,
    db_state: State<'_, DbState>,
) -> Result<Vec<FolderNode>, CommandError> {
    let validated = path_validator::validate_path(&folder_path, None)
        .map_err(CommandError::invalid_argument)?;
    let normalized_folder = normalize_path(&validated.to_string_lossy());

    run_with_db(&db_state, move |conn| {
        xianyu_core::music::library::get_folder_children(conn, normalized_folder)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}
