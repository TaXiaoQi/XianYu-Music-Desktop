use super::common::{LyricResult, LyricSongInfo};
use super::{
    kugou::fetch_kg_lyric, kw::fetch_kw_lyric, migu::fetch_mg_lyric, netease::fetch_wy_lyric,
    qq::fetch_tx_lyric,
};
use crate::error::CommandError;

// ==================== Tauri Command ====================

#[tauri::command]
pub async fn fetch_lyric_from_source(
    source: String,
    song_info: LyricSongInfo,
) -> Result<Option<LyricResult>, CommandError> {
    let result = match source.as_str() {
        "kg" => fetch_kg_lyric(&song_info).await.map_err(CommandError::network)?,
        "kw" => fetch_kw_lyric(&song_info).await.map_err(CommandError::network)?,
        "tx" => fetch_tx_lyric(&song_info).await.map_err(CommandError::network)?,
        "wy" => fetch_wy_lyric(&song_info).await.map_err(CommandError::network)?,
        "mg" => fetch_mg_lyric(&song_info).await.map_err(CommandError::network)?,
        _ => return Ok(None),
    };
    Ok(result)
}
