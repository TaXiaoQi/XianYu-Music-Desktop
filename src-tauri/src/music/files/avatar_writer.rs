// 歌手头像校验/缓存/数据库更新与歌曲标签写入统一在共享 core
// （xianyu_core::music::files）；桌面端保留 Tauri 事件进度适配。

use std::path::PathBuf;

use tauri::{AppHandle, Emitter, Manager, State};

use crate::database::DbState;
use crate::error::CommandError;
use crate::security::path_validator;

/// 封面缓存根目录（Core 会在其下创建 `covers` 子目录）。
fn covers_root(app: &AppHandle) -> PathBuf {
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir())
}

#[tauri::command]
pub async fn save_artist_avatar(
    app: AppHandle,
    db_state: State<'_, DbState>,
    artist_id: i64,
    image_path: String,
    write_to_tags: bool,
) -> Result<serde_json::Value, CommandError> {
    let path = path_validator::validate_path(&image_path, None)
        .map_err(CommandError::invalid_argument)?;
    if !path.exists() {
        return Err(CommandError::not_found("Image file does not exist"));
    }

    let root = covers_root(&app);
    let (mut response, avatar_path) = {
        let conn = db_state
            .conn
            .lock()
            .map_err(|e| CommandError::internal(e.to_string()))?;
        let json = xianyu_core::music::files::save_artist_avatar(
            &conn,
            &root,
            artist_id,
            path.to_string_lossy().into_owned(),
            false,
        )?;
        let value: serde_json::Value =
            serde_json::from_str(&json).map_err(|e| CommandError::internal(e.to_string()))?;
        let avatar_path = value
            .get("avatarPath")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        (value, avatar_path)
    };

    if write_to_tags {
        let task_id = uuid::Uuid::new_v4().to_string();
        let app_clone = app.clone();
        let conn = db_state.conn.clone();
        let task_id_clone = task_id.clone();
        tokio::task::spawn_blocking(move || {
            let guard = match conn.lock() {
                Ok(guard) => guard,
                Err(_) => return,
            };
            let _ = xianyu_core::music::files::write_artist_avatar_tags(
                &guard,
                artist_id,
                &avatar_path,
                &task_id_clone,
                |payload| {
                    let _ = app_clone.emit("artist-avatar:write-tags-progress", payload);
                },
            );
        });
        response["taskId"] = serde_json::Value::String(task_id);
    }

    Ok(response)
}
