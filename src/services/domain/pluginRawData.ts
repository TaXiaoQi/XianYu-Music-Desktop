/**
 * 插件/在线音源协议里各插件下发的原始条目形状不统一（MusicFree / LX / Baka / 宿主兜底），
 * 这里集中声明宿主读取的常见字段；未列出的动态字段经 {@link asRawRecord} 按 unknown 读取。
 */
export interface PluginRawItem {
  id?: string | number | null;
  sheetId?: string | number | null;
  songmid?: string | number | null;
  mid?: string | number | null;
  songId?: string | number | null;
  platformId?: string | number | null;
  song_id?: string | number | null;
  songid?: string | number | null;
  format?: string | null;
  musicId?: string | number | null;
  albumId?: string | number | null;
  albumid?: string | number | null;
  albumMID?: string | null;
  albummid?: string | null;
  albumMid?: string | null;
  hash?: string | null;
  audioId?: string | number | null;
  audio_id?: string | number | null;
  media_mid?: string | null;
  strMediaMid?: string | null;
  str_media_mid?: string | null;
  artistId?: string | number | null;
  singerId?: string | number | null;
  singerID?: string | number | null;
  singerMID?: string | number | null;
  sid?: string | number | null;
  singername?: string | null;
  albumCount?: number | string | null;
  description?: string | null;
  desc?: string | null;
  year?: string | number | null;
  date?: string | number | null;
  publishTime?: string | number | null;
  title?: string | null;
  name?: string | null;
  songname?: string | null;
  artist?: string | null;
  singer?: string | string[];
  singerList?: unknown[] | null;
  localPath?: string | null;
  meta?: PluginRawItem | null;
  qualitys?: Record<string, unknown> | null;
  _qualitys?: Record<string, unknown> | null;
  filePath?: string | null;
  album_id?: string | number | null;
  copyrightId?: string | null;
  copyright_id?: string | null;
  artists?: Array<string | { name?: string }>;
  ar?: Array<{ name?: string }>;
  album?:
    | string
    | {
        name?: string;
        picUrl?: string;
        blurPicUrl?: string;
        dt?: number;
        duration?: number;
      };
  albumName?: string | null;
  al?: { id?: string | number; name?: string; picUrl?: string; blurPicUrl?: string; dt?: number };
  artwork?: string | null;
  cover?: string | null;
  coverUrl?: string | null;
  cover_url?: string | null;
  coverImg?: string | null;
  coverImgUrl?: string | null;
  albumPic?: string | null;
  picture?: string | null;
  author?: string | null;
  img?: string | null;
  imgurl?: string | null;
  imgUrl?: string | null;
  pic?: string | null;
  picurl?: string | null;
  picUrl?: string | null;
  duration?: number | string | null;
  durationMs?: number | null;
  interval?: string | number | null;
  dt?: number | string | null;
  time?: string | number | null;
  length?: string | number | null;
  dur?: string | number | null;
  len?: string | number | null;
  timelength?: string | number | null;
  songTime?: string | number | null;
  durationSeconds?: number | null;
  intervalSeconds?: number | null;
  playCount?: number | null;
  playcount?: number | null;
  play_count?: number | null;
  trackCount?: number | null;
  trackcount?: number | null;
  track_count?: number | null;
  musicCount?: number | null;
  worksNum?: number | null;
  songCount?: number | null;
  platform?: string | null;
  source?: string | null;
  _lxSource?: string | null;
  _lxPlaylistId?: string | null;
  _animePlatform?: string | null;
  _isTopList?: boolean;
  _isAlbum?: boolean;
  _importedTracks?: PluginRawItem[];
  _hostFallback?: boolean;
  _hostQqFallback?: boolean;
  _trackIds?: unknown[];
  _availableMethods?: string[];
  _bakaV2?: boolean;
  pluginName?: string | null;
  /** 插件清单 / 沙箱加载元数据（Rust 侧 manifest） */
  version?: string | null;
  appVersion?: string | null;
  srcUrl?: string | null;
  cacheControl?: string | null;
  primaryKey?: string[] | null;
  defaultSearchType?: string | null;
  supportedSearchType?: string[] | null;
  userVariables?: unknown;
  hints?: Record<string, string[]> | null;
  supportedQualities?: unknown[] | null;
  platforms?: unknown[] | null;
  /** 媒体解析结果（getMediaSource / getMvSource / getLyric）常见字段 */
  url?: string | null;
  headers?: Record<string, string> | null;
  header?: string[] | Record<string, unknown> | null;
  requestHeaders?: string[] | Record<string, unknown> | null;
  ekey?: string | null;
  cek?: string | null;
  lyric?: string | null;
  rawLrc?: string | null;
  lrc?: string | null;
  translation?: string | null;
  tlyric?: string | null;
  translateLyric?: string | null;
  romanization?: string | null;
  rlyric?: string | null;
  lxlyric?: string | null;
  yrc?: string | null;
  qrc?: string | null;
  eslrc?: string | null;
  ttml?: string | null;
  quality?: string | number | null;
  pluginId?: string | null;
  rid?: string | number | null;
  item_id?: string | number | null;
  track_id?: string | number | null;
  /** 酷狗/QQ 多档 hash 字段（readQualityHash 读取） */
  qualities?: Record<string, unknown> | null;
  '320hash'?: string | null;
  sqhash?: string | null;
  SQFileHash?: string | null;
  ResFileHash?: string | null;
  origin_hash?: string | null;
  /** MV / 视频源探测结果常见字段 */
  backupUrls?: unknown[] | null;
  availableVideoQualities?: unknown[] | null;
  userAgent?: string | null;
  videoQuality?: string | null;
  mimeType?: string | null;
  codec?: string | null;
  width?: number | null;
  height?: number | null;
  expiresAt?: number | string | null;
  rawData?: PluginRawItem;
  raw?: PluginRawItem;
  song?: PluginRawItem;
  music?: PluginRawItem;
  musicInfo?: PluginRawItem;
  data?: PluginRawItem;
  detail?: PluginRawItem;
  songInfo?: PluginRawItem;
  Interval?: number | string | null;
  Dt?: number | string | null;
  Timelength?: number | string | null;
  Duration?: number | string | null;
  duration_ms?: number | string | null;
  songMid?: string | number | null;
  Hash?: string | null;
  FileHash?: string | null;
  fileHash?: string | null;
  mixsongid?: string | number | null;
  MixSongID?: string | number | null;
  Audioid?: string | number | null;
  musicrid?: string | number | null;
  MUSICRID?: string | null;
  musicRid?: string | number | null;
  cloud?: string | null;
  types?: { type: string; size: string | null; hash?: string }[] | null;
  _types?: Record<string, { size?: string | null; hash?: string }> | null;
}

/** 沙箱 / 插件清单元数据（loadMusicFreeInSandbox 返回形状） */
export interface PluginSandboxMetadata extends PluginRawItem {}

/** 将未知值收窄为普通键值对象（数组/null/原始值返回 null） */
export function asRawRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 插件调用失败日志：优先取 error.message，退化到字符串化（区别于对用户展示的 errorText） */
export function pluginErrorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

interface LastPluginErrorHost {
  __lastPluginError?: string;
}

/** 记录最近一次插件错误（跨模块共享诊断状态） */
export function setLastPluginError(message: string): void {
  (globalThis as typeof globalThis & LastPluginErrorHost).__lastPluginError = message;
}

/** 读取最近一次插件错误（已 trim） */
export function getLastPluginErrorText(): string {
  return String((globalThis as typeof globalThis & LastPluginErrorHost).__lastPluginError || '').trim();
}
