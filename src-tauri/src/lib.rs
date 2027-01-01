// 模块布局：按「运行时骨架 → 音频/媒体 → 窗口体系 → 工具与系统」的顺序登记。
mod app_runtime; mod app_menu; mod app_nap; mod audio_convert; mod audio_trim; mod autostart;
#[cfg(target_os = "macos")]
mod dock_menu; // mac Dock 右键菜单与播放角标
#[cfg(target_os = "macos")]
mod handoff; // mac Handoff 接续接收（iOS 正在播 → Mac 曲库匹配续播）
mod spotlight; // Spotlight 索引（mac 实装；非 mac 为空 stub command）
mod airplay; // AirPlay v1 (RAOP) 音频发送端
pub mod cloud; // 网盘业务（十盘，TS 经 cloud_proxy command 调用）
pub(crate) mod control_channel; pub(crate) mod crash_log; mod custom_fonts; mod database; pub(crate) mod dlna;
// error / filename_meta：纯逻辑已迁共享 core，此处 re-export 保持 crate:: 路径不变。
pub use xianyu_core::error; pub use xianyu_core::filename_meta; mod fallback_verify; mod ffmpeg_bin; mod file_assoc; mod foreground_window;
mod host_crypto; mod install_language; mod music; mod netproxy;
mod player; mod plugin_host; mod plugins; mod power; mod process_priority;
mod leaderboard; mod recognize; mod remote; mod security; mod settings_kv; mod skin_image;
mod path_queries;
mod storage_commands;
mod recommend_rules_commands;
mod sleep_timer; mod statistics; mod system_audio; mod system_fonts;
mod system_info; mod taskbar; mod toolbox; mod tray_capture; mod tray_daemon; mod webview_settings;
mod window_boundary; mod window_foreground; mod window_fullscreen; mod window_material; mod window_theme;
mod window_z_order;

// ---- 命令导入：运行时与应用生命周期 ----
use app_menu::set_app_menu_language;
use app_runtime::{
    consume_pending_deep_links,
    consume_pending_open_paths,
    exit_app,
    open_devtools,
    restart_app,
    setup_app,
    tray_heartbeat,
    update_native_tray_menu,
    was_launched_at_startup,
};
// 单实例回调仅 release 构建使用（debug 不挂单实例插件，见下方 run 注释）。
#[cfg(not(debug_assertions))]
use app_runtime::handle_single_instance;
use autostart::{
    get_launch_on_startup,
    set_launch_on_startup,
};
use file_assoc::{
    get_audio_file_associations,
    set_audio_file_associations,
    set_macos_default_audio_player,
};
use install_language::{
    get_install_language,
    set_install_language,
};

// ---- 命令导入：音频转码 / 代理 / 电源 / 识别 / 睡眠定时 ----
use audio_convert::{
    convert_audio,
    detect_ffmpeg,
};
use settings_kv::{
    settings_kv_delete,
    settings_kv_get_all,
    settings_kv_set,
};
use leaderboard::normalize_leaderboard;
use audio_trim::{
    probe_audio_duration,
    trim_audio,
};
use netproxy::{
    get_network_proxy,
    set_network_proxy,
    test_network_proxy,
};
use power::set_prevent_sleep;
use recognize::{
    cancel_recognize_system_audio,
    recognize_system_audio,
};
use sleep_timer::{
    clear_sleep_timer,
    get_sleep_timer,
    run_sleep_action,
    set_sleep_timer,
};
use spotlight::{
    spotlight_clear,
    spotlight_index_song,
};

// ---- 命令导入：控制通道（手机端联动） ----
use control_channel::commands::{
    control_channel_forget_device,
    control_channel_push_now_playing,
    control_channel_push_position,
    control_channel_push_state,
    control_channel_refresh_pairing_code,
    control_channel_set_enabled,
    control_channel_status,
};

// ---- 命令导入：DLNA 投放 ----
use dlna::commands::{
    dlna_cast_get_state,
    dlna_cast_pause,
    dlna_cast_play,
    dlna_cast_seek,
    dlna_cast_set_uri,
    dlna_cast_set_volume,
    dlna_cast_stop,
    dlna_disable_renderer,
    dlna_enable_renderer,
    dlna_renderer_status,
    dlna_search_devices,
    dlna_update_media_token,
    dlna_resolve_media_uri,
};

// ---- 命令导入：AirPlay v1 (RAOP) 投放 ----
use airplay::commands::{
    airplay_cast_set_uri,
    airplay_connect,
    airplay_disconnect,
    airplay_disconnect_device,
    airplay_get_state,
    airplay_get_states,
    airplay_pause,
    airplay_play,
    airplay_receiver_disable,
    airplay_receiver_enable,
    airplay_receiver_status,
    airplay_search_devices,
    airplay_seek,
    airplay_set_volume,
    airplay_stop,
};

// ---- 命令导入：字体 / 数据清理 / 签名校验 / 前台窗口 ----
use custom_fonts::{
    import_lyrics_font,
    read_lyrics_font_data_url,
};
use database::{clear_all_app_data};
use fallback_verify::verify_fallback_config_signature;
use fallback_verify::verify_beta_access_signature;
use foreground_window::{get_foreground_fullscreen_state};
use host_crypto::{
    host_kugou_request_key,
    host_kugou_sign,
    host_linuxapi_encrypt,
    host_migu_sign,
    host_sha256_hex,
    host_weapi_encrypt,
    host_zzc_sign,
    host_playlist_song_hashes,
};

// ---- 命令导入：音乐库与歌曲元数据 ----
use music::{
    add_library_folder,
    apply_sync_ops,
    audio_format_lists,
    authed_request,
    baka_source_text_flags,
    baka_to_mf_quality,
    batch_move_music_files,
    build_lrc_lines,
    compare_versions_core,
    convert_kugou_krc,
    convert_lx_lyric,
    detect_media_platform,
    extract_musicfree_src_url,
    extract_musicfree_version,
    is_kugou_krc_like,
    aes_ecb_pkcs7_encrypt_b64_core,
    cloud_filter_cached_audio_core,
    md5_hex_core,
    parse_cloud_file_name_core,
    sha1_hex_core,
    uuid_v4_core,
    merge_settings_by_section_core,
    parse_spki_public_key_core,
    rsa_pkcs1_encrypt_b64_core,
    rsa_pkcs1_encrypt_hex_core,
    plugin_classify_failure_core,
    plugin_detect_format_core,
    plugin_failure_ban_ttl_core,
    plugin_failure_policy_core,
    plugin_is_baka_v2_script_core,
    plugin_is_lx_script_core,
    plugin_is_song_level_error_core,
    plugin_normalize_user_variables_core,
    plugin_extract_user_variables_core,
    plugin_parse_lx_script_info_core,
    plugin_normalize_lx_music_url_core,
    plugin_normalize_lx_lyric_response_core,
    plugin_infer_actual_quality_core,
    plugin_is_action_not_supported_core,
    plugin_is_unsupported_quality_core,
    plugin_is_fatal_media_source_error_core,
    plugin_extract_supported_quality_core,
    plugin_detect_lyric_format_core,
    plugin_clean_kugou_url_core,
    plugin_normalize_supported_qualities_core,
    plugin_adapt_baka_media_item_core,
    plugin_is_likely_kugou_proxy_url_core,
    is_netease_outer_url,
    clear_auth_credentials,
    clear_cover_cache,
    clear_song_background,
    create_folder,
    delete_folder,
    delete_music_file,
    decrypt_plugin_lyric,
    removal_build_plan,
    removal_delete_files,
    removal_move_to_trash,
    removal_set_hidden,
    removal_trash_enforce_quota,
    removal_trash_list,
    removal_trash_purge,
    removal_trash_restore,
    removal_trash_usage,
    library_capabilities,
    extract_palette,
    fetch_lyric_from_source,
    fetch_playlist_from_source,
    find_alternative_lx_source,
    resolve_qs_play,
    get_auth_api_secret,
    get_auth_base_url,
    get_auth_credentials,
    get_folder_children,
    get_folder_first_song,
    get_library_album_catalog,
    get_library_artist_catalog,
    get_library_folders,
    get_library_hierarchy,
    get_library_song_paths_by_album,
    get_library_song_paths_by_artist,
    get_library_song_paths_for_all_view,
    get_library_song_paths_for_folder_view,
    get_library_songs_cached,
    get_lx_cover,
    get_song_background,
    get_song_cover,
    get_song_cover_thumbnail,
    read_cover_data_url,
    get_song_detail,
    get_song_lyrics_for_edit,
    get_song_lyrics_payload,
    lx_recommend_sheet_tags,
    lx_recommend_sheets_by_tag,
    lx_search_core,
    lx_toplist_boards_core,
    lx_toplist_board_songs_core,
    media_platform_headers,
    normalize_quality_key,
    normalize_sheet_link_keyword,
    parse_share_link,
    is_directory,
    move_file_to_folder,
    move_music_file,
    parse_audio_files,
    parse_lyrics_text,
    parse_music_folder,
    quality_candidates,
    quality_key_to_mf_quality,
    read_lyrics_file,
    remove_library_folder,
    save_artist_avatar,
    save_auth_credentials,
    save_song_background,
    save_song_info,
    save_song_lyrics,
    scan_folder_as_playlists,
    scan_library,
    scan_music_folder,
    search_library_songs,
    set_auth_api_secret,
    set_auth_base_url,
    show_in_folder,
};

// ---- 命令导入：播放引擎与流缓存 ----
use player::{
    clear_ab_loop,
    clear_stream_cache,
    copy_stream_cache,
    flush_playback_session,
    get_ab_loop,
    get_audio_device_formats,
    get_audio_visualizer_samples,
    get_current_output_device,
    get_output_devices,
    get_playback_duration,
    get_playback_progress,
    get_playback_ready,
    get_playback_session,
    get_playback_start_failed,
    get_playback_start_failed_info,
    get_playback_start_failed_reason,
    get_stream_cache_dir,
    get_stream_cache_info,
    get_track_loudness_info,
    is_stream_cached,
    load_playback_session,
    mv_proxy_url,
    pause_audio,
    play_audio,
    prepare_next_track,
    cancel_prepare_next,
    set_playback_features,
    plugin_host_close_editor,
    plugin_host_editor_states,
    plugin_host_get_parameter_values,
    plugin_host_get_plugin_parameters,
    plugin_host_get_plugin_presets,
    plugin_host_get_rack,
    plugin_host_load_preset,
    plugin_host_open_editor,
    plugin_host_scan_plugins,
    plugin_host_set_parameter,
    plugin_host_set_rack,
    plugin_host_take_process_error,
    prefetch_audio_head,
    probe_cloud_head_meta,
    load_cloud_meta_index,
    probe_cloud_track_meta,
    log_cloud_meta_diag,
    resume_audio,
    save_playback_session,
    seek_audio,
    set_ab_loop,
    set_audio_output_mode,
    set_equalizer_settings,
    set_output_device,
    set_sound_effect_settings,
    set_stream_cache_dir,
    set_stream_cache_max_size,
    set_volume,
    stop_audio,
    update_loudness_settings,
    update_playback_metadata,
    update_playback_position,
};

// macOS 聚合设备命令（仅 Apple 平台注册）
#[cfg(target_os = "macos")]
use player::{create_aggregate_device, destroy_aggregate_device};

use player::get_audio_diagnostics;

// ---- 命令导入：插件引擎与插件脚本资源 ----
use plugin_host::commands::{
    plugin_engine_call,
    plugin_engine_cookie_header_for_domain,
    plugin_engine_destroy,
    plugin_engine_load_lx,
    plugin_engine_load_musicfree,
    plugin_engine_store_import,
    plugin_kg_quality_hash_song_info,
    plugin_lx_cache_song_id,
    plugin_parse_supported_qualities,
    plugin_pick_supported_quality,
    plugin_plan_music_url_resolve,
    plugin_runtime_auth_banned_until_core,
    plugin_runtime_auth_record_failure_core,
    plugin_runtime_auth_record_success_core,
    plugin_runtime_lx_negative_clear_core,
    plugin_runtime_lx_negative_record_core,
    plugin_runtime_lx_negative_skip_core,
};
use plugins::{
    cloud_proxy,
    close_oauth_login_window,
    close_webview_login_window,
    download_audio_to_temp,
    download_video_to_cache,
    open_oauth_login_window,
    open_webview_login_window,
    plugin_http_request,
    plugin_http_request_binary,
    proxy_image,
    read_file_bytes,
    read_image_base64,
    read_plugin_file,
    remove_cached_background_video,
    save_plugin_script,
};

// ---- 命令导入：远程音源 ----
use remote::{
    add_remote_source,
    clear_remote_cache,
    get_remote_cache_usage,
    get_remote_sources,
    list_remote_directory,
    precache_remote_song,
    remove_remote_source,
    sync_remote_source,
    test_remote_source,
    update_remote_source,
};

// ---- 命令导入：皮肤 / 统计 / 系统信息 ----
use skin_image::import_skin_image;
use statistics::{
    add_to_history,
    clear_recent_history,
    export_statistics_file,
    get_behavior_stats,
    get_favorite_album_catalog,
    get_favorite_artist_catalog,
    get_favorite_song_paths_view,
    get_format_distribution,
    get_library_stats,
    get_listen_durations,
    get_quality_distribution,
    get_recent_album_catalog,
    get_recent_history,
    get_recent_playlist_catalog,
    get_recent_song_paths_view,
    import_recent_history,
    import_statistics_file,
    preview_statistics_import,
    record_play,
    remove_from_recent_history,
    remove_songs_from_history_and_statistics,
    reset_local_statistics,
};
use system_fonts::{get_system_fonts};
use system_info::{
    get_machine_id,
    get_system_info,
};

// ---- 命令导入：任务栏窗口 ----
use taskbar::{
    get_taskbar_tray_geometry,
    install_taskbar_zorder_guard,
    refresh_taskbar_window_topmost,
    setup_taskbar_window,
    uninstall_taskbar_zorder_guard,
};

// ---- 命令导入：工具箱（下载 / 更新 / 外部程序 / 对话框存取） ----
use toolbox::{
    apply_rename,
    build_download_basename,
    check_update_by_rust,
    decrypt_qmc_file,
    delete_wallpaper_file,
    delete_theme_wallpaper,
    download_online_song,
    download_update_file,
    download_wallpaper,
    save_theme_wallpaper,
    fetch_image_bytes,
    file_exists,
    finalize_download_extras,
    is_store_build,
    open_external_program,
    preview_rename,
    probe_url_size,
    read_download_history,
    read_state_json,
    refresh_folder_songs,
    register_download_directory,
    register_external_program,
    resolve_download_full_path,
    resolve_download_path,
    run_installer,
    save_bytes_via_dialog,
    save_text_via_dialog,
    set_gpu_acceleration,
    should_disable_gpu_for_startup,
    write_download_history,
    write_state_json,
};

#[cfg(windows)]
use toolbox::append_webview2_browser_arg;

// ---- 命令导入：窗口体系（边界 / 全屏 / 材质 / 主题 / 置顶） ----
use window_boundary::{set_mini_boundary_enabled};
use window_fullscreen::{
    refresh_immersive_fullscreen,
    set_immersive_fullscreen,
    smart_toggle_maximize,
};
use window_material::{
    get_window_material_capabilities,
    refresh_window_material_active_state,
    set_window_opaque_state,
};
use window_foreground::{describe_foreground_window, force_window_foreground};
use tray_capture::{start_tray_mouse_capture, stop_tray_mouse_capture};
use window_theme::{set_dark_mode_for_window};
use window_z_order::{
    refresh_current_window_topmost,
    start_topmost_guard,
    stop_topmost_guard,
};

// AppHandle/AppWindow 上的 Manager 扩展方法（exit、app_handle 等）。
use tauri::Manager as _;

/// 统一的全局退出路径：先撤各处窗口守卫，再清 WebView 缓存并结束事件循环。
pub fn graceful_shutdown(app: &tauri::AppHandle) {
    window_z_order::shutdown_topmost_guard();
    taskbar::shutdown_taskbar_zorder_guard();
    webview_settings::clear_webview_cache(app);
    // 通知托盘守护进程随主进程正常退出（不再保留崩溃兜底托盘）
    tray_daemon::signal_exit();
    // 排查闪退的关键标记：crash.log 里紧邻本条的异常/panic 记录即非崩溃退出
    crash_log::log_event("正常退出");
    app.exit(0);
}

/// 在 Windows 上登记进程级 AppUserModelID，任务栏分组等 shell 集成依赖它。
#[cfg(windows)]
fn claim_windows_app_model_id() {
    use windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID;

    let model_id: Vec<u16> = "com.xymusic.desktop".encode_utf16().chain([0u16]).collect();
    let _ = unsafe { SetCurrentProcessExplicitAppUserModelID(model_id.as_ptr()) };
}

/// 非 Windows 平台无需登记 AppUserModelID。
#[cfg(not(target_os = "windows"))]
fn claim_windows_app_model_id() {}

/// 按持久化配置决定是否在启动阶段禁用 GPU 合成（部分驱动与 WebView2 不兼容）。
fn maybe_disable_gpu_for_startup() {
    let gpu_on_blocklist = should_disable_gpu_for_startup();
    if !gpu_on_blocklist {
        return;
    }
    #[cfg(target_os = "windows")]
    append_webview2_browser_arg("--disable-gpu");
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
}

/// 运行期事件分发：苹果/移动平台把系统“打开文件”事件转交深链处理。
fn dispatch_run_event(app_handle: &tauri::AppHandle, event: tauri::RunEvent) {
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
    if let tauri::RunEvent::Opened { urls } = event {
        app_runtime::handle_opened_urls(app_handle, urls);
    }
    #[cfg(windows)]
    if let tauri::RunEvent::Exit = &event {
        // 兜底：任何退出路径最终都会走到 Exit，通知托盘守护进程自退
        let _ = app_handle;
        tray_daemon::signal_exit();
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "ios", target_os = "android")))]
    let _ = (app_handle, event);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    claim_windows_app_model_id();
    maybe_disable_gpu_for_startup();

    // 各插件先在局部构造，再按原顺序挂到 Builder 上。
    // 单实例互斥量按 identifier 派生：正式/商店同 identifier（同应用语义，
    // 数据目录共享）；debug 构建（tauri dev）整体不启用单实例——避免
    // dev 与正式版互相顶焦点（dev 配置覆盖只在 tauri:dev 脚本生效，
    // 裸 `tauri dev` 仍会与正式版共用 identifier）。
    #[cfg(not(debug_assertions))]
    let single_instance_plugin = tauri_plugin_single_instance::init(|relaunch_app, argv, _cwd| {
        handle_single_instance(relaunch_app, argv);
    });
    let window_state_plugin = tauri_plugin_window_state::Builder::default()
        .with_state_flags(app_runtime::WINDOW_STATE_FLAGS)
        .with_denylist(&["desktop-lyrics", "mini-player", "taskbar-player", "tray-menu"])
        .build();
    let dialog_plugin = tauri_plugin_dialog::init();
    let shortcut_plugin = tauri_plugin_global_shortcut::Builder::new().build();
    let opener_plugin = tauri_plugin_opener::init();
    let http_plugin = tauri_plugin_http::init();
    // 系统通知插件（跨平台；macOS 走 UNUserNotification）：playerLifecycle
    // 接续未命中 / LX 插件更新提示时经 notificationApi 发通知
    let notification_plugin = tauri_plugin_notification::init();

    let desktop = {
        // debug 构建不挂单实例插件（见上方注释）
        #[cfg(not(debug_assertions))]
        let builder = tauri::Builder::default().plugin(single_instance_plugin);
        #[cfg(debug_assertions)]
        let builder = tauri::Builder::default();
        builder
    }
        .on_window_event(|window, event| {
            let main_window_gone = window.label() == "main";
            if main_window_gone {
                if let tauri::WindowEvent::Resized(_) = event {
                    // 主窗尺寸守护：登录窗存活期（含关窗宽限）内被 WebView2
                    // 重置回创建尺寸时还原（见 cloud.rs MAIN_SIZE_GUARD）
                    plugins::enforce_main_size_on_resize(window);
                }
            }
            if main_window_gone && matches!(event, tauri::WindowEvent::Destroyed) {
                graceful_shutdown(window.app_handle());
            }
        })
        .plugin(window_state_plugin)
        .plugin(dialog_plugin)
        .plugin(shortcut_plugin)
        .plugin(opener_plugin)
        .plugin(http_plugin)
        .plugin(notification_plugin)
        .setup(|ctx| setup_app(ctx))
        // 应用菜单栏事件（mac 控制子菜单等）：与托盘原生菜单同一条前端通路
        .on_menu_event(|app, event| {
            crate::app_runtime::handle_app_menu_event(app, event.id().as_ref());
        })
        .invoke_handler(tauri::generate_handler![
            convert_audio,
            detect_ffmpeg,
            settings_kv_get_all,
            settings_kv_set,
            settings_kv_delete,
            normalize_leaderboard,
            probe_audio_duration,
            trim_audio,
            scan_music_folder,
            parse_audio_files,
            parse_music_folder,
            scan_folder_as_playlists,
            get_song_cover_thumbnail,
            get_song_cover,
            read_cover_data_url,
            extract_palette,
            path_queries::filter_paths_within_folder,
            path_queries::find_deepest_owning_root,
            path_queries::path_within_root_scope,
            path_queries::path_under_root_prefix,
            authed_request,
            apply_sync_ops,
            normalize_quality_key,
            quality_candidates,
            quality_key_to_mf_quality,
            baka_to_mf_quality,
            normalize_sheet_link_keyword,
            parse_share_link,
            compare_versions_core,
            parse_cloud_file_name_core,
            cloud_filter_cached_audio_core,
            md5_hex_core,
            sha1_hex_core,
            uuid_v4_core,
            rsa_pkcs1_encrypt_hex_core,
            rsa_pkcs1_encrypt_b64_core,
            aes_ecb_pkcs7_encrypt_b64_core,
    cloud_filter_cached_audio_core,
    md5_hex_core,
    parse_cloud_file_name_core,
    sha1_hex_core,
    uuid_v4_core,
            parse_spki_public_key_core,
            plugin_detect_format_core,
            plugin_is_lx_script_core,
            plugin_is_baka_v2_script_core,
            plugin_is_song_level_error_core,
            plugin_classify_failure_core,
            plugin_failure_ban_ttl_core,
            plugin_failure_policy_core,
            plugin_normalize_user_variables_core,
            plugin_extract_user_variables_core,
            plugin_parse_lx_script_info_core,
            plugin_normalize_lx_music_url_core,
            plugin_normalize_lx_lyric_response_core,
            plugin_infer_actual_quality_core,
            plugin_is_action_not_supported_core,
            plugin_is_unsupported_quality_core,
            plugin_is_fatal_media_source_error_core,
            plugin_extract_supported_quality_core,
            plugin_detect_lyric_format_core,
            plugin_clean_kugou_url_core,
            plugin_normalize_supported_qualities_core,
            plugin_adapt_baka_media_item_core,
            plugin_is_likely_kugou_proxy_url_core,
            aes_ecb_pkcs7_encrypt_b64_core,
    cloud_filter_cached_audio_core,
    md5_hex_core,
    parse_cloud_file_name_core,
    sha1_hex_core,
    uuid_v4_core,
    merge_settings_by_section_core,
    parse_spki_public_key_core,
    rsa_pkcs1_encrypt_b64_core,
    rsa_pkcs1_encrypt_hex_core,
            audio_format_lists,
            convert_lx_lyric,
            convert_kugou_krc,
            is_kugou_krc_like,
            build_lrc_lines,
            detect_media_platform,
            media_platform_headers,
            baka_source_text_flags,
            is_netease_outer_url,
            extract_musicfree_version,
            extract_musicfree_src_url,
            lx_search_core,
            lx_toplist_boards_core,
            lx_toplist_board_songs_core,
            save_auth_credentials,
            get_auth_credentials,
            clear_auth_credentials,
            set_auth_base_url,
            get_auth_base_url,
            set_auth_api_secret,
            get_auth_api_secret,
            clear_cover_cache,
            storage_commands::storage_report,
            storage_commands::clear_storage_category,
            storage_commands::clear_all_storage_caches,
            storage_commands::vacuum_library_db,
            recommend_rules_commands::recommend_extract_release_ts_batch,
            recommend_rules_commands::recommend_pick_guess_match_index,
            read_lyrics_file,
            parse_lyrics_text, // 歌词解析命令
            get_song_lyrics_payload,
            get_song_lyrics_for_edit,
            save_song_lyrics,
            save_song_info,
            save_song_background,
            get_song_background,
            clear_song_background,
            get_song_detail,
            batch_move_music_files,
            move_music_file,
            show_in_folder,
            delete_music_file,
            removal_build_plan,
            removal_delete_files,
            removal_move_to_trash,
            removal_set_hidden,
            removal_trash_enforce_quota,
            removal_trash_list,
            removal_trash_purge,
            removal_trash_restore,
            removal_trash_usage,
            library_capabilities,
            play_audio,
            probe_cloud_head_meta,
    load_cloud_meta_index,
            probe_cloud_track_meta,
            log_cloud_meta_diag,
            update_playback_metadata,
            dlna_search_devices,
            dlna_cast_set_uri,
            dlna_cast_play,
            dlna_cast_pause,
            dlna_cast_stop,
            dlna_cast_seek,
            dlna_cast_set_volume,
            dlna_cast_get_state,
            dlna_update_media_token,
            dlna_resolve_media_uri,
            dlna_enable_renderer,
            dlna_disable_renderer,
            dlna_renderer_status,
            airplay_search_devices,
            airplay_connect,
            airplay_disconnect,
            airplay_cast_set_uri,
            airplay_play,
            airplay_pause,
            airplay_stop,
            airplay_seek,
            airplay_set_volume,
            airplay_get_state,
            airplay_get_states,
            airplay_disconnect_device,
            airplay_receiver_enable,
            airplay_receiver_disable,
            airplay_receiver_status,
            control_channel_status,
            control_channel_set_enabled,
            control_channel_refresh_pairing_code,
            control_channel_forget_device,
            control_channel_push_state,
            control_channel_push_now_playing,
            control_channel_push_position,
            pause_audio,
            stop_audio,
            resume_audio,
            seek_audio,
            set_ab_loop,
            clear_ab_loop,
            get_ab_loop,
            set_volume,
            get_playback_progress,
            get_playback_duration,
            get_playback_ready,
            get_playback_start_failed,
            get_playback_start_failed_reason,
            get_playback_start_failed_info,
            set_playback_features,
            cancel_prepare_next,
            prepare_next_track,
            get_audio_visualizer_samples,
            get_track_loudness_info,
            update_loudness_settings,
            set_equalizer_settings,
            set_sound_effect_settings, // 音效参数命令
            plugin_host_scan_plugins,
            plugin_host_get_rack,
            plugin_host_set_rack,
            plugin_host_get_plugin_parameters,
            plugin_host_get_parameter_values,
            plugin_host_set_parameter,
            plugin_host_get_plugin_presets,
            plugin_host_load_preset,
            plugin_host_open_editor,
            plugin_host_close_editor,
            plugin_host_editor_states,
            plugin_host_take_process_error,
            preview_rename,
            apply_rename,
            get_output_devices,
            get_current_output_device,
            get_audio_device_formats,
            set_output_device,
            set_audio_output_mode,
            get_audio_diagnostics, // 音频诊断面板轮询
            #[cfg(target_os = "macos")]
            create_aggregate_device,
            #[cfg(target_os = "macos")]
            destroy_aggregate_device,
            set_prevent_sleep,
            set_stream_cache_max_size,
            set_stream_cache_dir,
            get_stream_cache_dir,
            get_stream_cache_info,
            clear_stream_cache,
            is_stream_cached,
            copy_stream_cache,
            prefetch_audio_head,
            get_library_folders,
            is_directory,
            save_artist_avatar,
            add_library_folder,
            remove_library_folder,
            get_library_songs_cached,
            search_library_songs,
            get_library_artist_catalog,
            get_library_album_catalog,
            get_library_song_paths_by_artist,
            get_library_song_paths_by_album,
            get_library_song_paths_for_all_view,
            get_library_song_paths_for_folder_view,
            get_remote_sources,
            test_remote_source,
            add_remote_source,
            update_remote_source,
            remove_remote_source,
            sync_remote_source,
            precache_remote_song,
            get_remote_cache_usage,
            clear_remote_cache,
            list_remote_directory,
            scan_library,
            get_library_hierarchy,
            get_folder_children,
            create_folder,
            delete_folder,
            move_file_to_folder,
            get_folder_first_song,
            get_library_stats,
            add_to_history,
            record_play,
            get_recent_history,
            get_favorite_artist_catalog,
            get_favorite_album_catalog,
            get_favorite_song_paths_view,
            get_recent_album_catalog,
            get_recent_song_paths_view,
            get_recent_playlist_catalog,
            import_recent_history,
            export_statistics_file,
            preview_statistics_import,
            import_statistics_file,
            remove_from_recent_history,
            remove_songs_from_history_and_statistics,
            clear_recent_history,
            reset_local_statistics,
            get_behavior_stats,
            get_listen_durations,
            get_quality_distribution,
            get_format_distribution,
            clear_all_app_data,
            open_external_program,
            register_external_program,
            register_download_directory,
            file_exists,
            refresh_folder_songs,
            set_mini_boundary_enabled,
            set_immersive_fullscreen,
            refresh_immersive_fullscreen,
            smart_toggle_maximize,
            get_window_material_capabilities,
            refresh_window_material_active_state, // 窗口材质刷新命令
            set_window_opaque_state, // 窗口不透明态运行时切换（缩放动画恢复与毛玻璃互切）
            get_foreground_fullscreen_state,
            set_dark_mode_for_window,
            force_window_foreground,
            describe_foreground_window,
            start_tray_mouse_capture,
            stop_tray_mouse_capture,
            refresh_current_window_topmost,
            start_topmost_guard,
            stop_topmost_guard,
            plugin_http_request,
            plugin_http_request_binary,
            cloud_proxy,
            open_oauth_login_window,
            close_oauth_login_window,
            open_webview_login_window,
            close_webview_login_window,
            plugin_engine_load_musicfree,
            plugin_engine_load_lx,
            plugin_engine_call,
            plugin_engine_destroy,
            plugin_engine_store_import,
            plugin_engine_cookie_header_for_domain,
            plugin_kg_quality_hash_song_info,
            plugin_lx_cache_song_id,
            plugin_parse_supported_qualities,
            plugin_pick_supported_quality,
            plugin_plan_music_url_resolve,
            plugin_runtime_auth_banned_until_core,
            plugin_runtime_auth_record_failure_core,
            plugin_runtime_auth_record_success_core,
            plugin_runtime_lx_negative_clear_core,
            plugin_runtime_lx_negative_record_core,
            plugin_runtime_lx_negative_skip_core,
            host_zzc_sign,
            host_kugou_sign,
            host_kugou_request_key,
            host_migu_sign,
            host_linuxapi_encrypt,
            host_weapi_encrypt,
            host_sha256_hex,
            host_playlist_song_hashes,
            verify_fallback_config_signature,
            verify_beta_access_signature,
            read_plugin_file,
            save_plugin_script,
            read_file_bytes,
            read_image_base64,
            import_skin_image,
            proxy_image,
            download_audio_to_temp,
            download_video_to_cache,
            remove_cached_background_video,
            mv_proxy_url,
            recognize_system_audio,
            cancel_recognize_system_audio,
            consume_pending_open_paths,
            consume_pending_deep_links,
            get_system_fonts,
            get_system_info,
            get_machine_id,
            import_lyrics_font,
            read_lyrics_font_data_url,
            setup_taskbar_window,
            get_taskbar_tray_geometry,
            install_taskbar_zorder_guard,
            refresh_taskbar_window_topmost,
            uninstall_taskbar_zorder_guard,
            exit_app,
            restart_app,
            get_network_proxy,
            set_network_proxy,
            test_network_proxy,
            update_native_tray_menu,
            tray_heartbeat,
            set_gpu_acceleration,
            check_update_by_rust,
            download_update_file,
            download_online_song,
            decrypt_qmc_file,
            download_wallpaper, // 壁纸下载命令
            delete_wallpaper_file,
            save_theme_wallpaper, // 主题包壁纸资产落盘命令
            delete_theme_wallpaper,
            probe_url_size,
            read_download_history, // 读取下载历史
            write_download_history, // 写入下载历史
            save_text_via_dialog,
            save_bytes_via_dialog,
            fetch_image_bytes,
            resolve_download_path,
            resolve_download_full_path,
            build_download_basename,
            finalize_download_extras,
            run_installer,
            is_store_build,
            write_state_json, // 写状态文件
            read_state_json, // 读状态文件
            open_devtools,
            fetch_lyric_from_source,
            fetch_playlist_from_source,
            decrypt_plugin_lyric,
            get_lx_cover,
            find_alternative_lx_source,
            resolve_qs_play,
            lx_recommend_sheet_tags,
            lx_recommend_sheets_by_tag,
            save_playback_session,
            load_playback_session,
            get_playback_session,
            update_playback_position,
            flush_playback_session,
            get_install_language,
            set_install_language,
            set_app_menu_language,
            get_launch_on_startup,
            set_launch_on_startup,
            was_launched_at_startup,
            get_audio_file_associations,
            set_audio_file_associations,
            set_macos_default_audio_player,
            set_sleep_timer,
            clear_sleep_timer,
            get_sleep_timer,
            run_sleep_action,
            spotlight_index_song, // Spotlight 索引当前曲（macOS；其余平台空操作）
            spotlight_clear, // 清空 Spotlight 索引（macOS；其余平台空操作）
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application");

    desktop.run(dispatch_run_event);
}
