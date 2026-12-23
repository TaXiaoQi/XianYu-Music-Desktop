// 音频头预取缓存统一在共享 core（xianyu_core::player::audio_head_cache）。
// 桌面端仅注入 netproxy 系统代理阻塞客户端 builder 与默认 UA。

pub use xianyu_core::player::audio_head_cache::{
    clear, headers_for, lookup, lookup_dto, lookup_for_inject, lookup_for_play_dto,
    register_headers, HeadEntry, HeadEntryDto,
};

pub fn prefetch(
    url: &str,
    headers: Option<std::collections::HashMap<String, String>>,
    max_bytes: u64,
) -> bool {
    xianyu_core::player::audio_head_cache::prefetch_with_builder(
        url,
        headers,
        max_bytes,
        Some(crate::player::commands::DEFAULT_STREAM_USER_AGENT),
        crate::netproxy::blocking_client_builder(),
    )
}
