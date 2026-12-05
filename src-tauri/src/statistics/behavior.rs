//! 听歌行为统计的命令薄包装。
//!
//! 纯逻辑已迁入共享 core（xianyu_core::statistics），本文件仅保留
//! Tauri 命令薄包装与桌面特有的返回契约：桌面的 ListenDurations
//! 不带 Core 版本新增的 today_play_count 字段，属于前端 JSON 契约，
//! 因此保留桌面结构体并逐字段转换。

use tauri::State;

use serde::Serialize;

use crate::database::DbState;
use xianyu_core::error::CommandError;
use xianyu_core::statistics::{get_behavior_stats as core_get_behavior_stats, TimeRange};

/// 今日 / 近七日 / 累计的收听时长，单位秒。桌面契约只有这三个字段。
#[derive(Serialize)]
pub struct ListenDurations {
    pub daily: i64,
    pub weekly: i64,
    pub total: i64,
}

/// 行为统计入口：All 走聚合表，其余对 play_history 做窗口内聚合。
/// 查询与榜单逻辑全部在 core（xianyu_core::statistics）内实现。
#[tauri::command]
pub fn get_behavior_stats(db: State<DbState>, time_range: TimeRange) -> Result<xianyu_core::statistics::BehaviorStats, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    core_get_behavior_stats(&conn, time_range).map_err(CommandError::from)
}

/// 今日 / 近七日 / 累计的收听时长，单位秒。直接读聚合表，
/// 没有数据的字段一律为 0。Core 版本多出的 today_play_count
/// 不在桌面契约内，这里丢弃。
#[tauri::command]
pub fn get_listen_durations(db: State<DbState>) -> Result<ListenDurations, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    let spans = xianyu_core::statistics::get_listen_durations(&conn)?;
    Ok(ListenDurations {
        daily: spans.daily,
        weekly: spans.weekly,
        total: spans.total,
    })
}
