//! 统计备份文件的导出与导入。
//!
//! 纯逻辑已迁入共享 core（xianyu_core::statistics），本文件仅保留
//! Tauri 命令薄包装与桌面特有的两层外壳：
//!
//! * 导出走系统保存对话框（defaultFileName → pick_save_path），
//!   这部分是桌面交互形态，Core 版本直接按 filePath 落盘；
//! * 导入前用 crate::security::path_validator 校验路径，并以
//!   CommandError 契约区分错误码（文件损坏 invalidArgument、
//!   版本过新 unsupported），比 Core 的纯字符串错误更细。

use std::fs;

use rusqlite::OptionalExtension;
use tauri::State;

use crate::database::DbState;
use xianyu_core::error::CommandError;
use xianyu_core::statistics::{
    ensure_statistics_aggregates, import_statistics_file as core_import_file,
    now_iso_timestamp, now_unix_millis, now_unix_seconds,
    preview_statistics_import as core_preview_import, query_recent_plays,
    PortableStatisticsExport, PortableStatisticsPayload, StatisticsImportOptions,
    StatisticsImportPreviewOptions, StatisticsImportResult, SUPPORTED_STATS_VERSION,
};

use super::portable::StatisticsExportOptions;

const DAMAGED_BACKUP_MESSAGE: &str = "文件格式不正确或已损坏";
const FUTURE_VERSION_MESSAGE: &str = "该统计文件版本过新，当前版本暂不支持";
const CANCELED_EXPORT_MESSAGE: &str = "已取消导出";
const ALREADY_IMPORTED_MESSAGE: &str = "该统计备份似乎已经导入过";

/// 读入并校验一个备份文件：格式串不对、JSON 坏了、版本过新都会被拒。
/// 校验保留在桌面侧，以维持 CommandError 的错误码契约。
fn read_export_bundle(file_path: &str) -> Result<PortableStatisticsExport, CommandError> {
    let text = fs::read_to_string(file_path).map_err(|e| CommandError::io(e.to_string()))?;
    let bundle: PortableStatisticsExport =
        serde_json::from_str(&text).map_err(|_| CommandError::invalid_argument(DAMAGED_BACKUP_MESSAGE))?;

    if bundle.format != "xianyu-stats" {
        return Err(CommandError::invalid_argument(DAMAGED_BACKUP_MESSAGE));
    }

    if bundle.version > SUPPORTED_STATS_VERSION {
        return Err(CommandError::unsupported(FUTURE_VERSION_MESSAGE));
    }

    Ok(bundle)
}

/// 查询某个导出编号是否已经进入导入日志。
fn seen_in_import_log(conn: &rusqlite::Connection, export_id: &str) -> Result<bool, String> {
    let probed = conn
        .query_row(
            "SELECT 1 FROM imported_exports_log WHERE export_id = ?1",
            [export_id],
            |record| record.get::<_, i64>(0),
        )
        .optional();
    probed.map_err(|e| e.to_string()).map(|found| found.is_some())
}

/// 导出统计到用户选择的位置；取消保存对话框时按「已取消导出」返回。
/// 快照收集与查询逻辑全部在 core（xianyu_core::statistics）内实现；
/// app_version 取桌面应用自身版本。
// async：对话框阻塞调用需离开主线程（同 register_download_directory 注释）
#[tauri::command]
pub async fn export_statistics_file(app_handle: tauri::AppHandle, db: State<'_, DbState>, options: StatisticsExportOptions) -> Result<xianyu_core::statistics::StatisticsExportResult, CommandError> {
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    ensure_statistics_aggregates(&conn)?;

    // 编号用「秒 + 毫秒」拼出来，同一次会话里的多次导出也能彼此区分。
    let stamp = format!("stats-{}-{}", now_unix_seconds(), now_unix_millis());
    let stamped_at = now_iso_timestamp()?;

    let mut recent_backup = vec![];
    if options.include_recent_plays {
        recent_backup = query_recent_plays(&conn)?;
    }

    let payload = PortableStatisticsExport {
        format: "xianyu-stats".to_string(),
        version: SUPPORTED_STATS_VERSION,
        exported_at: stamped_at.clone(),
        app_version: env!("CARGO_PKG_VERSION").into(),
        export_id: stamp.clone(),
        library_fingerprint: Option::None,
        stats: PortableStatisticsPayload {
            global: xianyu_core::statistics::query_global_stats(&conn)?,
            songs: xianyu_core::statistics::query_song_stats(&conn)?,
            daily: xianyu_core::statistics::query_daily_stats(&conn)?,
            hourly: xianyu_core::statistics::query_hourly_stats(&conn)?,
            recent_plays: recent_backup,
        },
    };

    let content = serde_json::to_string_pretty(&payload).map_err(|e| e.to_string())?;
    let picked = crate::toolbox::pick_save_path(
        &app_handle,
        &options.default_file_name,
        Some(&crate::toolbox::SaveDialogFilter {
            name: "统计备份文件".to_string(),
            extensions: vec!["json".to_string()],
        }),
    )?;
    let Some(destination) = picked else {
        return Err(CommandError::internal(CANCELED_EXPORT_MESSAGE));
    };
    fs::write(&destination, content).map_err(|e| CommandError::io(e.to_string()))?;

    Ok(xianyu_core::statistics::StatisticsExportResult {
        file_path: destination.display().to_string(),
        export_id: stamp,
        exported_at: stamped_at,
    })
}

/// 导入前先看一眼：文件版本、各区块条数、能匹配上多少首歌，
/// 以及这个文件是不是已经导入过。匹配与重复检测逻辑在 core 内实现。
#[tauri::command]
pub fn preview_statistics_import(db: State<DbState>, options: StatisticsImportPreviewOptions) -> Result<xianyu_core::statistics::StatisticsImportPreview, CommandError> {
    crate::security::path_validator::validate_path(&options.file_path, None)
        .map_err(CommandError::invalid_argument)?;
    read_export_bundle(&options.file_path)?;
    let conn = db.conn.lock().map_err(|e| e.to_string())?;
    core_preview_import(&conn, options).map_err(CommandError::from)
}

/// 正式导入。覆盖模式先清空现有聚合与导入日志；合并模式直接累加。
/// 匹配不上的歌曲按原样写进去，保证这部分统计不丢，只是暂时没有路径。
/// 事务与合并逻辑全部在 core 内实现。
#[tauri::command]
pub fn import_statistics_file(db: State<DbState>, options: StatisticsImportOptions) -> Result<StatisticsImportResult, CommandError> {
    crate::security::path_validator::validate_path(&options.file_path, None)
        .map_err(CommandError::invalid_argument)?;
    let bundle = read_export_bundle(&options.file_path)?;
    let mut conn = db.conn.lock().map_err(|e| e.to_string())?;

    let repeated = seen_in_import_log(&conn, &bundle.export_id)?;
    if repeated && !options.continue_duplicate_import {
        return Err(CommandError::internal(ALREADY_IMPORTED_MESSAGE));
    }

    core_import_file(&mut conn, options).map_err(CommandError::from)
}
