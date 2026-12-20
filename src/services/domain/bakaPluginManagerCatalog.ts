import type {
  PluginSource,
  PluginSearchResult,
  PluginPlaylistSearchResult,
} from '../../types';
import { BakaPluginMedia } from './bakaPluginManagerMedia';
import {
  log,
  catalogLog,
  retryWithBackoff,
} from './bakaPluginManagerBase';
import type { PluginAlbumResult, PluginArtistResult } from './pluginCatalogShared';
import { asRawRecord, pluginErrorText, type PluginRawItem } from './pluginRawData';
import {
  extractCoverUrls,
  extractArtist,
  extractArtistAvatarUrl,
  extractIsEnd,
  extractResultList,
  flattenTopListCategories,
  resetMediaItem,
  stripHtmlTags,
  toPluginSearchResult,
  toPluginSearchResults,
} from './pluginResultMappers';

export class BakaPluginCatalog extends BakaPluginMedia {
  // ==================== 搜索 ====================

  async searchMusic(
    source: PluginSource,
    keyword: string,
    page: number,
  ): Promise<PluginSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.search !== 'function') return [];

      const result = (await inst.search(keyword, page, 'music')) ?? {};
      const list = extractResultList(result);
      if (list.length === 0) return [];

      list.forEach((item) => {
        resetMediaItem(item, source.name);
      });
      return toPluginSearchResults(list, source);
    } catch (e: unknown) {
      log(`[searchMusic] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async searchArtists(
    source: PluginSource,
    keyword: string,
    page: number,
  ): Promise<PluginArtistResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.search !== 'function') return [];

      const result = (await inst.search(keyword, page, 'artist')) ?? {};
      const list = extractResultList(result);
      if (list.length === 0) return [];

      return Promise.all(list.map(async (item: PluginRawItem) => {
        resetMediaItem(item, source.name);
        const id = String(item.id || item.artistId || item.singerId || '');
        return {
          id,
          name: stripHtmlTags(item.name || item.title || item.artist || ''),
          avatarUrl: await extractArtistAvatarUrl(item),
          description: String(item.description || item.desc || ''),
          songCount: Number(item.songCount || item.musicCount) || undefined,
          albumCount: Number(item.albumCount) || undefined,
          platform: item.platform || source.name,
          platformId: id,
          pluginId: source.id,
          rawData: item,
        };
      }));
    } catch (e: unknown) {
      log(`[searchArtists] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async searchAlbums(
    source: PluginSource,
    keyword: string,
    page: number,
  ): Promise<PluginAlbumResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.search !== 'function') return [];

      const result = (await inst.search(keyword, page, 'album')) ?? {};
      const list = extractResultList(result);
      const covers = await extractCoverUrls(list);
      return list.map((item: PluginRawItem, i: number) => {
        resetMediaItem(item, source.name);
        const id = String(item.id || item.albumId || '');
        const rawYear = item.year || item.publishTime;
        return {
          id,
          name: stripHtmlTags(item.title || item.name || item.album || ''),
          artist: extractArtist(item),
          coverUrl: covers[i],
          description: String(item.description || item.desc || ''),
          year: rawYear ? String(rawYear) : undefined,
          songCount: Number(item.songCount || item.musicCount) || undefined,
          platform: item.platform || source.name,
          platformId: id,
          pluginId: source.id,
          rawData: item,
        };
      });
    } catch (e: unknown) {
      log(`[searchAlbums] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async searchPlaylists(
    source: PluginSource,
    keyword: string,
    page: number,
  ): Promise<PluginPlaylistSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.search !== 'function') return [];

      const result = (await inst.search(keyword, page, 'sheet')) ?? {};
      const list = extractResultList(result);
      const covers = await extractCoverUrls(list);
      return list.map((item: PluginRawItem, i: number) => {
        resetMediaItem(item, source.name);
        const id = String(item.id || item.sheetId || '');
        return {
          id,
          title: stripHtmlTags(item.title || item.name || ''),
          coverUrl: covers[i] || '',
          playCount: item.playCount || item.playcount || undefined,
          trackCount: item.trackCount || item.musicCount || undefined,
          artist: extractArtist(item),
          platform: item.platform || source.name,
          platformId: id,
          pluginId: source.id,
          rawData: item,
        };
      });
    } catch (e: unknown) {
      log(`[searchPlaylists] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  // ==================== 专辑/歌单/歌手详情 ====================

  async getAlbumSongs(source: PluginSource, albumItem: PluginRawItem, page: number = 1): Promise<PluginSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.getAlbumInfo === 'function') {
        const getAlbumInfo = inst.getAlbumInfo;
        const albumLabel = `[${source.name}] getAlbumInfo album="${albumItem?.title || albumItem?.name || albumItem?.album || ''}"`;
        let list: PluginRawItem[] = [];
        try {
          const result = await retryWithBackoff(
            albumLabel,
            () => getAlbumInfo(albumItem, page),
            (r) => extractResultList(r).length === 0,
          );
          list = extractResultList(result);
        } catch (e: unknown) {
          log(`[getAlbumInfo] ${source.name} 多次尝试仍空/异常: ${pluginErrorText(e)}`);
        }
        if (list.length > 0) {
          list.forEach((item) => {
            resetMediaItem(item, source.name);
          });
          return toPluginSearchResults(list, source);
        }
      }
      if (page === 1) {
        const albumName = String(albumItem.title || albumItem.name || albumItem.album || '');
        if (albumName) {
          catalogLog(`[${source.name}] getAlbumInfo 重试仍为空，回退搜索 "${albumName}"`);
          return this.searchMusic(source, albumName, 1);
        }
      }
      return [];
    } catch (e: unknown) {
      log(`[getAlbumSongs] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async getPlaylistDetail(source: PluginSource, sheetItem: PluginRawItem, page: number = 1): Promise<{ list: PluginSearchResult[]; isEnd?: boolean }> {
    const inst = await this._ensureInstance(source);
    if (!inst) return { list: [] };

    if (sheetItem?._isTopList) {
      const list = await this.getTopListDetail(source, sheetItem, page);
      return { list, isEnd: list.length === 0 };
    }

    const fetchDetail = async (): Promise<unknown> => {
      if (typeof inst.getMusicSheetInfo !== 'function') return {};
      return (await inst.getMusicSheetInfo(sheetItem, page)) ?? {};
    };

    const sheetLabel = `[${source.name}] getMusicSheetInfo sheet="${sheetItem?.title || sheetItem?.name || ''}"`;

    let list: PluginRawItem[] = [];
    let isEnd: boolean | undefined;
    try {
      const raw = await retryWithBackoff(
        sheetLabel,
        fetchDetail,
        (r) => extractResultList(r).length === 0,
      );
      list = extractResultList(raw);
      isEnd = extractIsEnd(raw);
    } catch (e: unknown) {
      log(`[getPlaylistDetail] ${source.name} getMusicSheetInfo 多次尝试仍空/异常: ${pluginErrorText(e)}`);
      list = [];
    }

    if (list.length > 0) {
      list.forEach((item) => { resetMediaItem(item, source.name); });
      return {
        list: await toPluginSearchResults(list, source),
        isEnd,
      };
    }

    if (page === 1) {
      const sheetName = String(sheetItem.title || sheetItem.name || '');
      if (sheetName) {
        catalogLog(`${sheetLabel} 重试仍为空，回退搜索 "${sheetName}"`);
        return { list: await this.searchMusic(source, sheetName, 1), isEnd: true };
      }
    }
    return { list: [], isEnd: true };
  }

  async getBilibiliDetail(source: PluginSource, item: PluginRawItem, page: number = 1): Promise<{ list: PluginSearchResult[]; isEnd?: boolean }> {
    const inst = await this._ensureInstance(source);
    if (!inst) return { list: [] };

    const label = `[${source.name}] BilibiliDetail item="${item?.title || item?.name || ''}"`;

    const mapList = (list: PluginRawItem[]) => {
      list.forEach((it) => { resetMediaItem(it, source.name); });
      return toPluginSearchResults(list, source);
    };

    if (typeof inst.getAlbumInfo === 'function') {
      const getAlbumInfo = inst.getAlbumInfo;
      try {
        const result = await retryWithBackoff(
          `${label} 按专辑`,
          () => getAlbumInfo(item, page),
          (r) => extractResultList(r).length === 0,
        );
        const list = extractResultList(result);
        if (list.length > 0) return { list: await mapList(list), isEnd: extractIsEnd(result) };
      } catch (e: unknown) {
        log(`[BilibiliDetail] ${source.name} getAlbumInfo 失败: ${pluginErrorText(e)}`);
      }
    }

    if (typeof inst.getMusicSheetInfo === 'function') {
      const getMusicSheetInfo = inst.getMusicSheetInfo;
      try {
        const result = await retryWithBackoff(
          `${label} 按歌单`,
          () => getMusicSheetInfo(item, page),
          (r) => extractResultList(r).length === 0,
        );
        const list = extractResultList(result);
        if (list.length > 0) return { list: await mapList(list), isEnd: extractIsEnd(result) };
      } catch (e: unknown) {
        log(`[BilibiliDetail] ${source.name} getMusicSheetInfo 失败: ${pluginErrorText(e)}`);
      }
    }

    if (page === 1) {
      const name = String(item.title || item.name || item.album || '');
      if (name) {
        catalogLog(`${label} 按专辑/歌单均空，回退搜索 "${name}"`);
        return { list: await this.searchMusic(source, name, 1), isEnd: true };
      }
    }
    return { list: [], isEnd: true };
  }

  async getBilibiliArtistWorks(
    source: PluginSource,
    artistItem: PluginRawItem,
    page: number = 1,
    type: 'music' | 'album' = 'music',
  ): Promise<PluginSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    if (typeof inst.getArtistWorks === 'function') {
      const getArtistWorks = inst.getArtistWorks;
      try {
        const result = await getArtistWorks(artistItem, page, type);
        const list = extractResultList(result);
        if (list.length > 0) {
          list.forEach((item) => {
            resetMediaItem(item, source.name);
          });
          return toPluginSearchResults(list, source);
        }
        catalogLog(`[${source.name}] BilibiliArtistWorks(${type}) 空间列表为空(疑似风控)`);
      } catch (e: unknown) {
        log(`[BilibiliArtistWorks] ${source.name} 失败: ${pluginErrorText(e)}`);
      }
    }

    if (type === 'music') {
      const artistName = String(artistItem?.name || artistItem?.artist || '');
      if (artistName) {
        catalogLog(`[${source.name}] BilibiliArtistWorks 回退搜索 "${artistName}"`);
        return this.searchMusic(source, artistName, page);
      }
    }
    return [];
  }

  async getArtistWorks(source: PluginSource, artistItem: PluginRawItem, page: number = 1, type: string = 'music'): Promise<PluginSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.getArtistWorks === 'function') {
        const getArtistWorks = inst.getArtistWorks;
        const worksLabel = `[${source.name}] getArtistWorks(${type}) artist="${artistItem?.name || artistItem?.artist || ''}"`;
        let list: PluginRawItem[] = [];
        try {
          const result = await retryWithBackoff(
            worksLabel,
            () => getArtistWorks(artistItem, page, type),
            (r) => extractResultList(r).length === 0,
          );
          list = extractResultList(result);
        } catch (e: unknown) {
          log(`[getArtistWorks] ${source.name} 多次尝试仍空/异常: ${pluginErrorText(e)}`);
        }
        if (list.length > 0) {
          list.forEach((item) => {
            resetMediaItem(item, source.name);
          });
          return toPluginSearchResults(list, source);
        }
      }
      if (page === 1) {
        const artistName = String(artistItem.name || artistItem.artist || '');
        if (artistName) {
          catalogLog(`[${source.name}] getArtistWorks 重试仍为空，回退搜索 "${artistName}"`);
          return this.searchMusic(source, artistName, 1);
        }
      }
      return [];
    } catch (e: unknown) {
      log(`[getArtistWorks] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async getArtistInfo(source: PluginSource, artistItem: PluginRawItem): Promise<unknown> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    try {
      if (typeof inst.getArtistInfo !== 'function') return null;
      return (await inst.getArtistInfo(artistItem)?.catch(() => null)) || null;
    } catch {
      return null;
    }
  }

  // ==================== 榜单 ====================

  async getTopLists(source: PluginSource): Promise<PluginPlaylistSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.getTopLists !== 'function') return [];
      const result: unknown = (await inst.getTopLists()) ?? [];
      const topLists = Array.isArray(result) ? result : (asRawRecord(result)?.data || []);
      return await flattenTopListCategories(topLists, source);
    } catch (e: unknown) {
      log(`[getTopLists] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async getTopListDetail(source: PluginSource, topListItem: PluginRawItem, page: number = 1): Promise<PluginSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.getTopListDetail !== 'function') return [];
      const result = (await inst.getTopListDetail(topListItem, page)) ?? {};
      const list = extractResultList(result);
      if (list.length > 0) {
        list.forEach((item) => {
          resetMediaItem(item, source.name);
        });
        return toPluginSearchResults(list, source);
      }
      return [];
    } catch (e: unknown) {
      log(`[getTopListDetail] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  // ==================== 推荐歌单 ====================

  async getRecommendSheetTags(source: PluginSource): Promise<unknown> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    try {
      if (typeof inst.getRecommendSheetTags !== 'function') return null;
      return (await inst.getRecommendSheetTags()?.catch(() => null)) || null;
    } catch {
      return null;
    }
  }

  async getRecommendSheetsByTag(source: PluginSource, tag: PluginRawItem | null, page: number = 1): Promise<PluginPlaylistSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.getRecommendSheetsByTag !== 'function') return [];
      const result = (await inst.getRecommendSheetsByTag(tag, page)) ?? {};
      const list = extractResultList(result);
      const covers = await extractCoverUrls(list);
      return list.map((item: PluginRawItem, i: number) => {
        resetMediaItem(item, source.name);
        const id = String(item.id || item.sheetId || '');
        return {
          id,
          title: stripHtmlTags(item.title || item.name || ''),
          coverUrl: covers[i] || '',
          playCount: item.playCount || undefined,
          trackCount: item.trackCount || undefined,
          platform: item.platform || source.name,
          platformId: id,
          pluginId: source.id,
          rawData: item,
        };
      });
    } catch (e: unknown) {
      log(`[getRecommendSheetsByTag] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  // ==================== 导入 ====================

  async importMusicSheet(source: PluginSource, urlLike: string): Promise<PluginSearchResult[]> {
    const inst = await this._ensureInstance(source);
    if (!inst) return [];

    try {
      if (typeof inst.importMusicSheet !== 'function') return [];
      const result: unknown = (await inst.importMusicSheet(urlLike)) ?? [];
      const list: PluginRawItem[] = Array.isArray(result)
        ? (result as PluginRawItem[])
        : ((result as { data?: PluginRawItem[] })?.data || []);
      list.forEach((item) => {
        resetMediaItem(item, source.name);
      });
      return toPluginSearchResults(list, source);
    } catch (e: unknown) {
      log(`[importMusicSheet] ${source.name} 失败: ${pluginErrorText(e)}`);
      return [];
    }
  }

  async importMusicItem(source: PluginSource, urlLike: string): Promise<PluginSearchResult | null> {
    const inst = await this._ensureInstance(source);
    if (!inst) return null;

    try {
      if (typeof inst.importMusicItem !== 'function') return null;
      const result: unknown = (await inst.importMusicItem(urlLike)) ?? null;
      if (!result) return null;
      resetMediaItem(result, source.name);
      return await toPluginSearchResult(result, source);
    } catch (e: unknown) {
      log(`[importMusicItem] ${source.name} 失败: ${pluginErrorText(e)}`);
      return null;
    }
  }
}