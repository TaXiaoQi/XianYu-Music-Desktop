// 歌词抓取 / QRC 解密统一在共享 core（xianyu_core::music::lyric_fetcher）。
// 桌面端只保留 Tauri command 适配，公开路径 fetch_lyric_from_source /
// decrypt_plugin_lyric / LyricSongInfo / LyricResult 保持不变。

use crate::error::CommandError;
pub use xianyu_core::music::lyric_fetcher::{LyricResult, LyricSongInfo};

#[tauri::command]
pub async fn fetch_lyric_from_source(
    source: String,
    song_info: LyricSongInfo,
) -> Result<Option<LyricResult>, CommandError> {
    xianyu_core::music::lyric_fetcher::fetch_lyric_from_source(source, song_info)
        .await
        .map_err(|e| CommandError::network(e.to_string()))
}

#[tauri::command]
pub async fn decrypt_plugin_lyric(encrypted_hex: String) -> Result<String, CommandError> {
    xianyu_core::music::lyric_fetcher::qrc_decrypt(&encrypted_hex).map_err(|e| {
        let message = e.to_string();
        if message == "Invalid hex data" {
            CommandError::invalid_argument(message)
        } else {
            CommandError::internal(message)
        }
    })
}
