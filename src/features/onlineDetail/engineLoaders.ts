import type { Ref } from 'vue';
import type { PluginSource, PluginSearchResult } from '../../types';
import { useLibraryStore } from '../../stores/library';
import { syncPayloadToSong } from '../../services/domain/playlistSync';
import {
  pluginGetArtistWorks,
  pluginGetArtistAlbums,
  pluginGetAlbumSongs,
  pluginGetPlaylistDetail,
  pluginGetPlaylistDetailWithEnd,
  pluginAlbumSearch,
} from '../../services/domain/pluginEngine';
import {
  lxSearch,
  lxGetAlbumSongs,
  lxGetPlaylistTracks,
  lxCatalogSearch,
  type LxSourceId,
  type LxSearchResultItem,
  type LxAlbumSearchResult,
} from '../../services/domain/lxMusicSdk';
import { lxToplistFetchTracks } from '../../services/domain/lxToplist';
import { errorText } from '../../services/tauri/invoke';
import type { ArtistTabId } from '../../utils/artistTabsOrder';
import { deriveAlbumsFromMfSongs } from './songMappers';
import type { OnlineDetailAlbumRow, OnlineDetailSongRow } from '../../stores/onlineDetailRows';
import type { OnlineDetailRawData } from '../../stores/onlineDetail';
import type { SyncSongPayload } from '../../services/domain/playlistSyncTypes';

interface OnlineDetailContextLike {
  type: string;
  title: string;
  rawData?: OnlineDetailRawData;
  platformId?: string;
  pluginSource?: PluginSource;
  lxSourceId?: string;
}

interface UseOnlineDetailEngineLoadersOptions {
  songs: Ref<OnlineDetailSongRow[]>;
  albums: Ref<OnlineDetailAlbumRow[]>;
  artistActiveTab: Ref<ArtistTabId>;
  loading: Ref<boolean>;
  hasInitialLoad: Ref<boolean>;
  getCtx: () => OnlineDetailContextLike | null;
  detailType: () => string;
  isLxEngine: () => boolean;
  isUserMode: () => boolean;
  title: () => string;
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void;
  /** 收藏歌单本地缓存恢复（缓存优先、在线失败兜底） */
  restoreSheetCache: () => boolean;
  persistSheetCache: () => void;
  /** 封面/元数据兜底（coverBackfill 提供，容器切换时统一作废） */
  fetchMissingMfCovers: (afterBatch?: Promise<void>) => Promise<void>;
  backfillMfTrackMeta: (onBatchReady?: () => void) => Promise<void>;
  fetchMissingLxCovers: () => Promise<void>;
}

/**
 * 在线详情的引擎数据加载：MF/LX 分引擎按容器类型（歌手/专辑/歌单/榜单）分页拉取，
 * 收尾统一触发封面/元数据兜底。
 */
export function useOnlineDetailEngineLoaders(options: UseOnlineDetailEngineLoadersOptions) {
  const {
    songs,
    albums,
    artistActiveTab,
    loading,
    hasInitialLoad,
    getCtx,
    detailType,
    isLxEngine,
    isUserMode,
    title,
    showToast,
    restoreSheetCache,
    persistSheetCache,
    fetchMissingMfCovers,
    backfillMfTrackMeta,
    fetchMissingLxCovers,
  } = options;
  const libraryStore = useLibraryStore();

  let loadVersion = 0;

  async function loadData(page = 1) {
    if (!getCtx()) return;
    if (isUserMode()) return;
    const version = ++loadVersion;
    // 缓存优先：先展示上次结果，随后的在线拉取失败时列表仍有内容兜底
    if (page === 1) restoreSheetCache();
    loading.value = true;
    try {
      const c = getCtx();
      const userPlSongs = c?.rawData?.userPlaylistSongs;
      if (detailType() === 'playlist' && Array.isArray(userPlSongs)) {
        if (version !== loadVersion) return;
        const rows: unknown[] = page === 1 ? userPlSongs : [...songs.value, ...userPlSongs];
        const restored = rows.map((row) => syncPayloadToSong(row as SyncSongPayload));
        songs.value = restored;
        const lookup = libraryStore.songLookup;
        restored.forEach(song => {
          if (!lookup.has(song.path) && song.path) {
            libraryStore.setExtraSong(song);
          }
        });
      } else if (isLxEngine() && c?.lxSourceId) {
        await loadLxData(page, version);
      } else {
        await loadMfData(page, version);
      }
    } catch (e: unknown) {
      showToast(`加载失败: ${errorText(e)}`, 'error');
    } finally {
      if (version === loadVersion) {
        loading.value = false;
      }
      hasInitialLoad.value = true;
    }

    const c = getCtx();
    if (c?.rawData?.userPlaylistSongs && detailType() === 'playlist') return;
    if (version !== loadVersion) return;
    if (isLxEngine()) {
      if (songs.value.some((row) => !(row as LxSearchResultItem).img)) {
        void fetchMissingLxCovers();
      }
    } else {
      let signalBatchReady: (() => void) | null = null;
      const batchReady = new Promise<void>(resolve => { signalBatchReady = resolve; });
      void backfillMfTrackMeta(() => signalBatchReady?.());
      if (songs.value.some((row) => {
        const s = row as PluginSearchResult;
        return !s.coverUrl || !s.duration;
      })) {
        void fetchMissingMfCovers(batchReady);
      }
    }
  }

  // ==================== LX (落雪) 引擎数据加载 ====================

  async function loadLxData(page: number, version: number) {
    const c = getCtx();
    if (!c?.lxSourceId) return;
    const source = c.lxSourceId as LxSourceId;
    const { type } = c;
    const rawData = c.rawData ?? {};

    if (type === 'artist') {
      if (artistActiveTab.value === 'songs') {
        const result = await lxSearch(source, title(), page);
        if (version !== loadVersion) return;
        if (page === 1) songs.value = result.list;
        else songs.value = [...songs.value, ...result.list];
      } else if (artistActiveTab.value === 'albums') {
        const albumResults = await lxCatalogSearch(source, title(), 'album', page) as LxAlbumSearchResult[];
        if (version !== loadVersion) return;
        if (page === 1) albums.value = albumResults;
        else albums.value = [...albums.value, ...albumResults] as OnlineDetailAlbumRow[];
      }
    } else if (type === 'album') {
      let results = await lxGetAlbumSongs(source, rawData, page);
      if (results.length === 0 && page === 1) {
        console.warn(`[OnlineDetail] LX album direct API empty, falling back to search for "${title()}"`);
        const albumNameNorm = title().trim().toLowerCase();
        const searchResult = await lxSearch(source, title(), page);
        results = searchResult.list.filter((s: LxSearchResultItem) => {
          const songAlbumNorm = (s.albumName || '').trim().toLowerCase();
          return songAlbumNorm === albumNameNorm || songAlbumNorm.includes(albumNameNorm) || albumNameNorm.includes(songAlbumNorm);
        });
        if (results.length === 0) {
          results = searchResult.list;
        }
      }
      if (version !== loadVersion) return;
      if (page === 1) songs.value = results;
      else songs.value = [...songs.value, ...results];
    } else if (type === 'playlist') {
      // lx 榜单（lx_toplist 兜底模块）：条目与 lx_search 结果同构，播放链路复用
      if (rawData?._isTopList) {
        const lxSource = String(rawData?._lxSource || rawData?.source || source);
        const toplistId = String(rawData?.id ?? c?.platformId ?? '');
        if (toplistId) {
          if (page === 1) {
            let allTracks: LxSearchResultItem[] = [];
            let currentPage = 1;
            const MAX_PAGES = 50;
            while (currentPage <= MAX_PAGES) {
              const { list, isEnd } = await lxToplistFetchTracks(lxSource, toplistId, currentPage);
              if (version !== loadVersion) return;
              if (list.length === 0) break;
              allTracks = [...allTracks, ...list];
              if (isEnd) break;
              currentPage++;
            }
            songs.value = allTracks;
          } else {
            const { list } = await lxToplistFetchTracks(lxSource, toplistId, page);
            if (version !== loadVersion) return;
            songs.value = [...songs.value, ...list];
          }
          persistSheetCache();
        }
        return;
      }
      if (page === 1) {
        let allTracks: LxSearchResultItem[] = [];
        let currentPage = 1;
        const MAX_PAGES = 50;
        while (currentPage <= MAX_PAGES) {
          const { list, isEnd } = await lxGetPlaylistTracks(source, rawData, currentPage);
          if (version !== loadVersion) return;
          if (list.length === 0) break;
          allTracks = [...allTracks, ...list];
          if (isEnd) break;
          currentPage++;
        }
        songs.value = allTracks;
      } else {
        const { list } = await lxGetPlaylistTracks(source, rawData, page);
        if (version !== loadVersion) return;
        songs.value = [...songs.value, ...list];
      }
      if (songs.value.length === 0 && page === 1) {
        console.warn(`[OnlineDetail] LX playlist direct API empty, falling back to search for "${title()}"`);
        const searchResult = await lxSearch(source, title(), page);
        if (version !== loadVersion) return;
        songs.value = searchResult.list;
      }
      persistSheetCache();
    }
  }

  // ==================== MusicFree 引擎数据加载 ====================

  async function loadMfData(page: number, version: number) {
    const c = getCtx();
    if (!c) return;
    const { type, pluginSource } = c;
    if (!pluginSource) return;
    const rawData = c.rawData ?? {};

    if (type === 'artist') {
      if (artistActiveTab.value === 'songs') {
        const results = await pluginGetArtistWorks(pluginSource, rawData, page);
        if (version !== loadVersion) return;
        if (page === 1) songs.value = results;
        else songs.value = [...songs.value, ...results];
      } else if (artistActiveTab.value === 'albums') {
        let albumResults = await pluginGetArtistAlbums(pluginSource, rawData, page);
        if (albumResults.length === 0 && page === 1) {
          console.warn(`[OnlineDetail] MF getArtistWorks('album') empty, trying pluginAlbumSearch for "${title()}"`);
          albumResults = await pluginAlbumSearch(pluginSource, title(), page);
        }
        if (albumResults.length === 0 && page === 1) {
          console.warn(`[OnlineDetail] MF pluginAlbumSearch empty, deriving albums from songs for "${title()}"`);
          const songResults = await pluginGetArtistWorks(pluginSource, rawData, page);
          albumResults = deriveAlbumsFromMfSongs(songResults);
        }
        if (version !== loadVersion) return;
        if (page === 1) albums.value = albumResults;
        else albums.value = [...albums.value, ...albumResults] as OnlineDetailAlbumRow[];
      }
    } else if (type === 'album') {
      const results = await pluginGetAlbumSongs(pluginSource, rawData, page);
      if (version !== loadVersion) return;
      if (page === 1) songs.value = results;
      else songs.value = [...songs.value, ...results];
    } else if (type === 'playlist') {
      if (page === 1) {
        let allSongs: PluginSearchResult[] = [];
        let currentPage = 1;
        const MAX_PAGES = 50;
        while (currentPage <= MAX_PAGES) {
          const { songs: pageSongs, isEnd } = await pluginGetPlaylistDetailWithEnd(pluginSource, rawData, currentPage);
          if (version !== loadVersion) return;
          if (pageSongs.length === 0) break;
          allSongs = [...allSongs, ...pageSongs];
          if (isEnd) break;
          currentPage++;
        }
        songs.value = allSongs;
      } else {
        const results = await pluginGetPlaylistDetail(pluginSource, rawData, page);
        if (version !== loadVersion) return;
        songs.value = [...songs.value, ...results];
      }
      persistSheetCache();
    }
  }

  const cancelDataLoads = () => {
    loadVersion += 1;
  };

  return {
    loadData,
    cancelDataLoads,
  };
}
