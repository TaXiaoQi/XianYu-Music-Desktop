// 曲库搜索：双桶（强/弱）排序与拼音折叠统一在共享 core
// （xianyu_core::music::library::search_library_songs）。

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::LibrarySong;

use super::common::run_with_db;

#[tauri::command]
pub async fn search_library_songs(
    query: String,
    limit: Option<usize>,
    db_state: State<'_, DbState>,
) -> Result<Vec<LibrarySong>, CommandError> {
    run_with_db(&db_state, move |conn| {
        xianyu_core::music::library::search_library_songs(conn, query, limit)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(CommandError::from)
}
