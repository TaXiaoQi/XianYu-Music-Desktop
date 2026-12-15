//! 排行榜统一后端 Tauri 命令包装：核心逻辑在 xianyu_core::leaderboard，
//! 本文件只保留 Tauri 命令壳（与移动端 frb 共用同一归一化单点）。

use xianyu_core::error::CommandError;

/// 归一化单个周期排行榜 payload（nickname 回落、is_me 双保险、
/// total_users 回落）。`viewer_ciyuanxi_id` 为空表示未登录视角。
#[tauri::command]
pub fn normalize_leaderboard(
    payload_json: String,
    viewer_ciyuanxi_id: Option<String>,
) -> Result<String, CommandError> {
    xianyu_core::leaderboard::normalize_leaderboard_payload(
        &payload_json,
        viewer_ciyuanxi_id.as_deref(),
    )
    .map_err(CommandError::internal)
}
