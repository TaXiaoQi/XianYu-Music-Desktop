// LX 封面 URL / 换源兜底 / 汽水解链统一在共享 core
// （xianyu_core::music::url_resolver / lx_search）；桌面端只保留 Tauri command 包装。

use crate::error::CommandError;
pub use xianyu_core::music::url_resolver::{AlternativeSourceResult, LxTypeEntry, LxUrlSongInfo};

#[tauri::command]
pub async fn get_lx_cover(song_info: LxUrlSongInfo) -> Result<Option<String>, CommandError> {
    xianyu_core::music::url_resolver::get_lx_cover(song_info).await
}

#[tauri::command]
pub async fn resolve_qs_play(
    track_id: String,
    quality: String,
) -> Result<serde_json::Value, CommandError> {
    let payload = xianyu_core::music::lx_search::qs_resolve_play(&track_id, &quality)
        .await
        .map_err(|e| CommandError::network(e.to_string()))?;
    let cek = if payload.play_auth.is_empty() {
        None
    } else {
        xianyu_core::music::lx_search::qs_play_auth_to_cek(&payload.play_auth).ok()
    };
    Ok(serde_json::json!({
        "url": payload.url,
        "quality": payload.quality,
        "bitrate": payload.bitrate,
        "size": payload.size,
        "headers": {"User-Agent": xianyu_core::music::lx_search::QS_UA},
        "cek": cek,
    }))
}

#[tauri::command]
pub async fn find_alternative_lx_source(
    song_name: String,
    song_artist: String,
    song_duration: f64,
    failed_sources: Vec<String>,
) -> Result<Option<AlternativeSourceResult>, CommandError> {
    xianyu_core::music::url_resolver::find_alternative_lx_source(
        song_name,
        song_artist,
        song_duration,
        failed_sources,
    )
    .await
    .map_err(|e| CommandError::network(e.to_string()))
}
