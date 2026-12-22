//! 设置统一后端 Tauri 命令包装：核心逻辑在 xianyu_core::settings_store，
//! 本文件只保留 Tauri 命令壳（键 = Dart/TS 字段名，值 = JSON 原始值，
//! 与移动端/腕上端同键空间；设置文档整体即一份 entries）。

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

fn db_path_string(app_handle: &tauri::AppHandle) -> Result<String, CommandError> {
    let path = settings_db_path(app_handle)?;
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| CommandError::io("库路径含非法字符"))
}

/// 全量读取设置 kv，返回 `{ "字段名": 原始JSON值, ... }` 对象 JSON 串。
/// 数据库 I/O 放入阻塞线程池，避免同步命令占用主线程。
#[tauri::command]
pub async fn settings_kv_get_all(
    app_handle: tauri::AppHandle,
) -> Result<String, CommandError> {
    let db_path = db_path_string(&app_handle)?;
    tauri::async_runtime::spawn_blocking(move || {
        let conn = xianyu_core::database::open_conn(&db_path).map_err(CommandError::internal)?;
        xianyu_core::settings_store::get_all_settings_json(&conn).map_err(CommandError::internal)
    })
    .await
    .map_err(|e| CommandError::internal(format!("settings 任务失败: {e}")))?
}

/// 批量 upsert 设置 kv（单事务）。`entries_json` 为
/// `{ "字段名": 原始JSON值, ... }`；空对象 no-op。
#[tauri::command]
pub async fn settings_kv_set(
    app_handle: tauri::AppHandle,
    entries_json: String,
) -> Result<(), CommandError> {
    let db_path = db_path_string(&app_handle)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = xianyu_core::database::open_conn(&db_path).map_err(CommandError::internal)?;
        xianyu_core::settings_store::set_settings_json(&mut conn, &entries_json)
            .map_err(CommandError::internal)
    })
    .await
    .map_err(|e| CommandError::internal(format!("settings 任务失败: {e}")))?
}

/// 批量删除设置 kv（`keys_json` 为键名 JSON 数组），返回删除行数。
#[tauri::command]
pub async fn settings_kv_delete(
    app_handle: tauri::AppHandle,
    keys_json: String,
) -> Result<i64, CommandError> {
    let db_path = db_path_string(&app_handle)?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = xianyu_core::database::open_conn(&db_path).map_err(CommandError::internal)?;
        Ok(xianyu_core::settings_store::delete_settings_keys(&mut conn, &keys_json)
            .map_err(CommandError::internal)? as i64)
    })
    .await
    .map_err(|e| CommandError::internal(format!("settings 任务失败: {e}")))?
}
