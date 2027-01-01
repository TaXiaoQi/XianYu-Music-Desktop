<template>
  <div class="flex flex-col h-full">
    <div class="px-6 pt-4 pb-3 shrink-0 select-none">
      <div class="flex items-end justify-between gap-6 flex-wrap">
        <div class="min-w-0 flex items-center gap-3 flex-wrap">
          <span class="px-2 py-0.5 rounded-full text-[clamp(0.75rem,1vw,0.875rem)] text-[#EC4141] font-medium bg-red-50 dark:bg-red-500/10 whitespace-nowrap">
            {{ dateLabel }}
          </span>
          <span class="text-[clamp(0.75rem,1vw,0.875rem)] text-black/50 dark:text-white/50 font-light tracking-wider">
            猜你喜欢 · 按你的口味实时猜歌，换一批换换心情
          </span>
        </div>
        <div v-if="!notLoggedIn && !noPlugin" class="flex items-center gap-2 shrink-0">
          <button
            v-if="songList.length > 0"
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
            :disabled="loading || refreshing"
            class="px-3 py-1.5 rounded-lg text-[clamp(0.7rem,0.9vw,0.8rem)] font-medium text-black/70 dark:text-white/70 hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer active:scale-[0.97] flex items-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            @click="handleRefresh"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              class="h-4 w-4"
              :class="{ 'animate-spin': loading || refreshing }"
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
            <p class="text-sm">正在根据你的口味猜歌…</p>
          </div>
        </div>

        <div v-else-if="notLoggedIn" key="not-logged-in" class="h-full flex items-center justify-center">
          <div class="flex flex-col items-center gap-3 text-black/40 dark:text-white/40">
            <svg xmlns="http://www.w3.org/2000/svg" class="h-16 w-16 mb-1 opacity-40" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
            </svg>
            <p class="text-base font-medium text-black/60 dark:text-white/60">登录后解锁猜你喜欢</p>
            <p class="text-sm">根据你的听歌口味，实时为你猜歌</p>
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
              <path stroke-linecap="round" stroke-linejoin="round" d="M14.7 6.3a1 1 0 000 1.4l1.6 1.6a1 1 0 001.4 0l3.77-3.77a6 6 0 01-7.94 7.94l-6.91 6.91a2.123 2.123 0 01-3-3l6.91-6.91a6 6 0 017.94-7.94l-3.76 3.76z" />
            </svg>
            <p class="text-base font-medium">暂无可用音源</p>
            <p class="text-sm">安装音源插件后再来猜你喜欢</p>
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
import { DailyRecommendError, type DailyRecommendItem } from '../services/domain/dailyRecommend';
import { fetchGuessLikeBatch } from '../services/domain/guessLike';
import { recommendItemToSong } from '../services/domain/recommendItemToSong';
import { getStoredPlugins, pluginsVersion } from '../services/domain/pluginEngine';
import type { Song } from '../types';
import { errorMessageText } from '../utils/errorMessage';

const SongTable = defineAsyncComponent(() => import('../components/song-list/SongTable.vue'));
const DragGhost = defineAsyncComponent(() => import('../components/common/DragGhost.vue'));
const SongContextMenu = defineAsyncComponent(() => import('../components/overlays/SongContextMenu.vue'));

const router = useRouter();
const authStore = useAuthStore();
const { showToast } = useToast();
const { playSong, clearQueue, addSongsToQueue } = usePlaybackController();
const libraryStore = useLibraryStore();
const { openAddToPlaylistDialog } = useAddToPlaylistDialog();

const loading = ref(false);
const refreshing = ref(false);
const notLoggedIn = ref(false);
const noPlugin = ref(false);
const loadError = ref('');
const items = ref<DailyRecommendItem[]>([]);
const batch = ref(0);
const excludeKeys = ref<string[]>([]);

const isBatchMode = ref(false);
const selectedPaths = ref<Set<string>>(new Set());
const songTableRef = ref<{ containerRef: HTMLElement | null } | null>(null);

// 猜你喜欢需要把服务端候选在插件里解析成可播源：与日推一样，musicfree / baka / lx 都参与
const hasPlugin = () =>
  getStoredPlugins().some(p => p.enabled && (p.format === 'musicfree' || p.format === 'baka' || p.format === 'lx'));

const dateLabel = computed(() => {
  const now = new Date();
  const week = ['日', '一', '二', '三', '四', '五', '六'][now.getDay()];
  return `${now.getMonth() + 1}月${now.getDate()}日 · 周${week}`;
});

const songList = computed<Song[]>(() =>
  items.value.map(item => recommendItemToSong(item, path => libraryStore.getSongByPath(path) ?? undefined)),
);

const songReasons = computed(() => {
  const map = new Map<string, string>();
  items.value.forEach((item, index) => {
    const reason = item.reason?.trim();
    const song = songList.value[index];
    if (reason && song?.path) map.set(song.path, reason);
  });
  return map;
});

const memoryScopeKey = computed(() => `guess-like::b${batch.value}`);

let loadToken = 0;

async function load(more: boolean) {
  const token = ++loadToken;
  if (!authStore.isLoggedIn) {
    notLoggedIn.value = true;
    loading.value = false;
    refreshing.value = false;
    items.value = [];
    return;
  }
  notLoggedIn.value = false;
  loadError.value = '';

  if (!hasPlugin()) {
    noPlugin.value = true;
    loading.value = false;
    refreshing.value = false;
    items.value = [];
    return;
  }
  noPlugin.value = false;

  if (more) {
    if (loading.value || refreshing.value) return;
    refreshing.value = true;
  } else {
    loading.value = true;
    items.value = [];
    batch.value = 0;
    excludeKeys.value = [];
  }

  const requestBatch = more ? batch.value : 0;
  const requestExclude = more ? excludeKeys.value : [];
  try {
    let usedBatch = requestBatch;
    let baseExclude = requestExclude;
    let result = await fetchGuessLikeBatch(requestBatch, requestExclude);
    if (token !== loadToken) return;
    if (result.items.length === 0 && requestBatch > 0) {
      // 当前池子已经被 exclude 轮完：重置批次重新开始一轮
      usedBatch = 0;
      baseExclude = [];
      result = await fetchGuessLikeBatch(0, []);
      if (token !== loadToken) return;
    }
    if (result.items.length === 0) {
      if (items.value.length === 0) {
        loadError.value = '暂时没有猜到合适的歌，请稍后再试';
      } else {
        showToast('暂时没有更多猜你喜欢的歌', 'error');
      }
      return;
    }
    items.value = result.items;
    batch.value = usedBatch + 1;
    excludeKeys.value = [...baseExclude, ...result.excludeKeys].slice(-300);
  } catch (e) {
    if (token !== loadToken) return;
    if (e instanceof DailyRecommendError && e.kind === 'not_logged_in') {
      notLoggedIn.value = true;
    } else if (items.value.length > 0) {
      console.warn('[guessLike] 换一批失败，保留当前列表:', errorMessageText(e));
      showToast('换一批失败，请稍后重试', 'error');
    } else {
      loadError.value = e instanceof Error ? e.message : '猜你喜欢加载失败，请稍后重试';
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

const handlePlaySong = (song: Song) => {
  void playSong(song, { insertAfterCurrent: true });
};

async function handlePlayAll() {
  if (songList.value.length === 0) return;
  try {
    const songs = songList.value;
    const firstSong = songs[0];
    launchFlyingCover(firstSong.path, firstSong.cover_thumb_path || '');
    await clearQueue();
    addSongsToQueue(songs);
    await playSong(firstSong, { preserveQueue: true });
  } catch (e: unknown) {
    showToast(`播放失败: ${errorMessageText(e)}`, 'error');
  }
}

watch(items, () => {
  isBatchMode.value = false;
  selectedPaths.value = new Set();
});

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

const goLogin = () => {
  void router.push('/auth');
};

const goPlugins = () => {
  void router.push('/plugins');
};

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