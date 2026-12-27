import { qualityKeyToMfQuality } from './qualityLadder';
import type {
  QualityKey,
  OnlineQualityFallbackBehavior,
  PluginSource,
  PluginSearchResult,
  PluginMusicInfo,
} from '../../types';
import { QUALITY_META } from '../../types';
import {
  buildNativePluginQualityPairs,
  inferActualQualityFromPluginResultCoreFirst,
  isUnsupportedQualityErrorCoreFirst,
  log,
} from './pluginEngineBase';
import { ensurePluginInstance } from './pluginEngineInstance';
import {
  extractCoverUrl,
  extractDurationMs,
  resetMediaItem,
} from './pluginResultMappers';
import { isSongLevelError } from './lxPluginEngine';
import { buildPluginLyricsRawCoreFirst, decryptPluginLyricText, pluginLyricLooksEncrypted } from './pluginLyricsBuilder';
import { normalizeMediaRequestHeaders, sanitizeMediaUrl } from '../../utils/mediaUrl';
import { isQqMusicPluginSource, qqHostResolveMediaUrl } from './qqHostSearchFallback';
import { pluginApi } from '../tauri/pluginApi';
import { errorText } from '../tauri/invoke';
import { asRawRecord, pluginErrorText, setLastPluginError, type PluginRawItem } from './pluginRawData';

// ==================== 获取播放 URL（与 MusicFree PluginMethodsWrapper.getMediaSource 完全一致）====================

// ==================== 同歌并发/连发探测去重 ====================
// 探针/播放解析对同一首歌同档的调用间隔常超 400ms，导致重复请求第三方音源
// （每首歌对付费源多打 1-2 次）。拉长到 3s：同 key 复用解析结果，直链不可能
// 3s 内过期；探针缓存死链时播放解析仍有 resolveOnlineQualityUrl 重解析兜底
const GET_MEDIA_SOURCE_DEDUP_WINDOW_MS = 3_000;
const _dedupGetMediaSource = new Map<
  string,
  { at: number; p: Promise<PluginMusicInfo | null> }
>();

function buildGetMediaSourceDedupKey(
  source: PluginSource,
  item: PluginSearchResult,
  quality: string,
  fallbackBehavior: string,
): string {
  const raw = asRawRecord(item?.rawData);
  const itemRaw = item as PluginRawItem;
  const songId = String(
    raw?.songmid ??
    itemRaw?.songmid ??
    item?.id ??
    itemRaw?.hash ??
    '',
  );
  return `${source.id}\u0001${songId}\u0001${quality}\u0001${fallbackBehavior}`;
}

// ==================== mf 引擎播放 URL（仅 MusicFree 协议插件；baka 由 pluginDispatch 分发）====================

export async function mfGetMusicInfo(
  source: PluginSource,
  item: PluginSearchResult,
  quality: QualityKey | 'standard' | 'high' | 'lossless' = '320k',
  fallbackBehavior: OnlineQualityFallbackBehavior = 'lower',
  availableQualities: QualityKey[] | null = null,
): Promise<PluginMusicInfo | null> {
  const dedupKey = buildGetMediaSourceDedupKey(source, item, String(quality), String(fallbackBehavior));
  const now = Date.now();
  const hit = _dedupGetMediaSource.get(dedupKey);
  if (hit && now - hit.at <= GET_MEDIA_SOURCE_DEDUP_WINDOW_MS) {
    log(`[getMediaSource] 同一首歌并发探测去重，复用解析结果: ${dedupKey}`);
    return hit.p;
  }
  if (hit) _dedupGetMediaSource.delete(dedupKey);

  const p = runPluginGetMusicInfo(source, item, quality, fallbackBehavior, availableQualities);
  _dedupGetMediaSource.set(dedupKey, { at: now, p });
  p.then(
    () => {
      setTimeout(() => {
        if (_dedupGetMediaSource.get(dedupKey)?.p === p) _dedupGetMediaSource.delete(dedupKey);
      }, GET_MEDIA_SOURCE_DEDUP_WINDOW_MS);
    },
    () => {
      _dedupGetMediaSource.delete(dedupKey);
    },
  );
  return p;
}

async function runPluginGetMusicInfo(
  source: PluginSource,
  item: PluginSearchResult,
  quality: QualityKey | 'standard' | 'high' | 'lossless' = '320k',
  fallbackBehavior: OnlineQualityFallbackBehavior = 'lower',
  availableQualities: QualityKey[] | null = null,
): Promise<PluginMusicInfo | null> {
  setLastPluginError('');
  const inst = await ensurePluginInstance(source);
  if (!inst) return null;

  if (typeof inst.instance.getMediaSource !== 'function') {
    log(`[${source.name}] 无 getMediaSource 函数`);
    return null;
  }

  const musicItem = item.rawData
    ? resetMediaItem(item.rawData, source.name)
    : resetMediaItem(item, source.name);

  const isQualityKey = (q: string): q is QualityKey => q in QUALITY_META;

  const MF_QUALITY_ORDER = ['low', 'standard', 'high', 'super'] as const;

  const tryPairs: Array<{ pluginQ: string; qualityKey: QualityKey }> = [];

  const mfAscOrder = (baseMf: string): string[] => {
    const baseIdx = (MF_QUALITY_ORDER as readonly string[]).indexOf(baseMf);
    const order: string[] = [baseMf];
    for (let i = baseIdx + 1; i < MF_QUALITY_ORDER.length; i++) order.push(MF_QUALITY_ORDER[i]);
    for (let i = baseIdx - 1; i >= 0; i--) order.push(MF_QUALITY_ORDER[i]);
    return order;
  };

  // 插件实例显式声明了原生 supportedQualities 且包含请求档时，优先直传原始档位键
  //（避免 master/atmos 被折叠成 super 后只能拿到 flac24bit）；非扩展档或未声明时保持原 MF 四档逻辑。
  const nativeDeclaredRaw = (inst.instance as unknown as { supportedQualities?: unknown }).supportedQualities;
  const nativeDeclared = Array.isArray(nativeDeclaredRaw)
    ? nativeDeclaredRaw.filter((q): q is string => typeof q === 'string')
    : [];
  const preferNativeKey = isQualityKey(quality) && nativeDeclared.includes(quality);

  if (preferNativeKey) {
    tryPairs.push({ pluginQ: String(quality), qualityKey: quality });
  }

  if (isQualityKey(quality) && !preferNativeKey) {
    const baseMf = qualityKeyToMfQuality(quality);
    const order = fallbackBehavior === 'pause' ? [baseMf] : mfAscOrder(baseMf);
    const hasAvail = availableQualities && availableQualities.length > 0;
    if (hasAvail) {
      const used = new Set<string>();
      for (const mf of order) {
        if (used.has(mf)) continue;
        let rep: QualityKey | null = null;
        if (qualityKeyToMfQuality(quality) === mf) {
          rep = quality;
        } else {
          rep = availableQualities.find(q => qualityKeyToMfQuality(q) === mf) ?? null;
        }
        if (!rep) continue;
        used.add(mf);
        tryPairs.push({ pluginQ: mf, qualityKey: rep });
      }
      if (tryPairs.length === 0) {
        tryPairs.push({ pluginQ: baseMf, qualityKey: quality });
      }
    } else {
      for (const mf of order) {
        tryPairs.push({ pluginQ: mf, qualityKey: quality });
      }
    }
  } else if (!isQualityKey(quality)) {
    tryPairs.push({ pluginQ: quality, qualityKey: '320k' });
  }

  const tryQualities = tryPairs.map(p => p.pluginQ);

  log(`[getMediaSource] 调用 ${source.name}, id=${musicItem.id}, platform=${musicItem.platform}, tryQualities=${JSON.stringify(tryQualities)}`);

  let result: PluginRawItem | null = null;
  let lastError: unknown = null;
  let successPairIdx = -1;
  let successQualityKey: QualityKey | undefined;
  let songLevelErrorDetected = false;

  for (let pairIdx = 0; pairIdx < tryQualities.length; pairIdx++) {
    const q = tryQualities[pairIdx];
    for (let retry = 0; retry <= 1; retry++) {
      try {
        result = asRawRecord(await inst.instance.getMediaSource(musicItem, q)) as PluginRawItem | null;
        if (result?.url) break;
      } catch (e: unknown) {
        lastError = e;
        const errMsg = pluginErrorText(e ?? '');
        log(`[getMediaSource] quality=${q} 第${retry + 1}次异常: ${errMsg}`);
        if (await isSongLevelError(errMsg)) {
          log(`[getMediaSource] 歌曲级错误，跳过剩余音质: ${errMsg}`);
          songLevelErrorDetected = true;
          break;
        }
        if (retry < 1) {
          await new Promise(r => setTimeout(r, 150));
        }
      }
    }
    if (songLevelErrorDetected) break;
    if (result?.url) {
      successPairIdx = pairIdx;
      successQualityKey = tryPairs[pairIdx].qualityKey;
      break;
    }
    log(`[getMediaSource] quality=${q} 未返回有效URL，尝试下一档`);
    result = null;
  }

  const lastErrorMsg = pluginErrorText(lastError ?? '');
  if (!result?.url && !songLevelErrorDetected && lastErrorMsg && await isUnsupportedQualityErrorCoreFirst(lastErrorMsg)) {
    const triedQualities = new Set(tryQualities);
    const nativePairs = buildNativePluginQualityPairs(quality, fallbackBehavior, availableQualities)
      .filter(pair => !triedQualities.has(pair.pluginQ));
    if (nativePairs.length > 0) {
      log(`[getMediaSource] 旧三档音质均不支持，尝试插件原生音质键: ${JSON.stringify(nativePairs.map(p => p.pluginQ))}`);
    }
    for (const pair of nativePairs) {
      try {
        result = asRawRecord(await inst.instance.getMediaSource(musicItem, pair.pluginQ)) as PluginRawItem | null;
        if (result?.url) {
          successQualityKey = pair.qualityKey;
          log(`[getMediaSource] 原生音质键 ${pair.pluginQ} 获取成功`);
          break;
        }
        log(`[getMediaSource] 原生音质键 ${pair.pluginQ} 未返回有效URL`);
      } catch (e: unknown) {
        lastError = e;
        const errMsg = pluginErrorText(e ?? '');
        log(`[getMediaSource] 原生音质键 ${pair.pluginQ} 异常: ${errMsg}`);
        if (await isSongLevelError(errMsg)) {
          songLevelErrorDetected = true;
          break;
        }
      }
      result = null;
    }
  }

  if (!result || typeof result !== 'object') {
    // QQ 系插件取链后端不可用时（musicUrl 全档 E_API_500 / 歌曲级错误），
    // 宿主直接用 song_id 走签名 vkey 取免费档直链，保证能播。
    if (isQqMusicPluginSource(source, musicItem.platform ?? undefined)) {
      const hostMedia = await qqHostResolveMediaUrl({
        id: musicItem.id,
        songmid: typeof musicItem.songmid === 'number' ? String(musicItem.songmid) : musicItem.songmid,
        mediaMid: musicItem.media_mid || musicItem.strMediaMid || musicItem.str_media_mid,
        quality,
      }).catch(() => null);
      if (hostMedia) {
        log(`[getMediaSource] ${source.name} 插件取链失败，宿主 QQ 兜底成功: quality=${hostMedia.quality}, url=${hostMedia.url.substring(0, 100)}`);
        return {
          url: hostMedia.url,
          headers: {},
          actualQuality: hostMedia.quality as QualityKey,
          coverUrl: typeof musicItem.artwork === 'string' ? musicItem.artwork : '',
        };
      }
    }
    const lastErrorText = pluginErrorText(lastError ?? '');
    const errMsg = lastError ? `异常: ${lastErrorText}` : (result === null ? '返回null' : `非对象(${typeof result})`);
    log(`[getMediaSource] ${source.name} 失败: ${errMsg}`);
    setLastPluginError(`[${source.name}] ${errMsg}`);
    throw new Error(`[${source.name}] getMediaSource ${errMsg}`);
  }

  const rawUrl = typeof result.url === 'string' ? result.url : '';
  let url = sanitizeMediaUrl(rawUrl);
  if (url && !url.startsWith('http://') && !url.startsWith('https://')) {
    const idx1 = rawUrl.indexOf('https://');
    const idx2 = rawUrl.indexOf('http://');
    const idx = idx1 >= 0 ? idx1 : idx2;
    if (idx >= 0) {
      url = rawUrl.substring(idx);
      while (url.length > 0) {
        const c = url.charCodeAt(url.length - 1);
        if (c === 0x2c || c === 0x3b || c === 0x60 || c === 0x27 || c === 0x22 || c <= 0x20) {
          url = url.substring(0, url.length - 1);
        } else break;
      }
    }
  }
  const headers = normalizeMediaRequestHeaders(url, result.headers || {}) || {};
  const mainLyricRaw = result.lyric || result.rawLrc || result.lrc || '';
  // Baka 系 crypt:1 返回未解密 QRC/e-lrc hex 密文（主文/译文同批加密）——
  // 调后端解密复用（三端同一能力），解密产物走逐字管线；失败置空走「无歌词」
  let lyric = mainLyricRaw;
  let qrc = result.qrc || '';
  let tlyric = result.tlyric || result.translation || '';
  if (pluginLyricLooksEncrypted(mainLyricRaw)) {
    const decrypted = await decryptPluginLyricText(mainLyricRaw);
    if (decrypted) {
      qrc = decrypted;
      lyric = '';
      if (tlyric && pluginLyricLooksEncrypted(tlyric)) {
        tlyric = (await decryptPluginLyricText(tlyric)) ?? '';
      }
    } else {
      lyric = '';
      tlyric = '';
    }
  }
  const ttml = result.ttml || '';
  const lxlyric = result.lxlyric || '';
  const yrc = result.yrc || '';
  const eslrc = result.eslrc || '';
  const coverUrl = result.coverUrl || result.artwork || '';
  if (!url) {
    const resultPreview = JSON.stringify(result)?.substring(0, 200);
    log(`[getMediaSource] ${source.name} 返回空URL, result=${resultPreview}`);
    setLastPluginError(`[${source.name}] 返回空URL: ${resultPreview}`);
    throw new Error(`[${source.name}] getMediaSource 返回空URL: ${resultPreview}`);
  }
  if (rawUrl && rawUrl !== url) {
    log(`[getMediaSource] 已清洗异常URL: ${rawUrl.substring(0, 120)} -> ${url.substring(0, 120)}`);
  }

  const requestedSuccessQuality = successQualityKey ?? (successPairIdx >= 0 ? tryPairs[successPairIdx].qualityKey : undefined);
  const actualQuality = await inferActualQualityFromPluginResultCoreFirst(result, url, requestedSuccessQuality);

  const lyricsRaw = (ttml || lyric || tlyric || lxlyric || yrc || qrc || eslrc)
    ? await buildPluginLyricsRawCoreFirst({ ttml, lyric, tlyric, lxlyric, yrc, qrc, eslrc })
    : '';

  const headerKeys = Object.keys(headers);
  const resultWithCamelKey = result as PluginRawItem & { eKey?: unknown };
  const ekey = typeof result.ekey === 'string' ? result.ekey : (typeof resultWithCamelKey.eKey === 'string' ? resultWithCamelKey.eKey : '');
  const cek = typeof result.cek === 'string' ? result.cek : '';
  log(`[getMediaSource] 成功: url=${url.substring(0, 100)}, headers=[${headerKeys.join(',')}], ekey=${ekey ? '有' : '无'}, cek=${cek ? '有' : '无'}, lyricLen=${lyric.length}, ttmlLen=${ttml.length}, lxlyricLen=${lxlyric.length}, yrcLen=${yrc.length}, qrcLen=${qrc.length}, eslrcLen=${eslrc.length}, actualQuality=${actualQuality}`);
  return {
    url,
    headers: headers as Record<string, string>,
    ekey: ekey || undefined,
    cek: cek || undefined,
    lyric,
    ttml: ttml || undefined,
    tlyric,
    lxlyric,
    yrc,
    qrc,
    eslrc,
    lyricsRaw,
    coverUrl,
    actualQuality,
  };
}

// ==================== Baka 插件相关入口已迁移至 bakaPluginApi（经 pluginDispatch 分发）====================

// ==================== 获取视频源（Baka 扩展 getMvSource，用于背景视频）====================

export interface PluginVideoQuality {
  key: string;
  label?: string;
  height?: number;
  bitrate?: number;
  size?: number;
  codec?: string;
}

export interface PluginVideoSource {
  url: string;
  headers?: Record<string, string>;
  userAgent?: string;
  videoQuality?: string;
  mimeType?: string;
  codec?: string;
  duration?: number;
  width?: number;
  height?: number;
  backupUrls?: string[];
  /** 合流 MP4 自带音轨；B站 DASH 视频流等无声源为 false（不接管歌曲）。 */
  hasAudioTrack?: boolean;
  expiresAt?: number;
  availableVideoQualities?: PluginVideoQuality[];
}

/// 最近一次 pluginGetVideoSource 是否因插件异常被吞成 null（区别于插件干净
/// 返回无结果）。供 MV 探测区分「存疑」与「确认无 MV」——JS 单线程内顺序
/// 调用，模块级标记即可（与移动端 _mvResolveAmbiguous 语义一致）。
let lastMvSourceCallFailed = false;

// 插件明确报「无 MV/无可用画质」属于确定性无结果（这首歌就是没有 MV），
// 不算插件异常：归入干净无结果语义，让探测缓存 false，避免对同一首歌反复重探。
const MV_DEFINITIVE_NO_RESULT_RE = /无可用画质|无可用mv|没有mv|不支持mv|无mv|no\s*mv|mv\s*not\s*found/i;

export function clearLastMvSourceCallFailed(): void {
  lastMvSourceCallFailed = false;
}

export function wasLastMvSourceCallFailed(): boolean {
  return lastMvSourceCallFailed;
}

export async function pluginGetVideoSource(
  source: PluginSource,
  item: PluginSearchResult,
  videoQuality?: string,
): Promise<PluginVideoSource | null> {
  const inst = await ensurePluginInstance(source);
  if (!inst || typeof inst.instance.getMvSource !== 'function') {
    return null;
  }

  const musicItem = item.rawData
    ? resetMediaItem(item.rawData, source.name)
    : resetMediaItem(item, source.name);

  try {
    const result = asRawRecord(await inst.instance.getMvSource(musicItem, videoQuality)) as PluginRawItem | null;
    if (!result) return null;

    const url = typeof result.url === 'string' ? result.url.trim() : '';
    if (!/^https?:\/\//i.test(url)) return null;

    const headers = result.headers && typeof result.headers === 'object' && !Array.isArray(result.headers)
      ? Object.fromEntries(
          Object.entries(result.headers)
            .filter(([key, value]) => key.trim() && typeof value === 'string' && value.trim())
            .slice(0, 64),
        ) as Record<string, string>
      : undefined;
    const backupUrls = Array.isArray(result.backupUrls)
      ? result.backupUrls.filter((value: unknown): value is string => (
          typeof value === 'string' && /^https?:\/\//i.test(value)
        )).slice(0, 4)
      : undefined;
    const availableVideoQualities = Array.isArray(result.availableVideoQualities)
      ? result.availableVideoQualities
          .filter((entry: unknown): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
          .map((entry: Record<string, unknown>) => {
            const key = typeof entry.key === 'string' && entry.key.trim()
              ? entry.key.trim()
              : (typeof entry.quality === 'string' ? entry.quality.trim() : '');
            return {
              key,
              label: typeof entry.label === 'string' ? entry.label : undefined,
              height: Number.isFinite(Number(entry.height)) ? Number(entry.height) : undefined,
              bitrate: Number.isFinite(Number(entry.bitrate)) ? Number(entry.bitrate) : undefined,
              size: Number.isFinite(Number(entry.size)) ? Number(entry.size) : undefined,
              codec: typeof entry.codec === 'string' ? entry.codec : undefined,
            };
          })
          .filter((entry: { key: string }) => entry.key)
          .slice(0, 12)
      : undefined;

    return {
      url,
      headers,
      userAgent: typeof result.userAgent === 'string' ? result.userAgent : undefined,
      videoQuality: typeof result.videoQuality === 'string'
        ? result.videoQuality
        : (typeof result.quality === 'string' ? result.quality : undefined),
      mimeType: typeof result.mimeType === 'string' ? result.mimeType : undefined,
      codec: typeof result.codec === 'string' ? result.codec : undefined,
      duration: Number.isFinite(Number(result.duration)) ? Number(result.duration) : undefined,
      width: Number.isFinite(Number(result.width)) ? Number(result.width) : undefined,
      height: Number.isFinite(Number(result.height)) ? Number(result.height) : undefined,
      backupUrls,
      expiresAt: Number.isFinite(Number(result.expiresAt)) ? Number(result.expiresAt) : undefined,
      availableVideoQualities: availableVideoQualities?.length ? availableVideoQualities : undefined,
    };
  } catch (error) {
    // 插件异常一般标记为「存疑」（探测侧不缓存 false，会重探）；
    // 但明确报「无 MV/无可用画质」的属于确定性无结果，不算异常，
    // 让解析链路抛 MvConfirmedNoResultError 以缓存 false。
    if (!MV_DEFINITIVE_NO_RESULT_RE.test(String(error ?? ''))) {
      lastMvSourceCallFailed = true;
    }
    log(`[getMvSource] ${source.name} 调用失败: ${errorText(error)}`);
    return null;
  }
}

// ==================== 获取歌词（与 MusicFree PluginMethodsWrapper.getLyric 完全一致）====================


export async function mfGetLyric(
  source: PluginSource,
  item: PluginSearchResult,
): Promise<{ lyric: string; tlyric?: string; lxlyric?: string; yrc?: string; qrc?: string; eslrc?: string; ttml?: string; lyricsRaw?: string } | null> {
  const inst = await ensurePluginInstance(source);
  if (!inst) return null;

  try {
    if (typeof inst.instance.getLyric !== 'function') {
      log(`[getLyric] ${source.name} 插件未实现 getLyric 方法`);
      return null;
    }

    const musicItem = item.rawData
      ? resetMediaItem(item.rawData, source.name)
      : resetMediaItem(item, source.name);

    const lrcValue = (await inst.instance.getLyric(musicItem)?.catch((e: unknown) => {
      log(`[getLyric] ${source.name} 调用异常: ${pluginErrorText(e)}`);
      return null;
    })) || null;

    const lrcSource = asRawRecord(lrcValue) as PluginRawItem | null;
    if (!lrcSource) {
      log(`[getLyric] ${source.name} 返回空结果`);
      return null;
    }

    const mainLrcRaw = lrcSource.rawLrc || lrcSource.lyric || lrcSource.lrc || '';
    // Baka 系 crypt:1 返回未解密 QRC/e-lrc hex 密文（主文/译文/罗马音同批加密）。
    // 非 Baka 插件同样可能返回密文（如 QQ音乐[L1] legacy 插件）——与 Baka 分支
    // 同款：调后端解密复用（三端同一 Rust 实现），解密产物走 qrc 逐字管线；
    // 解密失败才置空走「无歌词」
    let rawLrc = mainLrcRaw;
    let translation = lrcSource.translation || lrcSource.tlyric || lrcSource.translateLyric || '';
    let romanization = lrcSource.romanization || lrcSource.rlyric || '';
    let qrc = lrcSource.qrc || '';
    if (pluginLyricLooksEncrypted(mainLrcRaw)) {
      const decrypted = await decryptPluginLyricText(mainLrcRaw);
      if (decrypted) {
        qrc = decrypted;
        rawLrc = '';
        log(`[getLyric] ${source.name} 密文歌词已解密 len=${decrypted.length}`);
      } else {
        rawLrc = '';
        log(`[getLyric] ${source.name} 密文歌词解密失败，置空`);
      }
      if (translation && pluginLyricLooksEncrypted(translation)) {
        translation = (await decryptPluginLyricText(translation)) ?? '';
      }
      if (romanization && pluginLyricLooksEncrypted(romanization)) {
        romanization = (await decryptPluginLyricText(romanization)) ?? '';
      }
    }
    const ttml = lrcSource.ttml || '';
    // 同 bakaPluginManagerMedia：lxlyric 为空且 lyric 内嵌词级时间戳时，lyric 即逐字内容
    const lxlyric = lrcSource.lxlyric
      || (/<\d{1,3}:\d{2}(?:\.\d{1,3})?>/.test(rawLrc) ? rawLrc : '');
    const yrc = lrcSource.yrc || '';
    const eslrc = lrcSource.eslrc || '';

    if (!rawLrc && !ttml && !lxlyric && !yrc && !qrc && !eslrc) {
      log(`[getLyric] ${source.name} rawLrc 为空, lrcSource keys: ${Object.keys(lrcSource).join(',')}`);
      return null;
    }
    const lyricsRaw = await buildPluginLyricsRawCoreFirst({
      ttml,
      lyric: rawLrc,
      tlyric: translation,
      rlyric: romanization || null,
      lxlyric,
      yrc,
      qrc,
      eslrc,
    });
    log(`[getLyric] ${source.name} 成功, rawLrc长度=${rawLrc.length}, ttml长度=${ttml.length}, lxlyric长度=${lxlyric.length}, yrc长度=${yrc.length}, qrc长度=${qrc.length}, eslrc长度=${eslrc.length}`);

    return { lyric: rawLrc, tlyric: translation, lxlyric, yrc, qrc, eslrc, ttml, lyricsRaw };
  } catch (e) {
    log(`获取歌词失败: ${source.name} ${errorText(e)}`);
    return null;
  }
}

// ==================== 获取封面 ====================

export async function mfGetCover(
  source: PluginSource,
  item: PluginSearchResult,
): Promise<string | null> {
  const inst = await ensurePluginInstance(source);
  if (!inst) return null;

  const rawRecord = asRawRecord(item.rawData);
  const rawAl = asRawRecord(rawRecord?.al);
  const neteaseSource =
    (source.sources && source.sources.includes('wy')) ||
    /网易云|netease/i.test(source.name || '') ||
    !!rawAl?.id ||
    !!rawAl?.picId_str ||
    !!rawAl?.pic;
  const tryNeteaseAlbumCover = async (): Promise<string | null> => {
    if (!neteaseSource) return null;
    const rawAlbum = asRawRecord(rawRecord?.album);
    const albumId = rawAl?.id ?? rawAlbum?.id ?? rawRecord?.albumId;
    const songmid = String(item.platformId || item.id || rawRecord?.id || rawRecord?.songmid || '');
    if (!songmid) return null;
    try {
      const cover = await pluginApi.getLxCover({
        songmid,
        source: 'wy',
        albumId: albumId ? String(albumId) : '',
        name: item.title,
        singer: item.artist,
        albumName: item.album,
      });
      return (cover && String(cover).replace(/^http:\/\//i, 'https://')) || null;
    } catch {
      return null;
    }
  };

  try {
    if (typeof inst.instance.getMusicInfo === 'function') {
      const musicItem = item.rawData
        ? resetMediaItem(item.rawData, source.name)
        : resetMediaItem(item, source.name);
      const result = await inst.instance.getMusicInfo(musicItem);
      if (result && !item.duration) {
        const dur = extractDurationMs(result);
        if (dur) item.duration = dur;
      }
      const coverUrl = await extractCoverUrl(result);
      if (coverUrl) return coverUrl;
      const albumCover = await tryNeteaseAlbumCover();
      if (albumCover) return albumCover;
      return item.coverUrl || null;
    }
    const albumCover = await tryNeteaseAlbumCover();
    if (albumCover) return albumCover;
    return item.coverUrl || null;
  } catch {
    const albumCover = await tryNeteaseAlbumCover();
    if (albumCover) return albumCover;
    return item.coverUrl || null;
  }
}

// ==================== Baka 扩展：歌曲评论（迁移至 bakaPluginApi + pluginDispatch 分发）====================