//! Core 下沉接入（XianYu-Music-Core music/quality 与 music/playlist_link）
//! 的 Tauri command 薄暴露层。
//!
//! 背景：音质梯子/别名/降级映射与歌单分享链接规范化已在 Core 单点化
//! （commit 3860a42），桌面端经这四个命令复用同一实现；前端 TS 侧
//! 保留原实现作为不可用（低版本宿主/调用失败）时的 fallback。
//!
//! 对齐说明见 Core 各模块 doc：quality.rs（梯子顺序/别名/降级映射，
//! 以 Mobile plugin_engine_quality.dart 与 Watch baka_plugin_manager.dart
//! 为准）、playlist_link.rs（对齐 Mobile normalizeSheetLinkKeyword 与
//! 桌面端 playlistImportBase.parseLink 同规则）。

use serde::Serialize;

use xianyu_core::music::playlist_link;
use xianyu_core::music::quality::{self, QualityFallbackPolicy};

/// normalize_sheet_link_keyword 出参（serde camelCase，冻结）。
#[derive(Serialize)]
pub struct NormalizedSheetLinkContract {
    /// 平台标识：pure_id / netease / kugou / kuwo / qq / qishui / douyin / unknown
    pub platform: String,
    /// 纯歌单 ID
    pub id: String,
}

/// 音质键规范化（trim + 小写 + 去空白 + '-'→'_'，查梯子/别名表）。
/// 未识别返回 null，前端回退内置 TS 别名表。
#[tauri::command]
pub fn normalize_quality_key(raw: String) -> Option<String> {
    quality::normalize_quality_key(&raw).map(String::from)
}

/// 插件原生音质尝试序列（对齐 Watch baka_plugin_manager._qualityCandidates）。
/// policy: lower / higher / pause（未知按 lower）。
#[tauri::command]
pub fn quality_candidates(preferred: String, policy: String, declared_keys: Vec<String>) -> Vec<String> {
    let keys: Vec<&str> = declared_keys.iter().map(|s| s.as_str()).collect();
    quality::quality_candidates(
        &preferred,
        QualityFallbackPolicy::parse(&policy),
        &keys,
    )
}

/// Baka 插件 legacy 音质降级映射（对齐 baka_plugin_manager._legacyQuality）。
/// 未知键返回 null。
#[tauri::command]
pub fn baka_to_mf_quality(q: String) -> Option<String> {
    quality::baka_to_mf_quality(&q).map(String::from)
}

/// 歌单分享链接规范化：提取纯歌单 ID（供插件 importMusicSheet 使用）。
/// None 表示未提取到 ID，调用方应原样透传输入。
#[tauri::command]
pub fn normalize_sheet_link_keyword(input: String) -> Option<NormalizedSheetLinkContract> {
    playlist_link::normalize_sheet_link_keyword(&input).map(|n| NormalizedSheetLinkContract {
        platform: n.platform.as_str().to_string(),
        id: n.id,
    })
}
