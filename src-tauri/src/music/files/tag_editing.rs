// 歌曲信息编辑与详情查询：写标签/重解析/回写数据库统一在共享 core
// （xianyu_core::music::files）；桌面端保留路径安全校验与 Tauri 命令包装。

use tauri::State;

use crate::database::DbState;
use crate::error::CommandError;
use crate::music::types::SongInfoEditPayload;
use crate::remote::cache::is_remote_uri;
use crate::security::path_validator;

#[tauri::command]
pub fn save_song_info(
    _app: tauri::AppHandle,
    path: String,
    payload: SongInfoEditPayload,
    db_state: State<'_, DbState>,
) -> Result<serde_json::Value, CommandError> {
    if is_remote_uri(&path) {
        return Err(CommandError::unsupported("远程歌曲暂不支持直接编辑文件标签"));
    }
    let validated = path_validator::validate_path(&path, None)
        .map_err(CommandError::invalid_argument)?;
    if !validated.is_file() {
        return Err(CommandError::not_found("歌曲文件不存在"));
    }
    let mut conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    let json = xianyu_core::music::files::save_song_info(&mut conn, path, payload)?;
    serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))
}

#[tauri::command]
pub async fn get_song_detail(
    path: String,
    db_state: State<'_, DbState>,
) -> Result<serde_json::Value, CommandError> {
    let _validated = path_validator::validate_path(&path, None)
        .map_err(CommandError::invalid_argument)?;
    let conn = db_state
        .conn
        .lock()
        .map_err(|e| CommandError::internal(e.to_string()))?;
    let json = xianyu_core::music::files::get_song_detail(&conn, path)?;
    serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))
}
