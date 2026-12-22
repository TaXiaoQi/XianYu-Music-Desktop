// 远程音频缓存：缓存预算、LRU 淘汰、播放源决策与下载统一在共享 core
// （xianyu_core::remote::cache）；桌面端只保留 Tauri 路径解析与进度事件适配。

use super::types::{RemoteCacheUsage, RemoteDownloadProgress, RemoteSourceCredentials};
use crate::database::DbState;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, Manager};

pub(crate) use xianyu_core::remote::cache::{
    choose_remote_playback_source, is_remote_uri, RemotePlaybackSource, RemoteStreamSource,
};

/// 桌面端缓存目录上限：5 GiB（0x1_4000_0000）。
pub(crate) const MAX_REMOTE_CACHE_BYTES: u64 = 0x1_4000_0000;
/// 下载进度事件名（前端订阅）。
const EVENT_DOWNLOAD_PROGRESS: &str = "remote-download-progress";

/// 桌面端远程缓存目录：`<app_cache_dir>/remote-audio`。
pub(crate) fn cache_directory(app: &AppHandle) -> Result<PathBuf, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("remote-audio");
    fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    Ok(directory)
}

fn publish_download_progress(
    app: &AppHandle,
    remote_uri: &str,
    downloaded: u64,
    total: Option<u64>,
    done: bool,
    failed: bool,
    message: Option<String>,
) {
    let percent = total
        .and_then(|value| (value > 0).then_some(value))
        .map(|value| ((downloaded as f64 / value as f64) * 100.0).clamp(0.0, 100.0));
    let _ = app.emit(
        EVENT_DOWNLOAD_PROGRESS,
        RemoteDownloadProgress {
            uri: remote_uri.to_string(),
            downloaded,
            total,
            percent,
            done,
            failed,
            message,
        },
    );
}

/// 统计缓存目录占用。
pub(crate) fn cache_usage(app: &AppHandle) -> Result<RemoteCacheUsage, String> {
    let directory = cache_directory(app)?;
    xianyu_core::remote::cache::cache_usage(&directory).map_err(|e| e.to_string())
}

/// 清空缓存目录并返回清空后的占用。
pub(crate) fn clear_cache(app: &AppHandle) -> Result<RemoteCacheUsage, String> {
    let directory = cache_directory(app)?;
    xianyu_core::remote::cache::clear_cache(&directory).map_err(|e| e.to_string())
}

/// 查询某 remote URI 的播放来源（缓存命中优先，否则直链流）。
pub(crate) fn remote_playback_source(
    db_state: &DbState,
    remote_uri: &str,
) -> Result<RemotePlaybackSource, String> {
    let guard = db_state.conn.lock().map_err(|e| e.to_string())?;
    xianyu_core::remote::cache::remote_playback_source(&guard, remote_uri)
        .map_err(|e| e.to_string())
}

/// 缓存远程文件（带进度事件、重试与 5 GiB LRU 预算）。
pub(crate) async fn cache_remote_file(
    app: &AppHandle,
    source: &RemoteSourceCredentials,
    remote_path: &str,
    remote_uri: &str,
    etag: Option<&str>,
) -> Result<String, String> {
    let root = cache_directory(app)?;
    let result = xianyu_core::remote::cache::cache_remote_file_with_progress(
        &root,
        source,
        remote_path,
        remote_uri,
        etag,
        MAX_REMOTE_CACHE_BYTES,
        |downloaded, total| {
            publish_download_progress(app, remote_uri, downloaded, total, false, false, None);
        },
    )
    .await;

    match result {
        Ok(path) => {
            publish_download_progress(app, remote_uri, 1, Some(1), true, false, None);
            Ok(path)
        }
        Err(error) => {
            let message = error.to_string();
            publish_download_progress(
                app,
                remote_uri,
                0,
                None,
                true,
                true,
                Some(message.clone()),
            );
            Err(message)
        }
    }
}

/// 确保远程文件已缓存并回写 `songs.cache_path`。
pub(crate) async fn ensure_cached_path(
    app: &AppHandle,
    db_state: &DbState,
    remote_uri: &str,
) -> Result<String, String> {
    let root = cache_directory(app)?;
    let result = xianyu_core::remote::cache::ensure_cached_path(
        &root,
        db_state.conn.clone(),
        remote_uri,
    )
    .await;
    match result {
        Ok(path) => {
            publish_download_progress(app, remote_uri, 1, Some(1), true, false, None);
            Ok(path)
        }
        Err(error) => {
            let message = error.to_string();
            publish_download_progress(
                app,
                remote_uri,
                0,
                None,
                true,
                true,
                Some(message.clone()),
            );
            Err(message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::types::RemoteSourceCredentials;

    fn streaming_source() -> RemoteSourceCredentials {
        RemoteSourceCredentials {
            id: "source".into(),
            name: "Source".into(),
            provider: "webdav".into(),
            base_url: "https://dav.example.com".into(),
            username: Some("user".into()),
            password: Some("pass".into()),
            root_path: "/music".into(),
            enabled: true,
            last_sync_at: None,
            last_sync_error: None,
            created_at: 0,
            updated_at: 0,
        }
    }

    #[test]
    fn registered_cache_path_wins_over_remote_stream() {
        let plan = choose_remote_playback_source(
            "remote://source/song.flac",
            Some("C:\\cache\\song.flac".to_string()),
            streaming_source(),
            "/song.flac".to_string(),
        );

        assert!(matches!(
            plan,
            RemotePlaybackSource::Cached { path } if path == "C:\\cache\\song.flac"
        ));
    }

    #[test]
    fn absent_cache_falls_back_to_direct_stream() {
        let plan = choose_remote_playback_source(
            "remote://source/song.flac",
            None,
            streaming_source(),
            "/song.flac".to_string(),
        );

        let RemotePlaybackSource::Stream(stream) = plan else {
            panic!("missing cache must stream remote file");
        };
        assert_eq!(
            (stream.remote_uri.as_str(), stream.url.as_str()),
            (
                "remote://source/song.flac",
                "https://dav.example.com/music/song.flac"
            )
        );
        assert_eq!(
            (stream.username.as_deref(), stream.password.as_deref()),
            (Some("user"), Some("pass"))
        );
    }
}
