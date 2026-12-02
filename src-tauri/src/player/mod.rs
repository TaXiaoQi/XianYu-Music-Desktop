pub(crate) mod audio_head_cache;
pub mod ab_loop;
pub mod audio_diagnostics;
#[cfg(target_os = "macos")]
pub(crate) mod default_device_listener;
pub mod buffered_source;
pub(crate) mod cenc;
pub mod channel_downmix;
mod commands; // 实现
mod device;
pub(crate) mod dolby_bridge;
pub mod dsd_dop;
pub mod equalizer; // 实现
pub mod loudness; // 实现
pub mod mv_stream_proxy;
mod output;
mod output_runtime;
pub mod plugin_host;
pub(crate) mod qmc2;
mod remote_reader;
mod runtime; // 实现
mod session;
pub mod silence_skip;
pub mod queue_producer;
pub mod sound_effect; // 音效引擎模块
mod source_pipeline;
pub mod cloud_meta;
mod spectrum; // 实现
pub mod stream_cache;
pub(crate) mod types;

pub use cloud_meta::load_cloud_meta_index;
pub use audio_diagnostics::get_audio_diagnostics;
pub use cloud_meta::log_cloud_meta_diag;
pub use cloud_meta::probe_cloud_head_meta;
pub use commands::{ // 实现
    cancel_prepare_next, clear_ab_loop, clear_stream_cache, copy_stream_cache, get_ab_loop,
    get_audio_visualizer_samples, get_playback_duration, get_playback_progress,
    get_playback_ready, get_playback_start_failed, get_playback_start_failed_info,
    get_playback_start_failed_reason, get_stream_cache_dir, get_stream_cache_info,
    get_track_loudness_info, is_stream_cached, pause_audio, play_audio, prepare_next_track,
    prefetch_audio_head, probe_cloud_track_meta, resume_audio, seek_audio, set_ab_loop,
    set_equalizer_settings, set_playback_features, set_sound_effect_settings,
    set_stream_cache_dir, set_stream_cache_max_size, set_volume, stop_audio,
    update_loudness_settings, update_playback_metadata,
};
pub use device::{ // 实现
    get_audio_device_formats, get_current_output_device, get_output_devices, set_audio_output_mode,
    set_output_device,
};
#[cfg(target_os = "macos")]
pub use device::{create_aggregate_device, destroy_aggregate_device};
pub use mv_stream_proxy::mv_proxy_url;
pub use plugin_host::manager::{
    plugin_host_close_editor, plugin_host_editor_states, plugin_host_get_parameter_values,
    plugin_host_get_plugin_parameters, plugin_host_get_plugin_presets, plugin_host_get_rack,
    plugin_host_load_preset, plugin_host_open_editor, plugin_host_scan_plugins,
    plugin_host_set_parameter, plugin_host_set_rack, plugin_host_take_process_error,
};
pub use runtime::init_player; // 实现
pub use session::{
    flush_playback_session, get_playback_session, load_playback_session, save_playback_session,
    update_playback_position, PlaybackSessionState,
};
