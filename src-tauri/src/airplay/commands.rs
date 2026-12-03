//! AirPlay 发送端 Tauri 命令层（镜像 dlna/commands.rs 的签名风格）。
//!
//! 前端语义与 DLNA 投屏一致：接管式（cast 时本地暂停），进度/音量/播放控制
//! 路由到会话；连接失败由前端 toast 并恢复本地播放。

use super::{AirPlayCore, AirPlayDevice, AirPlaySessionState};
use crate::dlna::MediaPayload;
use tauri::State;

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

/// 断开会话（teardown RAOP + 终止会话线程）。多房间下断开全部会话。
#[tauri::command]
pub async fn airplay_disconnect() -> Result<(), String> {
    AirPlayCore::disconnect()
}

/// 断开指定设备的会话（多房间单设备断开）。
#[tauri::command]
pub async fn airplay_disconnect_device(device_id: String) -> Result<(), String> {
    AirPlayCore::disconnect_device(&device_id)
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

/// 全部会话状态快照（多房间；旧 airplay_get_state 保留兼容，取首个活跃会话）。
#[tauri::command]
pub async fn airplay_get_states(_state: State<'_, crate::player::types::PlayerState>) -> Result<Vec<AirPlaySessionState>, String> {
    Ok(AirPlayCore::get_states())
}

// ---------------------------------------------------------------------------
// 接收端（本机作为 AirPlay 音箱）
// ---------------------------------------------------------------------------

/// 启用接收端：mDNS 宣告 + RTSP 服务。返回 RTSP 端口。
#[tauri::command]
pub async fn airplay_receiver_enable(instance_name: String) -> Result<u16, String> {
    tauri::async_runtime::spawn_blocking(move || super::receiver::ReceiverCore::enable(&instance_name))
        .await
        .map_err(|e| format!("AirPlay 接收端任务失败: {e}"))?
}

/// 停用接收端。
#[tauri::command]
pub async fn airplay_receiver_disable() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(super::receiver::ReceiverCore::disable)
        .await
        .map_err(|e| format!("AirPlay 接收端任务失败: {e}"))?
}

/// 接收端状态快照。
#[tauri::command]
pub async fn airplay_receiver_status() -> Result<super::receiver::ReceiverStatus, String> {
    Ok(super::receiver::ReceiverCore::status())
}
