// Core 下沉接入（XianYu-Music-Core music/quality 与 music/playlist_link）
// 的前端统一调用层。四个命令的 Rust 实现在 src-tauri/src/music/core_bridge.rs，
// 单点逻辑在 Core 仓库（commit 3860a42 下沉的 quality / playlist_link 模块）。
//
// TS 侧原实现（types/index.ts 的音质映射、playlistImportBase.parseLink 的
// 链接正则）保留为 fallback：宿主不可用或调用失败时回退，行为不变。
import { tauriInvoke } from './invoke';
import type { ParsedLink } from '../domain/playlistImportBase';

/** 音质键规范化（Core 别名表）。失败/未识别返回 null。 */
export function normalizeQualityKeyViaCore(raw: string): Promise<string | null> {
  return tauriInvoke('normalize_quality_key', { raw });
}

/** 插件原生音质尝试序列。policy: lower / higher / pause。 */
export function qualityCandidatesViaCore(
  preferred: string,
  policy: 'lower' | 'higher' | 'pause',
  declaredKeys: string[],
): Promise<string[]> {
  return tauriInvoke('quality_candidates', { preferred, policy, declaredKeys });
}

/** Baka 插件 legacy 音质降级映射。未知键返回 null。 */
export function bakaToMfQualityViaCore(q: string): Promise<string | null> {
  return tauriInvoke('baka_to_mf_quality', { q });
}

/** 歌单分享链接规范化（提取纯歌单 ID）。None 表示未提取到 ID。 */
export function normalizeSheetLinkKeywordViaCore(
  input: string,
): Promise<{ platform: string; id: string } | null> {
  return tauriInvoke('normalize_sheet_link_keyword', { input });
}

// Core SheetPlatform → 桌面端 parseLink 的平台键（wy/tx/kw/kg）。
// qishui / douyin / unknown / pure_id 桌面端无对应内置兜底链，保持 null。
const CORE_PLATFORM_TO_SOURCE: Record<string, 'wy' | 'tx' | 'kw' | 'kg'> = {
  netease: 'wy',
  qq: 'tx',
  kuwo: 'kw',
  kugou: 'kg',
};

// ==================== 音质判定 Core 优先层（模块级缓存 + in-flight 去重） ====================
//
// types/index.ts 的 normalizeQualityKey / qualityKeyToBakaLegacyQuality 等
// 同步判定函数经这里的「预热缓存」优先复用 Core 单点实现：首次调用时后台
// 一次性拉取整个键空间的 Core 判定结果（键空间有限：梯子 15 键 + 别名表），
// 之后同步读取缓存；宿主不可用（低版本宿主 / 调用失败）时保持 TS 本地表
// fallback，行为不变。候选序列依赖动态入参，无法整表预热，走按签名缓存
// 的单点调用（resolveOnlinePlayQualityViaCore）。

export type CoreQualityCacheStatus = 'pending' | 'ready' | 'unavailable';

/** normalize_quality_key 预热缓存：规范化输入 → Core 规范键（null = Core 未识别）。 */
let normalizeQualityCache: Map<string, string | null> | null = null;
let normalizeQualityStatus: CoreQualityCacheStatus = 'pending';
/** baka_to_mf_quality 预热缓存：规范键 → legacy 档（null = Core 未识别，如 spatial）。 */
let bakaLegacyCache: Map<string, string | null> | null = null;
let bakaLegacyStatus: CoreQualityCacheStatus = 'pending';
/** 预热 in-flight 去重：并发首次调用只发一轮 IPC。 */
let warmInFlight: Promise<void> | null = null;

/** 候选序列按签名缓存 + in-flight 去重（同一 preferred/policy/declared 只发一次 IPC）。 */
const candidatesCache = new Map<string, string[]>();
const candidatesInFlight = new Map<string, Promise<string[] | null>>();

export function getCoreQualityCacheStatus(): { normalize: CoreQualityCacheStatus; bakaLegacy: CoreQualityCacheStatus } {
  return { normalize: normalizeQualityStatus, bakaLegacy: bakaLegacyStatus };
}

/**
 * 一次性预热两张 Core 判定表（normalize / baka legacy）。
 * 探针键由 types 侧传入（避免 coreMusicApi 反向依赖 types 形成环）。
 * 单表内任一调用失败即整表标记 unavailable，保持 TS fallback。
 */
export async function warmCoreQualityCaches(
  normalizeProbeKeys: readonly string[],
  bakaProbeKeys: readonly string[],
): Promise<void> {
  if (normalizeQualityStatus !== 'pending' && bakaLegacyStatus !== 'pending') return;
  if (warmInFlight) return warmInFlight;
  warmInFlight = (async () => {
    // Promise.resolve().then 包一层：invoke 在非 Tauri 环境可能同步抛错。
    const nSettled = await Promise.allSettled(
      normalizeProbeKeys.map(k => Promise.resolve().then(() => normalizeQualityKeyViaCore(k))),
    );
    if (nSettled.every(s => s.status === 'fulfilled')) {
      normalizeQualityCache = new Map(
        normalizeProbeKeys.map((k, i) => [k, (nSettled[i] as PromiseFulfilledResult<string | null>).value]),
      );
      normalizeQualityStatus = 'ready';
    } else {
      normalizeQualityStatus = 'unavailable';
    }

    const bSettled = await Promise.allSettled(
      bakaProbeKeys.map(k => Promise.resolve().then(() => bakaToMfQualityViaCore(k))),
    );
    if (bSettled.every(s => s.status === 'fulfilled')) {
      bakaLegacyCache = new Map(
        bakaProbeKeys.map((k, i) => [k, (bSettled[i] as PromiseFulfilledResult<string | null>).value]),
      );
      bakaLegacyStatus = 'ready';
    } else {
      bakaLegacyStatus = 'unavailable';
    }
  })()
    .catch(() => {
      normalizeQualityStatus = 'unavailable';
      bakaLegacyStatus = 'unavailable';
    })
    .finally(() => { warmInFlight = null; });
  return warmInFlight;
}

/**
 * 同步读取 Core normalize 缓存。
 * 返回 undefined = 缓存未就绪/键不在探针集（调用方回退 TS 表）；
 * 返回 null = Core 明确未识别（调用方仍回退 TS 表，兼容 spatial 等 Core 暂缺键）。
 */
export function readCoreNormalizedQuality(normalizedInput: string): string | null | undefined {
  if (normalizeQualityStatus !== 'ready' || !normalizeQualityCache) return undefined;
  return normalizeQualityCache.get(normalizedInput);
}

/** 同步读取 Core baka legacy 缓存（语义同上）。 */
export function readCoreBakaLegacyQuality(q: string): string | null | undefined {
  if (bakaLegacyStatus !== 'ready' || !bakaLegacyCache) return undefined;
  return bakaLegacyCache.get(q);
}

/** 候选序列单点调用（带签名缓存与 in-flight 去重）。失败返回 null，调用方回退 TS。 */
export async function qualityCandidatesCached(
  preferred: string,
  policy: 'lower' | 'higher' | 'pause',
  declaredKeys: string[],
): Promise<string[] | null> {
  const sig = `${preferred}\u0000${policy}\u0000${declaredKeys.join('\u0001')}`;
  const hit = candidatesCache.get(sig);
  if (hit) return hit;
  const inFlight = candidatesInFlight.get(sig);
  if (inFlight) return inFlight;
  const p = Promise.resolve()
    .then(() => qualityCandidatesViaCore(preferred, policy, declaredKeys))
    .then((r) => {
      if (Array.isArray(r) && r.length > 0) candidatesCache.set(sig, r);
      return r;
    })
    .catch(() => null)
    .finally(() => { candidatesInFlight.delete(sig); });
  candidatesInFlight.set(sig, p);
  return p;
}

/**
 * resolveOnlinePlayQuality（types/index.ts）候选序列的 Core 优先版本。
 * 仅在两端语义可证一致的子域启用 Core（其余返回 null，调用方回退 TS 实现）：
 * - 非 pause（pause 两端同为 [preferred]，无需 IPC）；
 * - available 非空且包含 preferred（preferred 不在可用集时两端兜底规则不同）；
 * - 可用集不含 spatial（Core 梯子暂缺 spatial，序列会有差异，见任务差异清单）。
 * 该子域内 Core quality_candidates(preferred, policy, declared=available)
 * 与 TS resolveOnlinePlayQuality 输出严格一致（preferred 置顶 + 沿梯子过滤）。
 */
export async function resolveOnlinePlayQualityViaCore<K extends string>(
  preferred: K,
  availableKeys: readonly K[] | null,
  fallbackBehavior: 'lower' | 'higher' | 'pause',
): Promise<K[] | null> {
  if (fallbackBehavior === 'pause') return null;
  if (!availableKeys || availableKeys.length === 0) return null;
  if (!availableKeys.includes(preferred)) return null;
  if (preferred === 'spatial' || (availableKeys as readonly string[]).includes('spatial')) return null;
  const core = await qualityCandidatesCached(preferred, fallbackBehavior, [...availableKeys]);
  return (core && core.every(k => (availableKeys as readonly string[]).includes(k)) ? (core as K[]) : null);
}

/** 仅供测试：清空音质判定缓存层状态。 */
export function resetCoreQualityCachesForTests(): void {
  normalizeQualityCache = null;
  normalizeQualityStatus = 'pending';
  bakaLegacyCache = null;
  bakaLegacyStatus = 'pending';
  warmInFlight = null;
  candidatesCache.clear();
  candidatesInFlight.clear();
  mfQualityCache = null;
  mfQualityStatus = 'pending';
}

// ==================== 二期 Core 优先层（ed3a3c7 之后模块） ====================
//
// lyric_line / media_platform / utils 格式桶 / mf_script / lx_search /
// lx_toplist 的前端调用层。所有函数失败（宿主不可用/调用失败）时返回
// null，由调用方回退 TS 本地实现，行为不变。

// ---- MF 四级入参键映射（有限键空间，可预热） ----

let mfQualityCache: Map<string, string> | null = null;
let mfQualityStatus: CoreQualityCacheStatus = 'pending';

export function getCoreMfQualityCacheStatus(): CoreQualityCacheStatus {
  return mfQualityStatus;
}

/** quality_key_to_mf_quality 单点调用（预热探针用）。 */
export function qualityKeyToMfQualityViaCore(q: string): Promise<string> {
  return tauriInvoke('quality_key_to_mf_quality', { q });
}

/** 预热 MF 映射表（探针键 = 已知档位键 + unknown，键空间有限）。 */
export async function warmCoreMfQualityCache(probeKeys: readonly string[]): Promise<void> {
  if (mfQualityStatus !== 'pending') return;
  try {
    const settled = await Promise.allSettled(
      probeKeys.map(k => Promise.resolve().then(() => qualityKeyToMfQualityViaCore(k))),
    );
    if (settled.every(s => s.status === 'fulfilled')) {
      mfQualityCache = new Map(
        probeKeys.map((k, i) => [k, (settled[i] as PromiseFulfilledResult<string>).value]),
      );
      mfQualityStatus = 'ready';
    } else {
      mfQualityStatus = 'unavailable';
    }
  } catch {
    mfQualityStatus = 'unavailable';
  }
}

/** 同步读取 Core MF 映射。undefined = 未就绪/键不在探针集（调用方回退 TS）。 */
export function readCoreMfQuality(q: string): string | undefined {
  if (mfQualityStatus !== 'ready' || !mfQualityCache) return undefined;
  return mfQualityCache.get(q);
}

// ---- 三张静态格式表（一次性拉取 + 缓存） ----

export interface CoreAudioFormatLists {
  lossless: string[];
  lossy: string[];
  audioExtensions: string[];
}

let audioFormatLists: CoreAudioFormatLists | null = null;
let audioFormatListsInFlight: Promise<CoreAudioFormatLists | null> | null = null;

export function getCoreAudioFormatLists(): CoreAudioFormatLists | null {
  return audioFormatLists;
}

/**
 * 一次性拉取 Core 三张格式表（fire-and-forget 亦可；失败静默返回 null，
 * 调用方保持 TS 本地清单 fallback）。
 */
export async function fetchCoreAudioFormatLists(): Promise<CoreAudioFormatLists | null> {
  if (audioFormatLists) return audioFormatLists;
  if (!audioFormatListsInFlight) {
    audioFormatListsInFlight = Promise.resolve()
      .then(() => tauriInvoke('audio_format_lists', {}))
      .then((r) => {
        if (r && Array.isArray(r.lossless) && Array.isArray(r.lossy) && Array.isArray(r.audioExtensions)) {
          audioFormatLists = r;
          return r;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => { audioFormatListsInFlight = null; });
  }
  return audioFormatListsInFlight;
}

// ---- 歌词构建内核（动态入参，按调用逐次发 IPC） ----

/** lxlyric → 增强型 LRC。addsLineStart: true=LX 主链路语义，false=插件字段语义。 */
export async function convertLxLyricViaCore(lxlyric: string, addsLineStart: boolean): Promise<string | null> {
  try {
    return await tauriInvoke('convert_lx_lyric', { lxlyric, addsLineStart });
  } catch {
    return null;
  }
}

/** 酷狗 krc → 增强型 LRC。 */
export async function convertKugouKrcViaCore(krc: string): Promise<string | null> {
  try {
    return await tauriInvoke('convert_kugou_krc', { krc });
  } catch {
    return null;
  }
}

/** krc 内容嗅探。失败（宿主不可用）返回 null，调用方回退 TS 正则。 */
export async function isKugouKrcLikeViaCore(content: string): Promise<boolean | null> {
  try {
    return await tauriInvoke('is_kugou_krc_like', { content });
  } catch {
    return null;
  }
}

export interface CoreLyricLine {
  timeMs: number;
  text: string;
}

/** 逐字时间标签 → 增强型 LRC 行归一（按 sourceHint 分派）。 */
export async function buildLrcLinesViaCore(raw: string, sourceHint: string): Promise<CoreLyricLine[] | null> {
  try {
    return await tauriInvoke('build_lrc_lines', { raw, sourceHint });
  } catch {
    return null;
  }
}

// ---- 媒体 URL 平台判定 / Referer/Origin 表 ----

export interface CoreMediaPlatformHeaders {
  platform: string;
  referer: string;
  origin: string;
}

/** URL 平台判定。失败/无平台返回 null（无平台与失败在本层不区分，调用方回退 TS）。 */
export async function detectMediaPlatformViaCore(url: string): Promise<string | null> {
  try {
    return await tauriInvoke('detect_media_platform', { url });
  } catch {
    return null;
  }
}

/**
 * URL → Referer/Origin 请求头表。无平台返回 null；宿主不可用/调用失败抛错
 * （调用方据 catch 区分降级与「判无平台」）。
 */
export function mediaPlatformHeadersViaCore(url: string): Promise<CoreMediaPlatformHeaders | null> {
  return tauriInvoke('media_platform_headers', { url }) as Promise<CoreMediaPlatformHeaders | null>;
}

/** baka 源文本平台判定。失败返回 null，调用方回退 TS 判定。 */
export async function bakaSourceTextFlagsViaCore(
  text: string,
): Promise<{ kugou: boolean; netease: boolean } | null> {
  try {
    return await tauriInvoke('baka_source_text_flags', { text });
  } catch {
    return null;
  }
}

/** 网易云外链 URL 判定。失败返回 null，调用方回退 TS 判定。 */
export async function isNeteaseOuterUrlViaCore(url: string): Promise<boolean | null> {
  try {
    return await tauriInvoke('is_netease_outer_url', { url });
  } catch {
    return null;
  }
}

// ---- MusicFree 插件脚本版本提取 ----

export async function extractMusicFreeVersionViaCore(script: string): Promise<string | null> {
  try {
    return await tauriInvoke('extract_musicfree_version', { script });
  } catch {
    return null;
  }
}

export async function extractMusicFreeSrcUrlViaCore(script: string): Promise<string | null> {
  try {
    return await tauriInvoke('extract_musicfree_src_url', { script });
  } catch {
    return null;
  }
}

// ---- LX 搜索 / 榜单 ----

/** Core LxSearchItem（snake_case 序列化，与桌面 lxToplist 条目同构）。 */
export interface CoreLxSearchItem {
  name: string;
  singer: string;
  album_name: string;
  album_id: unknown;
  songmid: string;
  source: string;
  interval: string;
  img: string | null;
  hash: string | null;
  str_media_mid: string | null;
  song_id: unknown;
  album_mid: string | null;
  copyright_id: string | null;
  types: { type: string; size: string | null; hash?: string | null }[];
  lx_types: Record<string, { size?: string | null; hash?: string }> | null;
}

/** Core LX 搜索全链路（网络 + 解析 + 进程内缓存）。失败返回 null，调用方回退 TS。 */
export async function lxSearchViaCore(
  source: string,
  keyword: string,
  limit: number,
): Promise<CoreLxSearchItem[] | null> {
  try {
    const r = await tauriInvoke('lx_search_core', { source, keyword, limit });
    return Array.isArray(r) ? (r as CoreLxSearchItem[]) : null;
  } catch {
    return null;
  }
}

export interface CoreLxToplistBoard {
  id: string;
  title: string;
  coverImg: string | null;
  description: string;
  source: string;
}

/** LX 榜单列表（多平台并发）。失败返回 null，调用方回退 TS。 */
export async function lxToplistBoardsViaCore(sources: string[]): Promise<CoreLxToplistBoard[] | null> {
  try {
    const r = await tauriInvoke('lx_toplist_boards_core', { sources });
    return Array.isArray(r) ? (r as CoreLxToplistBoard[]) : null;
  } catch {
    return null;
  }
}

/** 单个榜单歌曲页。失败返回 null，调用方回退 TS。 */
export async function lxToplistBoardSongsViaCore(
  source: string,
  boardId: string,
  page: number,
  limit: number,
): Promise<CoreLxSearchItem[] | null> {
  try {
    const r = await tauriInvoke('lx_toplist_board_songs_core', {
      source, boardId, page, limit,
    });
    return Array.isArray(r) ? (r as CoreLxSearchItem[]) : null;
  } catch {
    return null;
  }
}

// ==================== 分享链接识别 / 版本比较 Core 优先层 ====================
//
// Core 下沉（cloud/parser.parse_share_url 与 version.compare_versions，
// commit 3ce1c80 / e889f9e）。TS 侧原实现（shareLinkParser.parseUrlToProvider
// 与 pluginUpdateVersion.compareVersions）保留为 fallback：宿主不可用或调用
// 失败时回退，行为不变。

/** TS providerId 白名单适配层：Core provider_id → TS providerId（现值，恒等映射）。 */
const CORE_PROVIDER_TO_TS: Record<string, string> = {
  baidu: 'baidu',
  aliyun: 'aliyun',
  quark: 'quark',
  uc: 'uc',
  ecloud189: 'ecloud189',
  mobile139: 'mobile139',
  thunder: 'thunder',
  pan123: 'pan123',
  pikpak: 'pikpak',
  lanzou: 'lanzou',
  weiyun: 'weiyun',
};

export interface CoreShareLinkInfo {
  providerId: string;
  shareId: string;
  passcode: string | null;
  url: string;
}

/**
 * 分享链接归属识别的 Core 版本（cloud/parser.parse_share_url 统一入口）。
 * Core provider_id 经白名单适配到 TS providerId；白名单外的 Core 值
 * （TS 现值不认识的盘）返回 null，由调用方回退 TS 正则表。
 */
export async function parseShareLinkViaCore(raw: string): Promise<CoreShareLinkInfo | null> {
  const r = await tauriInvoke('parse_share_link', { url: raw });
  if (!r) return null;
  const providerId = CORE_PROVIDER_TO_TS[r.providerId];
  if (!providerId) return null;
  return { providerId, shareId: r.shareId, passcode: r.passcode, url: r.url };
}

/**
 * 版本号比较的 Core 版本（version.compare_versions，pluginUpdateVersion 语义）。
 * 失败/宿主不可用返回 null，调用方回退本地 TS 实现。
 */
export async function compareVersionsViaCore(a: string, b: string): Promise<number | null> {
  try {
    return await tauriInvoke('compare_versions_core', { a, b });
  } catch {
    return null;
  }
}

/**
 * parseLink 的 Core 优先版本：先调 Tauri command（Core 单点正则），
 * 失败或未识别（含酷狗 gcid 等桌面端特有条目，Core 未覆盖）时
 * 回退 TS 实现，行为不变。
 */
export async function parseLinkViaCore(input: string): Promise<ParsedLink | null> {
  try {
    const normalized = await normalizeSheetLinkKeywordViaCore(input);
    if (normalized) {
      const source = CORE_PLATFORM_TO_SOURCE[normalized.platform];
      if (source) return { source, playlistId: normalized.id };
    }
  } catch { /* 宿主不可用 → 回退 TS 实现 */ }
  const { parseLink } = await import('../domain/playlistImportBase');
  return parseLink(input);
}
