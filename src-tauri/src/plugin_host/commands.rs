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
