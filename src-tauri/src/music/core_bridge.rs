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
use xianyu_core::error::CommandError;

use xianyu_core::mf_script;
use xianyu_core::music::lx_search;
use xianyu_core::music::lx_toplist;
use xianyu_core::music::lyric_line;
use xianyu_core::music::media_platform;
use xianyu_core::music::playlist_link;
use xianyu_core::music::quality::{self, QualityFallbackPolicy};
use xianyu_core::music::utils as core_utils;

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

// ==================== Core 下沉接入二期（ed3a3c7 之后模块） ====================
//
// 暴露 music/lyric_line、music/media_platform、music/utils（格式桶）、
// music/quality::quality_key_to_mf_quality、mf_script（MusicFree 插件版本
// 提取）与 music/lx_search、music/lx_toplist 的单点实现。前端 TS 侧一律
// 保留原实现作为 Core 不可用（低版本宿主/调用失败）时的 fallback。

/// build_lrc_lines 出参（serde camelCase，冻结）：逐字时间标签归一后的行。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreLyricLineContract {
    pub time_ms: u64,
    pub text: String,
}

/// media_platform_headers 出参：URL 平台判定 + Referer/Origin 请求头。
/// origin 统一为 referer 去尾斜杠（与 TS 编排语义一致，含 haitangw 特例）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaPlatformHeadersContract {
    pub platform: String,
    pub referer: String,
    pub origin: String,
}

/// audio_format_lists 出参：三张静态格式表（无损 / 有损 / 音频扩展名并集）。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioFormatListsContract {
    pub lossless: Vec<String>,
    pub lossy: Vec<String>,
    pub audio_extensions: Vec<String>,
}

/// 源文本平台判定出参（bakaPluginManagerBase 同名判定函数的 Core 版）。
#[derive(Serialize)]
pub struct BakaSourceTextFlagsContract {
    pub kugou: bool,
    pub netease: bool,
}

/// lxlyric → 增强型 LRC。adds_line_start=true 为 LX 主链路语义（kuwo 逐字
/// 叠加行起始时间、跳分隔占位行），false 为插件 lxlyric 字段语义。
#[tauri::command]
pub fn convert_lx_lyric(lxlyric: String, adds_line_start: bool) -> Result<String, CommandError> {
    Ok(if adds_line_start {
        lyric_line::convert_lx_lyric(&lxlyric)
    } else {
        lyric_line::convert_plugin_lx_lyric(&lxlyric)
    })
}

/// 酷狗 krc → 增强型 LRC（absolute/relative 双模式评分择优）。
#[tauri::command]
pub fn convert_kugou_krc(krc: String) -> Result<String, CommandError> {
    Ok(lyric_line::convert_kugou_krc(&krc))
}

/// krc 内容嗅探（`[start,dur](a,b)` 形态）。
#[tauri::command]
pub fn is_kugou_krc_like(content: String) -> bool {
    lyric_line::is_kugou_krc_like(&content)
}

/// 逐字时间标签 → 增强型 LRC 行归一（按 source_hint 分派，未知 hint 自动嗅探）。
#[tauri::command]
pub fn build_lrc_lines(raw: String, source_hint: String) -> Result<Vec<CoreLyricLineContract>, CommandError> {
    Ok(lyric_line::build_lrc_lines(&raw, &source_hint)
        .into_iter()
        .map(|l| CoreLyricLineContract { time_ms: l.time_ms, text: l.text })
        .collect())
}

/// 媒体 URL 平台判定（kugou/netease/kuwo/joox/bilibili/qishui），无平台 None。
#[tauri::command]
pub fn detect_media_platform(url: String) -> Option<String> {
    media_platform::detect_media_platform(&url).map(|p| p.as_str().to_string())
}

/// URL → Referer/Origin 请求头（含 kugou haitangw.cc 动态 Referer 特例）。
/// 无平台 / URL 不可解析返回 None，前端保持 TS 本地表 fallback。
#[tauri::command]
pub fn media_platform_headers(url: String) -> Option<MediaPlatformHeadersContract> {
    let referer = media_platform::referer_for_url(&url)?;
    let platform = media_platform::detect_media_platform(&url)?;
    Some(MediaPlatformHeadersContract {
        platform: platform.as_str().to_string(),
        origin: referer.strip_suffix('/').unwrap_or(&referer).to_string(),
        referer,
    })
}

/// baka 源文本平台判定（源名/id/platform/source 拼接文本）。
#[tauri::command]
pub fn baka_source_text_flags(text: String) -> BakaSourceTextFlagsContract {
    BakaSourceTextFlagsContract {
        kugou: media_platform::is_kugou_like_text(&text),
        netease: media_platform::is_netease_like_text(&text),
    }
}

/// 网易云外链 URL 判定（music.163.com + /song/media/outer/url）。
#[tauri::command]
pub fn is_netease_outer_url(url: String) -> bool {
    media_platform::is_netease_outer_url(&url)
}

/// 三张静态格式表（五处 TS 清单并集单点）。
#[tauri::command]
pub fn audio_format_lists() -> AudioFormatListsContract {
    AudioFormatListsContract {
        lossless: core_utils::lossless_formats().iter().map(|s| s.to_string()).collect(),
        lossy: core_utils::lossy_formats().iter().map(|s| s.to_string()).collect(),
        audio_extensions: core_utils::audio_extensions().iter().map(|s| s.to_string()).collect(),
    }
}

/// MF 四级入参键映射（对齐 _pluginQualityKeyToMfQuality；未知键 standard）。
#[tauri::command]
pub fn quality_key_to_mf_quality(q: String) -> String {
    quality::quality_key_to_mf_quality(&q).to_string()
}

/// MusicFree 插件脚本版本号提取（无命中 None）。
#[tauri::command]
pub fn extract_musicfree_version(script: String) -> Option<String> {
    mf_script::extract_musicfree_version(&script)
}

/// MusicFree 插件脚本 srcUrl 提取（无命中 None）。
#[tauri::command]
pub fn extract_musicfree_src_url(script: String) -> Option<String> {
    mf_script::extract_musicfree_src_url(&script)
}

/// LX 音源搜索（Core 全链路：网络抓取 + 解析 + 进程内缓存）。
#[tauri::command]
pub async fn lx_search_core(
    source: String,
    keyword: String,
    limit: u32,
) -> Result<Vec<lx_search::LxSearchItem>, CommandError> {
    lx_search::lx_search(&source, &keyword, limit)
        .await
        .map_err(CommandError::from)
}

/// LX 榜单列表（多平台并发，失败平台跳过，按入参顺序合并）。
#[tauri::command]
pub async fn lx_toplist_boards_core(sources: Vec<String>) -> Vec<lx_toplist::LxToplistBoard> {
    lx_toplist::lx_toplist_boards(&sources).await
}

/// 单个榜单歌曲页（limit 0 视为默认 30，其余 clamp 至 1..=100）。
#[tauri::command]
pub async fn lx_toplist_board_songs_core(
    source: String,
    board_id: String,
    page: u32,
    limit: u32,
) -> Result<Vec<lx_search::LxSearchItem>, CommandError> {
    lx_toplist::lx_toplist_board_songs(&source, &board_id, page, limit)
        .await
        .map_err(CommandError::from)
}
