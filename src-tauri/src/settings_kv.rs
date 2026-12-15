//! 设置统一后端 Tauri 命令包装：核心逻辑在 xianyu_core::settings_store，
//! 本文件只保留 Tauri 命令壳（键 = Dart/TS 字段名，值 = JSON 原始值，
//! 与移动端/腕上端同键空间；设置文档整体即一份 entries）。

use std::path::Path;

use tauri::Manager;

use xianyu_core::error::CommandError;

/// 解析设置库路径：与统计/曲库共用同一 SQLite 文件（app_data_dir/xianyu/library.db）。
/// DbState 持有已打开连接；这里为保持三端「路径传入」的一致形态，单独解析路径。
fn settings_db_path(app_handle: &tauri::AppHandle) -> Result<std::path::PathBuf, CommandError> {
    let dir = app_handle
        .path()
        .app_data_dir()
        .map_err(|e| CommandError::io(format!("解析 app_data_dir 失败: {e}")))?;
    Ok(dir.join("xianyu").join("library.db"))
}

/// 全量读取设置 kv，返回 `{ "字段名": 原始JSON值, ... }` 对象 JSON 串。
#[tauri::command]
pub fn settings_kv_get_all(
    app_handle: tauri::AppHandle,
) -> Result<String, CommandError> {
    let path = settings_db_path(&app_handle)?;
    let conn = xianyu_core::database::open_conn(
        path.to_str().ok_or_else(|| CommandError::io("库路径含非法字符"))?,
    )
    .map_err(CommandError::internal)?;
    xianyu_core::settings_store::get_all_settings_json(&conn).map_err(CommandError::internal)
}

/// 批量 upsert 设置 kv（单事务）。`entries_json` 为
/// `{ "字段名": 原始JSON值, ... }`；空对象 no-op。
#[tauri::command]
pub fn settings_kv_set(
    app_handle: tauri::AppHandle,
    entries_json: String,
) -> Result<(), CommandError> {
    let path = settings_db_path(&app_handle)?;
    let mut conn = xianyu_core::database::open_conn(
        path.to_str().ok_or_else(|| CommandError::io("库路径含非法字符"))?,
    )
    .map_err(CommandError::internal)?;
    xianyu_core::settings_store::set_settings_json(&mut conn, &entries_json)
        .map_err(CommandError::internal)
}

/// 批量删除设置 kv（`keys_json` 为键名 JSON 数组），返回删除行数。
#[tauri::command]
pub fn settings_kv_delete(
    app_handle: tauri::AppHandle,
    keys_json: String,
) -> Result<i64, CommandError> {
    let path = settings_db_path(&app_handle)?;
    let mut conn = xianyu_core::database::open_conn(
        Path::new(&path).to_str().ok_or_else(|| CommandError::io("库路径含非法字符"))?,
    )
    .map_err(CommandError::internal)?;
    Ok(
        xianyu_core::settings_store::delete_settings_keys(&mut conn, &keys_json)
            .map_err(CommandError::internal)? as i64,
    )
}
