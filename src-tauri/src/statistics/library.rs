//! 曲库概览的命令薄包装。
//!
//! 纯逻辑已迁入共享 core（xianyu_core::statistics），本文件仅保留
//! Tauri 命令薄包装；总量、音质分布、格式分布的查询与归类口径
//! 全部走 xianyu_core::statistics，返回结构体也直接复用 Core 定义。

use tauri::State;

use crate::database::DbState;
use xianyu_core::error::CommandError;
use xianyu_core::statistics::{
    FormatDistribution, LibraryStats, QualityDistribution,
};

/// 统计每种音频格式各有多少首。
#[tauri::command]
pub fn get_format_distribution(db: State<'_, DbState>) -> Result<FormatDistribution, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    xianyu_core::statistics::get_format_distribution(&conn).map_err(CommandError::from)
}

/// 统计音质四档各有多少首。分档优先级：Hi-Res > 无损 > 高码率 > 其余。
#[tauri::command]
pub fn get_quality_distribution(db: State<'_, DbState>) -> Result<QualityDistribution, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    xianyu_core::statistics::get_quality_distribution(&conn).map_err(CommandError::from)
}

/// 曲库规模汇总。本月新增按「最近 30 天」的滑动窗口计。
#[tauri::command]
pub fn get_library_stats(db: State<'_, DbState>) -> Result<LibraryStats, CommandError> {
    let conn = db.conn.lock().map_err(|err| err.to_string())?;
    xianyu_core::statistics::get_library_stats(&conn).map_err(CommandError::from)
}
