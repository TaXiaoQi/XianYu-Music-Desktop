<script setup lang="ts">
import { defineAsyncComponent, ref, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft } from 'lucide-vue-next';

import type { Song, PluginSearchResult } from '../types';
import {
  useOnlineDetailStore,
  openOnlineDetail,
  type OnlineDetailType,
  type OnlineDetailStateCache,
} from '../features/onlineDetail/store';
import {
  buildOnlineCollectionKey,
  buildSheetCacheKey,
  resolveOnlineCollectionPlatformId,
  type FavoriteCollectionEntry,
} from '../features/collections/store';
import { localStore } from '../services/storage/localStore';
import { usePlaybackController } from '../features/playback/usePlaybackController';
import { useAddToPlaylistDialog } from '../features/collections/addToPlaylistDialog';
import { useLibraryStore } from '../features/library/store';
import { useAuthStore } from '../features/auth/store';
import { useToast } from '../composables/toast';
import { launchFlyingCover } from '../composables/useFlyingCover';
import { useHomeNavigation } from '../composables/useHomeNavigation';
import { showLoginRequiredDialog } from '../composables/useBanDialog';
import { downloadFavorites as downloadUserFavorites } from '../services/domain/favoritesSync';
import { fileSyncDownload as downloadUserPlaylists, firstRemoteSongCover } from '../services/domain/playlistSync';
import { getCiyuanxiId } from '../services/domain/playlistSync';
import { getDisplayCoverUrl } from '../utils/coverProxy';
import { pluginGetArtistInfo } from '../services/domain/pluginEngine';
import { getStoredPlugins, pluginsVersion } from '../services/domain/pluginEngine';
import { cacheLxSong } from '../services/domain/lxSongCache';
import { cacheLxSongInfo } from '../services/domain/lxLyricFetcher';
import { parseIntervalToSeconds } from '../utils/remoteSong';
import { errorText } from '../services/tauri/invoke';
import type { LxSearchResultItem } from '../services/domain/lxMusicSdk';

import ArtistDetailHeader from '../components/headers/ArtistDetailHeader.vue';
import AlbumDetailHeader from '../components/headers/AlbumDetailHeader.vue';
import DetailHeader from '../components/headers/DetailHeader.vue';
import SongContextMenu from '../components/overlays/SongContextMenu.vue';
import { type ArtistTabId } from '../utils/artistTabsOrder';
import { useSongContextActions } from '../composables/useSongContextActions';
import {
  createOnlineDetailSongMappers,
} from '../features/onlineDetail/songMappers';
import {
  useOnlineDetailCoverBackfill,
} from '../features/onlineDetail/coverBackfill';
import {
  useOnlineDetailEngineLoaders,
} from '../features/onlineDetail/engineLoaders';
import {
  useOnlineDetailDrilldown,
} from '../features/onlineDetail/drilldown';
import type {
  OnlineDetailAlbumRow,
  OnlineDetailGridItem,
  OnlineDetailSongRow,
  UserPlaylistSnapshot,
} from '../features/onlineDetail/onlineDetailRows';

const SongTable = defineAsyncComponent(() => import('../components/song-list/SongTable.vue'));

const route = useRoute();
const router = useRouter();
const { showToast } = useToast();
const { playSong, clearQueue, addSongsToQueue } = usePlaybackController();
const { openAddToPlaylistDialog } = useAddToPlaylistDialog();
const libraryStore = useLibraryStore();
const authStore = useAuthStore();
const onlineDetailStore = useOnlineDetailStore();
const { openHomeArtist, openHomeAlbum } = useHomeNavigation(router);

const detailType = computed<OnlineDetailType>(() =>
  onlineDetailStore.currentDetail?.context.type
  ?? (route.query.type as OnlineDetailType)
  ?? 'artist',
);
const ctx = computed(() => onlineDetailStore.currentDetail?.context ?? null);

const loading = ref(false);
const hasInitialLoad = ref(false);
const detailScrollRef = ref<HTMLElement | null>(null);
const detailMemoryKey = computed(() => {
  const c = ctx.value;
  if (!c) return '';
  const engine = c.engineType === 'lx'
    ? `lx:${c.lxSourceId ?? ''}`
    : `mf:${c.pluginSource?.id ?? ''}`;
  return `${engine}::${resolveOnlineCollectionPlatformId(c) || c.title || ''}`;
});
const navToken = computed(() => String(route.query.d ?? ''));
const songs = ref<OnlineDetailSongRow[]>([]);

// 收藏歌单的本地缓存（缓存优先、后台刷新；离线/音源挂时兜底）
const sheetCacheKey = computed(() =>
  detailType.value === 'playlist' && ctx.value
    ? buildSheetCacheKey(ctx.value)
    : '',
);
const persistSheetCache = () => {
  const key = sheetCacheKey.value;
  if (!key || songs.value.length === 0) return;
  localStore.setJson(key, { savedAt: Date.now(), songs: songs.value });
};
const restoreSheetCache = () => {
  const key = sheetCacheKey.value;
  if (!key || songs.value.length > 0) return false;
  const cached = localStore.getJson<{ songs?: OnlineDetailSongRow[] }>(key);
  const list = cached?.songs;
  if (!Array.isArray(list) || list.length === 0) return false;
  songs.value = list;
  hasInitialLoad.value = true;
  return true;
};

let pendingScrollTop: number | null = null;
let scrollApplyToken = 0;

const cancelPendingScroll = () => {
  pendingScrollTop = null;
  scrollApplyToken += 1;
};

const handleDetailEnter = () => {
  const isStateless = detailType.value === 'album' || detailType.value === 'playlist';
  const target = isStateless ? 0 : pendingScrollTop;
  if (target === null) return;
  const token = ++scrollApplyToken;
  let attempts = 0;
  const step = () => {
    const el = detailScrollRef.value;
    if (token !== scrollApplyToken || !el) return;
    if (el.scrollTop === target) {
      pendingScrollTop = null;
      return;
    }
    el.scrollTop = target;
    el.dispatchEvent(new Event('scroll'));
    if (Math.abs(el.scrollTop - target) < 2 || attempts >= 120) {
      pendingScrollTop = null;
      return;
    }
    attempts += 1;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
};
const albums = ref<OnlineDetailAlbumRow[]>([]);
const isBatchMode = ref(false);
const selectedPaths = ref<Set<string>>(new Set());
const artistActiveTab = ref<ArtistTabId>('songs');
let restoringArtistState = false;

const {
  showContextMenu,
  contextMenuX,
  contextMenuY,
  contextMenuTargetSong,
  contextMenuResolvedPath,
  contextMenuIsOnlineSearch,
  handleContextMenu: handleMySongContextMenu,
} = useSongContextActions({ isBatchMode });

const title = computed(() => ctx.value?.title || '');
const subtitle = computed(() => ctx.value?.subtitle || '');
const coverUrl = computed(() => ctx.value?.coverUrl || '');
const artistDescription = computed(() => ctx.value?.description || '');
const isLxEngine = computed(() => ctx.value?.engineType === 'lx');

const artistDetailText = computed(() => {
  if (detailType.value !== 'artist') return '';
  const c = ctx.value;
  if (!c) return '';
  const explicit = (c.description || '').trim();
  if (explicit) return explicit;
  const rd = c.rawData;
  if (rd && typeof rd === 'object') {
    return (
      rd.artistDesc || rd.artist_intro || rd.intro || rd.briefDesc
      || rd.description || rd.desc || ''
    ).trim();
  }
  return '';
});
const artistDetailAvailable = computed(() => artistDetailText.value.length > 0);

watch(artistDetailAvailable, (available) => {
  if (!available && artistActiveTab.value === 'details') {
    artistActiveTab.value = 'songs';
  }
});

const isUserMode = computed(() => detailType.value === 'user');

// 装有启用的音源插件时，在线详情页不展示「本地」来源标签（与搜索页同语义）；
// pluginsVersion 仅作响应式依赖，插件装卸即时刷新
const hasEnabledPlugin = computed(() => {
  void pluginsVersion.value;
  return getStoredPlugins().some((p) => p.enabled);
});

const collectionFavoriteEntry = computed<FavoriteCollectionEntry | null>(() => {
  const c = ctx.value;
  if (!c || isUserMode.value) return null;
  if (c.origin === 'toplist') return null;
  if (detailType.value !== 'playlist' && detailType.value !== 'album') return null;

  const kind = detailType.value;
  const platformId = resolveOnlineCollectionPlatformId(c);
  if (!platformId) return null;

  return {
    key: buildOnlineCollectionKey({ ...c, type: kind }, platformId),
    type: kind,
    title: c.title,
    subtitle: c.subtitle,
    coverUrl: c.coverUrl || '',
    favoritedAt: 0,
    onlineContext: { ...c },
  };
});

const targetUsername = computed(() => {
  const raw = ctx.value?.rawData;
  if (!raw) return '';
  if (typeof raw.ciyuanxi_id === 'string' && raw.ciyuanxi_id) return raw.ciyuanxi_id;
  return typeof raw.username === 'string' ? raw.username : '';
});

const viewedFavorites = ref<Song[]>([]);

const viewedPlaylists = ref<UserPlaylistSnapshot[]>([]);

const userModeLoading = ref(false);

const viewedUserId = computed(() => targetUsername.value || getCiyuanxiId());

const userPlaylists = computed(() => viewedPlaylists.value);

const userPlaylistItems = computed(() =>
  userPlaylists.value.map(playlist => ({
    id: playlist.id,
    name: playlist.name,
    count: Array.isArray(playlist.songs) ? playlist.songs.length : 0,
    cover: playlist.cloudCoverUrl || firstRemoteSongCover(playlist.songs) || '',
  })),
);

const gridItems = computed<OnlineDetailGridItem[]>(() => (isUserMode.value ? userPlaylistItems.value : albums.value as OnlineDetailGridItem[]));

const gridCoverDisplayMap = ref(new Map<string, string>());
function getGridItemCover(item: OnlineDetailGridItem): string {
  const url = isUserMode.value ? (item.cover || '') : (item.coverUrl || '');
  if (!url) return '';
  const cached = gridCoverDisplayMap.value.get(url);
  if (cached) return cached;
  return getDisplayCoverUrl(url, (dataUrl) => {
    gridCoverDisplayMap.value = new Map(gridCoverDisplayMap.value).set(url, dataUrl);
  });
}

const userModeSongs = computed<Song[]>(() => viewedFavorites.value);

async function loadUserModeData() {
  const userId = viewedUserId.value;
  if (!userId) {
    hasInitialLoad.value = true;
    return;
  }
  if (userModeLoading.value) return;

  if (!authStore.isLoggedIn) {
    hasInitialLoad.value = true;
    void showLoginRequiredDialog().then((goLogin) => {
      if (goLogin) router.push({ name: 'Auth' });
    });
    return;
  }

  userModeLoading.value = true;
  try {
    const [favorites, playlistsData] = await Promise.all([
      downloadUserFavorites(userId),
      downloadUserPlaylists(userId).catch(() => null),
    ]);
    viewedFavorites.value = [...favorites].reverse();
    viewedPlaylists.value = (playlistsData?.playlists ?? []).map(p => ({
      id: String(p.id ?? ''),
      name: p.name ?? '未知歌单',
      cloudCoverUrl: p.cloudCoverUrl || '',
      songs: p.songs ?? [],
    }));
    favorites.forEach(song => {
      const lookup = libraryStore.songLookup;
      if (!lookup.has(song.path) && song.path) {
        libraryStore.setExtraSong(song);
      }
    });
  } catch (e) {
    const msg = errorText(e);
    showToast(`无法加载用户数据：${msg}`, 'error');
  } finally {
    userModeLoading.value = false;
    hasInitialLoad.value = true;
  }
}

const songMappers = createOnlineDetailSongMappers({
  isAlbumType: () => detailType.value === 'album',
  albumTitle: () => title.value,
});
const { mfResultToSong, lxResultToSong } = songMappers;

const songList = computed<Song[]>(() => {
  if (detailType.value === 'playlist' && ctx.value?.rawData?.userPlaylistSongs) {
    return songs.value as Song[];
  }
  return isLxEngine.value
    ? songs.value.map((item) => lxResultToSong(item as LxSearchResultItem))
    : songs.value.map((item) => mfResultToSong(item as PluginSearchResult));
});

const currentSongs = computed<Song[]>(() =>
  isUserMode.value ? userModeSongs.value : songList.value,
);

// 列表渲染不做外层分页：全量数据交给 SongTable 内部分段渲染（滚动追加，单批下限 20 行）

const coverBackfill = useOnlineDetailCoverBackfill({
  songs,
  getCtx: () => ctx.value,
});
const {
  fetchMissingMfCovers,
  backfillMfTrackMeta,
  fetchMissingLxCovers,
  cancelCoverFetches,
} = coverBackfill;

const { loadData, cancelDataLoads } = useOnlineDetailEngineLoaders({
  songs,
  albums,
  artistActiveTab,
  loading,
  hasInitialLoad,
  getCtx: () => ctx.value,
  detailType: () => detailType.value,
  isLxEngine: () => isLxEngine.value,
  isUserMode: () => isUserMode.value,
  title: () => title.value,
  showToast,
  restoreSheetCache,
  persistSheetCache,
  fetchMissingMfCovers,
  backfillMfTrackMeta,
  fetchMissingLxCovers,
});

const {
  handleOnlineViewArtist,
  handleOnlineViewAlbum,
  handleAlbumClick,
  handleUserPlaylistClick,
} = useOnlineDetailDrilldown({
  getCtx: () => ctx.value,
  isUserMode: () => isUserMode.value,
  isLxEngine: () => isLxEngine.value,
  showToast,
  pushDetail: (context) => pushDetail(context),
  openHomeArtist,
  openHomeAlbum,
  viewedPlaylists,
});

async function handlePlayAll() {
  if (!ctx.value || currentSongs.value.length === 0) {
    showToast('暂无可播放的歌曲', 'info');
    return;
  }

  try {
    const firstSong = currentSongs.value[0];

    if (isLxEngine.value) {
      for (const song of currentSongs.value) {
        const lxItem = song.rawData as LxSearchResultItem | undefined;
        if (!lxItem) continue;
        cacheLxSong(lxItem);
        const dur = parseIntervalToSeconds(lxItem.interval);
        cacheLxSongInfo(lxItem.source, lxItem.songmid, {
          songmid: lxItem.songmid,
          hash: lxItem.hash,
          name: lxItem.name,
          singer: lxItem.singer,
          albumName: lxItem.albumName,
          interval: lxItem.interval,
          _interval: dur > 0 ? Math.round(dur) : undefined,
          songId: lxItem.songId,
          strMediaMid: lxItem.strMediaMid,
          albumMid: lxItem.albumMid,
          albumId: lxItem.albumId,
          copyrightId: lxItem.copyrightId,
          source: lxItem.source,
        });
      }
    }

    launchFlyingCover(firstSong.path, firstSong.cover_thumb_path || '');

    await clearQueue();
    addSongsToQueue(currentSongs.value);

    await playSong(firstSong, { preserveQueue: true });
  } catch (e: unknown) {
    showToast(`播放失败: ${errorText(e)}`, 'error');
  }
}

function handleAddToPlaylist() {
  if (currentSongs.value.length === 0) {
    showToast('暂无可收藏的歌曲', 'info');
    return;
  }

  for (const song of currentSongs.value) {
    libraryStore.setExtraSong(song);
  }

  const songPaths = currentSongs.value.map(s => s.path);
  openAddToPlaylistDialog(songPaths, { songs: currentSongs.value });
}

function handleSelectAll() {
  // 去重后判定：列表含重复 path 时 size（唯一）永不等于行数，全选会卡死
  const allPaths = Array.from(new Set(currentSongs.value.map(s => s.path).filter(Boolean)));
  if (allPaths.length > 0 && allPaths.every(p => selectedPaths.value.has(p))) {
    selectedPaths.value = new Set();
  } else {
    selectedPaths.value = new Set(allPaths);
  }
}

const handlePlaySong = (song: Song) => {
  void playSong(song, { insertAfterCurrent: true });
};

function handleContextMenuAddToPlaylist() {
  const song = contextMenuTargetSong.value;
  if (!song) return;
  libraryStore.setExtraSong(song);
  openAddToPlaylistDialog([song.path], { songs: [song] });
}

function resetTransientUiState() {
  cancelPendingTasks();
  isBatchMode.value = false;
  selectedPaths.value = new Set();
}

let lastHandledNavToken = 0;

function pushDetail(context: Parameters<typeof openOnlineDetail>[0]) {
  const inFlow = router.currentRoute.value.path === '/online-detail';
  const isStateful = ctx.value?.type === 'artist' || ctx.value?.type === 'user';
  const d = openOnlineDetail(context, isStateful ? captureState() : undefined);
  if (inFlow) {
    lastHandledNavToken = d;
    resetTransientUiState();
    loadFrameFresh(context.type);
  }
}

function captureState(): OnlineDetailStateCache {
  const state: OnlineDetailStateCache = {
    songs: songs.value,
    albums: albums.value,
    activeTab: artistActiveTab.value,
    scrollTop: detailScrollRef.value?.scrollTop || 0,
  };
  if (isUserMode.value) {
    state.userFavorites = viewedFavorites.value;
    state.userPlaylists = viewedPlaylists.value;
  }
  return state;
}

function handleBack() {
  if (onlineDetailStore.canPopDetail()) {
    const frame = onlineDetailStore.popDetail();
    if (frame) {
      lastHandledNavToken = frame.d;
      resetTransientUiState();
      if (frame.state && (frame.context.type === 'artist' || frame.context.type === 'user')) {
        restoreFrame(frame.state);
      } else {
        loadFrameFresh(frame.context.type);
      }
      void router.replace({
        path: '/online-detail',
        query: { type: frame.context.type, d: String(frame.d) },
      });
      return;
    }
  }
  void router.back();
}

onMounted(() => {
  if (!ctx.value) {
    showToast('详情数据不可用，请从搜索页进入', 'info');
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!ctx.value) void router.replace('/search');
    }));
    return;
  }
  if (isUserMode.value) {
    void loadUserModeData();
  } else {
    void loadData(1);
  }
});

function cancelPendingTasks() {
  cancelDataLoads();
  cancelCoverFetches();
}

function resetContentState() {
  songs.value = [];
  albums.value = [];
  viewedFavorites.value = [];
  viewedPlaylists.value = [];
}

function loadFrameFresh(type: OnlineDetailType) {
  resetContentState();
  pendingScrollTop = 0;
  if (type === 'artist' || type === 'user') {
    restoringArtistState = true;
    artistActiveTab.value = 'songs';
    void nextTick(() => { restoringArtistState = false; });
  }
  if (type === 'user') {
    void loadUserModeData();
  } else {
    void loadData(1);
  }
}

function restoreFrame(state: OnlineDetailStateCache) {
  songs.value = state.songs;
  albums.value = state.albums;
  if (state.userFavorites) viewedFavorites.value = state.userFavorites;
  if (state.userPlaylists) viewedPlaylists.value = state.userPlaylists;
  hasInitialLoad.value = true;
  restoringArtistState = true;
  artistActiveTab.value = state.activeTab as ArtistTabId;
  void nextTick(() => { restoringArtistState = false; });
  pendingScrollTop = state.scrollTop;
  if (isLxEngine.value) {
    if (songs.value.some((s) => !(s as LxSearchResultItem).img)) {
      void fetchMissingLxCovers();
    }
  } else if (songs.value.some((s) => {
    const mf = s as PluginSearchResult;
    return !mf.coverUrl || !mf.duration;
  })) {
    void fetchMissingMfCovers();
  }
}

onBeforeUnmount(() => {
  cancelPendingTasks();
  onlineDetailStore.clearDetailFlow();
  const dest = router.currentRoute.value;
  if (dest.path === '/search') {
    onlineDetailStore.clearTopListsCache();
  } else if (dest.path === '/' && dest.query.view === 'topLists') {
    onlineDetailStore.clearSearchPageCache();
  } else {
    onlineDetailStore.clearSearchPageCache();
    onlineDetailStore.clearTopListsCache();
  }
});

watch(() => Number(route.query.d ?? 0), (newD) => {
  if (!ctx.value) return;
  if (newD === lastHandledNavToken) return;
  lastHandledNavToken = newD;
  resetTransientUiState();
  const isStateful = ctx.value?.type === 'artist' || ctx.value?.type === 'user';
  if (isStateful) onlineDetailStore.setTopFrameState(captureState());
  loadFrameFresh(detailType.value);
});

watch(artistActiveTab, () => {
  if (restoringArtistState) return;
  if (detailType.value === 'artist' && ctx.value) {
    songs.value = [];
    albums.value = [];
    void loadData(1);
  }
});

watch(
  () =>
    detailType.value === 'artist' && ctx.value
      ? `${ctx.value.title}|${ctx.value.rawData?.id ?? ''}`
      : '',
  async (key) => {
    if (!key) return;
    const c = ctx.value;
    if (!c || c.engineType === 'lx') return;
    if ((c.description || '').trim()) return;
    if (!c.pluginSource || !c.rawData) return;
    try {
      const desc = await pluginGetArtistInfo(c.pluginSource, c.rawData);
      if (desc && ctx.value === c) c.description = desc;
    } catch {
      /* 拿不到简介则留空，不影响现有功能 */
    }
  },
  { immediate: true },
);

</script>

<template>
  <div class="flex flex-col h-full">
    <div class="px-4 py-2 shrink-0 flex items-center gap-2 z-20">
      <button
        type="button"
        class="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm text-black/60 dark:text-white/60 hover:bg-black/5 dark:hover:bg-white/5 transition-colors cursor-pointer"
        @click="handleBack"
      >
        <ArrowLeft class="h-4 w-4" />
        返回
      </button>
    </div>

    <div v-if="!ctx" class="flex-1 flex items-center justify-center text-black/30 dark:text-white/30">
      <p class="text-sm">详情数据不可用</p>
    </div>

    <div v-else-if="!hasInitialLoad" class="flex-1 flex items-center justify-center">
      <div class="flex flex-col items-center gap-3 text-black/40 dark:text-white/40">
        <svg class="animate-spin h-8 w-8" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
          <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
          <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
        </svg>
        <p class="text-sm">正在加载…</p>
      </div>
    </div>

    <div v-else class="flex-1 min-h-0 relative flex flex-col">
      <div
        ref="detailScrollRef"
        class="flex-1 min-h-0 overflow-y-auto custom-scrollbar relative"
        @wheel="cancelPendingScroll"
        @touchmove="cancelPendingScroll"
      >
      <Transition name="detail-slide" mode="out-in" @enter="handleDetailEnter">
        <div v-if="detailType === 'artist' || detailType === 'user'" :key="`artist-${ctx?.platformId ?? ''}-d${navToken}`" class="relative z-20">
          <ArtistDetailHeader
            v-model:isBatchMode="isBatchMode"
            v-model:activeTab="artistActiveTab"
            :artistName="title"
            :description="artistDescription"
            :hasArtistDetail="artistDetailAvailable"
            :rawData="ctx?.rawData"
            :songs="currentSongs"
            :selectedCount="selectedPaths.size"
            :totalSongCount="currentSongs.length"
            :readOnly="true"
            :coverUrlOverride="coverUrl"
            :tabNameOverrides="isUserMode ? { songs: '收藏', albums: '歌单' } : undefined"
            @playAll="handlePlayAll"
            @selectAll="handleSelectAll"
          />

          <div class="relative">
          <Transition name="tab-fade" mode="out-in">
            <div v-if="artistActiveTab === 'songs'" key="songs">
              <SongTable
                :songs="currentSongs"
                :is-batch-mode="isBatchMode"
                :selected-paths="selectedPaths"
                :memory-scope-key="(isUserMode ? 'online-detail-user' : 'online-detail-artist') + '::' + detailMemoryKey + '::d' + navToken"
                :hide-local-source-tag="hasEnabledPlugin"
                page-scroll-mode
                :scroll-container-ref="detailScrollRef"
                stagger-enter
                @play="handlePlaySong"
                @contextmenu="handleMySongContextMenu"
                @update:selectedPaths="selectedPaths = $event"
              />
            </div>

            <div v-else-if="artistActiveTab === 'albums'" key="albums" class="p-4 md:p-6 lg:p-8">
              <div v-if="gridItems.length > 0" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-x-6 gap-y-10">
                <div
                  v-for="item in gridItems"
                  :key="item.id"
                  class="group cursor-pointer rounded-xl p-2 md:p-3 transition-all duration-300 flex flex-col relative select-none hover:bg-white/40 dark:hover:bg-white/5"
                  @click="isUserMode ? handleUserPlaylistClick(item.id) : handleAlbumClick(item)"
                >
                  <div class="relative w-full aspect-square mb-3 mt-1">
                    <div class="absolute inset-x-2 top-0 bottom-1/2 bg-[#1c1c1c] rounded-t-full shadow-inner origin-bottom translate-y-[-10%] group-hover:translate-y-[-24%] transition-transform duration-500 ease-out z-0 flex items-center justify-center overflow-hidden border border-[#333]">
                      <div class="absolute inset-0 rounded-t-full border border-white/5 scale-90"></div>
                      <div class="absolute inset-0 rounded-t-full border border-white/5 scale-75"></div>
                      <div class="absolute inset-0 rounded-t-full border border-white/5 scale-50"></div>
                    </div>
                    <div class="absolute inset-0 z-10 bg-white dark:bg-gray-800 rounded-md shadow-md border border-gray-100 dark:border-white/10 p-1 flex items-center justify-center overflow-hidden group-hover:shadow-xl transition-shadow duration-300">
                      <img
                        v-if="getGridItemCover(item)"
                        :src="getGridItemCover(item)"
                        class="w-full h-full object-cover rounded-sm"
                        alt=""
                        loading="lazy"
                        @error="(e: Event) => (e.target as HTMLImageElement).style.display = 'none'"
                      />
                      <div
                        v-if="!getGridItemCover(item)"
                        class="w-full h-full bg-gradient-to-br from-gray-100 to-gray-200 dark:from-white/5 dark:to-white/10 rounded-sm flex items-center justify-center text-4xl font-bold text-gray-300 dark:text-gray-600 shadow-inner"
                      >
                        {{ item.name ? item.name.charAt(0).toUpperCase() : (isUserMode ? 'P' : 'A') }}
                      </div>
                    </div>
                  </div>
                  <div class="flex flex-col items-start px-1 z-20">
                    <h3 class="font-bold text-sm md:text-base text-gray-800 dark:text-gray-200 truncate w-full group-hover:text-[#EC4141] transition-colors leading-tight">
                      {{ item.name }}
                    </h3>
                    <p class="text-xs text-gray-500 dark:text-gray-400 truncate w-full mt-1.5 opacity-80">
                      {{ isUserMode ? `${item.count} 首歌曲` : item.artist }}
                    </p>
                  </div>
                </div>
              </div>
              <div v-else class="flex flex-col items-center justify-center py-20 text-black/30 dark:text-white/30">
                <svg xmlns="http://www.w3.org/2000/svg" class="h-16 w-16 mb-4 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" />
                </svg>
                <p class="text-sm">{{ isUserMode ? '暂无歌单' : '暂无专辑' }}</p>
              </div>
            </div>

            <div v-else-if="artistActiveTab === 'details'" key="details" class="p-4 md:p-6 lg:p-8">
              <div class="max-w-3xl">
                <h3 class="font-bold text-base text-gray-900 dark:text-white mb-3">歌手详情</h3>
                <div class="text-[13.5px] leading-[1.9] text-gray-700 dark:text-gray-300 bg-gray-50 dark:bg-white/5 border border-black/5 dark:border-white/5 rounded-xl px-5 py-4 whitespace-pre-line break-words min-h-[120px]">
                  {{ artistDetailText }}
                </div>
              </div>
            </div>
          </Transition>
          </div>
        </div>

        <div v-else-if="detailType === 'album'" :key="`album-${ctx?.platformId ?? ''}-d${navToken}`" class="relative z-20">
          <AlbumDetailHeader
            v-model:isBatchMode="isBatchMode"
            :albumName="title"
            :albumArtist="subtitle"
            :songs="currentSongs"
            :selectedCount="selectedPaths.size"
            :totalSongCount="currentSongs.length"
            :readOnly="true"
            :coverUrlOverride="coverUrl"
            :favoriteEntry="collectionFavoriteEntry"
            @playAll="handlePlayAll"
            @addToPlaylist="handleAddToPlaylist"
            @selectAll="handleSelectAll"
          />
          <div class="relative">
            <SongTable
              :songs="currentSongs"
              :is-batch-mode="isBatchMode"
              :selected-paths="selectedPaths"
              memory-scope-key="'online-detail-album::' + detailMemoryKey + '::d' + navToken"
              :hide-local-source-tag="hasEnabledPlugin"
              page-scroll-mode
              :scroll-container-ref="detailScrollRef"
              :disable-scroll-memory="true"
              stagger-enter
              @play="handlePlaySong"
              @contextmenu="handleMySongContextMenu"
              @update:selectedPaths="selectedPaths = $event"
            />
          </div>
        </div>

        <div v-else-if="detailType === 'playlist'" :key="`playlist-${ctx?.platformId ?? ''}-d${navToken}`" class="relative z-20">
          <DetailHeader
            :title="title"
            :subtitle="subtitle"
            :songs="currentSongs"
            :isBatchMode="isBatchMode"
            :selectedCount="selectedPaths.size"
            :totalSongCount="currentSongs.length"
            :readOnly="true"
            :coverUrlOverride="coverUrl"
            :favoriteEntry="collectionFavoriteEntry"
            @playAll="handlePlayAll"
            @openAddToPlaylist="handleAddToPlaylist"
            @selectAll="handleSelectAll"
          />
          <div class="relative">
            <SongTable
              :songs="currentSongs"
              :is-batch-mode="isBatchMode"
              :selected-paths="selectedPaths"
              memory-scope-key="'online-detail-playlist::' + detailMemoryKey + '::d' + navToken"
              :hide-local-source-tag="hasEnabledPlugin"
              page-scroll-mode
              :scroll-container-ref="detailScrollRef"
              :disable-scroll-memory="true"
              stagger-enter
              @play="handlePlaySong"
              @contextmenu="handleMySongContextMenu"
              @update:selectedPaths="selectedPaths = $event"
            />
          </div>
        </div>

      </Transition>
    </div>

    <SongContextMenu
      :visible="showContextMenu"
      :x="contextMenuX"
      :y="contextMenuY"
      :song="contextMenuTargetSong"
      :is-playlist-view="false"
      :is-online-search="contextMenuIsOnlineSearch"
      :resolved-file-path="contextMenuResolvedPath"
      :online-detail-type="detailType"
      @close="showContextMenu = false"
      @add-to-playlist="handleContextMenuAddToPlaylist"
      @view-online-artist="handleOnlineViewArtist"
      @view-online-album="handleOnlineViewAlbum"
    />
  </div>
</div>
</template>

<style scoped>
.fade-enter-active,
.fade-leave-active {
  transition: opacity 200ms ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.detail-slide-enter-active {
  transition: opacity 280ms cubic-bezier(0.25, 0.8, 0.25, 1), transform 280ms cubic-bezier(0.25, 0.8, 0.25, 1);
}
.detail-slide-leave-active {
  pointer-events: none;
  transition: opacity 200ms ease, transform 200ms ease;
}
.detail-slide-enter-from {
  opacity: 0;
  transform: translateX(32px);
}
.detail-slide-leave-to {
  opacity: 0;
  transform: translateX(-32px);
}

.tab-fade-enter-active {
  transition: opacity 240ms cubic-bezier(0.25, 0.8, 0.25, 1), transform 240ms cubic-bezier(0.25, 0.8, 0.25, 1);
}
.tab-fade-leave-active {
  pointer-events: none;
  transition: opacity 160ms ease, transform 160ms ease;
}
.tab-fade-enter-from {
  opacity: 0;
  transform: translateY(12px);
}
.tab-fade-leave-to {
  opacity: 0;
  transform: translateY(-12px);
}
</style>
