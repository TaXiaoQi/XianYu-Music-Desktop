//! 听歌统计模块。
//!
//! 纯逻辑（身份键、三级匹配、聚合写入、查询、备份合入、目录视图、
//! 行为统计）已迁入共享 core（xianyu_core::statistics），桌面与移动
//! 共用同一口径。本目录仅保留 Tauri 命令薄包装与桌面特有外壳：
//!
//! * portable —— 桌面特有的导出参数契约（defaultFileName）；
//! * write    —— record_play 命令薄包装；
//! * history  —— 移除 / 清空 / 重置走 core；add / import / get 保留
//!   桌面口径（最近播放只收本地曲库歌曲，INNER JOIN songs）；
//! * backup   —— 导出走系统保存对话框，导入前做路径校验并以
//!   CommandError 契约区分错误码；
//! * behavior / library / catalog —— 纯薄包装。

mod backup;
mod behavior;
mod catalog;
mod history;
mod library;
mod portable;
mod write;

pub use backup::{export_statistics_file, import_statistics_file, preview_statistics_import};
pub use behavior::{get_behavior_stats, get_listen_durations};
pub use catalog::{
    get_favorite_album_catalog, get_favorite_artist_catalog, get_favorite_song_paths_view,
    get_recent_album_catalog, get_recent_playlist_catalog, get_recent_song_paths_view,
};
pub use history::{
    add_to_history, clear_recent_history, get_recent_history, import_recent_history,
    remove_from_recent_history, remove_songs_from_history_and_statistics, reset_local_statistics,
};
pub use library::{get_format_distribution, get_library_stats, get_quality_distribution};
pub use write::record_play;
