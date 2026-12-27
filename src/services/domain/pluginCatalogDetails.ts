import { normalizeQualityKey } from './qualityLadder';
import type {
  PluginSource,
  PluginSearchResult,
  PluginPlaylistSearchResult,
  QualityKey,
} from '../../types';

import {
  extractAlbum,
  extractArtist,
  extractCoverUrls,
  extractResultList,
  extractIsEnd,
  resetMediaItem,
  stripHtmlTags,
  toPluginSearchResults,
  flattenTopListCategories,
} from './pluginResultMappers';
import {
  isQqMusicPluginSource,
  qqFillSongDurations,
  qqHostAlbumSongsFallback,
} from './qqHostSearchFallback';
import { log } from './pluginEngineBase';
import { ensurePluginInstance } from './pluginEngineInstance';
import {
  retryOnEmpty,
  pickDefaultRecommendTag,
} from './pluginCatalogShared';
import { hostPlaylistDetailOrNull } from './playlistImportBase';
import type { PlaylistImportResult } from './playlistImportBase';
import { asPluginSearchResultList, asRawRecord, pluginErrorText, type PluginRawItem } from './pluginRawData';
import type {
  PluginAlbumResult,
} from './pluginCatalogShared';
import { lxToplistFetchTopLists, lxToplistFetchTracks } from './lxToplist';
import {
  lxRecommendSheetTagsFallback,
  lxRecommendSheetsByTagFallback,
  type LxRecommendSheetsResult,
  type LxRecommendTag,
} from './lxRecommendSheets';

// ==================== 插件榜单 ====================

// LX 榜单源子集（lx_toplist 兜底模块支持的平台）
const LX_TOPLIST_SOURCES = ['wy', 'kg', 'kw', 'tx'];

export const lxToplistSourcesOf = (source: PluginSource, lxKey?: string): string[] =>
  (source.sources ?? []).filter((s) => LX_TOPLIST_SOURCES.includes(s) && (!lxKey || s === lxKey));

export async function mfGetTopLists(source: PluginSource, lxKey?: string): Promise<PluginPlaylistSearchResult[]> {
  if (source.format === 'lx') {
    const sources = lxToplistSourcesOf(source, lxKey);
    if (sources.length === 0) return [];
    try {
      return await flattenTopListCategories(
        await lxToplistFetchTopLists(sources),
        source,
      );
    } catch (e: unknown) {
      console.warn(`[${source.name}] lx_toplist getTopLists 调用失败:`, pluginErrorText(e));
      return [];
    }
  }
  const inst = await ensurePluginInstance(source);
  if (!inst) return [];

  try {
    if (typeof inst.instance.getTopLists !== 'function') return [];
    const topLists = await inst.instance.getTopLists();
    return await flattenTopListCategories(topLists, source);
  } catch (e: unknown) {
    console.warn(`[${source.name}] getTopLists 调用失败:`, pluginErrorText(e));
    return [];
  }
}

export async function pluginSupportsTopLists(source: PluginSource): Promise<boolean> {
  if (source.format === 'lx') return lxToplistSourcesOf(source).length > 0;
  const inst = await ensurePluginInstance(source);
  return !!inst && typeof inst.instance.getTopLists === 'function';
}

// ==================== 插件推荐歌单 ====================

// MF 插件协议自带推荐歌单能力（getRecommendSheetTags/getRecommendSheetsByTag）；
// LX 音源经 lx_recommend_sheets 兜底模块提供同协议能力（平台集合与榜单一致）
export async function pluginSupportsRecommendSheets(source: PluginSource): Promise<boolean> {
  if (source.format === 'lx') return lxToplistSourcesOf(source).length > 0;
  const inst = await ensurePluginInstance(source);
  return !!inst && typeof inst.instance.getRecommendSheetTags === 'function';
}

// MF 插件 tags 出参取默认标签：已上移 pluginCatalogShared（mf/baka 两侧共用）

export async function mfGetRecommendSheets(source: PluginSource, lxKey?: string): Promise<PluginPlaylistSearchResult[]> {
  if (source.format === 'lx') return pluginLxRecommendSheets(source, lxKey);
  try {
    const inst = await ensurePluginInstance(source);
    if (!inst) return [];
    let tag: PluginRawItem | null = null;
    if (typeof inst.instance.getRecommendSheetTags === 'function') {
      tag = pickDefaultRecommendTag(await inst.instance.getRecommendSheetTags());
    }
    if (typeof inst.instance.getRecommendSheetsByTag !== 'function') return [];
    const result = (await inst.instance.getRecommendSheetsByTag(tag, 1)) ?? {};
    const list = extractResultList(result);
    if (list.length === 0) return [];
    const covers = await extractCoverUrls(list);
    return list
      .map((item: PluginRawItem, i: number) => {
        resetMediaItem(item, source.name);
        const id = String(item.id || item.sheetId || '');
        return {
          id,
          title: stripHtmlTags(item.title || item.name || ''),
          coverUrl: covers[i] || '',
          playCount: item.playCount || undefined,
          trackCount: item.trackCount || item.musicCount || undefined,
          platform: item.platform || source.name,
          platformId: id,
          pluginId: source.id,
          rawData: item,
        };
      })
      .filter((item) => item.id && item.title);
  } catch (e: unknown) {
    console.warn(`[${source.name}] 推荐歌单获取失败:`, pluginErrorText(e));
    return [];
  }
}

// lx_recommend_sheets 条目 → PluginPlaylistSearchResult。条目缺 source（下发 JS
// 模块形状差异）时回退请求的平台键；_lxSource 供详情页进 lx 引擎分支
function lxRecommendSheetList(
  result: LxRecommendSheetsResult | null,
  fallbackSource: string,
  source: PluginSource,
): PluginPlaylistSearchResult[] {
  const data = Array.isArray(result?.data) ? result!.data : [];
  return data
    .map((entry: PluginRawItem) => {
      const lxSource = String(entry?.source ?? '') || fallbackSource;
      const id = String(entry?.id ?? '');
      resetMediaItem(entry, source.name);
      return {
        id,
        title: stripHtmlTags(entry?.title || ''),
        coverUrl: String(entry?.artwork ?? ''),
        playCount: Number(entry?.playCount) || undefined,
        trackCount: Number(entry?.worksNum) || undefined,
        artist: String(entry?.artist ?? ''),
        platform: source.name,
        platformId: id,
        pluginId: source.id,
        rawData: { ...entry, _lxSource: lxSource, _lxPlaylistId: id },
      };
    })
    .filter((item) => item.id && item.title);
}

// LX 音源推荐歌单：取 pinned 首个标签（指定 lxKey 时只接受该平台的标签）拉第一页；
// 空结果且有标签时以 null 标签（各平台默认推荐）对首个平台重试一次
async function pluginLxRecommendSheets(source: PluginSource, lxKey?: string): Promise<PluginPlaylistSearchResult[]> {
  const keys = lxToplistSourcesOf(source, lxKey);
  if (keys.length === 0) return [];
  try {
    const tags = await lxRecommendSheetTagsFallback(keys);
    let tag: LxRecommendTag | null = null;
    const pinned = tags?.pinned;
    if (Array.isArray(pinned) && pinned.length > 0 && pinned[0]) {
      if (lxKey == null || String(pinned[0].source ?? '') === lxKey) {
        tag = pinned[0];
      }
    }
    const tagSource = String(tag?.source ?? '');
    const srcKey = tagSource || keys[0];
    let list = lxRecommendSheetList(await lxRecommendSheetsByTagFallback(srcKey, tag, 1), srcKey, source);
    if (list.length === 0 && tag != null) {
      list = lxRecommendSheetList(await lxRecommendSheetsByTagFallback(keys[0], null, 1), keys[0], source);
    }
    return list;
  } catch (e: unknown) {
    console.warn(`[${source.name}] LX 推荐歌单获取失败:`, pluginErrorText(e));
    return [];
  }
}

// ==================== 插件歌单详情 ====================

export async function mfPlaylistDetailInner(
  source: PluginSource,
  sheetItem: PluginRawItem,
  page: number = 1,
  // list 常规为 PluginSearchResult[]；LX 榜单分支返回 lx_search 同构条目（由调用方按引擎区分消费）
): Promise<{ list: PluginSearchResult[]; isEnd?: boolean }> {
  // 精确导入的合成歌单（_importedTracks）直接返回导入曲目（pluginDispatch 分发层
  // 已先于 baka 分支拦截，此处兜底二次防御）
  if (Array.isArray(sheetItem?._importedTracks) && sheetItem._importedTracks.length > 0) {
    if (page === 1) {
      const list: PluginRawItem[] = sheetItem._importedTracks;
      list.forEach((item) => { resetMediaItem(item, source.name); });
      return { list: await toPluginSearchResults(list, source), isEnd: true };
    }
    return { list: [], isEnd: true };
  }
  // LX 榜单：走 lx_toplist 兜底模块，条目已转为与 lx_search 结果同构的形状
  if (source.format === 'lx' && sheetItem?._isTopList) {
    const lxSource = sheetItem?.rawData?._lxSource || sheetItem?.rawData?.source;
    const toplistId = String(sheetItem?.id ?? sheetItem?.rawData?.id ?? '');
    if (lxSource && toplistId) {
      try {
        const tracks = await lxToplistFetchTracks(String(lxSource), toplistId, page);
        // LX 榜单条目与 lx_search 同构，由调用方按引擎区分消费；与既有插件条目共用列表返回通道
        return { list: asPluginSearchResultList(tracks.list), isEnd: tracks.isEnd };
      } catch (e: unknown) {
        log(`[${source.name}] lx_toplist getTopListDetail 调用失败: ${pluginErrorText(e)}`);
      }
    }
    return { list: [], isEnd: true };
  }
  const inst = await ensurePluginInstance(source);
  if (!inst) return { list: [] };

  try {
    if (sheetItem?._isAlbum) {
      if (typeof inst.instance.getAlbumInfo === 'function') {
        const getAlbumInfo = inst.instance.getAlbumInfo;
        try {
          const result = await retryOnEmpty(
            `[${source.name}] getAlbumInfo(album as playlist) album="${stripHtmlTags(sheetItem?.title || sheetItem?.name || '')}"`,
            () => getAlbumInfo(sheetItem, page),
            (r) => extractResultList(r).length === 0,
          );
          const list = extractResultList(result);
          if (list.length > 0) {
            list.forEach((item) => { resetMediaItem(item, source.name); });
            return { list: await toPluginSearchResults(list, source), isEnd: extractIsEnd(result) };
          }
        } catch (e: unknown) {
          log(`[${source.name}] getAlbumInfo(album as playlist) 调用失败: ${pluginErrorText(e)}`);
        }
      }
      return { list: [], isEnd: true };
    }

    if (sheetItem?._isTopList && typeof inst.instance.getTopListDetail === 'function') {
      try {
        const result = await inst.instance.getTopListDetail(sheetItem, page);
        const list = extractResultList(result);
        if (list.length > 0) {
          list.forEach((item) => { resetMediaItem(item, source.name); });
          return { list: await toPluginSearchResults(list, source), isEnd: extractIsEnd(result) };
        }
      } catch (e: unknown) {
        log(`[${source.name}] getTopListDetail 调用失败: ${pluginErrorText(e)}`);
      }
      return { list: [], isEnd: true };
    }

    if (typeof inst.instance.getMusicSheetInfo === 'function') {
      const getSheetInfo = inst.instance.getMusicSheetInfo;
      try {
        const result = await retryOnEmpty(
          `[${source.name}] getMusicSheetInfo sheet="${stripHtmlTags(sheetItem?.title || sheetItem?.name || '')}"`,
          () => getSheetInfo(sheetItem, page),
          (r) => extractResultList(r).length === 0,
        );
        const list = extractResultList(result);
        if (list.length > 0) {
          // MusicFree 宿主协议：插件把 trackIds 放在 result.sheetItem 里回传
          // （如网易云插件用模块级缓存 + sheetItem._trackIds 续页）。原样合并回
          // sheetItem（与调用方共享同一引用），下一页调用时插件可直接拿到全量 ID，
          // 不依赖其模块缓存在沙箱里存活。
          const resultRecord = asRawRecord(result);
          const nextSheetItem = asRawRecord(resultRecord?.sheetItem);
          if (nextSheetItem && sheetItem && typeof sheetItem === 'object') {
            try { Object.assign(sheetItem, nextSheetItem); } catch { /* 冻结对象忽略 */ }
          }
          if (page === 1) {
            // 插件歌单详情单页截断时用宿主全量补齐（酷狗 31 / QQ 50 场景）
            const fullSheet = await hostFullSheetIfTruncated(
              source, sheetItem, list, extractIsEnd(result), getSheetInfo,
            );
            if (fullSheet && fullSheet.length > 0) {
              return { list: fullSheet, isEnd: true };
            }
          }
          list.forEach((item) => { resetMediaItem(item, source.name); });
          return { list: await toPluginSearchResults(list, source), isEnd: extractIsEnd(result) };
        }
      } catch (e: unknown) {
        log(`[${source.name}] getMusicSheetInfo 调用失败，尝试搜索回退: ${pluginErrorText(e)}`);
      }
    }

    if (page === 1 && typeof inst.instance.search === 'function') {
      const sheetTitle = stripHtmlTags(sheetItem?.title || sheetItem?.name || '');
      if (sheetTitle) {
        log(`[${source.name}] getMusicSheetInfo 不可用或为空，回退到搜索 "${sheetTitle}"`);
        const result = (await inst.instance.search(sheetTitle, 1, 'music')) ?? {};
        const list = extractResultList(result);
        list.forEach((item) => { resetMediaItem(item, source.name); });
        return { list: await toPluginSearchResults(list, source), isEnd: true };
      }
    }

    return { list: [], isEnd: true };
  } catch (e: unknown) {
    log(`[${source.name}] 获取歌单详情失败: ${pluginErrorText(e)}`);
    return { list: [], isEnd: true };
  }
}

// ==================== 宿主歌单全量兜底（插件单页截断） ====================

// 部分聚合插件歌单详情不分页，且上游接口单页有上限（酷狗 31 / QQ 50），
// 而宿主 playlist_fetcher（导入链路）能拿全量。此处仅在插件首页之后做
// 截断检测，命中时用宿主实现补全（kg/wy/tx/kw 四个有宿主实现的平台）。
function sheetDeclaredCount(sheetItem: PluginRawItem): number | null {
  const keys = [
    'trackCount', 'trackcount', 'track_count', 'worksNum', 'worksnum',
    'totalworks', 'songcount', 'songCount', 'song_count', 'totalSongNum', 'total_song_num',
  ];
  for (const item of [sheetItem, sheetItem?.rawData]) {
    const record = asRawRecord(item);
    if (!record) continue;
    for (const k of keys) {
      const v = record[k];
      const n = typeof v === 'number'
        ? v
        : (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

// ID 比对键并集（小写）：插件条目与宿主条目的标识字段形态不同，取双方常见字段
function sheetSongIdKeys(item: PluginRawItem): string[] {
  const raw = item?.rawData;
  return [
    item?.id, item?.songmid, item?.songId, item?.song_id, item?.hash,
    item?.audioId, item?.audio_id, item?.musicId,
    raw?.songmid, raw?.songId, raw?.hash, raw?.id,
  ]
    .filter(v => v !== undefined && v !== null && v !== '')
    .map(v => String(v).toLowerCase());
}

// 截断检测与宿主补全（仅 page===1 调用）：
// 1) 声明曲目数已知且 ≤ 插件首页 → 首页已完整；
// 2) 插件未声称结尾（isEnd !== true）→ 交回常规分页循环；
// 3) 插件声称结尾 → 探测第二页确认单页型后，依次试宿主全量；结果必须
//    严格多于插件首页，且至少 1 首能与首页对上 ID（防纯数字 ID 跨平台撞车串单）。
async function hostFullSheetIfTruncated(
  source: PluginSource,
  sheetItem: PluginRawItem,
  page1List: PluginRawItem[],
  page1IsEnd: boolean | undefined,
  getSheetInfo: (item: PluginRawItem, page: number) => Promise<unknown>,
): Promise<PluginSearchResult[] | null> {
  const declared = sheetDeclaredCount(sheetItem);
  if (declared !== null && declared <= page1List.length) return null;
  if (page1IsEnd !== true) return null;

  let probeCount = 0;
  let probeFirstKeys: string[] = [];
  try {
    const probeList: PluginRawItem[] = extractResultList(await getSheetInfo(sheetItem, 2));
    probeCount = probeList.length;
    probeFirstKeys = probeList.length > 0 ? sheetSongIdKeys(probeList[0]) : [];
  } catch {
    // 第二页异常按「不翻页」处理
  }
  if (probeCount > 0) {
    // 单页型插件可能忽略 page 参数，第二页返回与首页相同的内容。
    // 首条 ID 对得上 → 视为未翻页，继续走宿主全量兜底；否则交回常规分页循环。
    const page1FirstKeys = sheetSongIdKeys(page1List[0]);
    const duplicated = probeFirstKeys.some(k => page1FirstKeys.includes(k));
    if (!duplicated) return null;
  }

  const sheetId = String(sheetItem?.id ?? sheetItem?.rawData?.id ?? '').trim();
  if (!sheetId) return null;
  const page1Keys = new Set(page1List.flatMap(sheetSongIdKeys));

  const runners: [string, () => Promise<PlaylistImportResult | null>][] = [
    ['kg', () => hostPlaylistDetailOrNull('kg', sheetId)],
    ['wy', () => hostPlaylistDetailOrNull('wy', sheetId)],
    ['tx', () => hostPlaylistDetailOrNull('tx', sheetId)],
    ['kw', () => hostPlaylistDetailOrNull('kw', sheetId)],
    ['mg', () => hostPlaylistDetailOrNull('mg', sheetId)],
  ];
  for (const [platform, run] of runners) {
    try {
      const result = await run();
      if (!result || !result.songs.length || result.songs.length <= page1List.length) continue;
      const overlapped = result.songs.some(s => sheetSongIdKeys(s).some(k => page1Keys.has(k)));
      if (!overlapped) continue;
      log(`[${source.name}] 歌单详情单页截断(${page1List.length}/${result.songs.length})，宿主 ${platform} 全量兜底: ${sheetId}`);
      // 复用 _importedTracks 形状：播放链路与导入歌单一致
      const tracks: PluginRawItem[] = result.songs.map(s => ({
        ...(asRawRecord(s.rawData) ?? {}),
        _hostFallback: true,
        id: s.id,
        title: s.title,
        artist: s.artist,
        album: s.album,
        coverUrl: s.coverUrl,
        duration: s.duration,
      }));
      tracks.forEach((item) => { resetMediaItem(item, source.name); });
      return await toPluginSearchResults(tracks, source);
    } catch (e: unknown) {
      log(`[${source.name}] 宿主 ${platform} 歌单详情兜底失败: ${pluginErrorText(e)}`);
    }
  }
  return null;
}

export async function withQqDurations(
  source: PluginSource,
  results: PluginSearchResult[],
): Promise<PluginSearchResult[]> {
  if (!results.length) return results;
  const inst = await ensurePluginInstance(source);
  return qqFillSongDurations(source, inst?.instance.platform, results);
}

export async function mfGetPlaylistDetailWithEnd(
  source: PluginSource,
  sheetItem: PluginRawItem,
  page: number = 1,
): Promise<{ songs: PluginSearchResult[]; isEnd?: boolean }> {
  const { list, isEnd } = await mfPlaylistDetailInner(source, sheetItem, page);
  return { songs: await withQqDurations(source, list), isEnd };
}

// ==================== 收藏夹导入 ====================

export async function pluginImportMusicSheet(
  source: PluginSource,
  urlLike: string,
): Promise<PluginSearchResult[]> {
  const inst = await ensurePluginInstance(source);
  if (!inst) return [];

  try {
    if (typeof inst.instance.importMusicSheet !== 'function') return [];
    const imported: unknown = await inst.instance.importMusicSheet(urlLike);
    if (!Array.isArray(imported) || imported.length === 0) return [];
    const items = imported as PluginRawItem[];
    items.forEach((item) => { resetMediaItem(item, source.name); });
    return toPluginSearchResults(items, source);
  } catch (e: unknown) {
    log(`[${source.name}] importMusicSheet 失败: ${pluginErrorText(e)}`);
    return [];
  }
}

// ==================== 歌手作品（歌曲） ====================

export async function mfArtistWorksInner(
  source: PluginSource,
  artistItem: PluginRawItem,
  page: number = 1,
): Promise<PluginSearchResult[]> {
  const inst = await ensurePluginInstance(source);
  if (!inst) return [];

  try {
    if (typeof inst.instance.getArtistWorks === 'function') {
      const getWorks = inst.instance.getArtistWorks;
      try {
        const result = await retryOnEmpty(
          `[${source.name}] getArtistWorks(music) artist="${stripHtmlTags(artistItem?.name || artistItem?.title || '')}"`,
          () => getWorks(artistItem, page, 'music'),
          (r) => extractResultList(r).length === 0,
        );
        const list = extractResultList(result);
        if (list.length > 0) {
          list.forEach((item) => { resetMediaItem(item, source.name); });
          return toPluginSearchResults(list, source);
        }
      } catch (e: unknown) {
        log(`[${source.name}] getArtistWorks 调用失败，尝试搜索回退: ${pluginErrorText(e)}`);
      }
    }

    if (page === 1 && typeof inst.instance.search === 'function') {
      const artistName = stripHtmlTags(artistItem?.name || artistItem?.title || artistItem?.artist || '');
      if (artistName) {
        log(`[${source.name}] getArtistWorks 不可用或为空，回退到搜索 "${artistName}"`);
        const result = (await inst.instance.search(artistName, 1, 'music')) ?? {};
        const list = extractResultList(result);
        list.forEach((item) => { resetMediaItem(item, source.name); });
        return toPluginSearchResults(list, source);
      }
    }

    return [];
  } catch (e: unknown) {
    log(`[${source.name}] 获取歌手作品失败: ${pluginErrorText(e)}`);
    return [];
  }
}

// ==================== 歌手作品（专辑） ====================

export async function mfGetArtistAlbums(
  source: PluginSource,
  artistItem: PluginRawItem,
  page: number = 1,
): Promise<PluginAlbumResult[]> {
  const inst = await ensurePluginInstance(source);
  if (!inst) return [];

  try {
    if (typeof inst.instance.getArtistWorks !== 'function') return [];

    const getWorks = inst.instance.getArtistWorks;
    const result = await retryOnEmpty(
      `[${source.name}] getArtistWorks(album) artist="${stripHtmlTags(artistItem?.name || artistItem?.title || '')}"`,
      () => getWorks(artistItem, page, 'album'),
      (r) => extractResultList(r).length === 0,
    );
    const list = extractResultList(result);
    if (list.length === 0) return [];

    const covers = await extractCoverUrls(list);
    return list.map((item, i) => {
      resetMediaItem(item, source.name);
      const id = String(item.id || item.albumId || '');
      const name = stripHtmlTags(item.title || item.name || item.album || '');
      const artist = extractArtist(item);
      return {
        id,
        name,
        artist,
        coverUrl: covers[i] || '',
        platform: String(item.platform || source.name),
        platformId: id,
        pluginId: source.id,
        rawData: item,
      };
    });
  } catch (e: unknown) {
    log(`[${source.name}] 获取歌手专辑失败: ${pluginErrorText(e)}`);
    return [];
  }
}

// mf 引擎歌手简介原始信息（简介提取与日志由 pluginDispatch 统一处理）
export async function mfGetArtistInfoRaw(
  source: PluginSource,
  artistItem: PluginRawItem,
): Promise<unknown> {
  if (!source || !artistItem) return '';
  const inst = await ensurePluginInstance(source);
  if (!inst) return '';
  try {
    const fn = inst.instance.getArtistInfo;
    if (typeof fn === 'function') {
      const p = fn(artistItem);
      return p && typeof p.catch === 'function' ? (await p.catch(() => null)) : p;
    }
  } catch {
    return null;
  }
  return null;
}

// ==================== 专辑详情 ====================

export async function mfGetAlbumSongsInner(
  source: PluginSource,
  albumItem: PluginRawItem,
  page: number = 1,
): Promise<PluginSearchResult[]> {
  const inst = await ensurePluginInstance(source);
  if (!inst) return [];

  const albumMid = albumItem?.albumMID || albumItem?.albummid || albumItem?.albumMid;
  if (albumMid && !albumItem?.albumMID) {
    albumItem = { ...albumItem, albumMID: albumMid };
  }

  try {
    if (typeof inst.instance.getAlbumInfo === 'function') {
      const getAlbumInfo = inst.instance.getAlbumInfo;
      try {
        const result = await retryOnEmpty(
          `[${source.name}] getAlbumInfo album="${stripHtmlTags(albumItem?.title || albumItem?.name || '')}"`,
          () => getAlbumInfo(albumItem, page),
          (r) => extractResultList(r).length === 0,
        );
        const list = extractResultList(result);
        if (list.length > 0) {
          list.forEach((item) => { resetMediaItem(item, source.name); });
          return toPluginSearchResults(list, source);
        }
      } catch (e: unknown) {
        log(`[${source.name}] getAlbumInfo 调用失败，尝试搜索回退: ${pluginErrorText(e)}`);
      }
    }

    if (await isQqMusicPluginSource(source, inst.instance.platform)) {
      const albumMidForHost = albumItem?.albumMID || albumItem?.albummid || albumItem?.albumMid;
      if (albumMidForHost) {
        log(`[pluginGetAlbumSongs] ${source.name} getAlbumInfo 为空，走宿主 QQ 专辑曲目兜底: ${albumMidForHost}`);
        const hostSongs = await qqHostAlbumSongsFallback(source, albumMidForHost, page);
        if (hostSongs.length > 0) return hostSongs;
      }
    }

    if (page === 1 && typeof inst.instance.search === 'function') {
      const albumName = stripHtmlTags(albumItem?.title || albumItem?.name || albumItem?.album || '');
      if (albumName) {
        log(`[${source.name}] getAlbumInfo 不可用或为空，回退到搜索 "${albumName}"`);
        const result = (await inst.instance.search(albumName, 1, 'music')) ?? {};
        const list = extractResultList(result);
        const albumNameLower = albumName.toLowerCase();
        const filtered = list.filter((item: PluginRawItem) => {
          const itemAlbum = stripHtmlTags(extractAlbum(item)).toLowerCase();
          return itemAlbum === albumNameLower || itemAlbum.includes(albumNameLower);
        });
        const songs = (filtered.length > 0 ? filtered : list);
        songs.forEach((item) => { resetMediaItem(item, source.name); });
        return toPluginSearchResults(songs, source);
      }
    }

    return [];
  } catch (e: unknown) {
    log(`[${source.name}] 获取专辑详情失败: ${pluginErrorText(e)}`);
    return [];
  }
}

// ==================== 对外一次性取数入口（含 QQ 时长补齐；公共入口经 pluginDispatch 分发） ====================

// ==================== 音质 ====================

export async function mfGetSupportedQualities(source: PluginSource): Promise<QualityKey[] | null> {
  const inst = await ensurePluginInstance(source);

  const declared = inst?.instance.supportedQualities
    ?? (inst as unknown as { metadata?: { supportedQualities?: unknown } })?.metadata?.supportedQualities;
  if (Array.isArray(declared)) {
    const keys = declared
      .map((q: unknown) => normalizeQualityKey(q))
      .filter((q): q is QualityKey => q !== null);
    if (keys.length > 0) return keys;
  }

  return ['128k', '320k', 'flac'];
}