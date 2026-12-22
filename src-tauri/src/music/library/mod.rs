// 曲库查询入口（桌面 Tauri command 适配层）。
// 查询/目录/层级/扫描/移除逻辑统一在共享 core（xianyu_core::music::library*），
// 本模块只保留 Tauri 命令包装与桌面路径安全校验。

mod catalog;
mod common;
mod folders;
mod removal;
mod scan;
mod search;
mod songs;
mod tree;

// 排序模式 wire 枚举：直接复用 Core，避免手写两份。
pub use xianyu_core::music::library::{FolderSongSortMode, LibrarySongSortMode};

pub use catalog::{
    get_library_album_catalog, get_library_artist_catalog, get_library_song_paths_by_album,
    get_library_song_paths_by_artist,
};
pub use folders::{add_library_folder, get_library_folders, remove_library_folder};
pub use removal::{
    library_capabilities, removal_build_plan, removal_delete_files, removal_move_to_trash,
    removal_set_hidden, removal_trash_enforce_quota, removal_trash_list, removal_trash_purge,
    removal_trash_restore, removal_trash_usage,
};
pub use scan::scan_library;
pub use search::search_library_songs;
pub use songs::{get_library_song_paths_for_all_view, get_library_songs_cached};
pub use tree::{
    get_folder_children, get_library_hierarchy, get_library_song_paths_for_folder_view,
};
