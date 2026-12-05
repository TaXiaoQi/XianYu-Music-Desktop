//! Core 下沉接入（XianYu-Music-Core music/playlist_sync_ops v2 歌单同步 ops
//! 应用单点）的 Tauri command 薄暴露层。
//!
//! 背景：v2 歌单同步的 ops 应用逻辑已在 Core 单点化（commit 4145c2b，
//! 对齐桌面 playlistOpsApply.ts 基准，并用 Core 单测锁定）；桌面端经本
//! command 复用同一实现。前端 TS 侧 playlistOpsApply.ts 保留原实现作为
//! 宿主不可用（低版本内核/调用失败）时的 fallback，契约见
//! Core playlist_sync_ops.rs 模块文档（state 快照 + ops → 新状态 + 统计）。

use crate::error::CommandError;
use xianyu_core::music::playlist_sync_ops;

/// 应用 v2 歌单同步 ops（纯函数、无 IO）。
/// 入参为 JSON 字符串：state_json = 当前客户端歌单状态快照
/// （playlists/library/cloudKeep/pendingDeleted），ops_json = Server 下发
/// 的增量 ops 数组；返回结果 JSON（ApplyResult 序列化，snake_case 字段：
/// new_state/created_playlists/merged_playlists/added_songs/removed_songs/
/// extra_songs），失败返回错误串（前端回退 TS 实现）。
#[tauri::command]
pub fn apply_sync_ops(state_json: String, ops_json: String) -> Result<String, CommandError> {
    let state: serde_json::Value = serde_json::from_str(&state_json)
        .map_err(|e| CommandError::invalid_argument(format!("state_json 解析失败: {e}")))?;
    let ops: serde_json::Value = serde_json::from_str(&ops_json)
        .map_err(|e| CommandError::invalid_argument(format!("ops_json 解析失败: {e}")))?;
    let r = playlist_sync_ops::apply_sync_ops(&state, &ops).map_err(CommandError::from)?;
    serde_json::to_string(&serde_json::json!({
        "new_state": r.new_state,
        "created_playlists": r.created_playlists,
        "merged_playlists": r.merged_playlists,
        "added_songs": r.added_songs,
        "removed_songs": r.removed_songs,
        "extra_songs": r.extra_songs,
    }))
    .map_err(|e| CommandError::internal(format!("结果序列化失败: {e}")))
}
