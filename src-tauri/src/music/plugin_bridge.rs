//! Core 插件规则 / 失败策略 / 设置分节合并的 Tauri 命令桥。
//!
//! 前端 TS 保留的本地实现仅作为 IPC 不可用（测试/离线/旧版本）时的
//! fallback；运行时优先走这里统一调用 XianYu-Music-Core。

use serde_json::{json, Value};
use xianyu_core::plugins::error_patterns;
use xianyu_core::plugins::failure_ledger::{self, FailureClass};
use xianyu_core::plugins::format_rules;
use xianyu_core::plugins::runtime_rules;
use xianyu_core::settings_sync;

fn parse_json_or_null(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or(Value::Null)
}

fn parse_failure_class(class: &str) -> FailureClass {
    match class {
        "deterministic" => FailureClass::Deterministic,
        "capability" => FailureClass::Capability,
        "auth" => FailureClass::Auth,
        _ => FailureClass::Transient,
    }
}

#[tauri::command]
pub fn plugin_detect_format_core(script: String) -> String {
    format_rules::detect_format(&script).to_string()
}

#[tauri::command]
pub fn plugin_is_lx_script_core(script: String, rules_json: Option<String>) -> bool {
    if let Some(raw) = rules_json.filter(|s| !s.trim().is_empty()) {
        if let Ok(v) = serde_json::from_str::<Value>(&raw) {
            let rules = format_rules::merge_format_rules(&v);
            return format_rules::detect_format_with(&script, &rules) == "lx";
        }
    }
    format_rules::is_lx_script(&script)
}

#[tauri::command]
pub fn plugin_is_baka_v2_script_core(script: String, marker: Option<String>) -> bool {
    format_rules::is_baka_v2_script_with_marker(&script, marker.as_deref().unwrap_or(""))
}

#[tauri::command]
pub fn plugin_is_song_level_error_core(
    message: String,
    patterns_json: Option<String>,
) -> bool {
    let patterns: Vec<String> = patterns_json
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default();
    error_patterns::is_song_level_error(&message, &patterns)
}

#[tauri::command]
pub fn plugin_classify_failure_core(message: String) -> String {
    failure_ledger::classify_failure(&message).as_str().to_string()
}

#[tauri::command]
pub fn plugin_failure_ban_ttl_core(class: String, consecutive_failures: u32) -> u64 {
    failure_ledger::ban_ttl(parse_failure_class(&class), consecutive_failures)
}

#[tauri::command]
pub fn plugin_failure_policy_core() -> String {
    let patterns = json!({
        "deterministic": error_patterns::deterministic_failure_patterns(),
        "capability": error_patterns::capability_patterns(),
        "auth": error_patterns::auth_fail_patterns(),
    });
    json!({
        "classification": {
            "order": ["deterministic", "capability", "auth"],
            "fallbackClass": "transient",
            "patterns": patterns,
        },
        "ttl": {
            "deterministic": {
                "base": failure_ledger::DETERMINISTIC_BAN_TTL_SECS,
                "threshold": 0,
                "doubling": false,
                "cap": failure_ledger::DETERMINISTIC_BAN_TTL_SECS,
            },
            "capability": {
                "base": failure_ledger::CAPABILITY_BAN_TTL_SECS,
                "threshold": 0,
                "doubling": false,
                "cap": failure_ledger::CAPABILITY_BAN_TTL_SECS,
            },
            "auth": {
                "base": failure_ledger::AUTH_BAN_TTL_BASE_SECS,
                "threshold": failure_ledger::AUTH_BAN_THRESHOLD,
                "doubling": true,
                "cap": failure_ledger::AUTH_BAN_TTL_MAX_SECS,
            },
            "transient": {
                "base": failure_ledger::TRANSIENT_BAN_TTL_SECS,
                "threshold": 0,
                "doubling": false,
                "cap": failure_ledger::TRANSIENT_BAN_TTL_SECS,
            },
        },
    })
    .to_string()
}

// =========================================================================
// 插件运行时编排规则（Core plugins::runtime_rules）：纯判定/归一化命令。
// 前端 TS 主路径优先经这些命令走 Core；宿主不可用或失败时保留 TS fallback。
// =========================================================================

fn core_err<T>(result: Result<T, xianyu_core::error::CoreError>) -> Result<T, String> {
    result.map_err(String::from)
}

#[tauri::command]
pub fn plugin_normalize_user_variables_core(raw_json: String) -> Result<String, String> {
    core_err(runtime_rules::normalize_plugin_user_variables(&raw_json))
}

#[tauri::command]
pub fn plugin_extract_user_variables_core(script: String) -> Result<String, String> {
    core_err(runtime_rules::extract_plugin_user_variables_from_script(&script))
}

#[tauri::command]
pub fn plugin_parse_lx_script_info_core(script: String) -> String {
    runtime_rules::parse_lx_script_info(&script)
}

#[tauri::command]
pub fn plugin_normalize_lx_music_url_core(response_json: String) -> Option<String> {
    runtime_rules::normalize_lx_music_url(&response_json)
}

#[tauri::command]
pub fn plugin_normalize_lx_lyric_response_core(response_json: String) -> Result<String, String> {
    core_err(runtime_rules::normalize_lx_lyric_response(&response_json))
}

#[tauri::command]
pub fn plugin_infer_actual_quality_core(
    result_json: Option<String>,
    url: String,
    fallback: Option<String>,
) -> String {
    match result_json {
        Some(result_json) => runtime_rules::infer_actual_quality_from_plugin_result(
            &result_json,
            &url,
            fallback.as_deref(),
        ),
        None => runtime_rules::infer_actual_quality_from_media_url(&url, fallback.as_deref()),
    }
}

#[tauri::command]
pub fn plugin_is_action_not_supported_core(message: String) -> bool {
    runtime_rules::is_action_not_supported(&message)
}

#[tauri::command]
pub fn plugin_is_unsupported_quality_core(message: String) -> bool {
    runtime_rules::is_unsupported_quality_error(&message)
}

#[tauri::command]
pub fn plugin_is_fatal_media_source_error_core(message: String) -> bool {
    runtime_rules::is_fatal_media_source_error(&message)
}

#[tauri::command]
pub fn plugin_extract_supported_quality_core(message: String) -> String {
    runtime_rules::extract_only_supported_quality(&message)
}

#[tauri::command]
pub fn plugin_detect_lyric_format_core(content: String) -> String {
    runtime_rules::detect_lyric_format(&content)
}

#[tauri::command]
pub fn plugin_clean_kugou_url_core(raw: String) -> String {
    runtime_rules::clean_kugou_plugin_url(&raw)
}

#[tauri::command]
pub fn plugin_normalize_supported_qualities_core(raw_json: String) -> Result<String, String> {
    core_err(runtime_rules::normalize_supported_qualities(&raw_json))
}

#[tauri::command]
pub fn plugin_adapt_baka_media_item_core(
    source_text: String,
    media_item_json: String,
    quality_key: String,
) -> Result<String, String> {
    core_err(runtime_rules::adapt_baka_media_item_for_quality(
        &source_text,
        &media_item_json,
        &quality_key,
    ))
}

#[tauri::command]
pub fn plugin_is_likely_kugou_proxy_url_core(url: String) -> bool {
    runtime_rules::is_likely_kugou_proxy_api_url(&url)
}

#[tauri::command]
pub fn merge_settings_by_section_core(
    local_ts_json: String,
    cloud_ts_json: String,
    local_payload_json: String,
    cloud_payload_json: String,
    section_keys: Vec<String>,
) -> String {
    let local_ts = parse_json_or_null(&local_ts_json);
    let cloud_ts = parse_json_or_null(&cloud_ts_json);
    let local_payload = parse_json_or_null(&local_payload_json);
    let cloud_payload = parse_json_or_null(&cloud_payload_json);
    let keys: Vec<&str> = section_keys.iter().map(String::as_str).collect();
    let merged = settings_sync::merge_settings_by_section(
        &local_ts,
        &cloud_ts,
        &local_payload,
        &cloud_payload,
        &keys,
    );
    json!({
        "merged": merged.merged,
        "cloudWonSections": merged.cloud_won_keys,
        "localWonSections": merged.local_won_keys,
        "mergedSectionTs": merged.merged_ts,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_format_commands_match_core() {
        assert_eq!(plugin_detect_format_core("const on = lx.on('request', fn)".into()), "lx");
        assert!(plugin_is_lx_script_core(
            r#"const x = 1; lx.on("request", handler);"#.into(),
            Some(r#"{"lxPatterns":[{"pattern":"lx\\.on\\s*\\("}]}"#.into()),
        ));
        assert!(plugin_is_baka_v2_script_core(
            "// @x-provider 3\n...".into(),
            Some("^//\\s*@x-provider\\s+3".into()),
        ));
        assert!(plugin_is_song_level_error_core(
            "该歌曲已下架".into(),
            None,
        ));
        assert!(plugin_is_song_level_error_core(
            "自定义错误".into(),
            Some(r#"["自定义错误"]"#.into()),
        ));
    }

    #[test]
    fn failure_policy_commands_match_core() {
        assert_eq!(plugin_classify_failure_core("Block IP detected".into()), "deterministic");
        assert_eq!(plugin_classify_failure_core("网络超时".into()), "transient");
        assert_eq!(plugin_failure_ban_ttl_core("auth".into(), 5), 30);
        assert_eq!(plugin_failure_ban_ttl_core("auth".into(), 6), 60);
        assert_eq!(plugin_failure_ban_ttl_core("auth".into(), 100), 600);
        let policy: Value = serde_json::from_str(&plugin_failure_policy_core()).unwrap();
        assert_eq!(policy["ttl"]["auth"]["threshold"], 5);
    }

    #[test]
    fn runtime_rules_commands_match_core() {
        let vars = plugin_normalize_user_variables_core(
            r#"[{"key":"token","type":"password","required":true}]"#.into(),
        )
        .unwrap();
        let parsed: Value = serde_json::from_str(&vars).unwrap();
        assert_eq!(parsed[0]["name"], "token");
        assert_eq!(parsed[0]["required"], true);

        let extracted = plugin_extract_user_variables_core(
            "const p = { userVariables: [{ name: 'cookie', title: 'Cookie' }] };".into(),
        )
        .unwrap();
        let parsed: Value = serde_json::from_str(&extracted).unwrap();
        assert_eq!(parsed[0]["name"], "cookie");

        let info: Value =
            serde_json::from_str(&plugin_parse_lx_script_info_core(
                "/*\n * @name 落雪\n * @version 2\n * @homepage https://x.example\n */".into(),
            ))
            .unwrap();
        assert_eq!(info["name"], "落雪");
        assert_eq!(info["homepage"], "https://x.example");

        assert_eq!(
            plugin_normalize_lx_music_url_core(r#"{"url":"https://x/a.mp3"}"#.into()),
            Some("https://x/a.mp3".into())
        );
        let lyric = plugin_normalize_lx_lyric_response_core(
            r#"{"lyric":"[00:01.00]hi","tlyric":"译"}"#.into(),
        )
        .unwrap();
        let parsed: Value = serde_json::from_str(&lyric).unwrap();
        assert_eq!(parsed["lyric"], "[00:01.00]hi");

        assert_eq!(
            plugin_infer_actual_quality_core(
                Some(r#"{"quality":"flac"}"#.into()),
                "https://x/a.mp3".into(),
                None,
            ),
            "flac"
        );
        assert_eq!(
            plugin_infer_actual_quality_core(None, "https://x/a.mp3?br=320k".into(), None),
            "320k"
        );

        assert!(plugin_is_action_not_supported_core("action not support".into()));
        assert!(plugin_is_unsupported_quality_core("不支持该音质".into()));
        assert!(plugin_is_fatal_media_source_error_core("解密 playauth 失败".into()));
        assert_eq!(
            plugin_extract_supported_quality_core("仅支持 128k".into()),
            "128k"
        );
        assert_eq!(
            plugin_detect_lyric_format_core("[00:01.00]x".into()),
            "lrc"
        );
        assert_eq!(
            plugin_clean_kugou_url_core("x https://a/b.mp3\")".into()),
            "https://a/b.mp3"
        );
        assert_eq!(
            plugin_normalize_supported_qualities_core(r#"["128k","flac","spatial"]"#.into())
                .unwrap(),
            r#"["128k","flac","spatial"]"#
        );
        let adapted = plugin_adapt_baka_media_item_core(
            "酷狗 kg".into(),
            r#"{"id":"a","hash":"h","320hash":"h320"}"#.into(),
            "320k".into(),
        )
        .unwrap();
        let parsed: Value = serde_json::from_str(&adapted).unwrap();
        assert_eq!(parsed["id"], "h320");
        assert!(plugin_is_likely_kugou_proxy_url_core(
            "https://haitangw.cc/kg.php?type=1".into()
        ));
    }

    #[test]
    fn settings_merge_command_matches_core() {
        let out = merge_settings_by_section_core(
            r#"{"theme":2,"volume":2}"#.into(),
            r#"{"theme":3,"volume":1}"#.into(),
            r#"{"theme":"dark","volume":50}"#.into(),
            r#"{"theme":"light","volume":20}"#.into(),
            vec!["theme".into(), "volume".into()],
        );
        let v: Value = serde_json::from_str(&out).unwrap();
        assert_eq!(v["merged"]["theme"], "light");
        assert_eq!(v["merged"]["volume"], 50);
        assert_eq!(v["cloudWonSections"], json!(["theme"]));
        assert_eq!(v["localWonSections"], json!(["volume"]));
    }
}
