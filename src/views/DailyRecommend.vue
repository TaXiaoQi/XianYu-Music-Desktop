<template>
  <div class="flex flex-col h-full">
    <div class="px-6 pt-4 pb-3 shrink-0 select-none">
      <div class="flex items-end justify-between gap-6 flex-wrap">
        <div class="min-w-0 flex items-center gap-3 flex-wrap">
          <span class="px-2 py-0.5 rounded-full text-[clamp(0.75rem,1vw,0.875rem)] text-[#EC4141] font-medium bg-red-50 dark:bg-red-500/10 whitespace-nowrap">
            {{ dateLabel }}
          </span>
          <span class="text-[clamp(0.75rem,1vw,0.875rem)] text-black/50 dark:text-white/50 font-light tracking-wider">
            {{ subtitleText }}
          </span>
        </div>
        <div v-if="songList.length > 0" class="flex items-center gap-2 shrink-0">
          <button
            type="button"
            class="px-4 py-2 rounded-lg bg-[#EC4141] text-white text-[clamp(0.8rem,1vw,0.9rem)] font-medium hover:bg-[#d63a3a] transition-colors cursor-pointer active:scale-[0.97] flex items-center gap-1.5"
            @click="handlePlayAll"
          >
            <svg xmlns="http://www.w3.org/2000/svg" class="h-5 w-5" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
            播放全部
          </button>
          <button
            type="button"
            :disabled="refreshing"
            class="px-3 py-1.5 rounded-lg text-[clamp(0.7rem,0.9vw,0.8rem)] font-medium text-black/70 dark:text-white/70 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            @click="handleRefresh"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              class="h-4 w-4"
              :class="{ 'animate-spin': refreshing }"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              stroke-width="2"
            >
              <path stroke-linecap="round" stroke-linejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            换一批
          </button>
        </div>
      </div>
    </div>

    <div class="flex-1 overflow-hidden relative">
      <transition name="page-fade" mode="out-in">
        <div v-if="loading" key="loading" class="h-full flex items-center justify-center">
          <div class="flex flex-col items-center gap-3 text-black/40 dark:text-white/40">
            <svg class="animate-spin h-8 w-8" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
              <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <p class="text-sm">正在为你生成今日推荐…</p>
          </div>
        </div>

        <div v-else-if="notLoggedIn" key="not-logged-in" class="h-full flex items-center justify-center">
          <div class="flex flex-col items-center gap-3 text-black/40 dark:text-white/40">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-16 w-16 mb-1 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
            </svg>
            <p class="text-base font-medium text-black/60 dark:text-white/60">登录后解锁每日推荐</p>
            <p class="text-sm">基于你的听歌记录，每天为你量身定制</p>
            <button
              type="button"
              class="mt-2 px-5 py-2 rounded-lg bg-[#EC4141] text-white text-sm font-medium hover:bg-[#d63a3a] transition-colors cursor-pointer active:scale-[0.97]"
              @click="goLogin"
            >
              去登录
            </button>
          </div>
        </div>

        <div v-else-if="noPlugin" key="no-plugin" class="h-full flex items-center justify-center">
          <div class="flex flex-col items-center gap-3 text-black/30 dark:text-white/30">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-16 w-16 mb-1 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.12 2.12 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z" />
            </svg>
            <p class="text-base font-medium">暂无可用音源</p>
            <p class="text-sm">添加本地音乐、绑定网盘或安装音源插件后再试</p>
            <button
              type="button"
              class="mt-2 px-5 py-2 rounded-lg bg-[#EC4141] text-white text-sm font-medium hover:bg-[#d63a3a] transition-colors cursor-pointer active:scale-[0.97]"
              @click="goPlugins"
            >
              去安装插件
            </button>
          </div>
        </div>

        <div v-else-if="loadError" key="error" class="h-full flex items-center justify-center">
          <div class="flex flex-col items-center gap-3 text-black/40 dark:text-white/40">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-16 w-16 mb-1 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m9-.75a9 9 0 11-18 0 9 9 0 0118 0zm-9 3.75h.008v.008H12v-.008z" />
            </svg>
            <p class="text-base font-medium">{{ loadError }}</p>
            <button
              type="button"
              class="mt-2 px-5 py-2 rounded-lg bg-[#EC4141] text-white text-sm font-medium hover:bg-[#d63a3a] transition-colors cursor-pointer active:scale-[0.97]"
              @click="load(false)"
            >
              重试
            </button>
          </div>
        </div>

        <section v-else key="list" class="h-full flex overflow-hidden">
          <SongTable
            ref="songTableRef"
            :songs="songList"
            :isBatchMode="isBatchMode"
            :selectedPaths="selectedPaths"
            :memoryScopeKey="memoryScopeKey"
            :songReasons="songReasons"
            @play="handlePlaySong"
            @contextmenu="handleContextMenu"
            @update:selectedPaths="selectedPaths = $event"
            @drag-start="handleTableDragStart"
          />
        </section>
      </transition>
    </div>

    <DragGhost />

    <SongContextMenu
      v-if="showContextMenu"
      :visible="showContextMenu"
      :x="contextMenuX"
      :y="contextMenuY"
      :song="contextMenuTargetSong"
      :is-playlist-view="false"
      :is-online-search="contextMenuIsOnlineSearch"
      :resolved-file-path="contextMenuResolvedPath"
      @close="showContextMenu = false"
      @add-to-playlist="handleContextMenuAddToPlaylist"
      @view-online-artist="handleOnlineViewArtist"
      @view-online-album="handleOnlineViewAlbum"
    />
  </div>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';

import { useAuthStore } from '../stores/auth';
import { usePlaybackController } from '../features/playback/usePlaybackController';
import { useToast } from '../composables/toast';
import { launchFlyingCover } from '../composables/useFlyingCover';
import { useSongContextActions } from '../composables/useSongContextActions';
import { useSongDrag } from '../composables/useSongDrag';
import { useAddToPlaylistDialog } from '../features/collections/addToPlaylistDialog';
import { useLibraryStore } from '../stores/library';
import {
  DailyRecommendError,
  anyBoundSearchableDrive,
  getDailyRecommendation,
  peekDailyRecommendationCache,
  type DailyRecommendAlgorithm,
  type DailyRecommendItem,
} from '../services/domain/dailyRecommend';
import {
  trackDailyRecommendClick,
  trackDailyRecommendExposure,
} from '../services/domain/dailyRecommendEvents';
import { getStoredPlugins, pluginsVersion } from '../services/domain/pluginEngine';
import { extractDurationMs } from '../services/domain/pluginResultMappers';
import { fetchWyTrackMetaByIds } from '../services/domain/playlistImport';
import { parseIntervalToSeconds } from '../services/domain/remoteSong';
import { CloudFile } from '../services/cloud/cloudTypes';
import { cloudFileToSong } from '../features/library/cloudFolderTree';
import type { PluginSearchResult, PluginSource, Song } from '../types';
import { asRawRecord } from '../services/domain/pluginRawData';
import { errorMessageText } from '../utils/errorMessage';

const SongTable = defineAsyncComponent(() => import('../components/song-list/SongTable.vue'));
const DragGhost = defineAsyncComponent(() => import('../components/common/DragGhost.vue'));
const SongContextMenu = defineAsyncComponent(() => import('../components/overlays/SongContextMenu.vue'));

const router = useRouter();
const authStore = useAuthStore();
const { showToast } = useToast();
const { playSong, clearQueue, addSongsToQueue, markDailyRecommendPaths } = usePlaybackController();
const libraryStore = useLibraryStore();
const { openAddToPlaylistDialog } = useAddToPlaylistDialog();

// ==================== 状态 ====================
const loading = ref(false);
const refreshing = ref(false);
const notLoggedIn = ref(false);
const noPlugin = ref(false);
const loadError = ref('');
const items = ref<DailyRecommendItem[]>([]);
const algorithm = ref<DailyRecommendAlgorithm | null>(null);
const batch = ref(0);

const isBatchMode = ref(false);
const selectedPaths = ref<Set<string>>(new Set());
const songTableRef = ref<{ containerRef: HTMLElement | null } | null>(null);

// lx 音源插件（format='lx'）与 musicfree 插件均可参与日推
const hasPlugin = () =>
  getStoredPlugins().some(p => p.enabled && (p.format === 'musicfree' || p.format === 'baka' || p.format === 'lx'));

// ==================== 展示文案 ====================
const dateLabel = computed(() => {
  const now = new Date();
  const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
  return `${now.getMonth() + 1}月${now.getDate()}日 · 周${week}`;
});

const subtitleText = computed(() => {
  const profile = algorithm.value?.profile;
  if (!profile) {
    return '每天为你挑选新鲜歌单，多听听歌推荐会更懂你';
  }
  const artistNames = profile.top_artists.map(a => a.name).filter(Boolean);
  if (artistNames.length > 0) {
    const shown = artistNames.slice(0, 3).join('、');
    return `根据你常听的 ${shown}${artistNames.length > 3 ? '等' : ''} 生成`;
  }
  if (profile.total_plays < 10) {
    return '每天为你挑选新鲜歌单，多听听歌推荐会更懂你';
  }
  return `根据你近 90 天 ${profile.total_plays} 次播放记录生成`;
});

// ==================== 数据加载 ====================
let loadToken = 0;

async function load(refresh: boolean) {
  const token = ++loadToken;

  if (!authStore.isLoggedIn) {
    notLoggedIn.value = true;
    loading.value = false;
    items.value = [];
    algorithm.value = null;
    return;
  }
  notLoggedIn.value = false;
  loadError.value = '';

  // stale-while-revalidate：非手动刷新时先同步展示同账号缓存（含跨天旧缓存），
  // 不开启全屏 spinner；同日同账号同插件指纹的缓存随后由服务层直接命中返回。
  if (!refresh) {
    const cached = peekDailyRecommendationCache();
    if (cached) {
      algorithm.value = cached.algorithm;
      items.value = cached.items;
      batch.value = cached.batch;
    }
  }

  // 无插件但有本地库/绑定网盘时仍可生成日推（本地与网盘候选兜底）
  if (!hasPlugin() && libraryStore.librarySongs.length === 0 && !(await anyBoundSearchableDrive())) {
    noPlugin.value = true;
    loading.value = false;
    items.value = [];
    algorithm.value = null;
    return;
  }
  noPlugin.value = false;

  if (refresh) {
    refreshing.value = true;
  } else {
    loading.value = items.value.length === 0;
    if (items.value.length === 0) algorithm.value = null;
  }

  const hadDisplayedItems = items.value.length > 0;
  try {
    const result = await getDailyRecommendation(refresh, libraryStore.librarySongs);
    if (token !== loadToken) return;
    if (result.items.length === 0) {
      if (hadDisplayedItems) {
        console.warn('[dailyRecommend] 刷新结果为空，保留当前已展示的推荐');
        return;
      }
      algorithm.value = result.algorithm;
      items.value = [];
      batch.value = result.batch;
      loadError.value = '推荐生成失败，请检查音源后重试';
      return;
    }
    algorithm.value = result.algorithm;
    items.value = result.items;
    batch.value = result.batch;
    if (result.items.length > 0) {
      trackDailyRecommendExposure(result.items, songList.value);
    }
    void backfillMissingCovers();
  } catch (e) {
    if (token !== loadToken) return;
    if (e instanceof DailyRecommendError && e.kind === 'not_logged_in') {
      notLoggedIn.value = true;
    } else if (hadDisplayedItems && items.value.length > 0) {
      // 静默/手动刷新失败均保留当前列表，不清空或切换成全屏错误页
      console.warn('[dailyRecommend] 刷新失败，保留当前已展示的推荐:', e);
    } else {
      loadError.value = e instanceof Error ? e.message : '推荐生成失败，请稍后重试';
    }
  } finally {
    if (token === loadToken) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function handleRefresh() {
  void load(true);
}

const isNeteaseSource = (plugin: PluginSource): boolean => {
  if (plugin.sources?.some(s => s === 'wy' || /网易云|netease/i.test(s))) return true;
  return /网易云|netease/i.test(plugin.name || '');
};

async function backfillMissingCovers() {
  const token = loadToken;
  const neteasePlugins = new Map<string, PluginSource>();
  for (const p of getStoredPlugins()) {
    if (p.enabled && (p.format === 'musicfree' || p.format === 'baka') && isNeteaseSource(p)) {
      neteasePlugins.set(p.name, p);
    }
  }
  if (neteasePlugins.size === 0) return;

  const pending = items.value.filter((item) => {
    const song = item.song;
    if (!song || (song.coverUrl && song.duration)) return false;
    if (!/^\d+$/.test(String(song.id))) return false;
    return neteasePlugins.has(item.pluginName);
  });
  if (pending.length === 0) return;

  const patches = await fetchWyTrackMetaByIds(pending.map(item => String(item.song.id)));
  if (token !== loadToken || patches.size === 0) return;

  let changed = false;
  for (const item of pending) {
    const patch = patches.get(String(item.song.id));
    if (!patch) continue;
    if (!item.song.coverUrl && patch.coverUrl) {
      item.song.coverUrl = patch.coverUrl;
      changed = true;
    }
    if (!item.song.duration && patch.durationMs > 0) {
      item.song.duration = patch.durationMs;
      changed = true;
    }
  }
  if (changed) {
    items.value = [...items.value];
  }
}

watch(items, () => {
  isBatchMode.value = false;
  selectedPaths.value = new Set();
});

// ==================== 列表数据 ====================

function recommendItemToSong(item: DailyRecommendItem): Song {
  // 本地库条目：按路径查回库内完整 Song（本地歌播放/收藏/上下文菜单全兼容）
  if (item.localPath) {
    const stored = libraryStore.getSongByPath(item.localPath);
    if (stored) return stored as Song;
    // 歌曲可能已被移出曲库：构造最小 Song 壳保底展示
    const s = item.song;
    const artistNames = s.artist
      ? s.artist.split(/[、,/&]/).filter(Boolean).map(t => t.trim())
      : ['未知歌手'];
    const album = s.album || '未知专辑';
    return {
      name: s.title,
      title: s.title,
      path: item.localPath,
      artist: s.artist || '未知歌手',
      artist_names: artistNames,
      effective_artist_names: artistNames,
      album,
      album_artist: s.artist || '未知歌手',
      album_key: `${album}-${s.artist || '未知歌手'}`,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: Math.floor((s.duration || 0) / 1000),
      cover_thumb_path: s.coverUrl || '',
      source_type: 'local',
      rawData: s,
    };
  }

  // 网盘条目：解析 cloudCtx 载荷构造 cloud:// Song（与网盘浏览页 cloudFileToSong 同链路）
  const cloud = item.cloudCtx;
  if (cloud?.fileJson) {
    try {
      const file = CloudFile.fromJson(JSON.parse(cloud.fileJson));
      if (file.id) {
        return cloudFileToSong(file, cloud.providerId, cloud.providerName, cloud.accountId);
      }
    } catch {
      /* 载荷损坏时回落插件占位展示 */
    }
  }

  // lx 源条目：与搜索页 lxResultToSong 同构，播放走 lx:// 解析链路
  const lx = item.lxItem;
  if (lx?.songmid && lx.source) {
    const artistNames = lx.singer
      ? lx.singer.split(/[、,/&]/).filter(Boolean).map(s => s.trim())
      : ['未知歌手'];
    const album = lx.albumName || '未知专辑';
    const songPath = `lx://${lx.source}/${lx.songmid}`;
    return {
      name: lx.name,
      title: lx.name,
      path: songPath,
      artist: lx.singer || '未知歌手',
      artist_names: artistNames,
      effective_artist_names: artistNames,
      album,
      album_artist: lx.singer || '未知歌手',
      album_key: `${album}-${lx.singer || '未知歌手'}`,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: Math.floor(parseIntervalToSeconds(lx.interval)),
      cover_thumb_path: lx.img || '',
      source_type: 'remote',
      remote_source_id: songPath,
      _hash: lx.hash,
      _types: lx._types,
      _copyrightId: lx.copyrightId,
      _songmid: lx.songmid,
      _source: lx.source,
      _songId: lx.songId,
      _strMediaMid: lx.strMediaMid,
      _albumMid: lx.albumMid,
      _albumId: lx.albumId,
      rawData: lx,
    };
  }

  const result: PluginSearchResult = item.song;
  const artistNames = result.artist
    ? result.artist.split(/[、,/&]/).filter(Boolean).map(s => s.trim())
    : ['未知歌手'];

  let album = result.album || '';
  if (!album) {
    const raw = asRawRecord(result.rawData);
    if (raw) {
      const al = asRawRecord(raw.al);
      const rawAlbum = asRawRecord(raw.album);
      album = (typeof al?.name === 'string' ? al.name : '')
        || (typeof rawAlbum?.name === 'string' ? rawAlbum.name : '')
        || (typeof raw.albumName === 'string' ? raw.albumName : '')
        || '';
    }
  }
  album = album || '未知专辑';

  let durationMs = result.duration || 0;
  if ((!durationMs || durationMs <= 0) && result.rawData) {
    durationMs = extractDurationMs(result.rawData);
  }

  return {
    name: result.title,
    title: result.title,
    path: `plugin://${result.platform}/${result.id}`,
    artist: result.artist || '未知歌手',
    artist_names: artistNames,
    effective_artist_names: artistNames,
    album,
    album_artist: result.artist || '未知歌手',
    album_key: `${album}-${result.artist || '未知歌手'}`,
    is_various_artists_album: false,
    collapse_artist_credits: false,
    duration: Math.floor((durationMs || 0) / 1000),
    cover_thumb_path: result.coverUrl || '',
    source_type: 'plugin',
    remote_source_id: `plugin://${result.platform}/${result.id}`,
    rawData: result,
  };
}

const songList = computed<Song[]>(() => items.value.map(recommendItemToSong));

const songReasons = computed(() => {
  const map = new Map<string, string>();
  items.value.forEach((item, index) => {
    const reason = item.reason?.trim();
    const song = songList.value[index];
    if (reason && song?.path) map.set(song.path, reason);
  });
  return map;
});

const memoryScopeKey = computed(
  () => `daily-recommend::${algorithm.value?.date ?? ''}::b${batch.value}`,
);

// ==================== 播放 ====================

const handlePlaySong = (song: Song) => {
  trackDailyRecommendClick(song);
  markDailyRecommendPaths([song.path]);
  void playSong(song, { insertAfterCurrent: true });
};

async function handlePlayAll() {
  if (songList.value.length === 0) return;
  try {
    const songs = songList.value;
    const firstSong = songs[0];
    trackDailyRecommendClick(firstSong);
    markDailyRecommendPaths(songs.map(s => s.path));
    launchFlyingCover(firstSong.path, firstSong.cover_thumb_path || '');
    await clearQueue();
    addSongsToQueue(songs);
    await playSong(firstSong, { preserveQueue: true });
  } catch (e: unknown) {
    showToast(`播放失败: ${errorMessageText(e)}`, 'error');
  }
}

// ==================== 拖拽与右键菜单 ====================

const { handleTableDragStart } = useSongDrag(songList, isBatchMode, selectedPaths, songTableRef);

const {
  showContextMenu,
  contextMenuX,
  contextMenuY,
  contextMenuTargetSong,
  contextMenuResolvedPath,
  contextMenuIsOnlineSearch,
  handleContextMenu,
  handleOnlineViewArtist,
  handleOnlineViewAlbum,
} = useSongContextActions({ isBatchMode });

function handleContextMenuAddToPlaylist() {
  const song = contextMenuTargetSong.value;
  if (!song) return;
  libraryStore.setExtraSong(song);
  openAddToPlaylistDialog([song.path], { songs: [song] });
}

// ==================== 导航 ====================
const goLogin = () => {
  void router.push('/auth');
};

const goPlugins = () => {
  void router.push('/plugins');
};

// ==================== 生命周期 ====================
onMounted(() => {
  void load(false);
});

watch(() => authStore.isLoggedIn, () => {
  void load(false);
});

watch(pluginsVersion, () => {
  if (!loading.value) void load(false);
});
</script>
