//! 聚合写入的命令薄包装。
//!
//! 纯逻辑已迁入共享 core（xianyu_core::statistics），本文件仅保留
//! Tauri 命令薄包装：把 DbState 的锁交给 core 的 record_play，
//! 错误按 CommandError 契约回传前端。

use tauri::State;

use crate::database::DbState;
use xianyu_core::error::CommandError;
use xianyu_core::statistics::{record_play as core_record_play, RecordPlayPayload};

/// 前端上报一次收听。原始事件与聚合更新在 core 内同一事务完成，
/// 避免"事件落了而汇总没落"的中间态。
#[tauri::command]
pub fn record_play(db: State<DbState>, payload: RecordPlayPayload) -> Result<(), CommandError> {
    let mut guard = db.conn.lock().map_err(|err| err.to_string())?;
    core_record_play(&mut guard, payload).map_err(CommandError::from)
}
