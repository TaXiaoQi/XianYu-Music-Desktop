import { qualityKeyToBakaLegacyQuality, qualityKeyToMfQuality } from './qualityLadder';
import type {
  DownloadQuality,
  DownloadQualityFallbackBehavior,
  OnlineQualityFallbackBehavior,
  Song,
  QualityKey,
  PluginSource,
  PluginSearchResult,
} from '../../types';
import { qualityKeyToBakaPluginQuality, resolveOnlinePlayQuality } from '../../types';
import { resolveOnlinePlayQualityViaCore } from '../tauri/coreMusicApi';
import {
  isDegradedLossless,
  isViperEncodedStream,
  resolveActualQuality,
} from './audioQualityVerify';
import {
  getStoredPlugins,
  pluginGetCover,
  pluginGetMusicInfo,
  pluginRequiresFreshResolve,
} from './pluginEngine';
import { ensureLxPluginInstance } from './lxPluginEngine';
import {
  parseLxPath,
  resolveLxCachedInfo,
  findLxPluginForSource,
  planLxPluginsForSource,
  buildLxSongInfo,
  resolveLxUrlForSingleQuality,
} from './lxUrlResolver';
import { sanitizeMediaUrl } from '../../utils/mediaUrl';
import { healDanglingPluginId } from './pluginIdHeal';
import { asPluginSearchResult, asRawRecord, toPluginRawItem } from './pluginRawData';
import {
  type LxQuality,
  qualityToDownloadCandidates,
  isDownloadableOnlineSong,
  isPluginSong,
  extFromUrl,
} from './downloadFormat';

export interface ResolvedOnlineQualityUrl {
  quality: QualityKey;
  url: string;
  headers?: Record<string, string> | null;
  lyricsRaw?: string;
  coverThumbPath?: string;
  ekey?: string;
  cek?: string;
}

export interface ResolveDownloadContext {
  matchedPlugin: PluginSource | null;
  /** 候选计划（core plugins::resolve_plan 单点）：声明支持该音源的插件优先 */
  plugins: PluginSource[];
  lxSource: string;
  baseSongInfo: Record<string, unknown>;
  candidates: LxQuality[];
}

export async function prepareResolveContext(
  song: Song,
  quality: DownloadQuality,
  fallbackBehavior: DownloadQualityFallbackBehavior = 'lower',
): Promise<ResolveDownloadContext | null> {
  const path = song.cue_source_path || song.path;
  const pathInfo = parseLxPath(path || '');
  if (!pathInfo) return null;
  const { source: lxSource, songmid } = pathInfo;

  // 候选计划 core 单点（planLxPluginsForSource，与 Mobile/Watch 同口径）：
  // 声明支持该音源的插件优先，无声明放弃。汽水原生取流不依赖 lx 源脚本
  // （Rust 直取，可能无任何启用的 lx 插件），保持旧行为容忍空列表。
  const plan = await planLxPluginsForSource(lxSource);
  if (lxSource !== 'qs' && plan.length === 0) {
    throw new Error('未启用任何落雪音源插件，请先在设置中启用');
  }
  for (const plugin of plan) await ensureLxPluginInstance(plugin);
  const matchedPlugin = plan[0] ?? findLxPluginForSource(lxSource);
  const cachedInfo = resolveLxCachedInfo(song, lxSource, songmid);
  const baseSongInfo = buildLxSongInfo(song, songmid, lxSource, cachedInfo);

  return {
    matchedPlugin,
    plugins: plan,
    lxSource,
    baseSongInfo,
    candidates: qualityToDownloadCandidates(quality, fallbackBehavior),
  };
}

export async function resolveLxAudioForQuality(
  ctx: ResolveDownloadContext,
  q: LxQuality,
): Promise<ResolvedOnlineQualityUrl | null> {
  // 逐候选插件轮转（三端同口径）：单个插件的第三方接口故障不再拖垮整档
  const pluginList: PluginSource[] = ctx.plugins?.length ? ctx.plugins : (ctx.matchedPlugin ? [ctx.matchedPlugin] : []);
  for (const plugin of pluginList) {
    const resolved = await resolveLxUrlForSingleQuality(
      plugin,
      ctx.lxSource,
      ctx.baseSongInfo,
      q,
    );
    if (!resolved) continue;
    const { url, quality: reportedQuality } = resolved;

    if (isDegradedLossless(q, url)) {
      console.warn(`[Download] ${q} 请求被音源降级为 ${extFromUrl(url)}，跳过该档位`);
      return null;
    }
    if (isViperEncodedStream(url)) {
      console.warn(`[Download] ${q} 命中酷狗蝰蛇音效流（VIPER 编码不可解），跳过该档位`);
      return null;
    }
    return {
      quality: resolveActualQuality(reportedQuality, url),
      url,
      headers: resolved.headers ?? null,
      cek: resolved.cek,
    };
  }
  return null;
}

type PluginResolveSearchResult = PluginSearchResult & {
  pluginId?: string;
  cover_thumb_path?: string | null;
};

export interface PluginResolveContext {
  pluginSource: PluginSource;
  pluginSearchResult: PluginResolveSearchResult;
  candidates: LxQuality[];
  preQualities?: Record<string, { url?: string; size?: number | string }>;
}

export async function preparePluginResolveContext(
  song: Song,
  quality: DownloadQuality,
  fallbackBehavior: DownloadQualityFallbackBehavior = 'lower',
): Promise<PluginResolveContext | null> {
  const path = song.cue_source_path || song.path;
  if (!path || !path.startsWith('plugin://')) return null;

  const rawSearchResult = asRawRecord(song.rawData);
  const rawPluginId = typeof rawSearchResult?.pluginId === 'string' ? rawSearchResult.pluginId : undefined;
  const pluginId = rawPluginId ?? song.plugin_id;
  if (!pluginId) return null;
  // 旧版导入数据只在顶层 plugin_id 带插件 id，rawData 缺失时补挂对齐搜索链路结构
  const pluginSearchResult = asPluginSearchResult(rawSearchResult ?? {}, {
    pluginId,
    rawData: toPluginRawItem(rawSearchResult?.rawData),
  });

  const plugins = getStoredPlugins();
  let pluginSource: PluginSource | null = plugins.find(p => p.id === pluginId && p.enabled) ?? null;
  if (!pluginSource) {
    pluginSource = healDanglingPluginId(song, plugins);
    if (!pluginSource) {
      throw new Error('该歌曲对应的插件未启用或已被移除');
    }
  }

  const musicItem = pluginSearchResult.rawData;
  if (musicItem && typeof musicItem.url === 'string' && musicItem.url.startsWith('http')) {
    delete musicItem.url;
  }

  const preQualities = (pluginSearchResult.rawData?.qualities ?? undefined) as
    | Record<string, { url?: string; size?: number | string }>
    | undefined;

  return {
    pluginSource,
    pluginSearchResult,
    candidates: qualityToDownloadCandidates(quality, fallbackBehavior),
    preQualities,
  };
}

export async function resolvePluginAudioForQuality(
  ctx: PluginResolveContext,
  q: LxQuality,
  includePlaybackExtras = false,
): Promise<ResolvedOnlineQualityUrl | null> {
  const nativeQuality = q;
  const bakaPluginQuality = qualityKeyToBakaPluginQuality(q);
  const bakaLegacyQuality = qualityKeyToBakaLegacyQuality(q);
  const mfLegacyQuality = qualityKeyToMfQuality(q);

  // baka 系插件要求每次解析新鲜直链：预解析音质缓存不可信，跳过预解析捷径
  // （分发层按 format 判定，本模块不感知具体插件格式）
  const requiresFreshResolve = await pluginRequiresFreshResolve(ctx.pluginSource);
  if (!requiresFreshResolve) {
    const preKeys = Array.from(new Set([
      nativeQuality,
      bakaPluginQuality,
      bakaLegacyQuality,
      mfLegacyQuality,
    ]));
    for (const key of preKeys) {
      const rawUrl = ctx.preQualities?.[key]?.url;
      const preUrl = sanitizeMediaUrl(rawUrl);
      if (!preUrl || !/^https?:/.test(preUrl)) continue;
      if (isDegradedLossless(q, preUrl)) {
        console.warn(`[Download][plugin] 预解析 ${q}(${key}) 被降级为 ${extFromUrl(preUrl)}，跳过该档位`);
        return null;
      }
      if (isViperEncodedStream(preUrl)) {
        console.warn(`[Download][plugin] 预解析 ${q}(${key}) 命中酷狗蝰蛇音效流，跳过该档位`);
        return null;
      }
      return { quality: resolveActualQuality(q, preUrl), url: preUrl };
    }
  }

  const musicInfo = await pluginGetMusicInfo(ctx.pluginSource, ctx.pluginSearchResult, q);
  const url = sanitizeMediaUrl(musicInfo?.url);
  if (!url || !/^https?:/.test(url)) return null;

  if (isDegradedLossless(q, url)) {
    console.warn(`[Download][plugin] ${q} 请求被音源降级为 ${extFromUrl(url)}，跳过该档位`);
    return null;
  }
  if (isViperEncodedStream(url)) {
    console.warn(`[Download][plugin] ${q} 命中酷狗蝰蛇音效流（VIPER 编码不可解），跳过该档位`);
    return null;
  }
  let coverThumbPath = musicInfo?.coverUrl;
  if (includePlaybackExtras && !ctx.pluginSearchResult?.cover_thumb_path && !coverThumbPath) {
    try {
      const coverTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
      coverThumbPath = await Promise.race([
        pluginGetCover(ctx.pluginSource, ctx.pluginSearchResult),
        coverTimeout,
      ]) ?? undefined;
    } catch { /* ignore cover error */ }
  }

  const reportedQuality = musicInfo?.actualQuality ?? q;
  const effectiveQuality = resolveActualQuality(reportedQuality, url);

  return {
    quality: effectiveQuality,
    url,
    headers: musicInfo?.headers ?? null,
    lyricsRaw: includePlaybackExtras ? musicInfo?.lyricsRaw : undefined,
    coverThumbPath: includePlaybackExtras ? coverThumbPath : undefined,
    ekey: musicInfo?.ekey,
    cek: musicInfo?.cek,
  };
}

export async function resolveOnlineQualityUrl(
  song: Song,
  requestedQuality: QualityKey,
  fallbackBehavior: OnlineQualityFallbackBehavior,
  availableQualities: QualityKey[] | null,
  preResolvedUrls?: Partial<Record<QualityKey, string>>,
  options?: { includePlaybackExtras?: boolean },
): Promise<ResolvedOnlineQualityUrl | null> {
  if (!isDownloadableOnlineSong(song)) return null;

  const isPlugin = isPluginSong(song);
  const ctx = isPlugin
    ? await preparePluginResolveContext(song, requestedQuality)
    : await prepareResolveContext(song, requestedQuality);
  if (!ctx) return null;

  // Core 单点候选序列优先（语义一致子域），宿主不可用/子域外回退 TS 实现。
  const candidates = await resolveOnlinePlayQualityViaCore(requestedQuality, availableQualities, fallbackBehavior)
    ?? resolveOnlinePlayQuality(requestedQuality, availableQualities, fallbackBehavior);

  for (const q of candidates) {
    const preResolved = sanitizeMediaUrl(preResolvedUrls?.[q]);
    if (preResolved && /^https?:/.test(preResolved)
        && !isDegradedLossless(q, preResolved) && !isViperEncodedStream(preResolved)) {
      let coverThumbPath: string | undefined;
      if (options?.includePlaybackExtras && isPlugin && !song.cover_thumb_path) {
        const pluginCtx = ctx as PluginResolveContext;
        try {
          const coverTimeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
          coverThumbPath = await Promise.race([
            pluginGetCover(pluginCtx.pluginSource, pluginCtx.pluginSearchResult),
            coverTimeout,
          ]) ?? undefined;
        } catch { /* ignore cover error */ }
      }
      return {
        quality: resolveActualQuality(song.remote_actual_quality ?? q, preResolved),
        url: preResolved,
        headers: song.remote_headers ?? null,
        ekey: song.remote_ekey,
        cek: song.remote_cek,
        coverThumbPath,
      };
    }

    const resolved = isPlugin
      ? await resolvePluginAudioForQuality(ctx as PluginResolveContext, q, options?.includePlaybackExtras)
      : await resolveLxAudioForQuality(ctx as ResolveDownloadContext, q);
    if (resolved?.url) return resolved;
  }


  return null;
}