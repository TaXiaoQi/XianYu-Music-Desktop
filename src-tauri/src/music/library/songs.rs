// 全部歌曲视图：缓存读取与路径清单（过滤/六种排序）统一在共享 core
// （xianyu_core::music::library）。

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::LibrarySong;

use super::common::run_with_db;
use super::LibrarySongSortMode;

#[tauri::command]
pub async fn get_library_songs_cached(
    db_state: State<'_, DbState>,
) -> Result<Vec<LibrarySong>, CommandError> {
    run_with_db(&db_state, |conn| {
        xianyu_core::music::library::get_library_songs_cached(conn).map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}

#[tauri::command]
pub async fn get_library_song_paths_for_all_view(
    query: Option<String>,
    artist_filter: Option<String>,
    album_filter: Option<String>,
    sort_mode: LibrarySongSortMode,
    db_state: State<'_, DbState>,
) -> Result<Vec<String>, CommandError> {
    run_with_db(&db_state, move |conn| {
        xianyu_core::music::library::get_library_song_paths_for_all_view(
            conn,
            query,
            artist_filter,
            album_filter,
            sort_mode,
        )
        .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}
