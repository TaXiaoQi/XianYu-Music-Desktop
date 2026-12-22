// 歌手/专辑目录与目录路径清单：逻辑统一在共享 core
// （xianyu_core::music::library），桌面端只保留 Tauri command 包装。

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::{AlbumCatalogItem, ArtistCatalogItem};

use super::common::run_with_db;

#[tauri::command]
pub async fn get_library_artist_catalog(
    db_state: State<'_, DbState>,
) -> Result<Vec<ArtistCatalogItem>, CommandError> {
    run_with_db(&db_state, |conn| {
        xianyu_core::music::library::get_library_artist_catalog(conn).map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_library_album_catalog(
    db_state: State<'_, DbState>,
) -> Result<Vec<AlbumCatalogItem>, CommandError> {
    run_with_db(&db_state, |conn| {
        xianyu_core::music::library::get_library_album_catalog(conn).map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_library_song_paths_by_artist(
    artist_name: String,
    db_state: State<'_, DbState>,
) -> Result<Vec<String>, CommandError> {
    run_with_db(&db_state, move |conn| {
        xianyu_core::music::library::get_library_song_paths_by_artist(conn, artist_name)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_library_song_paths_by_album(
    album_key: String,
    db_state: State<'_, DbState>,
) -> Result<Vec<String>, CommandError> {
    run_with_db(&db_state, move |conn| {
        xianyu_core::music::library::get_library_song_paths_by_album(conn, album_key)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}
