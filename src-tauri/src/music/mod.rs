// 曲库域模块聚合入口。
// 对外暴露三类能力：曲库扫描（scanner）、标签与文件编辑（tags/files/covers/cue）、
// 查询目录（library），其余为歌词、调色板、远程音源等辅助子模块。

pub mod auth;
pub mod cloud_auth_bridge;
pub mod cloud_bridge; // Core 下沉接入（网盘分享链接识别/版本号比较）Tauri command 薄暴露
pub mod core_bridge; // Core 下沉接入（音质梯子/歌单链接规范化）Tauri command 薄暴露
pub mod covers;
pub mod cue;
pub mod files;
pub mod library;
pub mod lx_recommend_sheets; // 实现（自移动端 rust 同名模块移植）
pub mod lx_search;
pub mod lyric_fetcher;
pub mod lyrics;
pub mod palette;
pub mod playlist_fetcher;
pub mod plugin_bridge;
pub mod scanner;
pub mod sync_bridge; // Core 下沉接入（v2 歌单同步 ops 应用）Tauri command 薄暴露
pub mod tags;
pub mod types;
pub mod url_resolver;
pub mod utils;

// ---------- 共享数据契约（serde 字段名被前端依赖，冻结） ----------
pub use types::*;

// ---------- 标签写入 / 远程音源 / 调色板 ----------
pub use auth::{
  authed_request, clear_auth_credentials, get_auth_api_secret, get_auth_base_url,
  get_auth_credentials, save_auth_credentials, set_auth_api_secret, set_auth_base_url,
};
pub use core_bridge::{
  audio_format_lists, baka_source_text_flags, baka_to_mf_quality, build_lrc_lines,
  convert_kugou_krc, convert_lx_lyric, detect_media_platform, extract_musicfree_src_url,
  extract_musicfree_version, is_kugou_krc_like, is_netease_outer_url, lx_search_core,
  lx_toplist_boards_core, lx_toplist_board_songs_core, media_platform_headers,
  normalize_quality_key, normalize_sheet_link_keyword, quality_candidates,
  quality_key_to_mf_quality,
};
pub use cloud_auth_bridge::{
  aes_ecb_pkcs7_encrypt_b64_core, parse_spki_public_key_core, rsa_pkcs1_encrypt_b64_core,
  rsa_pkcs1_encrypt_hex_core,
};
pub use cloud_bridge::{
  cloud_filter_cached_audio_core, compare_versions_core, md5_hex_core, parse_cloud_file_name_core,
  parse_share_link, sha1_hex_core, uuid_v4_core,
};
pub use plugin_bridge::{
  merge_settings_by_section_core, plugin_adapt_baka_media_item_core,
  plugin_clean_kugou_url_core, plugin_classify_failure_core, plugin_detect_format_core,
  plugin_detect_lyric_format_core, plugin_extract_supported_quality_core,
  plugin_extract_user_variables_core, plugin_failure_ban_ttl_core, plugin_failure_policy_core,
  plugin_infer_actual_quality_core, plugin_is_action_not_supported_core,
  plugin_is_baka_v2_script_core, plugin_is_fatal_media_source_error_core,
  plugin_is_likely_kugou_proxy_url_core, plugin_is_lx_script_core,
  plugin_is_song_level_error_core, plugin_is_unsupported_quality_core,
  plugin_normalize_lx_lyric_response_core, plugin_normalize_lx_music_url_core,
  plugin_normalize_supported_qualities_core, plugin_normalize_user_variables_core,
  plugin_parse_lx_script_info_core,
};
pub use sync_bridge::apply_sync_ops;
pub use lyric_fetcher::{decrypt_plugin_lyric, fetch_lyric_from_source};
pub use lx_recommend_sheets::{lx_recommend_sheet_tags, lx_recommend_sheets_by_tag};
pub use playlist_fetcher::fetch_playlist_from_source;
pub use palette::extract_palette;
pub use url_resolver::{find_alternative_lx_source, get_lx_cover, resolve_qs_play};

// ---------- 封面缓存 ----------
pub use covers::{clear_cover_cache, get_song_cover, get_song_cover_thumbnail, read_cover_data_url, run_cache_cleanup};

// ---------- 歌曲文件与歌词编辑 ----------
pub use files::{
  batch_move_music_files, clear_song_background, create_folder, delete_folder, delete_music_file,
  get_song_background, get_song_detail, get_song_lyrics_for_edit, get_song_lyrics_payload,
  is_directory, move_file_to_folder, move_music_file, parse_lyrics_text, read_lyrics_file,
  save_artist_avatar, save_song_background, save_song_info, save_song_lyrics, show_in_folder,
};

// ---------- 曲库目录查询与全库扫描 ----------
pub use library::{
  add_library_folder, get_folder_children, get_library_album_catalog, get_library_artist_catalog,
  get_library_folders, get_library_hierarchy, get_library_song_paths_by_album,
  get_library_song_paths_by_artist, get_library_song_paths_for_all_view,
  get_library_song_paths_for_folder_view, get_library_songs_cached, library_capabilities,
  removal_build_plan, removal_delete_files, removal_move_to_trash, removal_set_hidden,
  removal_trash_enforce_quota, removal_trash_list, removal_trash_purge, removal_trash_restore,
  removal_trash_usage, remove_library_folder, scan_library, search_library_songs,
};

// ---------- 扫描器命令 ----------
pub use scanner::{
  get_folder_first_song, parse_audio_files, parse_music_folder, scan_folder_as_playlists,
  scan_music_folder,
};
