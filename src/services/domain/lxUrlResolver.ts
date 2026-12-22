import { normalizeQualityKey } from './qualityLadder';

import type { QualityKey, Song } from '../../types';
import { toLxSearchResultItem, toLxSourceId } from './lxResultGuards';
import { qualityKeyToLxQuality } from '../../types';
import type { PluginSource } from '../../types';
import { getCachedLxSong, type CachedLxSong } from './lxSongCache';
import type { LxSearchResultItem } from './lxMusicSdk';
import { lxPluginGetMusicUrl } from './lxPluginEngine';
import { lxPlugins } from './lxPluginEngineBase';
import { tauriInvoke } from '../tauri/invoke';
import { getStoredPlugins } from './pluginEngine';
import { asRawRecord } from './pluginRawData';

// ==================== 协议解析 ====================

export interface LxPathInfo {
  source: string;
  songmid: string;
}

export function parseLxPath(path: string): LxPathInfo | null {
  if (!path || !path.startsWith('lx://')) return null;
  const parts = path.replace('lx://', '').split('/');
  const source = parts[0];
  const songmid = parts.slice(1).join('/');
  if (!source || !songmid) return null;
  return { source, songmid };
}

// ==================== 插件定位 ====================

// 声明支持该音源的插件优先，逐个尝试直到命中，
// 避免单个插件的第三方接口故障导致整体解析失败
function listLxPluginsForSource(lxSource: string): PluginSource[] {
  const lxPlugins = getStoredPlugins().filter(p => p.enabled && p.format === 'lx');
  if (lxPlugins.length === 0) return [];
  const matched = lxPlugins.filter(p => p.sources.includes(lxSource));
  if (matched.length === 0) return lxPlugins;
  return matched;
}

export function findLxPluginForSource(lxSource: string): PluginSource | null {
  return listLxPluginsForSource(lxSource)[0] ?? null;
}

/**
 * 解析候选计划（core 单点 plugins::resolve_plan，tauri
 * plugin_plan_music_url_resolve，与 Mobile/Watch frb 接口同语义）：
 * 启用 lx 插件中声明支持该音源者优先，无声明返回空数组（不做注定失败的
 * 盲试）。core 不可用时回退本地 listLxPluginsForSource（旧行为）。
 */
export async function planLxPluginsForSource(lxSource: string): Promise<PluginSource[]> {
  try {
    const pluginsJson = JSON.stringify(
      getStoredPlugins().map(p => ({
        id: p.id,
        name: p.name,
        format: p.format,
        enabled: p.enabled,
        sources: p.sources ?? [],
      })),
    );
    const planJson = await tauriInvoke('plugin_plan_music_url_resolve', {
      pluginsJson,
      source: lxSource,
    });
    const plan = typeof planJson === 'string' ? JSON.parse(planJson) : planJson;
    if (!Array.isArray(plan)) return listLxPluginsForSource(lxSource);
    const ids: string[] = plan
      .map((entry: unknown) => String(asRawRecord(entry)?.pluginId ?? ''))
      .filter((id: string) => id.length > 0);
    const byId = new Map(getStoredPlugins().filter(p => p.enabled && p.format === 'lx').map(p => [p.id, p]));
    const ordered = ids.map(id => byId.get(id)).filter((p): p is PluginSource => Boolean(p));
    return ordered;
  } catch {
    return listLxPluginsForSource(lxSource);
  }
}

/**
 * 读取 LX 插件在 sources 声明中为该音源声明的音质档位。
 * LX 协议标准仅 4 档，插件可用 qualitys 声明扩展档（hires/atmos/master 等），
 * 搜索结果 _types 只含标准档，声明需从运行时插件实例单独读取并归一为 QualityKey。
 */
export function getLxPluginDeclaredQualities(lxSource: string): QualityKey[] | null {
  for (const plugin of listLxPluginsForSource(lxSource)) {
    const state = lxPlugins.get(plugin.id);
    if (state?.status !== 'ready' || !state.initInfo?.sources) continue;
    const declared = (state.initInfo.sources as Record<string, { qualitys?: string[] }>)[lxSource]?.qualitys;
    if (!Array.isArray(declared)) continue;
    const keys = declared
      .map((q: unknown) => normalizeQualityKey(q))
      .filter((q): q is QualityKey => q !== null);
    if (keys.length > 0) return keys;
  }
  return null;
}

// ==================== songInfo 构造 ====================

interface LxExtraSongFields {
  _hash?: string;
  _types?: LxSearchResultItem['_types'];
  _copyrightId?: string | null;
  _strMediaMid?: string;
  _albumId?: string | number;
  _albumMid?: string;
  _songId?: string | number;
  hash?: string;
  strMediaMid?: string;
  copyrightId?: string | null;
  albumMid?: string;
  albumId?: string | number;
}

export function resolveLxCachedInfo(
  song: Song,
  lxSource: string,
  songmid: string,
): CachedLxSong | null {
  const persistedInfo = song.rawData?.source === lxSource
    ? toLxSearchResultItem(song.rawData, { songmid }, toLxSourceId(lxSource))
    : null;
  const cached = getCachedLxSong(lxSource, songmid) ?? persistedInfo;
  if (cached) return cached;

  const lxSong = song as Song & LxExtraSongFields;
  if (lxSong._hash || lxSong._types || lxSong._copyrightId || lxSong._strMediaMid) {
    return {
      name: song.name || '',
      singer: song.artist || '',
      albumName: song.album || '',
      albumId: lxSong._albumId ?? '',
      albumMid: lxSong._albumMid,
      songmid,
      source: lxSource as LxSearchResultItem['source'],
      interval: '',
      img: null,
      types: [],
      _types: lxSong._types ?? {},
      hash: lxSong._hash,
      copyrightId: lxSong._copyrightId ?? undefined,
      strMediaMid: lxSong._strMediaMid,
      songId: lxSong._songId,
    };
  }
  return null;
}

export function buildLxSongInfo(
  song: Song,
  songmid: string,
  lxSource: string,
  cachedInfo: Partial<LxSearchResultItem> | null,
): Record<string, unknown> {
  const lxSong = song as Song & LxExtraSongFields;
  const normalizedTypes = normalizeLxTypes(
    cachedInfo?._types ?? lxSong._types ?? lxSong.rawData?._types ?? undefined,
  );
  const hash = cachedInfo?.hash || lxSong._hash || lxSong.hash || lxSong.rawData?.hash || (lxSource === 'kg' ? songmid : undefined);
  // kg 源透传分档 hash 原始字段（320hash/sqhash/ResFileHash 等），供分档选 hash 使用
  const kgRawHashes = lxSource === 'kg'
    ? collectKgRawHashes(cachedInfo, lxSong.rawData, lxSong)
    : {};

  return {
    songId: songmid,
    name: song.name,
    singer: song.artist,
    albumName: song.album,
    source: lxSource,
    songmid,
    hash,
    copyrightId: cachedInfo?.copyrightId || lxSong._copyrightId || lxSong.copyrightId || lxSong.rawData?.copyrightId,
    strMediaMid: cachedInfo?.strMediaMid || lxSong._strMediaMid || lxSong.strMediaMid || lxSong.rawData?.strMediaMid,
    albumId: cachedInfo?.albumId || lxSong._albumId || lxSong.albumId || lxSong.rawData?.albumId,
    albumMid: cachedInfo?.albumMid || lxSong._albumMid || lxSong.albumMid || lxSong.rawData?.albumMid,
    interval: cachedInfo?.interval || lxSong.rawData?.interval,
    _types: normalizedTypes,
    types: cachedInfo?.types || lxSong.rawData?.types,
    ...kgRawHashes,
  };
}

function normalizeLxTypes(
  raw: Record<string, { size?: string | null; hash?: string }> | undefined,
): Record<string, { size?: string | null; hash?: string }> | undefined {
  if (!raw || typeof raw !== 'object') return raw;
  const result: Record<string, { size?: string | null; hash?: string }> = { ...raw };
  for (const [key, value] of Object.entries(raw)) {
    const qualityKey = normalizeQualityKey(key);
    if (!qualityKey) continue;
    result[qualityKey] = value;
    result[qualityKeyToLxQuality(qualityKey)] = value;
  }
  return result;
}

// ==================== kg 分档 hash（对齐 bakaPluginManagerBase.readQualityHash） ====================

// kg 搜索结果顶层按档位命名的 hash 字段
const KG_HASH_FIELDS = ['320hash', 'sqhash', 'SQFileHash', 'ResFileHash', 'origin_hash'] as const;

function collectKgRawHashes(...candidates: unknown[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const record = candidate as Record<string, unknown>;
    for (const field of KG_HASH_FIELDS) {
      if (out[field]) continue;
      const value = record[field];
      if (typeof value === 'string' && value.trim()) out[field] = value.trim();
    }
    if (Object.keys(out).length === KG_HASH_FIELDS.length) break;
  }
  return out;
}

function readKgHashField(songInfo: Record<string, unknown>, field: string): string {
  const value = songInfo[field];
  return typeof value === 'string' ? value.trim() : '';
}

// 优先 _types 中该档位的 hash（搜索结果自带），否则按 baka 规则取顶层字段
function selectKgQualityHash(songInfo: Record<string, unknown>, quality: QualityKey): string {
  const types = songInfo?._types as Record<string, { hash?: string }> | undefined;
  const lxKey = qualityKeyToLxQuality(quality);
  for (const key of new Set([quality, lxKey])) {
    const perType = types?.[key]?.hash;
    if (typeof perType === 'string' && perType.trim()) return perType.trim();
  }

  switch (quality) {
    case '320k':
      return readKgHashField(songInfo, '320hash');
    case 'flac':
      return readKgHashField(songInfo, 'sqhash') || readKgHashField(songInfo, 'SQFileHash');
    case 'flac24bit':
    case 'hires':
    case 'master':
    case 'vinyl':
    case 'dolby':
    case 'dts':
    case 'atmos':
    case 'atmos_plus':
    case 'atmos_pro':
      return (
        readKgHashField(songInfo, 'ResFileHash') ||
        readKgHashField(songInfo, 'origin_hash') ||
        readKgHashField(songInfo, 'sqhash') ||
        readKgHashField(songInfo, 'SQFileHash')
      );
    default:
      // 128k/192k/mgg 走默认 hash，无需改写
      return '';
  }
}

/**
 * 单点：core plugins::resolve_plan::kg_quality_hash_song_info（tauri
 * plugin_kg_quality_hash_song_info，与 Mobile/Watch frb 同语义）。core
 * 不可用时回退本地 TS 实现（口径对齐）。
 */
async function withKgQualityHash(
  songInfo: Record<string, unknown>,
  quality: QualityKey,
): Promise<Record<string, unknown>> {
  try {
    const adaptedJson = await tauriInvoke('plugin_kg_quality_hash_song_info', {
      songInfoJson: JSON.stringify(songInfo),
      quality,
    });
    const adapted = typeof adaptedJson === 'string' ? JSON.parse(adaptedJson) : adaptedJson;
    if (adapted && typeof adapted === 'object') return adapted as Record<string, unknown>;
  } catch {
    // 回退本地实现
  }
  return withKgQualityHashLocal(songInfo, quality);
}

// 写法对齐 bakaPluginManagerBase.adaptKugouMediaItemForQuality：
// 选中档 hash 同时写入 hash 与对应档位字段，并清掉更高档字段防止插件误选
function withKgQualityHashLocal(
  songInfo: Record<string, unknown>,
  quality: QualityKey,
): Record<string, unknown> {
  const selected = selectKgQualityHash(songInfo, quality);
  if (!selected) return songInfo;

  const adapted: Record<string, unknown> = { ...songInfo, hash: selected };
  if (quality === '128k' || quality === '192k' || quality === 'mgg') {
    adapted.sqhash = undefined;
    adapted.ResFileHash = undefined;
    return adapted;
  }
  if (quality === '320k') {
    adapted['320hash'] = selected;
    adapted.sqhash = undefined;
    adapted.ResFileHash = undefined;
    return adapted;
  }
  if (quality === 'flac') {
    adapted.sqhash = selected;
    return adapted;
  }
  adapted.ResFileHash = selected;
  adapted.sqhash = selected;
  return adapted;
}

// ==================== 直链缓存（对齐移动端 plugin_engine.resolveLxUrl） ====================

const LX_URL_CACHE_TTL_MS = 10 * 60 * 1000;
const LX_URL_CACHE_MAX = 500;
const _lxUrlCache = new Map<
  string,
  {
    url: string;
    quality: QualityKey;
    headers?: Record<string, string> | null;
    cek?: string;
    expiresAt: number;
  }
>();

/**
 * 单点：core plugins::resolve_plan::lx_cache_song_id（tauri
 * plugin_lx_cache_song_id，与 Mobile/Watch frb 同语义）。core 不可用时
 * 回退本地 songmid??hash 实现。
 */
async function buildLxUrlCacheKey(
  lxSource: string,
  songInfo: Record<string, unknown>,
  quality: QualityKey,
): Promise<string> {
  let songId = String(songInfo?.songmid ?? songInfo?.hash ?? '');
  try {
    const id = await tauriInvoke('plugin_lx_cache_song_id', {
      songInfoJson: JSON.stringify(songInfo),
      quality,
    });
    if (typeof id === 'string' && id.length > 0) songId = id;
  } catch {
    // 回退本地实现
  }
  return `${lxSource}\u0001${songId}\u0001${quality}`;
}

function getLxUrlCacheHit(
  key: string,
): { url: string; quality: QualityKey; headers?: Record<string, string> | null; cek?: string } | null {
  const hit = _lxUrlCache.get(key);
  if (!hit) return null;
  if (hit.expiresAt <= Date.now()) {
    _lxUrlCache.delete(key);
    return null;
  }
  return { url: hit.url, quality: hit.quality, headers: hit.headers, cek: hit.cek };
}

function setLxUrlCache(
  key: string,
  url: string,
  quality: QualityKey,
  headers?: Record<string, string> | null,
  cek?: string,
): void {
  if (_lxUrlCache.size >= LX_URL_CACHE_MAX) {
    const now = Date.now();
    for (const [k, v] of _lxUrlCache) {
      if (v.expiresAt <= now) _lxUrlCache.delete(k);
    }
    while (_lxUrlCache.size >= LX_URL_CACHE_MAX) {
      const oldest = _lxUrlCache.keys().next().value;
      if (oldest === undefined) break;
      _lxUrlCache.delete(oldest);
    }
  }
  _lxUrlCache.set(key, {
    url,
    quality,
    headers,
    cek,
    expiresAt: Date.now() + LX_URL_CACHE_TTL_MS,
  });
}

export interface LxSingleQualityResolveResult {
  url: string;
  quality: QualityKey;
  // 汽水（qs）原生取流附带：取流 UA 头与 CENC 内容密钥（加密流需随 cek 交给播放器）
  headers?: Record<string, string> | null;
  cek?: string;
}

// ==================== 同歌并发/连发探测去重 ====================
const LX_URL_DEDUP_WINDOW_MS = 400;
const _dedupLxUrl = new Map<
  string,
  { at: number; p: Promise<LxSingleQualityResolveResult | null> }
>();

function buildLxUrlDedupKey(
  plugin: PluginSource,
  songInfo: Record<string, unknown>,
  quality: QualityKey,
): string {
  const songId = String(songInfo?.songmid ?? songInfo?.hash ?? '');
  // qs 原生取流不依赖插件，plugin 可能为空
  return `${plugin?.id ?? 'qs'}\u0001${songId}\u0001${quality}`;
}

export async function resolveLxUrlForSingleQuality(
  plugin: PluginSource,
  lxSource: string,
  songInfo: Record<string, unknown>,
  quality: QualityKey,
): Promise<LxSingleQualityResolveResult | null> {
  // kg 源按请求档位改写 hash（songmid 恒存在，缓存/去重 key 不受影响）
  const effectiveSongInfo = lxSource === 'kg' ? await withKgQualityHash(songInfo, quality) : songInfo;
  // qs 原生取流依赖 trackId：缺失直接失败，先于缓存 key 构建返回，避免无谓 IPC
  if (lxSource === 'qs' && !String(effectiveSongInfo?.songmid ?? '').trim()) return null;
  const cacheKey = await buildLxUrlCacheKey(lxSource, effectiveSongInfo, quality);
  const cached = getLxUrlCacheHit(cacheKey);
  if (cached) {
    return { url: cached.url, quality: cached.quality, headers: cached.headers, cek: cached.cek };
  }

  const dedupKey = buildLxUrlDedupKey(plugin, effectiveSongInfo, quality);
  const now = Date.now();
  const hit = _dedupLxUrl.get(dedupKey);
  if (hit && now - hit.at <= LX_URL_DEDUP_WINDOW_MS) {
    return hit.p;
  }
  if (hit) _dedupLxUrl.delete(dedupKey);

  const p = runResolveLxUrlForSingleQuality(plugin, lxSource, effectiveSongInfo, quality, cacheKey);
  _dedupLxUrl.set(dedupKey, { at: now, p });
  p.then(
    () => {
      setTimeout(() => {
        if (_dedupLxUrl.get(dedupKey)?.p === p) _dedupLxUrl.delete(dedupKey);
      }, LX_URL_DEDUP_WINDOW_MS);
    },
    () => {
      _dedupLxUrl.delete(dedupKey);
    },
  );
  return p;
}

async function runResolveLxUrlForSingleQuality(
  plugin: PluginSource,
  lxSource: string,
  songInfo: Record<string, unknown>,
  quality: QualityKey,
  cacheKey: string,
): Promise<LxSingleQualityResolveResult | null> {
  // 汽水原生取流：Rust track_v2 → 按品质选档 → PlayAuth→CEK（绕过 lx 源脚本，脚本仅回 url 无 cek 通道）
  if (lxSource === 'qs') {
    const trackId = String(songInfo?.songmid ?? '');
    if (!trackId) return null;
    const raw = await tauriInvoke('resolve_qs_play', {
      trackId,
      quality: qualityKeyToLxQuality(quality),
    });
    const url = raw?.url ?? '';
    if (!url || !/^https?:/.test(url)) return null;
    const reported = normalizeQualityKey(raw?.quality);
    const hitQuality = reported ?? quality;
    const headers = raw?.headers ?? null;
    const cek = raw?.cek || undefined;
    setLxUrlCache(cacheKey, url, hitQuality, headers, cek);
    return { url, quality: hitQuality, headers, cek };
  }

  const urlResult = await lxPluginGetMusicUrl(
    plugin,
    lxSource,
    songInfo,
    qualityKeyToLxQuality(quality),
  );
  const url = urlResult?.url;
  if (!url || !/^https?:/.test(url)) return null;
  const reported = normalizeQualityKey(urlResult?.type);
  const hitQuality = reported ?? quality;
  setLxUrlCache(cacheKey, url, hitQuality);
  return { url, quality: hitQuality };
}
