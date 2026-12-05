//! 播放历史与最近播放列表的命令薄包装。
//!
//! 纯逻辑已迁入共享 core（xianyu_core::statistics），移除 / 清空 /
//! 重置一类命令直接转调 core。仅三个命令保留桌面实现：桌面口径是
//! 「最近播放只收本地曲库里能反查到 song_id 的歌」且查询用
//! INNER JOIN songs（在线歌曲 song_id 为 NULL，不进桌面最近播放），
//! 而 Core 版本允许在线歌曲按 song_path 分组（移动端口径）。
//! 三方口径差异以此注释为准，桌面行为保持不变。

use std::collections::HashMap;
use std::sync::MutexGuard;

use rusqlite::{params, Connection};
use tauri::State;

use crate::database::DbState;
use crate::music::utils::normalize_path;
use xianyu_core::error::CommandError;
use xianyu_core::statistics::{
    clear_recent_history as core_clear_recent_history,
    remove_from_recent_history as core_remove_from_recent_history,
    remove_songs_from_history_and_statistics as core_remove_songs_from_history_and_statistics,
    reset_local_statistics as core_reset_local_statistics,
};

/// 最近播放列表不传 limit 时的默认条数。
const DEFAULT_RECENT_LIMIT: usize = 1000;

/// 最近播放列表允许的最大条数。
const MAX_RECENT_LIMIT: usize = 5000;

/// 按规范化路径反查歌曲主键。
const SONG_ID_LOOKUP_SQL: &str = "SELECT id FROM songs WHERE path = ?1";

/// 追加一条历史事件的模板。
const HISTORY_INSERT_SQL: &str = "INSERT INTO play_history (song_path, song_id, played_at, played_seconds, event) VALUES (?1, ?2, ?3, ?4, ?5)";

/// 最近播放列表的取数模板：每个 song_id 只留最新的 recent 时刻。
const RECENT_TIMELINE_SQL: &str = "SELECT s.path, MAX(ph.played_at) AS played_at
             FROM play_history ph
             INNER JOIN songs s ON ph.song_id = s.id
             WHERE ph.event = 'recent'
             GROUP BY ph.song_id
             ORDER BY played_at DESC
             LIMIT ?1";

/// 最近播放列表里的一行，played_at 是毫秒时间戳。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentHistoryEntry {
    pub song_path: String,
    pub played_at: i64,
}

/// 前端批量回传的一条最近播放记录，played_at 是秒时间戳。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentHistoryImportEntry {
    pub song_path: String,
    pub played_at: i64,
}

/// rusqlite 的错误统一压成字符串。
fn db_err(err: rusqlite::Error) -> String {
    err.to_string()
}

/// 拿到数据库连接的锁；锁中毒时把错误压成字符串。
fn hold_db<'a>(db: &'a State<'a, DbState>) -> Result<MutexGuard<'a, Connection>, String> {
    db.conn.lock().map_err(|err| err.to_string())
}

/// 按规范化路径反查歌曲主键；曲库里没有就返回 None。
fn find_song_pk(conn: &Connection, key_path: &str) -> Option<i64> {
    conn.query_row(SONG_ID_LOOKUP_SQL, [key_path], |r| r.get(0))
        .ok()
}

/// 追加一条历史事件。歌曲已经不在曲库里时静默跳过，
/// 免得 play_history 里堆积孤儿行（桌面口径，见模块注释）。
fn append_history_event(
    conn: &Connection, key_path: &str, moment: i64, seconds: i64, kind: &str,
) -> Result<(), String> {
    let Some(song_pk) = find_song_pk(conn, key_path) else {
        return Ok(());
    };

    conn.execute(HISTORY_INSERT_SQL, params![key_path, song_pk, moment, seconds, kind])
        .map_err(db_err)?;
    Ok(())
}

/// 同一路径的多条上报只保留时间最晚的一条。
fn fold_latest_timestamps(events: Vec<RecentHistoryImportEntry>) -> HashMap<String, i64> {
    let mut newest_per_path = HashMap::<String, i64>::new();
    for event in events {
        let key_path = normalize_path(&event.song_path);
        if key_path.is_empty() { continue; }
        newest_per_path
            .entry(key_path)
            .and_modify(|seen| *seen = (*seen).max(event.played_at))
            .or_insert(event.played_at);
    }
    newest_per_path
}

/// 记一次"打开过这首歌"。
#[tauri::command]
pub fn add_to_history(db: State<DbState>, song_path: String) -> Result<(), CommandError> {
    let guard = hold_db(&db)?;
    let key_path = normalize_path(&song_path);

    append_history_event(&guard, &key_path, xianyu_core::statistics::now_unix_seconds(), 0, "recent")
        .map_err(CommandError::from)
}

/// 批量导入最近播放，同一路径重复出现时保留更晚的那条。
#[tauri::command]
pub fn import_recent_history(db: State<DbState>, entries: Vec<RecentHistoryImportEntry>) -> Result<(), CommandError> {
    if entries.is_empty() { return Ok(()); }

    let newest_per_path = fold_latest_timestamps(entries);
    let mut guard = hold_db(&db)?;
    let tx = guard.transaction().map_err(db_err)?;

    for (key_path, moment) in newest_per_path {
        append_history_event(&tx, &key_path, moment, 0, "recent")?;
    }

    tx.commit().map_err(db_err).map_err(CommandError::from)
}

/// 取最近播放列表。limit 缺省 1000，夹在 1 到 5000 之间。
#[tauri::command]
pub fn get_recent_history(db: State<DbState>, limit: Option<usize>) -> Result<Vec<RecentHistoryEntry>, CommandError> {
    let guard = hold_db(&db)?;
    let max_rows = limit.unwrap_or(DEFAULT_RECENT_LIMIT).clamp(1, MAX_RECENT_LIMIT) as i64;

    let mut stmt = guard.prepare(RECENT_TIMELINE_SQL).map_err(db_err)?;

    let rows = stmt
        .query_map([max_rows], |r| {
            let library_path: String = r.get(0)?;
            let last_seen: i64 = r.get::<_, i64>(1)?;
            Ok(RecentHistoryEntry {
                song_path: library_path,
                played_at: last_seen * 1000,
            })
        })
        .map_err(db_err)?;

    Ok(rows.filter_map(|item| item.ok()).collect())
}

/// 把若干首歌从最近播放里摘掉，只删 recent 事件。
#[tauri::command]
pub fn remove_from_recent_history(db: State<DbState>, song_paths: Vec<String>) -> Result<(), CommandError> {
    let mut guard = hold_db(&db)?;
    core_remove_from_recent_history(&mut guard, song_paths).map_err(CommandError::from)
}

/// 把若干首歌的全部历史事件抹掉，再按剩下的历史重算聚合。
/// 这是"从统计里彻底删除"的入口。
#[tauri::command]
pub fn remove_songs_from_history_and_statistics(db: State<DbState>, song_paths: Vec<String>) -> Result<(), CommandError> {
    let mut guard = hold_db(&db)?;
    core_remove_songs_from_history_and_statistics(&mut guard, song_paths).map_err(CommandError::from)
}

/// 清空最近播放，不动播放次数与时长。
#[tauri::command]
pub fn clear_recent_history(db: State<DbState>) -> Result<(), CommandError> {
    let guard = hold_db(&db)?;
    core_clear_recent_history(&guard).map_err(CommandError::from)
}

/// 重置本机统计：历史事件和四张聚合表一起清空。
#[tauri::command]
pub fn reset_local_statistics(db: State<DbState>) -> Result<(), CommandError> {
    let guard = hold_db(&db)?;
    core_reset_local_statistics(&guard).map_err(CommandError::from)
}
