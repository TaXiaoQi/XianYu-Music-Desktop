// 在线流式缓存统一在共享 core（xianyu_core::player::stream_cache）。
// 桌面端只保留公开路径 re-export 与历史签名适配；视频流缓存、MV 缓存、
// 自定义缓存目录、CENC 流式解密等能力均来自 Core，移动端同样可用。

use std::collections::HashMap;

use xianyu_core::error::CoreError;

pub use xianyu_core::player::stream_cache::{
    begin_url_download, cache_entry_snapshot, cache_read_range, clear_all, copy_cache_to,
    current_cache_size, decrypt_cenc_file, get_cache_dir_str, is_buffer_ready, is_url_cached,
    max_cache_size, mv_cache_status, open_completed_cache, read_url_range, sanitize_stream_url,
    set_cache_dir, set_cache_dir_override, set_max_cache_size, stream_cache_key, url_cache_status,
    CacheEntrySnapshot, CompletedCacheFile, MvCacheStatus, ReadSeek, StreamingTempFileReader,
    StreamingTempFileState, UrlCacheStatus, MIN_BUFFER_BYTES,
};

/// 桌面端历史签名：额外携带稳定 cache_key（cloud:// 直链缓存复用）。
pub fn start_streaming_download(
    url: &str,
    headers: Option<&HashMap<String, String>>,
    user_agent: Option<&str>,
    ekey: Option<&str>,
    cek: Option<&str>,
    cache_key: Option<&str>,
) -> Result<StreamingTempFileState, CoreError> {
    xianyu_core::player::stream_cache::start_streaming_download_with_options(
        url,
        headers,
        user_agent,
        ekey,
        cek,
        false,
        cache_key,
    )
}

/// MV / 视频流缓存入口。
pub fn start_streaming_download_video(
    url: &str,
    headers: Option<&HashMap<String, String>>,
    user_agent: Option<&str>,
) -> Result<StreamingTempFileState, CoreError> {
    xianyu_core::player::stream_cache::start_streaming_download_video(url, headers, user_agent)
}
