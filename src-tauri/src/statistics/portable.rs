//! 可迁移统计快照的数据形状（桌面特有部分）。
//!
//! 纯逻辑与快照结构已迁入共享 core（xianyu_core::statistics），
//! 本文件仅保留桌面特有的导出参数契约：桌面导出走系统保存对话框，
//! 前端传的是建议文件名（defaultFileName）而不是完整落盘路径，
//! 与 Core 的 StatisticsExportOptions（filePath）不同，属于前端
//! JSON 契约，字段名一律不动。

use serde::Deserialize;

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct StatisticsExportOptions { // 导出命令参数（桌面契约）
    pub default_file_name: String,  // 建议的导出文件名
    pub include_recent_plays: bool, // 是否附带最近播放
}
