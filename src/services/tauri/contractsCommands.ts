import type {
  AlbumCatalogItem,
  ArtistCatalogItem,
  FolderNode,
  ImportedLyricsFont,
  LibraryFolder,
  LibrarySong,
  Playlist,
  RecentAlbumCatalogItem,
  RecentPlaylistCatalogItem,
  RemoteCacheUsage,
  RemoteConnectionResult,
  RemoteFileEntry,
  RemoteSource,
  RemoteSourceInput,
  RemoteSyncResult,
  SaveArtistAvatarResponse,
  SleepTimerAction,
  SleepTimerSnapshot,
  Song,
  SongDetail,
} from '../../types';
import type { AudioOutputMode } from '../../types';
import type { LyricsPayload } from '../../types/lyrics';

import type {
  AlternativeSourceResultContract,
  LyricResultContract,
  LyricSongInfoContract,
  LxRecommendSheetsResultContract,
  LxRecommendTagsResultContract,
  LxUrlSongInfoContract,
  PlaybackSessionDataContract,
  PlaylistImportResultContract,
  RecognizeResponseContract,
} from './contractsDomain';

import type {
  FinalizeDownloadExtrasRequestContract,
  FinalizeDownloadExtrasResultContract,
  ProbeUrlInfoContract,
} from './contractsDownload';

import type {
  LoudnessRecord,
  RecentHistoryImportRecord,
  RecentHistoryRecord,
  StatisticsExportResult,
  StatisticsImportPreview,
  StatisticsImportResult,
} from './contractsHistory';

import type {
  BatchMoveMusicFilesResult,
  BehaviorStats,
  ConvertAudioResult,
  FfmpegDetection,
  FormatDistribution,
  GeneratedFolder,
  LibraryStats,
  ListenDurations,
  LyricsStorageSource,
  QualityDistribution,
  RenameConfig,
  RenameOperation,
  RenamePreview,
  SaveSongInfoResponse,
  SongInfoEditPayload,
  SongLyricsForEdit,
  TimeRange,
  TrimAudioResult,
} from './contractsLibrary';

import type {
  NetworkProxyConfigOptions,
  NetworkProxyState,
  NetworkProxyTestResult,
} from './contractsNetwork';

import type {
  AirPlayDevicePayload,
  AirPlayStatePayload,
  AirPlayReceiverStatusPayload,
  AudioDevice,
  AudioDeviceFormats,
  AudioDiagnosticsPayload,
  AudioOutputStatus,
  ControlChannelStatus,
  ControlPairingCodeInfo,
  DlnaCastMediaInfo,
  DlnaCastTransportState,
  DlnaDevicePayload,
  DlnaMediaPayload,
  DlnaRendererStatus,
  PlayAudioOptions,
  PrefetchAudioHeadOptions,
  SeekAudioOptions,
  SoundEffectSettings,
  SystemInfoPayload,
  UpdateLoudnessSettingsOptions,
  UpdatePlaybackMetadataOptions,
} from './contractsPlayback';

import type {
  PluginEngineCallResultContract,
  PluginEngineLoadResultContract,
  PluginHostEditorStateEntry,
  PluginHostParameterEntry,
  PluginHostParameterValueEntry,
  PluginHostPresetEntry,
  PluginHostRackConfig,
  PluginHostScanEntry,
  PluginHttpBinaryResponseContract,
  PluginHttpResponseContract,
} from './contractsPlugin';

import type {
  ForegroundFullscreenState,
  ForegroundWindowInfo,
  NativeTrayMenuState,
  OwnerBindingState,
  TaskbarTrayGeometry,
  WindowMaterialCapabilities,
} from './contractsWindow';

export interface StorageCategoryInfoData {
  id: string;
  group: string;
  kind: string;
  clearable: boolean;
  includeInClearAll: boolean;
  bytes: number;
  files: number;
}

export interface StorageReportData {
  categories: StorageCategoryInfoData[];
  totalBytes: number;
  clearableBytes: number;
}

export interface StorageCategoryClearResult {
  id: string;
  ok: boolean;
  error: string | null;
  freedBytes: number;
  deletedFiles: number;
  failedFiles: number;
}

export interface StorageClearAllResult {
  items: StorageCategoryClearResult[];
  freedBytes: number;
  deletedFiles: number;
  failedFiles: number;
}

export interface StorageVacuumResult {
  beforeBytes: number;
  afterBytes: number;
  savedBytes: number;
}

export interface TauriCommandMap {
  set_sleep_timer: { payload: { seconds: number; action: SleepTimerAction }; response: SleepTimerSnapshot };
  clear_sleep_timer: { payload: undefined; response: void };
  get_sleep_timer: { payload: undefined; response: SleepTimerSnapshot | null };
  run_sleep_action: { payload: { action: SleepTimerAction }; response: void };
  spotlight_index_song: { payload: { path: string; title: string; artist: string; duration: number }; response: void };
  spotlight_clear: { payload: undefined; response: void };
  add_library_folder: { payload: { path: string }; response: void };
  remove_library_folder: { payload: { path: string }; response: void };
  get_library_hierarchy: { payload: undefined; response: FolderNode[] };
  get_library_artist_catalog: { payload: undefined; response: ArtistCatalogItem[] };
  save_artist_avatar: { payload: { artistId: number; imagePath: string; writeToTags: boolean }; response: SaveArtistAvatarResponse };
  get_library_album_catalog: { payload: undefined; response: AlbumCatalogItem[] };
  get_library_song_paths_by_artist: { payload: { artistName: string }; response: string[] };
  get_library_song_paths_by_album: { payload: { albumKey: string }; response: string[] };
  get_library_song_paths_for_all_view: {
    payload: {
      query?: string;
      artistFilter?: string;
      albumFilter?: string;
      sortMode: 'title' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc';
    };
    response: string[];
  };
  get_library_song_paths_for_folder_view: {
    payload: {
      folderPath: string;
      query?: string;
      sortMode: 'title' | 'name' | 'artist' | 'added_at' | 'added_at_asc' | 'track_number';
    };
    response: string[];
  };
  get_folder_children: { payload: { folderPath: string }; response: FolderNode[] };
  // ============ 路径归属查询（归一化匹配下沉 Rust）============
  filter_paths_within_folder: { payload: { folderPath: string; paths: string[] }; response: string[] };
  find_deepest_owning_root: { payload: { rootPaths: string[]; targetPath: string }; response: string | null };
  path_within_root_scope: { payload: { candidate: string; root: string }; response: boolean };
  path_under_root_prefix: { payload: { candidate: string; root: string }; response: boolean };
  get_library_folders: { payload: undefined; response: LibraryFolder[] };
  search_library_songs: { payload: { query: string; limit?: number }; response: LibrarySong[] };
  get_remote_sources: { payload: undefined; response: RemoteSource[] };
  test_remote_source: { payload: { source: RemoteSourceInput }; response: RemoteConnectionResult };
  add_remote_source: { payload: { source: RemoteSourceInput }; response: RemoteSource };
  update_remote_source: { payload: { source: RemoteSourceInput }; response: RemoteSource };
  remove_remote_source: { payload: { sourceId: string }; response: void };
  sync_remote_source: { payload: { sourceId: string }; response: RemoteSyncResult };
  precache_remote_song: { payload: { remoteUri: string }; response: void };
  get_remote_cache_usage: { payload: undefined; response: RemoteCacheUsage };
  clear_remote_cache: { payload: undefined; response: RemoteCacheUsage };
  list_remote_directory: { payload: { sourceId: string; path: string }; response: RemoteFileEntry[] };
  create_folder: { payload: { parentPath: string; folderName: string }; response: string };
  refresh_folder_songs: {
    payload: {
      folderPath: string;
      minimumDurationSeconds?: number;
      minimumFileSizeBytes?: number;
    };
    response: void;
  };
  delete_folder: { payload: { path: string }; response: void };
  move_file_to_folder: {
    payload: { sourcePath: string; targetFolder: string };
    response: void;
  };
  batch_move_music_files: {
    payload: { paths: string[]; targetFolder: string };
    response: BatchMoveMusicFilesResult;
  };
  get_folder_first_song: {
    payload: { folderPath: string };
    response: string | null;
  };
  scan_music_folder: {
    payload: {
      folderPath: string;
      minimumDurationSeconds?: number;
      minimumFileSizeBytes?: number;
    };
    response: Song[];
  };
  move_music_file: { payload: { oldPath: string; newPath: string }; response: void };
  show_in_folder: { payload: { path: string }; response: void };
  delete_music_file: { payload: { path: string }; response: void };
  // 曲库移除（三档语义 / 回收站由共享核心的 music/removal 模块实现，
  // 解析器会把注释里的双冒号误认成命令键，这里不要写路径分隔符）
  removal_build_plan: {
    payload: { paths: string[]; mode: string };
    response: string;
  };
  removal_move_to_trash: {
    payload: { paths: string[]; trashRoot?: string };
    response: string;
  };
  removal_delete_files: { payload: { paths: string[] }; response: string };
  removal_set_hidden: {
    payload: { paths: string[]; hidden: boolean };
    response: number;
  };
  removal_trash_list: { payload: { trashRoot?: string }; response: string };
  removal_trash_restore: {
    payload: { slot: string; trashRoot?: string; targetOverride?: string };
    response: string;
  };
  removal_trash_purge: {
    payload: { slots: string[]; trashRoot?: string };
    response: number;
  };
  removal_trash_enforce_quota: {
    payload: { trashRoot?: string };
    response: string;
  };
  removal_trash_usage: { payload: { trashRoot?: string }; response: string };
  // 本地音乐文件管理能力矩阵（目录授权/扫描/删除/排序，单一事实源在共享核心）
  library_capabilities: { payload: undefined; response: string };
  is_directory: { payload: { path: string }; response: boolean };
  parse_audio_files: {
    payload: {
      paths: string[];
      minimumDurationSeconds?: number;
      minimumFileSizeBytes?: number;
    };
    response: Song[];
  };
  parse_music_folder: {
    payload: {
      folderPath: string;
      minimumDurationSeconds?: number;
      minimumFileSizeBytes?: number;
    };
    response: Song[];
  };
  set_volume: { payload: { volume: number }; response: void };
  get_playback_progress: { payload: undefined; response: number };
  get_playback_duration: { payload: undefined; response: number };
  get_playback_ready: { payload: undefined; response: boolean };
  get_playback_start_failed: { payload: undefined; response: boolean };
  get_playback_start_failed_reason: { payload: undefined; response: string | null };
  get_playback_start_failed_info: {
    payload: undefined;
    response: { failed: boolean; reason: string | null };
  };
  get_audio_visualizer_samples: { payload: undefined; response: number[] };
  record_play: {
    payload: {
      payload: {
        songPath: string;
        listenedMs: number;
        durationMs: number;
        title: string;
        artist: string;
        album: string;
        trackNumber?: string;
        countAsPlay: boolean;
      };
    };
    response: void;
  };
  get_song_cover_thumbnail: { payload: { path: string }; response: string };
  get_song_cover: { payload: { path: string }; response: string };
  read_cover_data_url: { payload: { path: string }; response: string };
  extract_palette: {
    payload: { source: string; count: number; colorBoost: number; depth: number };
    response: string[];
  };
  authed_request: {
    payload: { action: string; body: Record<string, unknown>; fetchTimeoutMs?: number };
    response: { code: number; msg: string; data: unknown };
  };
  // ============ Core 下沉接入（XianYu-Music-Core music/quality 与 music/playlist_link）============
  normalize_quality_key: { payload: { raw: string }; response: string | null };
  quality_candidates: {
    payload: { preferred: string; policy: string; declaredKeys: string[] };
    response: string[];
  };
  baka_to_mf_quality: { payload: { q: string }; response: string | null };
  normalize_sheet_link_keyword: {
    payload: { input: string };
    response: { platform: string; id: string } | null;
  };
  // ============ Core 下沉接入（XianYu-Music-Core cloud/parser 与 version）============
  parse_share_link: {
    payload: { url: string };
    response: { providerId: string; shareId: string; passcode: string | null; url: string } | null;
  };
  compare_versions_core: {
    payload: { a: string; b: string };
    response: number;
  };
  // ============ Core 插件规则 / 失败策略 / 设置分节合并 ============
  parse_cloud_file_name_core: {
    payload: { raw: string };
    response: { title: string; artist: string | null };
  };
  cloud_filter_cached_audio_core: {
    payload: { filesJson: string; keyword: string };
    response: string;
  };
  md5_hex_core: { payload: { input: string }; response: string };
  sha1_hex_core: { payload: { input: string }; response: string };
  uuid_v4_core: { payload: Record<string, never>; response: string };
  rsa_pkcs1_encrypt_hex_core: {
    payload: { plain: string; modulusHex: string; exponentHex: string };
    response: string;
  };
  rsa_pkcs1_encrypt_b64_core: {
    payload: { plain: string; modulusHex: string; exponentHex: string };
    response: string;
  };
  aes_ecb_pkcs7_encrypt_b64_core: {
    payload: { plain: string; key: string };
    response: string;
  };
  parse_spki_public_key_core: {
    payload: { b64Key: string };
    response: { modulusHex: string; exponentHex: string } | null;
  };
  plugin_detect_format_core: { payload: { script: string }; response: string };
  plugin_is_lx_script_core: {
    payload: { script: string; rulesJson?: string | null };
    response: boolean;
  };
  plugin_is_baka_v2_script_core: {
    payload: { script: string; marker?: string | null };
    response: boolean;
  };
  plugin_is_song_level_error_core: {
    payload: { message: string; patternsJson?: string | null };
    response: boolean;
  };
  plugin_classify_failure_core: { payload: { message: string }; response: string };
  plugin_failure_ban_ttl_core: {
    payload: { class: string; consecutiveFailures: number };
    response: number;
  };
  plugin_failure_policy_core: { payload: Record<string, never>; response: string };
  merge_settings_by_section_core: {
    payload: {
      localTsJson: string;
      cloudTsJson: string;
      localPayloadJson: string;
      cloudPayloadJson: string;
      sectionKeys: string[];
    };
    response: string;
  };
  // ============ Core 下沉接入二期（lyric_line / media_platform / utils / mf_script / lx_search / lx_toplist）============
  quality_key_to_mf_quality: { payload: { q: string }; response: string };
  audio_format_lists: {
    payload: Record<string, never>;
    response: { lossless: string[]; lossy: string[]; audioExtensions: string[] };
  };
  convert_lx_lyric: {
    payload: { lxlyric: string; addsLineStart: boolean };
    response: string;
  };
  convert_kugou_krc: { payload: { krc: string }; response: string };
  is_kugou_krc_like: { payload: { content: string }; response: boolean };
  build_lrc_lines: {
    payload: { raw: string; sourceHint: string };
    response: { timeMs: number; text: string }[];
  };
  detect_media_platform: { payload: { url: string }; response: string | null };
  media_platform_headers: {
    payload: { url: string };
    response: { platform: string; referer: string; origin: string } | null;
  };
  baka_source_text_flags: {
    payload: { text: string };
    response: { kugou: boolean; netease: boolean };
  };
  is_netease_outer_url: { payload: { url: string }; response: boolean };
  extract_musicfree_version: { payload: { script: string }; response: string | null };
  extract_musicfree_src_url: { payload: { script: string }; response: string | null };
  lx_search_core: {
    payload: { source: string; keyword: string; limit: number };
    response: unknown[];
  };
  lx_toplist_boards_core: {
    payload: { sources: string[] };
    response: { id: string; title: string; coverImg: string | null; description: string; source: string }[];
  };
  lx_toplist_board_songs_core: {
    payload: { source: string; boardId: string; page: number; limit: number };
    response: unknown[];
  };
  // ============ Core 下沉接入（XianYu-Music-Core music/playlist_sync_ops）============
  apply_sync_ops: {
    payload: { stateJson: string; opsJson: string };
    response: string;
  };
  save_auth_credentials: {
    payload: { token: string; user: unknown };
    response: void;
  };
  get_auth_credentials: {
    payload: undefined;
    response: { token: string; user: unknown } | null;
  };
  clear_auth_credentials: { payload: undefined; response: void };
  set_auth_base_url: { payload: { baseUrl: string }; response: void };
  get_auth_base_url: { payload: undefined; response: string };
  set_auth_api_secret: { payload: { apiSecret: string }; response: void };
  get_auth_api_secret: { payload: undefined; response: string };
  verify_fallback_config_signature: {
    payload: { configJson: string; signature: string; keyId?: string | null };
    response: { valid: boolean; key_unknown: boolean };
  };
  verify_beta_access_signature: {
    payload: { deviceId: string; allowed: boolean; pending: boolean; exp: number; signature: string };
    response: boolean;
  };
  clear_cover_cache: { payload: undefined; response: void };
  read_lyrics_file: { payload: { path: string }; response: string };
  get_song_lyrics_for_edit: { payload: { path: string }; response: SongLyricsForEdit };
  save_song_lyrics: {
    payload: {
      path: string;
      lyrics: string;
      source: LyricsStorageSource;
      sourcePath: string | null;
    };
    response: SongLyricsForEdit;
  };
  save_song_info: {
    payload: {
      path: string;
      payload: SongInfoEditPayload;
    };
    response: SaveSongInfoResponse;
  };
  get_song_detail: { payload: { path: string }; response: SongDetail };
  play_audio: { payload: PlayAudioOptions; response: void };
  prefetch_audio_head: { payload: PrefetchAudioHeadOptions; response: boolean };
  probe_cloud_track_meta: {
    payload: { url: string; cloudPath: string; durationHint?: number };
    response: void;
  };
  update_playback_metadata: { payload: UpdatePlaybackMetadataOptions; response: void };
  // ===== DLNA 双向投屏 =====
  dlna_search_devices: { payload: { timeoutMs: number }; response: DlnaDevicePayload[] };
  dlna_cast_set_uri: {
    payload: {
      device: DlnaDevicePayload;
      media: DlnaMediaPayload;
      cover: DlnaMediaPayload | null;
      lyric: DlnaMediaPayload | null;
      title: string;
      artist: string;
      album: string;
      durationMs: number;
    };
    response: DlnaCastMediaInfo;
  };
  dlna_cast_play: { payload: { device: DlnaDevicePayload }; response: void };
  dlna_cast_pause: { payload: { device: DlnaDevicePayload }; response: void };
  dlna_cast_stop: { payload: { device: DlnaDevicePayload }; response: void };
  dlna_cast_seek: { payload: { device: DlnaDevicePayload; secs: number }; response: void };
  dlna_cast_set_volume: { payload: { device: DlnaDevicePayload; percent: number }; response: void };
  dlna_cast_get_state: { payload: { device: DlnaDevicePayload }; response: DlnaCastTransportState };
  dlna_update_media_token: { payload: { token: string; payload: DlnaMediaPayload }; response: boolean };
  dlna_resolve_media_uri: { payload: { uri: string }; response: DlnaMediaPayload | null };
  dlna_enable_renderer: { payload: { friendlyName: string; udn: string }; response: number };
  dlna_disable_renderer: { payload: undefined; response: void };
  dlna_renderer_status: { payload: undefined; response: DlnaRendererStatus };
  // ===== AirPlay v1 (RAOP) 投屏 =====
  airplay_search_devices: { payload: { timeoutMs: number }; response: AirPlayDevicePayload[] };
  airplay_connect: { payload: { device: AirPlayDevicePayload }; response: void };
  airplay_disconnect: { payload: undefined; response: void };
  airplay_cast_set_uri: {
    payload: {
      media: DlnaMediaPayload;
      title: string;
      artist: string;
      durationMs: number;
    };
    response: void;
  };
  airplay_play: { payload: undefined; response: void };
  airplay_pause: { payload: undefined; response: void };
  airplay_stop: { payload: undefined; response: void };
  airplay_seek: { payload: { secs: number }; response: void };
  airplay_set_volume: { payload: { percent: number }; response: void };
  airplay_get_state: { payload: undefined; response: AirPlayStatePayload };
  control_channel_status: { payload: undefined; response: ControlChannelStatus };
  control_channel_set_enabled: { payload: { enabled: boolean }; response: void };
  control_channel_refresh_pairing_code: { payload: undefined; response: ControlPairingCodeInfo };
  control_channel_forget_device: { payload: { token: string }; response: boolean };
  control_channel_push_state: { payload: { isPlaying: boolean; volume: number }; response: void };
  control_channel_push_now_playing: {
    payload: { id: string; title: string; artist: string; album: string; duration: number };
    response: void;
  };
  control_channel_push_position: { payload: { pos: number; duration: number }; response: void };
  pause_audio: { payload: undefined; response: void };
  stop_audio: { payload: undefined; response: void };
  resume_audio: { payload: undefined; response: void };
  seek_audio: { payload: SeekAudioOptions; response: void };
  set_ab_loop: { payload: { a: number; b: number }; response: void };
  clear_ab_loop: { payload: undefined; response: void };
  get_ab_loop: {
    payload: undefined;
    response: { enabled: boolean; a: number; b: number; wraps: number };
  };
  create_aggregate_device: {
    payload: { name: string; subDeviceNames: string[] };
    response: [number, string];
  };
  destroy_aggregate_device: { payload: { compositeDeviceId: number }; response: void };
  get_audio_diagnostics: { payload: undefined; response: AudioDiagnosticsPayload };
  airplay_get_states: { payload: undefined; response: AirPlayStatePayload[] };
  airplay_disconnect_device: { payload: { deviceId: string }; response: void };
  airplay_receiver_enable: { payload: { instanceName: string }; response: number };
  airplay_receiver_disable: { payload: undefined; response: void };
  airplay_receiver_status: { payload: undefined; response: AirPlayReceiverStatusPayload };
  set_playback_features: {
    payload: { crossfadeEnabled: boolean; crossfadeSeconds: number; skipSilenceEnabled: boolean };
    response: void;
  };
  prepare_next_track: {
    payload: {
      path: string;
      songId?: number | null;
      volumeBalanceEnabled?: boolean;
      gainOffsetDb?: number;
      preventClipping?: boolean;
    };
    response: boolean;
  };
  cancel_prepare_next: { payload: undefined; response: void };
  set_audio_output_mode: { payload: { outputMode: AudioOutputMode }; response: void };
  set_output_device: { payload: { deviceId: string | null }; response: void };
  set_prevent_sleep: { payload: { active: boolean }; response: void };
  get_output_devices: { payload: undefined; response: AudioDevice[] };
  get_current_output_device: { payload: undefined; response: AudioOutputStatus };
  get_audio_device_formats: { payload: undefined; response: AudioDeviceFormats[] };
  add_to_history: { payload: { songPath: string }; response: void };
  remove_from_recent_history: { payload: { songPaths: string[] }; response: void };
  remove_songs_from_history_and_statistics: { payload: { songPaths: string[] }; response: void };
  clear_recent_history: { payload: undefined; response: void };
  get_recent_history: { payload: { limit: number }; response: RecentHistoryRecord[] };
  get_favorite_artist_catalog: { payload: { favoritePaths: string[] }; response: ArtistCatalogItem[] };
  get_favorite_album_catalog: { payload: { favoritePaths: string[] }; response: AlbumCatalogItem[] };
  get_favorite_song_paths_view: {
    payload: {
      favoritePaths: string[];
      query?: string;
      sortMode: 'title' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc';
      detailFilterType?: 'artist' | 'album';
      detailFilterValue?: string;
    };
    response: string[];
  };
  get_recent_album_catalog: {
    payload: { recentEntries: RecentHistoryImportRecord[] };
    response: RecentAlbumCatalogItem[];
  };
  get_recent_song_paths_view: {
    payload: {
      recentEntries: RecentHistoryImportRecord[];
      query?: string;
      sortMode: 'title' | 'artist' | 'added_at' | 'added_at_asc' | 'file_modified_at' | 'file_modified_at_asc';
    };
    response: string[];
  };
  get_recent_playlist_catalog: {
    payload: {
      playlists: Playlist[];
      recentEntries: RecentHistoryImportRecord[];
    };
    response: RecentPlaylistCatalogItem[];
  };
  import_recent_history: {
    payload: { entries: RecentHistoryImportRecord[] };
    response: void;
  };
  export_statistics_file: {
    payload: {
      options: {
        defaultFileName: string;
        includeRecentPlays: boolean;
      };
    };
    response: StatisticsExportResult;
  };
  preview_statistics_import: {
    payload: {
      options: {
        filePath: string;
      };
    };
    response: StatisticsImportPreview;
  };
  import_statistics_file: {
    payload: {
      options: {
        filePath: string;
        mode: 'overwrite' | 'merge';
        continueDuplicateImport: boolean;
      };
    };
    response: StatisticsImportResult;
  };
  set_mini_boundary_enabled: { payload: { enabled: boolean }; response: void };
  set_immersive_fullscreen: { payload: { enter: boolean }; response: boolean };
  refresh_immersive_fullscreen: { payload: undefined; response: boolean };
  smart_toggle_maximize: { payload: undefined; response: boolean };
  set_dark_mode_for_window: { payload: { dark: boolean }; response: void };
  force_window_foreground: { payload: { label: string }; response: void };
  describe_foreground_window: { payload: undefined; response: ForegroundWindowInfo };
  start_tray_mouse_capture: { payload: { label: string }; response: void };
  stop_tray_mouse_capture: { payload: undefined; response: void };
  /** 托盘自定义菜单窗口心跳（Rust 端按心跳判定 webview 存活，超时降级原生菜单） */
  tray_heartbeat: { payload: undefined; response: void };
  /** 网盘曲目头部元数据预探（Range 拉头 512KB 解析，经事件回填） */
  probe_cloud_head_meta: {
    payload: {
      url: string;
      headers: Record<string, string> | null;
      cloudPath: string;
      durationHint: number;
    };
    response: void;
  };
  /** 网盘元数据预探诊断日志（落盘 cloud_meta_probe.log） */
  log_cloud_meta_diag: { payload: { line: string }; response: void };
  /** 读取本地网盘元数据索引（cloud_meta_index.json，网盘路径 → 元数据） */
  load_cloud_meta_index: {
    payload: undefined;
    response: Record<
      string,
      {
        cloudPath: string;
        url?: string;
        lyricsRaw: string | null;
        coverPath: string | null;
        durationSecs: number | null;
      }
    >;
  };
  get_window_material_capabilities: {
    payload: undefined;
    response: WindowMaterialCapabilities;
  };
  refresh_window_material_active_state: {
    payload: { keepActive: boolean };
    response: void;
  };
  /** mac 运行时 opaque 切换：none=实底+缩放动画 / blur=透明毛玻璃；颜色为 0..1 sRGB */
  set_window_opaque_state: {
    payload: { opaque: boolean; red: number; green: number; blue: number };
    response: void;
  };
  get_foreground_fullscreen_state: {
    payload: undefined;
    response: ForegroundFullscreenState;
  };
  refresh_current_window_topmost: {
    payload: { enabled: boolean };
    response: void;
  };
  refresh_taskbar_window_topmost: { payload: undefined; response: boolean };
  start_topmost_guard: { payload: undefined; response: void };
  stop_topmost_guard: { payload: undefined; response: void };
  clear_all_app_data: { payload: { confirm: boolean }; response: void };
  open_external_program: {
    payload: { path: string; args: string[] };
    response: void;
  };
  register_external_program: {
    payload: undefined;
    response: string;
  };
  register_download_directory: {
    payload: undefined;
    response: string;
  };
  save_text_via_dialog: {
    payload: {
      defaultFileName: string;
      filter: { name: string; extensions: string[] } | null;
      content: string;
    };
    response: string | null;
  };
  save_bytes_via_dialog: {
    payload: {
      defaultFileName: string;
      filter: { name: string; extensions: string[] } | null;
      data: number[];
    };
    response: string | null;
  };
  consume_pending_open_paths: { payload: undefined; response: string[] };
  consume_pending_deep_links: { payload: undefined; response: string[] };
  get_track_loudness_info: {
    payload: { songId: number };
    response: LoudnessRecord | null;
  };
  update_loudness_settings: {
    payload: UpdateLoudnessSettingsOptions;
    response: void;
  };
  set_equalizer_settings: {
    payload: { enabled: boolean; preamp: number; gains: number[] };
    response: void;
  };
  set_sound_effect_settings: {
    payload: { settings: SoundEffectSettings };
    response: void;
  };
  set_stream_cache_max_size: {
    payload: { bytes: number };
    response: void;
  };
  set_stream_cache_dir: {
    payload: { path: string };
    response: void;
  };
  get_stream_cache_dir: {
    payload: undefined;
    response: string;
  };
  get_stream_cache_info: {
    payload: undefined;
    response: { current: number; max: number };
  };
  clear_stream_cache: {
    payload: undefined;
    response: void;
  };
  file_exists: {
    payload: { path: string };
    response: boolean;
  };
  resolve_download_path: {
    payload: { fileName: string; overwriteExisting: boolean };
    response: string;
  };
  resolve_download_full_path: {
    payload: {
      title: string;
      artist: string;
      album: string;
      url: string;
      quality: string;
      keepSourceFilename: boolean;
      fileNameStyle: string;
      overwriteExisting: boolean;
    };
    response: string;
  };
  build_download_basename: {
    payload: { title: string; artist: string; album: string; fileNameStyle: string };
    response: string;
  };
  download_online_song: {
    payload: { url: string; fileName: string; ekey: string | null; headers: Record<string, string> | null; cek: string | null };
    response: string;
  };
  decrypt_qmc_file: {
    payload: { filePath: string; ekey: string | null };
    response: boolean;
  };
  finalize_download_extras: {
    payload: { request: FinalizeDownloadExtrasRequestContract };
    response: FinalizeDownloadExtrasResultContract;
  };
  probe_url_size: {
    payload: { url: string };
    response: ProbeUrlInfoContract;
  };
  read_download_history: {
    payload: undefined;
    response: string;
  };
  write_download_history: {
    payload: { content: string };
    response: void;
  };
  is_stream_cached: {
    payload: { url: string };
    response: boolean;
  };
  copy_stream_cache: {
    payload: { url: string; fileName: string };
    response: number;
  };
  fetch_image_bytes: {
    payload: { url: string };
    response: { data: number[]; mime: string };
  };
  // ===== 插件基础设施命令 =====
  plugin_http_request: {
    payload: {
      method: string;
      url: string;
      headers?: Record<string, string> | null;
      body?: string | null;
      timeout?: number | null;
      follow?: number | null;
    };
    response: PluginHttpResponseContract;
  };
  plugin_http_request_binary: {
    payload: {
      method: string;
      url: string;
      headers?: Record<string, string> | null;
      body?: string | null;
      timeout?: number | null;
      follow?: number | null;
    };
    response: PluginHttpBinaryResponseContract;
  };
  read_plugin_file: {
    payload: { path: string };
    response: string;
  };
  // ===== 直链解析策略单点（core plugins::resolve_plan）=====
  plugin_plan_music_url_resolve: {
    payload: { pluginsJson: string; source: string };
    response: string;
  };
  plugin_lx_cache_song_id: {
    payload: { songInfoJson: string; quality: string };
    response: string;
  };
  plugin_kg_quality_hash_song_info: {
    payload: { songInfoJson: string; quality: string };
    response: string;
  };
  // ===== 网盘业务代理命令（十盘业务下沉 Rust）=====
  cloud_proxy: {
    payload: { reqJson: string };
    response: string;
  };
  // OAuth 授权登录窗：内嵌 WebView 打开授权页，回调跳转被 rust 侧
  // on_navigation 拦截抽 code 并 emit(event)；前端绑定完成后调
  // close_oauth_login_window 关窗。
  open_oauth_login_window: {
    payload: { url: string; event: string };
    response: void;
  };
  close_oauth_login_window: {
    payload: null;
    response: void;
  };
  // WebView 网页登录窗：内嵌 WebView 打开 provider.webviewLoginUrl。
  // token 型注入 pollScript 轮询；cookie 型后台轮询原生 Cookie 等登录态
  // 锚。命中即 emit(event, {providerId, kind, value})；前端完成绑定后调
  // close_webview_login_window 关窗。capture 为 CloudCaptureRule 的 JSON
  // 投影（pollScript/cookieDomains/requiredCookies/finalCookies/postLoginUrl）。
  open_webview_login_window: {
    payload: { providerId: string; url: string; event: string; captureJson: string };
    response: void;
  };
  close_webview_login_window: {
    payload: null;
    response: void;
  };
  // ===== QuickJS 插件引擎命令（插件脚本在 Rust 后端隔离执行）=====
  plugin_engine_load_musicfree: {
    payload: { pluginId: string; script: string; userVarsJson: string };
    response: PluginEngineLoadResultContract;
  };
  plugin_engine_load_lx: {
    payload: { pluginId: string; script: string; scriptInfoJson: string };
    response: PluginEngineLoadResultContract;
  };
  plugin_engine_call: {
    payload: {
      pluginId: string;
      method: string;
      argsJson: string;
      userVarsJson?: string | null;
      timeoutMs: number;
    };
    response: PluginEngineCallResultContract;
  };
  plugin_engine_destroy: {
    payload: { pluginId: string };
    response: void;
  };
  plugin_engine_store_import: {
    payload: {
      payload: {
        cookies: Record<string, { value: string; domain: string }>;
        storage: Record<string, string>;
      };
    };
    response: void;
  };
  plugin_engine_cookie_header_for_domain: {
    payload: { domain: string };
    response: string;
  };
  // ===== Core 插件运行时规则 / 状态机（plugins::runtime_rules）=====
  plugin_normalize_user_variables_core: {
    payload: { rawJson: string };
    response: string;
  };
  plugin_extract_user_variables_core: {
    payload: { script: string };
    response: string;
  };
  plugin_parse_lx_script_info_core: {
    payload: { script: string };
    response: string;
  };
  plugin_normalize_lx_music_url_core: {
    payload: { responseJson: string };
    response: string | null;
  };
  plugin_normalize_lx_lyric_response_core: {
    payload: { responseJson: string };
    response: string;
  };
  plugin_infer_actual_quality_core: {
    payload: { resultJson?: string | null; url: string; fallback?: string | null };
    response: string;
  };
  plugin_is_action_not_supported_core: {
    payload: { message: string };
    response: boolean;
  };
  plugin_is_unsupported_quality_core: {
    payload: { message: string };
    response: boolean;
  };
  plugin_is_fatal_media_source_error_core: {
    payload: { message: string };
    response: boolean;
  };
  plugin_extract_supported_quality_core: {
    payload: { message: string };
    response: string;
  };
  plugin_detect_lyric_format_core: {
    payload: { content: string };
    response: string;
  };
  plugin_clean_kugou_url_core: {
    payload: { raw: string };
    response: string;
  };
  plugin_normalize_supported_qualities_core: {
    payload: { rawJson: string };
    response: string;
  };
  plugin_adapt_baka_media_item_core: {
    payload: { sourceText: string; mediaItemJson: string; qualityKey: string };
    response: string;
  };
  plugin_is_likely_kugou_proxy_url_core: {
    payload: { url: string };
    response: boolean;
  };
  plugin_runtime_auth_banned_until_core: {
    payload: { pluginId: string };
    response: number | null;
  };
  plugin_runtime_auth_record_failure_core: {
    payload: { pluginId: string; message: string };
    response: { streak: number; bannedUntilMs: number | null } | null;
  };
  plugin_runtime_auth_record_success_core: {
    payload: { pluginId: string };
    response: void;
  };
  plugin_runtime_lx_negative_clear_core: {
    payload: { pluginId: string };
    response: void;
  };
  plugin_runtime_lx_negative_record_core: {
    payload: { pluginId: string; source: string; quality: string; message: string };
    response: boolean;
  };
  plugin_runtime_lx_negative_skip_core: {
    payload: { pluginId: string; source: string; quality: string };
    response: boolean;
  };
  // ===== LX 推荐歌单（Rust lx_recommend_sheets builtin 后端）=====
  lx_recommend_sheet_tags: {
    payload: { sources: string[] };
    response: LxRecommendTagsResultContract;
  };
  lx_recommend_sheets_by_tag: {
    payload: { source: string; tagId: string; digest: string; page: number };
    response: LxRecommendSheetsResultContract;
  };
  // ===== 宿主侧平台签名/加密（Rust host_crypto）=====
  host_zzc_sign: {
    payload: { text: string };
    response: string;
  };
  host_kugou_sign: {
    payload: { params: string; platform: string; body?: string | null };
    response: string;
  };
  host_kugou_request_key: {
    payload: undefined;
    response: string;
  };
  host_migu_sign: {
    payload: { text: string; time: string };
    response: { sign: string; deviceId: string };
  };
  host_linuxapi_encrypt: {
    payload: { payload: string };
    response: string;
  };
  host_weapi_encrypt: {
    payload: { payload: string };
    response: { params: string; encSecKey: string };
  };
  host_sha256_hex: {
    payload: { text: string };
    response: string;
  };
  host_playlist_song_hashes: {
    payload: {
      entries: Array<{ path: string | null; name: string; artist: string }>;
    };
    response: string[];
  };
  save_plugin_script: {
    payload: { id: string; script: string };
    response: string;
  };
  read_file_bytes: {
    payload: { path: string };
    response: string;
  };
  read_image_base64: {
    payload: { path: string };
    response: { mime: string; base64: string };
  };
  import_skin_image: {
    payload: { sourcePath: string };
    response: string;
  };
  proxy_image: {
    payload: { url: string; referer?: string | null };
    response: string;
  };
  download_audio_to_temp: {
    payload: { url: string; headers?: Record<string, string> | null };
    response: string;
  };
  write_state_json: {
    payload: { key: string; value: string };
    response: void;
  };
  read_state_json: {
    payload: { key: string };
    response: string | null;
  };
  open_devtools: {
    payload: undefined;
    response: null;
  };
  fetch_lyric_from_source: {
    payload: { source: string; songInfo: LyricSongInfoContract };
    response: LyricResultContract | null;
  };
  fetch_playlist_from_source: {
    payload: { source: string; rawId: string };
    response: PlaylistImportResultContract;
  };
  decrypt_plugin_lyric: {
    payload: { encryptedHex: string };
    response: string;
  };
  get_lx_cover: {
    payload: { songInfo: LxUrlSongInfoContract };
    response: string | null;
  };
  find_alternative_lx_source: {
    payload: {
      songName: string;
      songArtist: string;
      songDuration: number;
      failedSources: string[];
    };
    response: AlternativeSourceResultContract | null;
  };
  resolve_qs_play: {
    payload: { trackId: string; quality: string };
    response: {
      url: string;
      quality?: string;
      bitrate?: number | null;
      size?: number | string | null;
      headers?: Record<string, string> | null;
      cek?: string | null;
    };
  };

  save_playback_session: {
    payload: { session: PlaybackSessionDataContract };
    response: void;
  };
  load_playback_session: {
    payload: undefined;
    response: PlaybackSessionDataContract;
  };
  get_playback_session: {
    payload: undefined;
    response: PlaybackSessionDataContract;
  };
  update_playback_position: {
    payload: { positionSecs: number; isPlaying: boolean };
    response: void;
  };
  flush_playback_session: { payload: undefined; response: void };
  recognize_system_audio: { payload: undefined; response: RecognizeResponseContract };
  cancel_recognize_system_audio: { payload: undefined; response: void };
  save_song_background: {
    payload: { songPath: string; backgroundPath: string };
    response: string;
  };
  get_song_background: {
    payload: { songPath: string };
    response: string | null;
  };
  clear_song_background: {
    payload: { songPath: string };
    response: void;
  };
  // ============ 更新检查 ============
  check_update_by_rust: { payload: { owner: string; repo: string }; response: string };
  download_update_file: {
    payload: { url: string; expectedSha256?: string | null };
    response: string;
  };
  run_installer: { payload: { path: string }; response: void };
  is_store_build: { payload: undefined; response: boolean };
  // ============ 应用生命周期 ============
  exit_app: { payload: undefined; response: void };
  // ============ 开机自启动 ============
  set_launch_on_startup: { payload: { enabled: boolean }; response: void };
  get_launch_on_startup: { payload: undefined; response: boolean };
  set_audio_file_associations: { payload: { enabled: string[]; disabled: string[] }; response: void };
  get_audio_file_associations: { payload: undefined; response: string[] };
  set_macos_default_audio_player: { payload: undefined; response: void };
  was_launched_at_startup: { payload: undefined; response: boolean };
  // ============ 网络代理 ============
  get_network_proxy: { payload: undefined; response: NetworkProxyState };
  set_network_proxy: {
    payload: { config: NetworkProxyConfigOptions; password: string | null };
    response: void;
  };
  test_network_proxy: {
    payload: { config: NetworkProxyConfigOptions; password: string | null };
    response: NetworkProxyTestResult;
  };
  restart_app: { payload: undefined; response: void };
  // ============ 安装语言 ============
  get_install_language: { payload: undefined; response: string | null };
  set_install_language: { payload: { language: string }; response: boolean };
  // ============ mac 应用菜单栏语言 ============
  set_app_menu_language: { payload: { language: string }; response: void };
  // ============ 歌词字体 ============
  read_lyrics_font_data_url: { payload: { fontPath: string }; response: string };
  import_lyrics_font: { payload: { sourcePath: string }; response: ImportedLyricsFont };
  get_system_fonts: { payload: undefined; response: string[] };
  get_system_info: { payload: undefined; response: SystemInfoPayload };
  get_machine_id: { payload: undefined; response: string };
  // ============ 歌词解析 ============
  parse_lyrics_text: { payload: { text: string }; response: LyricsPayload };
  get_song_lyrics_payload: { payload: { path: string }; response: LyricsPayload };
  // ============ 任务栏 ============
  get_taskbar_tray_geometry: { payload: undefined; response: TaskbarTrayGeometry };
  setup_taskbar_window: { payload: undefined; response: OwnerBindingState };
  install_taskbar_zorder_guard: { payload: undefined; response: boolean };
  uninstall_taskbar_zorder_guard: { payload: undefined; response: void };
  // ============ 原生托盘 ============
  update_native_tray_menu: { payload: { state: NativeTrayMenuState }; response: void };
  // ============ 统计 ============
  get_library_stats: { payload: undefined; response: LibraryStats };
  get_behavior_stats: { payload: { timeRange: TimeRange }; response: BehaviorStats };
  // ============ 设置统一后端 kv（settings_store，键=Dart/TS 字段名） ============
  settings_kv_get_all: { payload: undefined; response: string };
  settings_kv_set: { payload: { entriesJson: string }; response: void };
  settings_kv_delete: { payload: { keysJson: string }; response: number };
  // ============ 排行榜统一后端归一化（leaderboard 模块） ============
  normalize_leaderboard: {
    payload: { payloadJson: string; viewerCiyuanxiId: string | null };
    response: string;
  };
  get_listen_durations: { payload: undefined; response: ListenDurations };
  get_quality_distribution: { payload: undefined; response: QualityDistribution };
  get_format_distribution: { payload: undefined; response: FormatDistribution };
  reset_local_statistics: { payload: undefined; response: void };
  // ============ 曲库扫描 ============
  scan_folder_as_playlists: {
    payload: {
      rootPath: string;
      minimumDurationSeconds?: number | null;
      minimumFileSizeBytes?: number | null;
    };
    response: GeneratedFolder[];
  };
  get_library_songs_cached: { payload: undefined; response: LibrarySong[] };
  scan_library: {
    payload: {
      minimumDurationSeconds?: number | null;
      minimumFileSizeBytes?: number | null;
    };
    response: LibrarySong[];
  };
  // ============ 重命名工具 ============
  preview_rename: { payload: { rootPath: string; config: RenameConfig }; response: RenamePreview[] };
  apply_rename: { payload: { operations: RenameOperation[] }; response: number };
  // ============ 文件转换（工具箱 · ffmpeg） ============
  detect_ffmpeg: { payload: { ffmpegPath?: string }; response: FfmpegDetection };
  convert_audio: {
    payload: { inputPaths: string[]; outDir: string; targetFormat: string; ffmpegPath?: string; outName?: string; sampleRate?: number };
    response: ConvertAudioResult[];
  };
  // ============ 音频剪辑（工具箱 · ffmpeg） ============
  probe_audio_duration: {
    payload: { inputPath: string; ffmpegPath?: string };
    response: number;
  };
  trim_audio: {
    payload: { inputPath: string; startSecs: number; endSecs: number; outputDir?: string; ffmpegPath?: string };
    response: TrimAudioResult;
  };
  // ============ GPU 加速 ============
  set_gpu_acceleration: { payload: { enabled: boolean }; response: void };
  // ============ 壁纸下载 ============
  download_wallpaper: { payload: { url: string; filename: string; protectedPath?: string }; response: string };
  delete_wallpaper_file: { payload: { localPath: string }; response: void };
  save_theme_wallpaper: { payload: { dataUrl: string; filename: string }; response: string };
  delete_theme_wallpaper: { payload: { localPath: string }; response: void };
  // ============ 背景视频缓存 ============
  download_video_to_cache: {
    payload: { url: string; headers?: Record<string, string> | null };
    response: string;
  };
  remove_cached_background_video: {
    payload: { path: string };
    response: void;
  };
  // ============ MV 流式代理（进在线播放流缓存池） ============
  mv_proxy_url: {
    payload: { url: string; headers?: Record<string, string> | null };
    response: string;
  };
  // ============ VST3/CLAP 原生插件宿主 ============
  plugin_host_scan_plugins: { payload: { dirs: string[]; disabledPaths?: string[] }; response: PluginHostScanEntry[] };
  plugin_host_get_rack: { payload: undefined; response: PluginHostRackConfig };
  plugin_host_set_rack: { payload: { config: PluginHostRackConfig }; response: void };
  plugin_host_get_plugin_parameters: {
    payload: { format: string; uniqueId: string; path: string };
    response: PluginHostParameterEntry[];
  };
  plugin_host_get_parameter_values: {
    payload: { format: string; uniqueId: string; path: string };
    response: PluginHostParameterValueEntry[];
  };
  plugin_host_set_parameter: {
    payload: { format: string; uniqueId: string; index: number; value: number };
    response: void;
  };
  plugin_host_get_plugin_presets: {
    payload: { format: string; uniqueId: string; path: string };
    response: PluginHostPresetEntry[];
  };
  plugin_host_load_preset: {
    payload: { format: string; uniqueId: string; path: string; presetNumber: number };
    response: void;
  };
  plugin_host_open_editor: {
    payload: { format: string; uniqueId: string; title: string };
    response: void;
  };
  plugin_host_close_editor: {
    payload: { format: string; uniqueId: string };
    response: void;
  };
  plugin_host_editor_states: { payload: undefined; response: PluginHostEditorStateEntry[] };
  plugin_host_take_process_error: { payload: undefined; response: string | null };
  // ============ 存储空间分类管理（共享 Core storage_manager） ============
  storage_report: { payload: undefined; response: StorageReportData };
  clear_storage_category: {
    payload: { categoryId: string };
    response: StorageCategoryClearResult;
  };
  clear_all_storage_caches: { payload: undefined; response: StorageClearAllResult };
  vacuum_library_db: { payload: undefined; response: StorageVacuumResult };
  recommend_extract_release_ts_batch: { payload: { itemsJson: string }; response: string };
  recommend_pick_guess_match_index: {
    payload: { targetTitle: string; targetSinger: string; candidatesJson: string };
    response: number;
  };
}
