use super::store::CookieEntry;
use super::{EngineCallResult, EngineLoadResult, PluginEngine, PluginEventEmitter};
use std::collections::HashMap;
use std::sync::Arc;
use tauri::Manager;
use xianyu_core::error::CommandError;

pub struct PluginEngineState {
    pub engine: PluginEngine,
}

pub fn init_engine_state(app: &tauri::AppHandle) -> PluginEngineState {
    let store_path = app
        .path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("plugin_host_store.json"));
    // LX 插件 updateAlert 自报更新 → 经 Tauri 事件推给前端弹窗展示
    let app_handle = app.clone();
    let emitter: PluginEventEmitter = Arc::new(move |event, payload| {
        use tauri::Emitter;
        let _ = app_handle.emit(event, payload);
    });
    PluginEngineState {
        engine: PluginEngine::with_emitter(store_path, Some(emitter)),
    }
}

#[tauri::command]
pub async fn plugin_engine_load_musicfree(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    script: String,
    user_vars_json: String,
) -> Result<EngineLoadResult, CommandError> {
    Ok(state
        .engine
        .load_musicfree(&plugin_id, &script, &user_vars_json)
        .await)
}

#[tauri::command]
pub async fn plugin_engine_load_lx(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    script: String,
    script_info_json: String,
) -> Result<EngineLoadResult, CommandError> {
    Ok(state
        .engine
        .load_lx(&plugin_id, &script, &script_info_json)
        .await)
}

#[tauri::command]
pub async fn plugin_engine_call(
    state: tauri::State<'_, PluginEngineState>,
    plugin_id: String,
    method: String,
    args_json: String,
    user_vars_json: Option<String>,
    timeout_ms: u64,
) -> Result<EngineCallResult, CommandError> {
    Ok(state
        .engine
        .call(
            &plugin_id,
            &method,
            &args_json,
            user_vars_json.as_deref(),
            timeout_ms,
        )
        .await)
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
