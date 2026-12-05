//! 收藏与最近播放目录视图的命令薄包装。
//!
//! 纯逻辑已迁入共享 core（xianyu_core::statistics），本文件仅保留
//! Tauri 命令薄包装：按路径组织歌手 / 专辑 / 歌单目录以及搜索、
//! 排序、二级筛选的实现全部在 core 内，桌面与移动共用同一口径。

use tauri::State;

use crate::database::DbState;
use xianyu_core::error::CommandError;
use xianyu_core::statistics::{
    get_favorite_album_catalog as core_favorite_albums,
    get_favorite_artist_catalog as core_favorite_artists,
    get_favorite_song_paths_view as core_favorite_songs,
    get_recent_album_catalog as core_recent_albums,
    get_recent_playlist_catalog as core_recent_playlists,
    get_recent_song_paths_view as core_recent_songs,
    PlaylistImportItem, RecentAlbumCatalogItem, RecentHistoryImportEntry,
    RecentPlaylistCatalogItem, SongPathSortMode,
};

/// 把收藏列表归成歌手目录：歌手按出现次数计数，再回查 artists 表补头像。
#[tauri::command]
pub fn get_favorite_artist_catalog(db: State<DbState>, favorite_paths: Vec<String>)
    -> Result<Vec<crate::music::types::ArtistCatalogItem>, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    core_favorite_artists(&conn, favorite_paths).map_err(CommandError::from)
}

/// 把收藏列表归成专辑目录：同键专辑合并计数，首个路径作代表。
#[tauri::command]
pub fn get_favorite_album_catalog(db: State<DbState>, favorite_paths: Vec<String>)
    -> Result<Vec<crate::music::types::AlbumCatalogItem>, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    core_favorite_albums(&conn, favorite_paths).map_err(CommandError::from)
}

/// 把最近播放归成专辑目录，每张专辑只保留最近一次播放的时间与路径。
#[tauri::command]
pub fn get_recent_album_catalog(db: State<DbState>, recent_entries: Vec<RecentHistoryImportEntry>)
    -> Result<Vec<RecentAlbumCatalogItem>, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    core_recent_albums(&conn, recent_entries).map_err(CommandError::from)
}

/// 收藏列表的歌曲路径视图：支持搜索、排序，以及"某歌手 / 某专辑"的二级筛选。
#[tauri::command]
pub fn get_favorite_song_paths_view(db: State<DbState>, favorite_paths: Vec<String>, query: Option<String>,
    sort_mode: SongPathSortMode, detail_filter_type: Option<String>, detail_filter_value: Option<String>,
)
    -> Result<Vec<String>, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    core_favorite_songs(&conn, favorite_paths, query, sort_mode, detail_filter_type, detail_filter_value)
        .map_err(CommandError::from)
}

/// 最近播放的歌曲路径视图：同一路径只留最新时刻，再按搜索与排序输出。
#[tauri::command]
pub fn get_recent_song_paths_view(
    db: State<DbState>, recent_entries: Vec<RecentHistoryImportEntry>,
    query: Option<String>, sort_mode: SongPathSortMode,
)
    -> Result<Vec<String>, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    core_recent_songs(&conn, recent_entries, query, sort_mode).map_err(CommandError::from)
}

/// 歌单目录：用歌单内歌曲的最近播放时间代表歌单的播放时间，
/// 一首都没听过的歌单不出现在结果里。
#[tauri::command]
pub fn get_recent_playlist_catalog(playlists: Vec<PlaylistImportItem>, recent_entries: Vec<RecentHistoryImportEntry>)
    -> Result<Vec<RecentPlaylistCatalogItem>, CommandError> {
    core_recent_playlists(playlists, recent_entries).map_err(CommandError::from)
}
