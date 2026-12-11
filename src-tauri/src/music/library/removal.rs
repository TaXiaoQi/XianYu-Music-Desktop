// 曲库移除命令层：三档语义、条目分类、回收站全部来自
// `xianyu_core::music::removal`（与移动端 frb 包装一一对应）。
//
// 桌面端没有 SAF / MediaStore 这类平台删除通道，真实文件系统即可覆盖全部
// 场景，所以这里是三端里最薄的一层：命令 → 核心 → JSON。
// 回收站目录默认 `<appData>/trash`，调用方也可显式覆盖（导出/调试用）。
// 错误统一用 String 返回（前端直接拿到可展示文案）。

use std::path::PathBuf;

use tauri::{Manager, State};

use crate::database::DbState;

use super::common::run_with_db;

fn encode<T: serde::Serialize>(value: &T) -> Result<String, String> {
  serde_json::to_string(value).map_err(|e| e.to_string())
}

/// 回收站根：显式传入优先，否则落到 `<appData>/trash`（三端同一约定）
fn resolve_trash_root(app: &tauri::AppHandle, raw: Option<String>) -> Result<PathBuf, String> {
  if let Some(path) = raw {
    let trimmed = path.trim();
    if !trimmed.is_empty() {
      return Ok(PathBuf::from(trimmed));
    }
  }
  let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  Ok(dir.join("trash"))
}

/// 生成移除计划（真实路径 / 需平台通道的条目分类 + 模式回显）。
#[tauri::command]
pub fn removal_build_plan(paths: Vec<String>, mode: String) -> Result<String, String> {
  let mode = xianyu_core::music::removal::RemovalMode::parse(&mode)?;
  let plan = xianyu_core::music::removal::build_plan(&paths, mode);
  encode(&plan)
}

/// 把真实文件移入回收站（可恢复，按配额自动收敛）。
#[tauri::command]
pub fn removal_move_to_trash(
  app: tauri::AppHandle,
  paths: Vec<String>,
  trash_root: Option<String>,
) -> Result<String, String> {
  let root = resolve_trash_root(&app, trash_root)?;
  let report = xianyu_core::music::removal::move_into_trash(&root, &paths);
  encode(&report)
}

/// 直接删除真实文件（不可恢复；UI 侧必须二次确认）。
#[tauri::command]
pub fn removal_delete_files(paths: Vec<String>) -> Result<String, String> {
  let report = xianyu_core::music::removal::delete_files(&paths);
  encode(&report)
}

/// 从曲库隐去 / 恢复（记录级，不动文件）。
#[tauri::command]
pub async fn removal_set_hidden(
  db_state: State<'_, DbState>,
  paths: Vec<String>,
  hidden: bool,
) -> Result<u32, String> {
  run_with_db(&db_state, move |conn| {
    let affected = if hidden {
      xianyu_core::music::removal::mark_hidden(conn, &paths)
    } else {
      xianyu_core::music::removal::unhide(conn, &paths)
    }?;
    Ok(u32::try_from(affected).unwrap_or(u32::MAX))
  })
  .await
}

/// 回收站条目（`TrashEntry[]` JSON，按搬入时间升序）。
#[tauri::command]
pub fn removal_trash_list(
  app: tauri::AppHandle,
  trash_root: Option<String>,
) -> Result<String, String> {
  let root = resolve_trash_root(&app, trash_root)?;
  let entries = xianyu_core::music::removal::list_trash(&root);
  encode(&entries)
}

/// 从回收站恢复单个槽位（返回 `restored` / `target_exists` / `missing`）。
#[tauri::command]
pub fn removal_trash_restore(
  app: tauri::AppHandle,
  slot: String,
  trash_root: Option<String>,
  target_override: Option<String>,
) -> Result<String, String> {
  let root = resolve_trash_root(&app, trash_root)?;
  let outcome = xianyu_core::music::removal::restore_from_trash(
    &root,
    &slot,
    target_override.as_deref(),
  )?;
  encode(&outcome)
}

/// 永久清空指定槽位。
#[tauri::command]
pub fn removal_trash_purge(
  app: tauri::AppHandle,
  slots: Vec<String>,
  trash_root: Option<String>,
) -> Result<u32, String> {
  let root = resolve_trash_root(&app, trash_root)?;
  let purged = xianyu_core::music::removal::purge_trash(&root, &slots);
  Ok(u32::try_from(purged).unwrap_or(u32::MAX))
}

/// 按默认配额收敛回收站（30 天 / 200 条 / 500MB）。
#[tauri::command]
pub fn removal_trash_enforce_quota(
  app: tauri::AppHandle,
  trash_root: Option<String>,
) -> Result<String, String> {
  let root = resolve_trash_root(&app, trash_root)?;
  let report = xianyu_core::music::removal::enforce_quota(&root)?;
  encode(&report)
}

/// 回收站占用（`{"entries":N,"bytes":M}`）。
#[tauri::command]
pub fn removal_trash_usage(
  app: tauri::AppHandle,
  trash_root: Option<String>,
) -> Result<String, String> {
  let root = resolve_trash_root(&app, trash_root)?;
  let (entries, bytes) = xianyu_core::music::removal::trash_usage(&root);
  encode(&serde_json::json!({ "entries": entries, "bytes": bytes }))
}

/// 宿主平台 → 本地音乐文件管理能力矩阵（JSON）。
/// 桌面端由 Rust 自己判定宿主机 OS；平台标识仍走同一张表。
#[tauri::command]
pub fn library_capabilities() -> Result<String, String> {
  let platform = if cfg!(target_os = "windows") {
    "windows"
  } else if cfg!(target_os = "macos") {
    "macos"
  } else if cfg!(target_os = "linux") {
    "linux"
  } else {
    "unknown"
  };
  let caps = xianyu_core::music::library_platform::caps_for_name(platform);
  encode(&caps)
}
