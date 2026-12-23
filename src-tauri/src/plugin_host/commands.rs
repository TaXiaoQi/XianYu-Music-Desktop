use std::collections::HashMap;
use std::sync::{Arc, Mutex as StdMutex};

use tauri::Manager;
use xianyu_core::error::CommandError;
use xianyu_core::plugin_host::{
    CookieEntry, EngineCallResult, EngineLoadResult, HttpClientFactory, PluginEngine,
};
use xianyu_core::plugins::runtime_rules::{AuthFailureOutcome, RuntimePolicyState};

pub struct PluginEngineState {
    pub engine: PluginEngine,
    pub policy: StdMutex<RuntimePolicyState>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn emit_lx_update_alerts(app: &tauri::AppHandle, alerts: &Option<Vec<serde_json::Value>>) {
    use tauri::Emitter;
    let Some(items) = alerts else {
        return;
    };
    for payload in items {
        let _ = app.emit("plugin-lx-update-alert", payload.clone());
    }
}

pub fn init_engine_state(app: &tauri::AppHandle) -> PluginEngineState {
    let store_path = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("plugin_host_store.json"));
    // 桌面端注入系统代理 client builder，同时保留 SSRF 逐跳校验 + DNS pinning。
    let factory: HttpClientFactory = Arc::new(|redirect_limit| {
        let policy = if redirect_limit == 0 {
            reqwest::redirect::Policy::none()
        } else {
            crate::security::ssrf::limited_redirect_policy(
                redirect_limit,
                crate::security::ssrf::redirect_target_allowed,
            )
        };
        crate::netproxy::client_builder()
            .redirect(policy)
            .dns_resolver(crate::security::ssrf::pinned_dns_resolver())
            .gzip(true)
            .brotli(true)
            .deflate(true)
            .user_agent(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 \
                 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
            )
            .build()
            .map_err(|e| e.to_string())
    });
    PluginEngineState {
        engine: PluginEngine::with_http_factory(store_path, Some(factory)),
        policy: StdMutex::new(RuntimePolicyState::new()),
    }
}

#[tauri::command]
pub async fn plugin_engine_load_musicfree(
    app: tauri::AppHandle,
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    script: String,
    user_vars_json: String,
) -> Result<EngineLoadResult, CommandError> {
    let result = state
        .engine
        .load_musicfree(&plugin_id, &script, &user_vars_json)
        .await;
    emit_lx_update_alerts(&app, &result.lx_update_alerts);
    Ok(result)
}

#[tauri::command]
pub async fn plugin_engine_load_lx(
    app: tauri::AppHandle,
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    script: String,
    script_info_json: String,
) -> Result<EngineLoadResult, CommandError> {
    let result = state
        .engine
        .load_lx(&plugin_id, &script, &script_info_json)
        .await;
    emit_lx_update_alerts(&app, &result.lx_update_alerts);
    Ok(result)
}

#[tauri::command]
pub async fn plugin_engine_call(
    app: tauri::AppHandle,
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    method: String,
    args_json: String,
    user_vars_json: Option<String>,
    timeout_ms: u64,
) -> Result<EngineCallResult, CommandError> {
    let result = state
        .engine
        .call(
            &plugin_id,
            &method,
            &args_json,
            user_vars_json.as_deref(),
            timeout_ms,
        )
        .await;
    emit_lx_update_alerts(&app, &result.lx_update_alerts);
    Ok(result)
}

#[tauri::command]
pub async fn plugin_engine_destroy(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
) -> Result<(), CommandError> {
    state.engine.unload(&plugin_id).await;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreImportPayload {
    pub cookies: HashMap<String, CookieEntry>,
    pub storage: HashMap<String, String>,
}

#[tauri::command]
pub async fn plugin_engine_store_import(
    state: tauri::State<'_, PluginEngineState>,
    payload: StoreImportPayload,
) -> Result<(), CommandError> {
    state
        .engine
        .store()
        .import_local(payload.cookies, payload.storage);
    Ok(())
}

#[tauri::command]
pub async fn plugin_engine_cookie_header_for_domain(
    state: tauri::State<'_, PluginEngineState>,
    domain: String,
) -> Result<String, CommandError> {
    Ok(state.engine.store().cookie_header_for_domain(&domain))
}

// =========================================================================
// 音乐直链解析策略（三端单点，core plugins::resolve_plan）：纯策略无 IO，
// 与 Mobile/Watch 的 frb 接口同名同语义（plugin_* 前缀 + JSON 进出）。
// =========================================================================

/// 解析缓存键的歌曲 id：kg 取对应档位 hash、mg 取 copyrightId、其余 songmid。
#[tauri::command]
pub fn plugin_lx_cache_song_id(
    song_info_json: String,
    quality: String,
) -> Result<String, String> {
    xianyu_core::plugins::resolve_plan::lx_cache_song_id(&song_info_json, &quality)
        .map_err(String::from)
}

/// kg 源按请求档位改写 hash（选中档写入 hash + 档位字段并清更高档）。
#[tauri::command]
pub fn plugin_kg_quality_hash_song_info(
    song_info_json: String,
    quality: String,
) -> Result<String, String> {
    xianyu_core::plugins::resolve_plan::kg_quality_hash_song_info(&song_info_json, &quality)
        .map_err(String::from)
}

/// 解析候选计划：启用 lx 插件中声明支持该音源者优先，无声明返回空数组。
#[tauri::command]
pub fn plugin_plan_music_url_resolve(
    plugins_json: String,
    source: String,
) -> Result<String, String> {
    xianyu_core::plugins::resolve_plan::plan_music_url_resolve(&plugins_json, &source)
        .map_err(String::from)
}

/// 从报错文案解析插件自报支持的档位（仅收录梯子内档位）。
#[tauri::command]
pub fn plugin_parse_supported_qualities(
    message: String,
    ladder_json: String,
) -> Result<String, String> {
    xianyu_core::plugins::resolve_plan::parse_supported_qualities(&message, &ladder_json)
        .map_err(String::from)
}

// =========================================================================
// 插件运行时策略状态机（Core plugins::runtime_rules::{RuntimePolicyState}）：
// 鉴权熔断 + LX 失败负缓存。状态由宿主托管，前端经命令读写（now 用本机时间）。
// =========================================================================

#[tauri::command]
pub fn plugin_runtime_auth_banned_until_core(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
) -> Option<u64> {
    let mut policy = state
        .policy
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    policy.auth_banned_until(&plugin_id, now_ms())
}

#[tauri::command]
pub fn plugin_runtime_auth_record_failure_core(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    message: String,
) -> Option<AuthFailureOutcome> {
    let mut policy = state
        .policy
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    policy.auth_record_failure(&plugin_id, &message, now_ms())
}

#[tauri::command]
pub fn plugin_runtime_auth_record_success_core(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
) {
    let mut policy = state
        .policy
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    policy.auth_record_success(&plugin_id);
}

#[tauri::command]
pub fn plugin_runtime_lx_negative_skip_core(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    source: String,
    quality: String,
) -> bool {
    let mut policy = state
        .policy
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    policy.lx_negative_should_skip(&plugin_id, &source, &quality, now_ms())
}

#[tauri::command]
pub fn plugin_runtime_lx_negative_record_core(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    source: String,
    quality: String,
    message: String,
) -> bool {
    let mut policy = state
        .policy
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    policy.lx_negative_record_failure(&plugin_id, &source, &quality, &message, now_ms())
}

#[tauri::command]
pub fn plugin_runtime_lx_negative_clear_core(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
) {
    let mut policy = state
        .policy
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    policy.lx_negative_clear(&plugin_id);
}

/// 按用户偏好从可用档位里挑一个（空串 = 无可挑）。
#[tauri::command]
pub fn plugin_pick_supported_quality(
    preferred: String,
    fallback: String,
    supported_json: String,
    ladder_json: String,
) -> Result<String, String> {
    xianyu_core::plugins::resolve_plan::pick_supported_quality(
        &preferred,
        &fallback,
        &supported_json,
        &ladder_json,
    )
    .map_err(String::from)
}
