//! Core 下沉接入（XianYu-Music-Core cloud/parser 与 version）
//! 的 Tauri command 薄暴露层。
//!
//! 背景：网盘分享链接归属识别（11 盘统一入口 parse_share_url）与
//! 插件版本号比较（桌面 pluginUpdateVersion 语义）已在 Core 单点化
//! （commit 3ce1c80 / e889f9e），桌面端经这两个命令复用同一实现；
//! 前端 TS 侧保留原实现作为不可用（低版本宿主/调用失败）时的 fallback。
//!
//! 对齐说明见 Core 各模块 doc：cloud/parser.rs（逐盘对齐 Dart/TS 两端
//! 11 盘正则）、version.rs（对齐桌面 pluginUpdateVersion.ts:1-31，附与
//! Server compare_version_code 的语义差异表）。

use serde::Serialize;

use xianyu_core::cloud::parser;
use xianyu_core::version;

/// parse_share_link 出参（serde camelCase，冻结）。
#[derive(Serialize)]
pub struct ShareLinkContract {
    /// 盘标识：baidu / aliyun / quark / uc / ecloud189 / mobile139 /
    /// thunder / pan123 / pikpak / lanzou / weiyun（与 TS providerId 字符串一致）。
    pub provider_id: &'static str,
    /// 各盘分享标识（surl / pwd_id / shareCode…）。
    pub share_id: String,
    /// 提取码（无则 null）。
    pub passcode: Option<String>,
    /// 参与识别的原始 URL（trim 后）。
    pub url: String,
}

/// 分享链接归属识别：输入任意分享 URL，识别属于哪张盘并提取分享码/提取码。
/// None 表示未识别（调用方回退 TS 正则表）。
#[tauri::command]
pub fn parse_share_link(url: String) -> Option<ShareLinkContract> {
    parser::parse_share_url(&url).map(|i| ShareLinkContract {
        provider_id: i.provider_id,
        share_id: i.share_id,
        passcode: i.passcode,
        url: i.url,
    })
}

/// 版本号比较（桌面 pluginUpdateVersion 语义：任意段数、[._+] 分隔、
/// 数字/字母边界拆分、数值>字符串）。返回 -1 / 0 / 1（TS compareVersions 符号语义）。
#[tauri::command]
pub fn compare_versions_core(a: String, b: String) -> i32 {
    match version::compare_versions(&a, &b) {
        std::cmp::Ordering::Less => -1,
        std::cmp::Ordering::Equal => 0,
        std::cmp::Ordering::Greater => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use xianyu_core::cloud::parser as core_parser;

    /// TS 侧 parseShareLink 的 Core-first 契约锁定：命令输出（camelCase）
    /// 与 Core parse_share_url 直调结果逐字段一致。
    #[test]
    fn parse_share_link_matches_core() {
        let cases = [
            "https://pan.baidu.com/s/1AbCdEfGhIjK?pwd=x9zk",
            "https://www.alipan.com/s/AbCdEfG123",
            "https://pan.quark.cn/s/AbCdEf#提取码",
            "https://drive.uc.cn/s/AbCdEfGh",
            "https://cloud.189.cn/t/AbCdEfGh",
            "https://yun.139.com/shareweb/#/w/i/AbCdEfGh",
            "https://pan.xunlei.com/s/AbCdEfGh#访问码: m8tp",
            "https://xyz.share.123pan.cn/123pan/a-b-c?pwd=6666",
            "https://mypikpak.com/s/AbCdEfGh",
            "https://lanzou.com/s/AbCdEfGh",
            "https://share.weiyun.com/kQwErb123",
        ];
        for url in cases {
            let via_cmd = parse_share_link(url.to_string());
            let direct = core_parser::parse_share_url(url);
            assert_eq!(via_cmd.is_some(), direct.is_some(), "url={url}");
            let c = via_cmd.unwrap();
            let d = direct.unwrap();
            assert_eq!(c.provider_id, d.provider_id, "url={url}");
            assert_eq!(c.share_id, d.share_id, "url={url}");
            assert_eq!(c.passcode, d.passcode, "url={url}");
            assert_eq!(c.url, d.url, "url={url}");
        }
        assert!(parse_share_link("https://example.com/none".to_string()).is_none());
        assert!(parse_share_link("".to_string()).is_none());
    }

    #[test]
    fn compare_versions_core_symbol_semantics() {
        assert_eq!(compare_versions_core("1.0.0-beta".into(), "1.0.0".into()), -1);
        assert_eq!(compare_versions_core("1.0.0".into(), "1.0.0-beta".into()), 1);
        assert_eq!(compare_versions_core("v1.2.3".into(), "1.2.3".into()), 0);
        assert_eq!(compare_versions_core("1.2.3".into(), "1.2.10".into()), -1);
        assert_eq!(compare_versions_core("2.0.1-beta.6".into(), "2.0.1".into()), -1);
    }
}

// ==================== 云盘通用纯工具桥（Core 单点） ====================

#[derive(serde::Serialize)]
pub struct CloudFileNameContract {
    pub title: String,
    pub artist: Option<String>,
}

/// 云盘文件名拆分（Core `cloud::cloud_filename::cloud_split_filename`）。
#[tauri::command]
pub fn parse_cloud_file_name_core(raw: String) -> CloudFileNameContract {
    let parts = xianyu_core::cloud::cloud_filename::cloud_split_filename(&raw);
    CloudFileNameContract {
        title: parts.title,
        artist: parts.artist,
    }
}

/// 云盘缓存录音过滤（Core `cloud::scoped_query`，保留原始 CloudFile JSON 对象）。
#[tauri::command]
pub fn cloud_filter_cached_audio_core(
    files_json: String,
    keyword: String,
) -> Result<String, String> {
    xianyu_core::cloud::scoped_query::filter_cached_audio_json(&files_json, &keyword)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn md5_hex_core(input: String) -> String {
    xianyu_core::cloud::md5_hex(&input)
}

#[tauri::command]
pub fn sha1_hex_core(input: String) -> String {
    xianyu_core::cloud::sha1_hex(&input)
}

#[tauri::command]
pub fn uuid_v4_core() -> String {
    xianyu_core::cloud::uuid_v4()
}

#[cfg(test)]
mod util_tests {
    use super::*;

    #[test]
    fn cloud_util_commands_match_core() {
        let parts = parse_cloud_file_name_core("Artist - Title (FLAC).flac".into());
        assert_eq!(parts.title, "Title");
        assert_eq!(parts.artist.as_deref(), Some("Artist"));
        let files = r#"[{"id":"a","name":"Song.mp3","isDir":false},{"id":"b","name":"dir","isDir":true}]"#;
        let out = cloud_filter_cached_audio_core(files.into(), "song".into()).unwrap();
        assert!(out.contains(r#""a""#));
        assert!(!out.contains(r#""b""#));
        assert_eq!(md5_hex_core("abc".into()), "900150983cd24fb0d6963f7d28e17f72");
        assert_eq!(sha1_hex_core("abc".into()), "a9993e364706816aba3e25717850c26c9cd0d89d");
        assert_eq!(uuid_v4_core().len(), 36);
    }
}
