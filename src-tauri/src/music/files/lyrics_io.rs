// 歌词文件读写 / 内嵌歌词 / 远程侧车歌词统一在共享 core
// （xianyu_core::music::lyrics）；桌面端只保留路径安全校验与类型化返回。

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::lyrics::{build_structured_lyrics_payload, StructuredLyricsPayload};
use crate::music::types::LyricsStorageSource;
use crate::remote::cache::is_remote_uri;
use crate::security::path_validator;

fn validate_local_path(path: &str) -> Result<(), CommandError> {
    if is_remote_uri(path) {
        return Ok(());
    }
    path_validator::validate_path(path, None).map_err(CommandError::invalid_argument)?;
    Ok(())
}

#[tauri::command]
pub fn read_lyrics_file(path: String) -> Result<String, CommandError> {
    let validated = path_validator::validate_path(&path, None)
        .map_err(CommandError::invalid_argument)?;
    xianyu_core::music::lyrics::read_lyrics_file(validated.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn parse_lyrics_text(text: String) -> Result<StructuredLyricsPayload, CommandError> {
    Ok(build_structured_lyrics_payload(text))
}

#[tauri::command]
pub async fn get_song_lyrics_payload(
    path: String,
    db_state: State<'_, DbState>,
) -> Result<serde_json::Value, CommandError> {
    validate_local_path(&path)?;
    let json =
        xianyu_core::music::lyrics::get_song_lyrics_payload(path, db_state.conn.clone()).await?;
    serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))
}

#[tauri::command]
pub async fn get_song_lyrics_for_edit(path: String) -> Result<serde_json::Value, CommandError> {
    validate_local_path(&path)?;
    let json = xianyu_core::music::lyrics::get_song_lyrics_for_edit(path).await?;
    serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))
}

#[tauri::command]
pub async fn save_song_lyrics(
    path: String,
    lyrics: String,
    source: LyricsStorageSource,
    source_path: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    validate_local_path(&path)?;
    let json =
        xianyu_core::music::lyrics::save_song_lyrics(path, lyrics, source, source_path).await?;
    serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))
}
