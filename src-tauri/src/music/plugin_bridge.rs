//! Core 插件规则 / 失败策略 / 设置分节合并的 Tauri 命令桥。
//!
//! 前端 TS 保留的本地实现仅作为 IPC 不可用（测试/离线/旧版本）时的
//! fallback；运行时优先走这里统一调用 XianYu-Music-Core。

use serde_json::{json, Value};
use xianyu_core::plugins::error_patterns;
use xianyu_core::plugins::failure_ledger::{self, FailureClass};
use xianyu_core::plugins::format_rules;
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
    fn settings_merge_command_matches_core() {
        let out = merge_settings_by_section_core(
            r#"{"theme":2,"volume":1}"#.into(),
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
