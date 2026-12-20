import type { PluginRawItem } from './pluginRawData';

interface SongCore {
  id?: number;
  name: string;
  title?: string;
  path: string;
  artist: string;
  artist_names: string[];
  effective_artist_names: string[];
  album: string;
  album_artist: string;
  album_key: string;
  is_various_artists_album: boolean;
  collapse_artist_credits: boolean;
  duration: number;
  cover_thumb_path?: string;
  genre?: string;
  year?: string;
  bitrate?: number;
  sample_rate?: number;
  bit_depth?: number;
  format?: string;
  container?: string;
  codec?: string;
  file_size?: number;
  track_number?: string;
  disc_number?: string;
  added_at?: number;
  file_modified_at?: number;
  source_type?: 'local' | 'remote' | 'plugin';
  /** 本软件内手动添加（导入歌单从源端更新时跳过删除） */
  addedInApp?: boolean;
  remote_source_id?: string;
  remote_requested_quality?: QualityKey;
  remote_fallback_behavior?: OnlineQualityFallbackBehavior;
  remote_actual_quality?: QualityKey;
  plugin_id?: string;
  cue_source_path?: string;
  cue_start_offset?: number;
  cue_end_offset?: number;
  comment?: string;
  lyrics_raw?: string;
  rawData?: PluginRawItem;
  /** LX 在线条目携带的播放扩展字段 */
  _hash?: string;
  _types?: Record<string, { size?: string | null; hash?: string }>;
  _copyrightId?: string;
  _songmid?: string;
  _source?: string;
  _songId?: string | number;
  _strMediaMid?: string;
  _albumMid?: string;
  _albumId?: string | number;
  coverUrl?: string;
  remote_headers?: Record<string, string>;
  remote_ekey?: string;
  remote_cek?: string;
}

export interface Song extends SongCore {}

export type LibrarySong = Omit<Song, 'container' | 'codec' | 'file_size' | 'genre' | 'year'>;

export interface SongDetail {
  path: string;
  genre?: string;
  year?: string;
  track_number?: string;
  disc_number?: string;
  comment?: string;
  container?: string;
  codec?: string;
  file_size?: number;
}

export interface ArtistCatalogItem {
  id: number;
  name: string;
  count: number;
  firstSongPath: string;
  avatarPath: string | null;
}

export interface AlbumCatalogItem {
  key: string;
  name: string;
  count: number;
  artist: string;
  firstSongPath: string;
}

export interface RecentAlbumCatalogItem {
  key: string;
  name: string;
  artist: string;
  playedAt: number;
  firstSongPath: string;
}

export interface RecentPlaylistCatalogItem {
  id: string;
  name: string;
  count: number;
  playedAt: number;
  firstSongPath: string;
}

export interface HistoryItem {
  path: string;
  playedAt: number;
}

export interface Playlist {
  id: string;
  name: string;
  songPaths: string[];
  createdAt?: string;
  coverPath?: string;
  songs?: Song[];
  cloudId?: string;
  isCloud?: boolean;
  cloudCoverUrl?: string;
  isFavorite?: boolean;
  /** 来源插件 id（MusicFree 插件 id 或 wy|tx|kw|kg 平台），用于从源端更新 */
  sourcePluginId?: string;
  /** 来源链接或 ID（平台歌单链接/ID、收藏夹链接或 ID） */
  sourceUrl?: string;
  /** 来源歌单原始数据（插件搜索结果的 rawData），用于从源端更新 */
  sourceRaw?: PluginRawItem | null;
  /** 最近一次改名的本地毫秒时间戳；跨端同步按新者优先采纳 name，旧快照缺省视为 0 */
  renamedAt?: number;
}

export interface LibraryFolder {
  path: string;
  song_count: number;
}

type RemoteSourceProvider = 'webdav';

export interface RemoteSource {
  id: string;
  name: string;
  provider: RemoteSourceProvider;
  baseUrl: string;
  username: string | null;
  rootPath: string;
  enabled: boolean;
  lastSyncAt: number | null;
  lastSyncError: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface RemoteSourceInput {
  id?: string;
  name: string;
  provider: RemoteSourceProvider;
  baseUrl: string;
  username?: string | null;
  password?: string | null;
  rootPath?: string | null;
}

export interface RemoteConnectionResult {
  ok: boolean;
  message: string;
}

export interface RemoteSyncResult {
  sourceId: string;
  indexedFiles: number;
  audioFiles: number;
  parsedSongs: number;
}

export interface RemoteFileEntry {
  remotePath: string;
  name: string;
  size: number;
  etag: string | null;
  modifiedAt: string | null;
  isDir: boolean;
}

export interface RemoteCacheUsage {
  bytes: number;
  files: number;
  limitBytes: number;
}

type RemoteSyncPhase = 'scanning' | 'parsing' | 'writing' | 'complete' | 'error';

export interface RemoteSyncProgress {
  sourceId: string;
  phase: RemoteSyncPhase;
  current: number;
  total: number;
  message: string;
  done: boolean;
  failed: boolean;
}

export interface RemoteDownloadProgress {
  uri: string;
  downloaded: number;
  total: number | null;
  percent: number | null;
  done: boolean;
  failed: boolean;
  message: string | null;
}

export interface FolderNode {
  name: string;
  path: string;
  children: FolderNode[];
  child_count: number;
  children_loaded: boolean;
  song_count: number;
  cover_song_path: string | null;
  is_expanded: boolean;
  is_loading?: boolean;
  cloudProviderId?: string; // 网盘节点：provider id
  cloudAccountId?: string; // 网盘节点：账号 id
  cloudDirPath?: string; // 网盘节点：盘内目录路径（'/'=根；id 型盘为目录 id）
}

type LibraryScanPhase = 'collecting' | 'parsing' | 'writing' | 'complete' | 'error';
export type LibraryScanTrigger = 'bootstrap' | 'first-import' | 'manual-rescan' | 'folder-add';
export type LibraryScanVisibility = 'silent' | 'hero' | 'inline';

export interface LibraryScanProgress {
  phase: LibraryScanPhase;
  current: number;
  total: number;
  folder_path: string;
  folder_index: number;
  folder_total: number;
  message: string | null;
  done: boolean;
  failed: boolean;
}

export interface LibraryScanSession {
  trigger: LibraryScanTrigger;
  visibility: LibraryScanVisibility;
  startedAt: number;
  hadLibraryFoldersAtStart: boolean;
  hadSongsAtStart: boolean;
  sourcePath?: string;
}

/** 写实唱机底座材质：浅灰（默认）/ 哑光深灰 / 橡木 / 大理石 */
export type VinylPlinthMaterial = 'light' | 'matte' | 'oak' | 'marble';

/** 黑胶模式外圈转盘样式：金属光泽（默认）/ 经典黑胶 */
export type VinylPlatterStyle = 'metal' | 'vinyl';

/** 睡眠定时器到点后执行的动作（与 src-tauri/src/sleep_timer.rs 的 serde snake_case 对齐） */
export type SleepTimerAction = 'pause' | 'exit' | 'hide_to_tray';

/** 睡眠定时器当前状态（Rust 侧 get_sleep_timer 回传） */
export interface SleepTimerSnapshot {
  action: SleepTimerAction;
  /** 剩余秒数；后端为墙钟计时，这里只用于显示 */
  remaining_seconds: number;
}

export type DesktopThemeMode = 'light' | 'dark';
type DesktopQuickEntryShape = 'circle' | 'rounded' | 'square';

export interface DesktopThemeSurface {
  color: string;
  opacity: number;
}

export interface DesktopThemeVisuals {
  quickEntryShape: DesktopQuickEntryShape;
  icons: Record<string, string>;
  stickers: Record<string, string>;
  surfaces: Record<string, DesktopThemeSurface>;
}

/** 主题包 v3 每页独立壁纸（桌面端 0-1 制：opacity/maskAlpha 为比例，scale=1 原大，translate 为视口比例） */
export interface PerPageBackground {
  imagePath: string;
  blur: number;
  opacity: number;
  maskColor: string;
  maskAlpha: number;
  scale: number;
  translateX: number;
  translateY: number;
  foregroundStyle: 'light' | 'dark';
}

export interface ThemeSettings {
  mode: 'light' | 'dark' | 'custom' | 'system';
  accentColor: string;
  desktopTheme: DesktopThemeVisuals;
  playerDetailCoverBehavior: 'show' | 'hide' | 'remember';
  lastPlayerDetailCoverVisible: boolean;
  /** 播放详情页皮肤：classic=经典方形封面，vinyl=黑胶唱片（UI 移植自 mozarta-nexus/music-web-player），amll=AMLL 经典风格（沉浸式封面 + 逐字歌词排版） */
  playerDetailStyle: 'classic' | 'vinyl' | 'amll';
  /** 播放详情页多边形流光背景（Voronoi 网格：随机边数多边形缓慢漂移） */
  playerDetailMeshBackground: boolean;
  /** 多边形流光背景的边缘抗锯齿：片元内做屏幕空间平滑，并提高渲染分辨率 */
  playerDetailMeshAntiAlias: boolean;
  /** 多边形流光背景的流动速度倍率（0 为静止，1 为默认） */
  playerDetailMeshSpeed: number;
  /** 写实唱机底座材质（浅灰 / 哑光深灰 / 橡木 / 大理石） */
  playerDetailVinylMaterial: VinylPlinthMaterial;
  /** 黑胶模式外圈转盘样式（金属光泽 / 经典黑胶） */
  playerDetailVinylPlatterStyle: VinylPlatterStyle;
  dynamicBgType: 'none' | 'flow' | 'blur';
  /** 窗口材质档位；sidebar / hud / liquid 为 macOS 专属，其他平台自动回退 none */
  windowMaterial: 'none' | 'mica' | 'acrylic' | 'blur' | 'sidebar' | 'hud' | 'liquid';
  keepWindowMaterialOnBlur: boolean;
  useCustomTrayMenu: boolean;
  useGlassSwitch: boolean;
  /** 歌词页非活跃行模糊效果（Apple Music 风），关闭后歌词保持清晰 */
  lyricBlur: boolean;
  showLeaderboard: boolean;
  flowColorBoost: number;
  flowDepth: number;
  flowSpeed: number;
  flowTexture: number;
  windowBlurTint: number;
  customBgPath: string;
  opacity: number;
  blur: number;
  customBackground: {
    imagePath: string;
    mediaType?: 'image' | 'video';
    blur: number;
    opacity: number;
    maskColor: string;
    maskAlpha: number;
    scale: number;
    foregroundStyle: 'light' | 'dark';
    translateX?: number;
    translateY?: number;
    imageWidth?: number;
    imageHeight?: number;
  };
  /** 每页独立壁纸（主题包 v3 随包分发；pageId: main/playlist/player/local/fav/settings） */
  perPageBackgrounds: Record<string, PerPageBackground>;
}

export type SidebarItemKey =
  | 'localMusic'
  | 'cloud'
  | 'artists'
  | 'albums'
  | 'favorites'
  | 'recent'
  | 'folders'
  | 'plugins'
  | 'account';

export interface SidebarSettings {
  showLocalMusic: boolean;
  showCloud: boolean;
  showArtists: boolean;
  showAlbums: boolean;
  showFavorites: boolean;
  showRecent: boolean;
  showFolders: boolean;
  showStatistics: boolean;
  showPlugins: boolean;
  showAccount: boolean;
  order: SidebarItemKey[];
}

export type FooterItemKey =
  | 'download'
  | 'favorite'
  | 'playMode'
  | 'desktopLyrics'
  | 'quality'
  | 'volume'
  | 'equalizer'
  | 'playlist'
  | 'comment'
  | 'mv'
  | 'share'
  | 'visualizer'
  | 'progress'
  | 'pageStyle'
  | 'pin';

export type FooterContainerKey = 'left' | 'middleLeft' | 'middleRight' | 'right';

export interface FooterLayoutSettings {
  left: FooterItemKey[];
  middleLeft: FooterItemKey | null;
  middleRight: FooterItemKey | null;
  right: FooterItemKey[];
  hidden: FooterItemKey[];
  collapsed?: FooterItemKey[];
}

export type TopBarItemKey =
  | 'back'
  | 'search'
  | 'recognize'
  | 'theme'
  | 'announcement'
  | 'settings'
  | 'account'
  | 'colorScheme';

export type TopBarContainerKey = 'left' | 'right';

export interface TopBarLayoutSettings {
  left: TopBarItemKey[];
  right: TopBarItemKey[];
  hidden: TopBarItemKey[];
}

export type LyricsPlayerAlignment = 'left' | 'center' | 'right';
export type DesktopLyricsPlayerAlignment = LyricsPlayerAlignment | 'split-corners';
export type LyricsColorScheme = 'auto' | 'default' | 'pink' | 'blue' | 'green' | 'white' | 'custom';
export type LyricsFontPreset = string;
export type LyricsPlayerRenderMode = 'amll' | 'light';

export interface ImportedLyricsFont {
  id: string;
  name: string;
  family: string;
  filePath: string;
  importedAt: number;
  format: 'truetype' | 'opentype';
}

export interface LyricsSettings {
  showTranslation: boolean;
  showRomaji: boolean;
  enableWordEffect: boolean;
  playerRenderMode: LyricsPlayerRenderMode;
  playerFontScale: number;
  playerLineGap: number;
  playerOffsetX: number;
  playerOffsetY: number;
  playerAlignment: LyricsPlayerAlignment;
  playerFontPreset: LyricsFontPreset;
  playerFontSplitEnabled?: boolean;
  playerFontPresetCJK?: LyricsFontPreset;
  playerFontPresetLatin?: LyricsFontPreset;
  backgroundBlur: number;
  customBackgroundImage: string;
}

export interface DesktopLyricsSettings {
  isAlwaysOnTop: boolean;
  alwaysShowShadowBackground: boolean;
  autoHideWhenFullscreen: boolean;
  autoHideWhenPaused: boolean;
  showDoubleLine: boolean;
  enableWordEffect: boolean;
  enableTextOutline: boolean;
  textOutlineWidth: number;
  textOutlineColor: string;
  isLocked: boolean;
  persistLock: boolean;
  centerHorizontally: boolean;
  colorScheme: LyricsColorScheme;
  customPlayedColor: string;
  customUnplayedColor: string;
  customRomajiPlayedColor: string;
  customRomajiUnplayedColor: string;
  customRomajiColor: string;
  customTranslationColor: string;
  textOpacity: number;
  textShadowColor: string;
  firstLineTextShadowStrength: number;
  secondLineTextShadowStrength: number;
  playerFontScale: number;
  subFontScale: number;
  playerLineGap: number;
  playerOffsetX: number;
  playerOffsetY: number;
  playerAlignment: DesktopLyricsPlayerAlignment;
  playerFontPreset: LyricsFontPreset;
}

export type AudioOutputMode = 'shared' | 'wasapiExclusive';

// ==================== 音质类型系统 ==================== 
export type QualityKey =
  | 'mgg'
  | '128k'
  | '192k'
  | '320k'
  | 'flac'
  | 'flac24bit'
  | 'hires'
  | 'vinyl'
  | 'dolby'
  | 'dts'
  | 'atmos'
  | 'spatial'
  | 'atmos_plus'
  | 'atmos_pro'
  | 'master';
export interface QualityMeta {
  key: QualityKey;
  label: string;
  description: string;
  isLossless: boolean;
  rank: number;
}
export const QUALITY_META: Record<QualityKey, QualityMeta> = {
  mgg:         { key: 'mgg',         label: '低清',   description: '96k',         isLossless: false, rank: 1  },
  '128k':      { key: '128k',      label: '普通',   description: '128k',        isLossless: false, rank: 2  },
  '192k':      { key: '192k',      label: '中等',   description: '192k',        isLossless: false, rank: 3  },
  '320k':      { key: '320k',      label: 'HQ',    description: '320k',        isLossless: false, rank: 4  },
  flac:         { key: 'flac',         label: 'SQ',    description: 'flac',       isLossless: true,  rank: 5  },
  flac24bit:    { key: 'flac24bit',    label: 'Hi-Res',description: 'flac24bit',  isLossless: true,  rank: 6  },
  hires:        { key: 'hires',        label: '高解析度', description: 'hires',      isLossless: true,  rank: 7  },
  vinyl:        { key: 'vinyl',        label: '黑胶',   description: 'vinyl',       isLossless: true,  rank: 8  },
  dolby:        { key: 'dolby',        label: '杜比全景声', description: 'dolby',     isLossless: false, rank: 9  },
  dts:          { key: 'dts',          label: 'DTS音质', description: 'dts',         isLossless: false, rank: 10 },
  atmos:        { key: 'atmos',        label: '臻品音质', description: 'atmos',       isLossless: false, rank: 11 },
  // 空间音频（汽水 spatial）：与 atmos 同级展示
  spatial:      { key: 'spatial',      label: '空间音频', description: 'spatial',     isLossless: false, rank: 11 },
  atmos_plus: { key: 'atmos_plus', label: '臻品全景声', description: 'atmos_plus',  isLossless: false, rank: 12 },
  atmos_pro: { key: 'atmos_pro', label: '臻品全景声 916', description: 'atmos_pro', isLossless: false, rank: 13 },
  master:       { key: 'master',       label: '臻品母带', description: 'master',      isLossless: true,  rank: 14 },
};
export const ALL_QUALITY_KEYS: QualityKey[] =
  (Object.keys(QUALITY_META) as QualityKey[])
    .sort((a, b) => QUALITY_META[a].rank - QUALITY_META[b].rank);
export const ALL_QUALITY_KEYS_DESC: QualityKey[] = [...ALL_QUALITY_KEYS].reverse();
export const BAKA_PLUGIN_QUALITY_KEYS: string[] = ALL_QUALITY_KEYS.map(q => q === 'mgg' ? '96k' : q);

// Core 下沉音质判定（Rust 优先、TS 表降级为宿主不可用 fallback）：
// 经 coreMusicApi 的预热缓存层复用 Core 单点实现（normalize_quality_key /
// baka_to_mf_quality / quality_candidates）。注意 coreMusicApi → invoke →
// contracts 仅 type-import 回本文件（编译期擦除），无运行时循环依赖。
import {
  warmCoreQualityCaches,
  warmCoreMfQualityCache,
  readCoreNormalizedQuality,
  readCoreBakaLegacyQuality,
  readCoreMfQuality,
} from '../services/tauri/coreMusicApi';

export const BAKA_TO_LEGACY_QUALITY_MAP: Record<QualityKey, 'low' | 'standard' | 'high' | 'super'> = {
  mgg: 'low',
  '128k': 'low',
  '192k': 'standard',
  '320k': 'high',
  flac: 'super',
  flac24bit: 'super',
  hires: 'super',
  vinyl: 'super',
  dolby: 'super',
  dts: 'super',
  atmos: 'super',
  spatial: 'super',
  atmos_plus: 'super',
  atmos_pro: 'super',
  master: 'super',
};

const QUALITY_KEY_ALIASES: Record<string, QualityKey> = {
  '96k': 'mgg',
  ogg96: 'mgg',
  mgg: 'mgg',
  '128': '128k',
  '128k': '128k',
  '192': '192k',
  '192k': '192k',
  ogg192: '192k',
  '320': '320k',
  '320k': '320k',
  ogg320: '320k',
  exhigh: '320k',
  flac: 'flac',
  sq: 'flac',
  super: 'flac',
  lossless: 'flac',
  flac24: 'flac24bit',
  '24bit': 'flac24bit',
  '24bits': 'flac24bit',
  '24_bit': 'flac24bit',
  flac24bit: 'flac24bit',
  hires: 'hires',
  'hi-res': 'hires',
  hi_res: 'hires',
  hr: 'hires',
  vinyl: 'vinyl',
  dolby: 'dolby',
  dts: 'dts',
  atmos: 'atmos',
  galaxy: 'atmos',
  atmosplus: 'atmos_plus',
  atmos_plus: 'atmos_plus',
  'atmos+': 'atmos_plus',
  galaxy51: 'atmos_plus',
  atmospro: 'atmos_pro',
  atmos_pro: 'atmos_pro',
  galaxy916: 'atmos_pro',
  master: 'master',
};

// Core 预热探针键空间：梯子全键 + 插件键（96k）+ 全部别名键（有限集合）。
const CORE_NORMALIZE_PROBE_KEYS: string[] = [...new Set([
  ...ALL_QUALITY_KEYS,
  ...BAKA_PLUGIN_QUALITY_KEYS,
  ...Object.keys(QUALITY_KEY_ALIASES),
])];
const CORE_BAKA_LEGACY_PROBE_KEYS: string[] = [...ALL_QUALITY_KEYS];

let coreQualityWarmStarted = false;
/**
 * 启动时预热 Core 音质判定缓存（fire-and-forget；失败静默回退 TS 表）。
 * 由 main.ts 在应用启动时调用；测试/非 Tauri 环境下 invoke 失败即整表降级，
 * 判定函数始终可用。不在判定函数内部懒触发，避免纯函数产生隐式 IPC。
 */
export function startCoreQualityWarm(): void {
  if (coreQualityWarmStarted) return;
  coreQualityWarmStarted = true;
  warmCoreQualityCaches(CORE_NORMALIZE_PROBE_KEYS, CORE_BAKA_LEGACY_PROBE_KEYS).catch(() => {});
  // MF 四级入参键映射（quality_key_to_mf_quality）：已知档位键 + 未知键探针，
  // 消除 TS 未知键 rank 0 → low 与 Core standard 的语义分叉（Core 为准）。
  warmCoreMfQualityCache([...new Set([...ALL_QUALITY_KEYS, 'unknown'])]).catch(() => {});
}

export function normalizeQualityKey(raw: unknown): QualityKey | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '').replace(/-/g, '_');
  if (!normalized) return null;
  const tsResult = normalized in QUALITY_META
    ? normalized as QualityKey
    : QUALITY_KEY_ALIASES[normalized] ?? null;
  // Core 命中优先；未就绪/未识别（含 Core 梯子暂缺的 spatial）回退 TS 表。
  const core = readCoreNormalizedQuality(normalized);
  return (core ?? tsResult) as QualityKey | null;
}

export function qualityKeyToBakaPluginQuality(q: QualityKey): string {
  return q === 'mgg' ? '96k' : q;
}

export function qualityKeyToBakaLegacyQuality(q: QualityKey): 'low' | 'standard' | 'high' | 'super' {
  // Core 命中优先；未就绪/未识别（含 Core 暂缺的 spatial）回退 TS 表。
  const core = readCoreBakaLegacyQuality(q);
  return (core ?? BAKA_TO_LEGACY_QUALITY_MAP[q]) as 'low' | 'standard' | 'high' | 'super';
}

export function qualityKeyToLxQuality(q: QualityKey): string {
  if (q === 'mgg') return '128k';
  if (q in QUALITY_META) return q;
  return '320k';
}

export type OnlineDefaultQuality = QualityKey;
export type OnlineFailureBehavior = 'skip' | 'stop' | 'autoswitch';
export type OnlineQualityFallbackBehavior = 'pause' | 'lower' | 'higher';
/**
 * 在线播放候选序列。异步调用方应优先走 coreMusicApi.resolveOnlinePlayQualityViaCore
 * （Core 单点 quality_candidates，仅在两端语义一致的子域启用，见其注释），
 * 返回 null 时回退本同步实现。本函数保留为 sync 场景（pluginEngineBase 等）
 * 与 fallback 的单点 TS 实现。
 */
export function resolveOnlinePlayQuality(
  preferred: QualityKey,
  available: QualityKey[] | null,
  fallbackBehavior: OnlineQualityFallbackBehavior,
): QualityKey[] {
  const avail = available && available.length > 0 ? available : [...ALL_QUALITY_KEYS];
  const availableSet = new Set(avail);
  const result: QualityKey[] = [];

  if (availableSet.has(preferred)) {
    result.push(preferred);
  }

  const preferredIdx = ALL_QUALITY_KEYS.indexOf(preferred);
  if (preferredIdx !== -1) {
    if (fallbackBehavior === 'higher') {
      for (let i = preferredIdx + 1; i < ALL_QUALITY_KEYS.length; i++) {
        if (availableSet.has(ALL_QUALITY_KEYS[i])) {
          result.push(ALL_QUALITY_KEYS[i]);
        }
      }
    } else if (fallbackBehavior === 'lower') {
      for (let i = preferredIdx - 1; i >= 0; i--) {
        if (availableSet.has(ALL_QUALITY_KEYS[i])) {
          result.push(ALL_QUALITY_KEYS[i]);
        }
      }
    }
  }

  if (fallbackBehavior === 'pause') {
    return result.length > 0 ? result : [preferred];
  }

  if (result.length === 0 && avail.length > 0) {
    const lowest = [...avail].sort((a, b) => QUALITY_META[a].rank - QUALITY_META[b].rank)[0];
    result.push(lowest);
  }

  return result;
}

/**
 * MF 四级入参键映射（rank 阈值）。Core music/quality 同构实现
 * quality_key_to_mf_quality 已暴露 command：Core 预热缓存命中优先；
 * 未就绪（低版本宿主/调用失败）回退下方 TS rank 映射。
 * 未知键语义分叉已消除：Core 对未知键返回 standard（预热探针含 'unknown'），
 * Core 就绪时未知键与本函数无 TS rank 0 → low 的旧分叉。
 */
export function qualityKeyToMfQuality(q: QualityKey): 'low' | 'standard' | 'high' | 'super' {
  const core = readCoreMfQuality(q);
  if (core === 'low' || core === 'standard' || core === 'high' || core === 'super') return core;
  const rank = QUALITY_META[q]?.rank ?? 0;
  if (rank >= 6) return 'super';
  if (rank >= 5) return 'high';
  if (rank >= 4) return 'standard';
  return 'low';
}
export interface EqualizerPreset {
  id: string;
  name: string;
  preamp: number;
  gains: number[];
  isBuiltin: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EqualizerSettings {
  enabled: boolean;
  preamp: number;
  gains: number[];
  currentPresetId?: string | null;
}

export interface AudioSettings {
  outputMode: AudioOutputMode;
  outputBitPerfect?: boolean;
  dsdNativePassthrough?: boolean;
  volumeBalance: {
    enabled: boolean;
    gainOffsetDb: number;
    preventClipping: boolean;
  };
  equalizer: EqualizerSettings;
  showEqualizerInFooter: boolean;
  onlineDefaultQuality: OnlineDefaultQuality;
  /** 音质菜单真实体积探测+全档位预解析开关（默认关，避免每首歌对音源多发 5~8 次请求） */
  showRealQualitySizes: boolean;
  onlineFailureBehavior: OnlineFailureBehavior;
  onlineQualityFallbackBehavior: OnlineQualityFallbackBehavior;
  streamCacheSizeMB: number;
  streamCacheDir?: string;
  fadeInOutEnabled: boolean;
  fadeInOutDurationMs: number;
  /** 无缝播放：当前曲到头时直接接上预拼接的下一首（仅本地文件生效） */
  gaplessEnabled: boolean;
  /** 曲间淡入淡出：两首歌重叠交叉的时长（秒，1~12） */
  crossfadeEnabled: boolean;
  crossfadeSeconds: number;
  /** 跳过静音：把超长静音段压到保留时长 */
  skipSilenceEnabled: boolean;
  /** 自动播放：打开软件后自动继续上次的播放 */
  autoPlayOnLaunch: boolean;
  mvDefaultQuality?: MvQualityKey;
  mvVideoSyncOffsetMs?: number;
}

export type MvQualityKey = '360P' | '480P' | '720P' | '1080P' | '4K';

export const MV_QUALITY_META: Record<MvQualityKey, { label: string; description: string }> = {
  '360P': { label: '360P', description: '流畅' },
  '480P': { label: '480P', description: '清晰' },
  '720P': { label: '720P', description: '高清' },
  '1080P': { label: '1080P', description: '全高清' },
  '4K': { label: '4K', description: '超高清' },
};

export const MV_QUALITY_KEYS: MvQualityKey[] = ['360P', '480P', '720P', '1080P', '4K'];

export type ShortcutActionId =
  | 'togglePlay'
  | 'prevSong'
  | 'nextSong'
  | 'volumeUp'
  | 'volumeDown'
  | 'toggleMiniMode'
  | 'toggleFavorite'
  | 'toggleDesktopLyrics'
  | 'toggleDesktopLyricsLock'
  | 'markAbLoopA'
  | 'markAbLoopB'
  | 'clearAbLoop';

export interface ShortcutBinding {
  code: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
}

export type ShortcutBindingMap = Record<ShortcutActionId, ShortcutBinding | null>;

export interface ShortcutSettings {
  enabled: boolean;
  globalEnabled: boolean;
  useSystemMediaKeys: boolean;
  local: ShortcutBindingMap;
  global: ShortcutBindingMap;
}

export interface CloudSourceOverride {
  enabled: boolean;
  /** 前方插件数（排序位，与插件 sortOrder 同一坐标系）；null=固定末尾 */
  sortIndex: number | null;
}

export interface PluginSettings {
  autoUpdateOnStartup: boolean;
  lazyLoad: boolean;
  skipVersionCheck: boolean;
  /** 网盘音源按 providerId 的覆盖配置；未配置的已绑定网盘默认 enabled=true、sortIndex=null（末尾） */
  cloudSources: Record<string, CloudSourceOverride>;
}

type SongClickAction = 'double' | 'single';
export type AppLanguage = 'system' | 'zh-CN' | 'zh-TW' | 'en-US';
export type PerformanceMode = 'auto' | 'full' | 'performance';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogSettings {
  minimumLevel: LogLevel;
  retentionDays: number;
  autoAnalyze: boolean;
}

export interface AppSettings {
  language: AppLanguage;
  closeToTray: boolean;
  launchOnStartup: boolean;
  launchOnStartupMinimized: boolean;
  /** 已勾选「用弦予音乐打开」的音频扩展名（仅 Windows 生效）。 */
  audioFileAssociations: string[];
  preventSleepWhilePlaying: boolean;
  /** 打开本地音频文件（文件关联/单实例转发）时默认进入 mini 小窗播放 */
  openLocalAudioInMiniWindow: boolean;
  showDesktopLyrics: boolean;
  showQualityBadges: boolean;
  showSongComments: boolean;
  enableScrollToTopButton: boolean;
  libraryMinDurationSeconds: number;
  /** 扫描时低于该大小（MB）的音频不入库，0 表示不过滤。 */
  libraryMinFileSizeMb: number;
  linkFoldersToLibrary: boolean;
  lyricsSyncOffset: number;
  organizeRoot: string;
  enableAutoOrganize: boolean;
  organizeRule: string;
  audio: AudioSettings;
  customLyricsFonts: ImportedLyricsFont[];
  lyrics: LyricsSettings;
  desktopLyrics: DesktopLyricsSettings;
  theme: ThemeSettings;
  sidebar: SidebarSettings;
  footerLayout: FooterLayoutSettings;
  topBarLayout: TopBarLayoutSettings;
  shortcuts: ShortcutSettings;
  showTaskbarPlayer: boolean;
  taskbarPlayerCanDrag: boolean;
  gpuAcceleration: boolean;
  performanceMode: PerformanceMode;
  checkUpdateOnStartup: boolean;
  showWelcomeToastOnStartup: boolean;
  writeArtistAvatarToTags: boolean;
  download: DownloadSettings;
  upload: UploadSettings;
  plugins: PluginSettings;
  autoSync: AutoSyncConfig;
  logging: LogSettings;
  songClickAction: SongClickAction;
  shareLinkValidityMinutes: number;
  sharePlaybackFailureBehavior: 'pause' | 'replace';
  dlnaRendererEnabled: boolean;
  dlnaRendererName: string;
  airplayReceiverEnabled: boolean;
  airplayReceiverName: string;
}

type DownloadFormat = 'flac' | 'mp3' | 'wav' | 'aac';
export type DownloadQuality = QualityKey;
export type DownloadFileNameStyle = 'artist-title' | 'title-artist' | 'title-artist-album';

export type DownloadLyricsStyle = 'word-by-word' | 'line-by-line';

export type DownloadBehavior = 'default' | 'ask';

export interface DownloadSettings {
  downloadPath: string;
  behavior: DownloadBehavior;
  batchDownloadLimit: number;
  format: DownloadFormat;
  quality: DownloadQuality;
  downloadLyrics: boolean;
  lyricsFormat: 'lrc' | 'txt';
  lyricsStyle: DownloadLyricsStyle;
  overwriteExisting: boolean;
  keepSourceFilename: boolean;
  fileNameStyle: DownloadFileNameStyle;
  rememberDownloadPath: boolean;
  qualityFallbackBehavior: DownloadQualityFallbackBehavior;
  embedMetadata: boolean;
  embedLyrics: boolean;
  embedCover: boolean;
  mvDefaultQuality?: MvQualityKey;
}

export type DownloadQualityFallbackBehavior = 'lower' | 'higher';

export interface UploadSettings {
  playlists: boolean;
  history: boolean;
  favorites: boolean;
  plugins: boolean;
  settings: boolean;
}

export interface AutoSyncConfig {
  enabled: boolean;
  syncIntervalSeconds: number;
  maxDelayMinutes: number;
  delayedCount: number;
  lastSyncAttemptAt: number;
  lastSyncSuccessAt: number;
  nextSyncAt: number;
}
export interface ServerLoadStatus {
  rateLimited: boolean;
  activeSyncCount: number;
  busy: boolean;
  suggestedDelaySeconds: number;
  bandwidthUsagePercent: number;
}
export interface SaveArtistAvatarResponse {
  artistId: number;
  avatarPath: string;
  taskId?: string;
}

// ==================== 插件系统类型 ==================== 
type PluginFormat = 'lx' | 'musicfree' | 'baka' | 'anime' | 'unknown';
export interface PluginSource {
  id: string;
  name: string;
  format: PluginFormat;
  version: string;
  author: string;
  description: string;
  filePath: string;
  /** URL 型插件转正（脚本落盘）后保留的原始安装 URL，付费来源判定与检查更新使用 */
  sourceUrl?: string;
  importedAt: number;
  enabled: boolean;
  /** 最近一次启/禁用时间戳（本地毫秒），同步时按新者优先合并 enabled，旧快照缺省视为 0 */
  enabledUpdatedAt?: number;
  sources: string[];
  isBuiltin?: boolean;
  updateAvailable?: boolean;
  sortOrder?: number;
}
export interface PluginSubscription {
  id: string;
  name: string;
  url: string;
  addedAt: number;
  lastSyncAt?: number;
  lastSyncStatus?: 'success' | 'failed' | 'partial';
  lastSyncMessage?: string;
  lastSyncCount?: number;
}
export interface PluginSearchResult {
  id: string;
  title: string;
  name?: string;
  artist: string;
  album: string;
  coverUrl: string;
  duration: number;
  platform: string;
  platformId: string;
  pluginId: string;
  rawData?: PluginRawItem;
}
export interface PluginMusicInfo {
  url: string;
  lyric?: string;
  tlyric?: string;
  lxlyric?: string;
  yrc?: string;
  qrc?: string;
  eslrc?: string;
  ttml?: string;
  lyricsRaw?: string;
  coverUrl?: string;
  headers?: Record<string, string>;
  actualQuality?: QualityKey;
  ekey?: string;
  cek?: string;
}
export interface PluginPlaylistSearchResult {
  id: string;
  title: string;
  coverUrl: string;
  playCount?: number;
  trackCount?: number;
  artist?: string;
  platform: string;
  platformId: string;
  pluginId: string;
  rawData?: PluginRawItem;
}
