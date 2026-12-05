use super::types::{
    CastMediaInfo, CastTransportState, DlnaDevice, DmrHost, DmrPlaybackReport, MediaPayload,
    TransportState,
};
use super::DlnaCore;
use crate::player::types::{PlayerState, SharedProgress};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use xianyu_core::error::CommandError;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DlnaRendererStatus {
    pub running: bool,
    pub friendly_name: String,
    pub port: u16,
}

struct PlayerDmrHost {
    progress: Arc<SharedProgress>,
    user_volume: Arc<AtomicU32>,
}

impl DmrHost for PlayerDmrHost {
    fn playback_snapshot(&self) -> DmrPlaybackReport {
        let samples = self.progress.samples_played.load(Ordering::Relaxed);
        let rate = self.progress.sample_rate.load(Ordering::Relaxed);
        let channels = self.progress.channels.load(Ordering::Relaxed);
        let position_secs = if rate > 0 && channels > 0 {
            samples as f64 / (rate as u64 * channels as u64) as f64
        } else {
            0.0
        };
        let duration_secs =
            f64::from_bits(self.progress.total_duration_secs.load(Ordering::Relaxed));
        let playing = self.progress.is_playing.load(Ordering::Relaxed);
        let has_media = rate > 0 && channels > 0;
        let state = if !has_media {
            TransportState::NoMedia
        } else if playing {
            TransportState::Playing
        } else {
            TransportState::PausedPlayback
        };
        DmrPlaybackReport {
            state,
            position_secs,
            duration_secs,
        }
    }

    fn volume_snapshot(&self) -> (u8, bool) {
        let v = f32::from_bits(self.user_volume.load(Ordering::Relaxed));
        ((v.clamp(0.0, 1.0) * 100.0).round() as u8, false)
    }
}

fn fallback_friendly_name() -> String {
    // 用户未自定义时的默认设备名；移动端同款逻辑用「弦予音乐-移动端」
    "弦予音乐-桌面端".to_string()
}

// ---------------- 发送端（DMC） ----------------

#[tauri::command]
pub async fn dlna_search_devices(timeout_ms: u64) -> Result<Vec<DlnaDevice>, CommandError> {
    Ok(DlnaCore::shared().search_devices(timeout_ms).await)
}

#[tauri::command]
pub async fn dlna_cast_set_uri(
    device: DlnaDevice,
    media: MediaPayload,
    cover: Option<MediaPayload>,
    lyric: Option<MediaPayload>,
    title: String,
    artist: String,
    album: String,
    duration_ms: u64,
) -> Result<CastMediaInfo, CommandError> {
    eprintln!(
        "[dlna] cast_set_uri -> avt={:?} title={title} media={media:?}",
        device.avt_control_url
    );
    let r = DlnaCore::shared()
        .cast_set_uri(&device, media, cover, lyric, &title, &artist, &album, duration_ms)
        .await
        .map_err(CommandError::internal);
    eprintln!("[dlna] cast_set_uri <= {:?}", r.as_ref().map(|i| i.media_url.clone()));
    r
}

#[tauri::command]
pub async fn dlna_cast_play(device: DlnaDevice) -> Result<(), CommandError> {
    DlnaCore::shared().cast_play(&device).await.map_err(CommandError::internal)
}

#[tauri::command]
pub async fn dlna_cast_pause(device: DlnaDevice) -> Result<(), CommandError> {
    DlnaCore::shared().cast_pause(&device).await.map_err(CommandError::internal)
}

#[tauri::command]
pub async fn dlna_cast_stop(device: DlnaDevice) -> Result<(), CommandError> {
    DlnaCore::shared().cast_stop(&device).await.map_err(CommandError::internal)
}

#[tauri::command]
pub async fn dlna_cast_seek(device: DlnaDevice, secs: f64) -> Result<(), CommandError> {
    DlnaCore::shared().cast_seek(&device, secs).await.map_err(CommandError::internal)
}

#[tauri::command]
pub async fn dlna_cast_set_volume(device: DlnaDevice, percent: u8) -> Result<(), CommandError> {
    DlnaCore::shared().cast_set_volume(&device, percent).await.map_err(CommandError::internal)
}

#[tauri::command]
pub async fn dlna_cast_get_state(device: DlnaDevice) -> Result<CastTransportState, CommandError> {
    DlnaCore::shared().cast_get_state(&device).await.map_err(CommandError::internal)
}

#[tauri::command]
pub fn dlna_update_media_token(token: String, payload: MediaPayload) -> bool {
    DlnaCore::shared().update_media_token(&token, payload)
}

/// 解析渲染器收到的 LoadUri 媒体 URL（/media/{token}）为本地文件/直链载荷。
/// 前端据此后落地本地播放（控制点遥控本机播放）。
#[tauri::command]
pub async fn dlna_resolve_media_uri(uri: String) -> Result<Option<MediaPayload>, CommandError> {
    Ok(DlnaCore::shared().resolve_media_token(&uri))
}

// ---------------- 接收端（DMR） ----------------

#[tauri::command]
pub async fn dlna_enable_renderer(
    friendly_name: String,
    udn: String,
    state: State<'_, PlayerState>,
    app: AppHandle,
) -> Result<u16, CommandError> {
    let name = if friendly_name.trim().is_empty() {
        fallback_friendly_name()
    } else {
        friendly_name.trim().to_string()
    };
    // 前端持久化的 UDN 自带 "uuid:" 前缀，协议层统一裸 UUID，避免 USN/描述里出现 uuid:uuid:
    let udn = udn.trim().trim_start_matches("uuid:").to_string();
    let core = DlnaCore::shared();
    let host = Arc::new(PlayerDmrHost {
        progress: state.progress.clone(),
        user_volume: state.user_volume.clone(),
    });
    let port = core
        .enable_renderer(
            super::types::RendererConfig {
                friendly_name: name,
                udn,
            },
            host,
        )
        .await?;

    if let Some(mut rx) = core.take_dmr_command_rx().await {
        std::thread::spawn(move || {
            while let Some(cmd) = rx.blocking_recv() {
                let payload = serde_json::to_value(&cmd).unwrap_or_default();
                if app.emit("dlna:dmr-command", payload).is_err() {
                    eprintln!("[dlna] DMR 命令事件发送失败，继续消费队列");
                }
            }
        });
    }
    Ok(port)
}

#[tauri::command]
pub async fn dlna_disable_renderer() -> Result<(), CommandError> {
    DlnaCore::shared().disable_renderer().await;
    Ok(())
}

#[tauri::command]
pub fn dlna_renderer_status() -> DlnaRendererStatus {
    let core = DlnaCore::shared();
    let running = core.renderer_running();
    let (friendly_name, port) = core.renderer_info().unwrap_or_default();
    DlnaRendererStatus {
        running,
        friendly_name,
        port,
    }
}
