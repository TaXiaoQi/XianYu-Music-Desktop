//! AirPlay 发送端 Tauri 命令层（镜像 dlna/commands.rs 的签名风格）。
//!
//! 前端语义与 DLNA 投屏一致：接管式（cast 时本地暂停），进度/音量/播放控制
//! 路由到会话；连接失败由前端 toast 并恢复本地播放。

use super::{AirPlayCore, AirPlayDevice, AirPlaySessionState};
use crate::dlna::MediaPayload;
use tauri::State;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AirPlaySearchResult {
    pub devices: Vec<AirPlayDevice>,
}

/// 搜索局域网内可用的 AirPlay 音频接收器（v1 / et=0）。
#[tauri::command]
pub async fn airplay_search_devices(timeout_ms: u64) -> Result<Vec<AirPlayDevice>, String> {
    // mDNS browse 是阻塞 IO：放阻塞线程池避免卡 async runtime
    tauri::async_runtime::spawn_blocking(move || super::discover::search_devices(timeout_ms))
        .await
        .map_err(|e| format!("AirPlay 搜索任务失败: {e}"))
}

/// 连接 AirPlay 设备（建立 RAOP 会话；会话顶替旧连接）。
#[tauri::command]
pub async fn airplay_connect(device: AirPlayDevice) -> Result<(), String> {
    AirPlayCore::connect(device)
}

/// 断开会话（teardown RAOP + 终止会话线程）。
#[tauri::command]
pub async fn airplay_disconnect() -> Result<(), String> {
    AirPlayCore::disconnect()
}

/// 推流一首曲子（本地文件与远程直链统一经 symphonia 解码推流）。
#[tauri::command]
pub async fn airplay_cast_set_uri(
    device: AirPlayDevice,
    media: MediaPayload,
    title: String,
    artist: String,
    duration_ms: u64,
) -> Result<(), String> {
    let _ = (device, title, artist); // 连接已由 airplay_connect 建立；设备一致性由前端保证
    if !matches!(media, MediaPayload::LocalFile { .. } | MediaPayload::Remote { .. }) {
        return Err("AirPlay 推流仅支持本地文件/远程直链".into());
    }
    AirPlayCore::start_playback(media, 0.0, duration_ms as f64 / 1000.0)
}

#[tauri::command]
pub async fn airplay_play() -> Result<(), String> {
    AirPlayCore::resume()
}

#[tauri::command]
pub async fn airplay_pause() -> Result<(), String> {
    AirPlayCore::pause()
}

#[tauri::command]
pub async fn airplay_stop() -> Result<(), String> {
    AirPlayCore::stop()
}

#[tauri::command]
pub async fn airplay_seek(secs: f64) -> Result<(), String> {
    AirPlayCore::seek(secs)
}

#[tauri::command]
pub async fn airplay_set_volume(percent: u8) -> Result<(), String> {
    AirPlayCore::set_volume(percent)
}

#[tauri::command]
pub async fn airplay_get_state(_state: State<'_, crate::player::types::PlayerState>) -> Result<AirPlaySessionState, String> {
    Ok(AirPlayCore::get_state())
}
