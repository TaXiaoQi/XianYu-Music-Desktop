<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, onUnmounted, watch } from 'vue';
import { storeToRefs } from 'pinia';
import type { Song } from '../../types';
import { scheduleCloudHeadMetaBatch } from '../../features/playback/cloudHeadMeta';
import { useLibraryCollections } from '../../features/collections/useLibraryCollections';
import { useSettings } from '../../features/settings/useSettings';
import { useRoute, useRouter } from 'vue-router';
import { INDEX_KEYS } from '../../utils/alphabetIndex';
import { useCoverCache } from '../../composables/useCoverCache';
import { launchFlyingCover } from '../../composables/useFlyingCover';
import { useHomeNavigation } from '../../composables/useHomeNavigation';
import { useLibraryRuntimeActions } from '../../features/library/useLibraryRuntimeActions';
import { usePlaybackController } from '../../features/playback/usePlaybackController';
import { usePlayerLibraryView } from '../../features/library/usePlayerLibraryView';
import { usePlayerViewState } from '../../composables/usePlayerViewState';
import { subscribeWindowResizeSettled } from '../../composables/windowResizeCoordinator';
import { useSongTableAlphabetIndex } from '../../composables/useSongTableAlphabetIndex';
import { useSongTableLibraryState } from '../../features/library/useSongTableLibraryState';
import { useLibraryStore } from '../../features/library/store';
import { useSongDetailCache } from '../../composables/useSongDetailCache';
import { CircleCheck, Download } from 'lucide-vue-next';
import { useDownloadStore } from '../../features/download/store';
import { dragSession } from '../../composables/dragState';
import { getSongSourceTag } from '../../utils/remoteSong';
import {
  rowDuration,
  artistChips,
  titleTextOf,
  padRowIndex,
  isStreamSong,
} from '../../composables/songTableCells';
import {
  useSongTableDownloads,
} from '../../composables/useSongTableDownloads';
import {
  useSongTableVirtualScroll,
} from '../../composables/useSongTableVirtualScroll';
import {
  useSongTableCoverSnapshot,
} from '../../composables/useSongTableCoverSnapshot';
import {
  useSongTableHeroState,
} from '../../composables/useSongTableHeroState';
import {
  useSongTableRowMotion,
} from '../../composables/useSongTableRowMotion';

/**
 * 歌曲表格主组件
 * —— 虚拟滚动渲染、分段懒加载、封面/评论/下载标记、字母索引导航、拖拽排序位移动画。
 * 本文件为桌面端独立实现：对外 props/emits/expose 契约保持不变。
 */

// ==================== 全局 store / 组合式依赖 ====================
const { settings: appPrefs } = useSettings();
const clickToPlayMode = computed(() => appPrefs.value.songClickAction || 'double');
const libraryStore = useLibraryStore();
const {
  libraryScanProgress: scanProgress, lastLibraryScanError: lastScanError,
} = storeToRefs(libraryStore);
const {
  currentSong, isPlaying, formatDuration,
} = usePlaybackController();

const props = defineProps<{
  selectedPaths: Set<string>;
  songs: Song[];
  songPaths?: string[];
  resolveSongByPath?: (path: string) => Song | null;
  isBatchMode: boolean;
  memoryScopeKey: string;
  pageScrollMode?: boolean;
  scrollContainerRef?: HTMLElement | null;
  disableScrollMemory?: boolean;
  downloadCompletedAsLocal?: boolean;
  /** 为 true 时非流媒体行不再渲染「本地」来源标签（在线搜索页装有音源插件时传入） */
  hideLocalSourceTag?: boolean;
  indexOffset?: number;
  songReasons?: Map<string, string>;
  staggerEnter?: boolean;
  /** 收藏页注入：取消收藏且歌曲有云端副本时弹删除范围三选一，返回 true 表示已接管 */
  unfavoriteScopeHandler?: (song: Song) => boolean;
}>();

const emit = defineEmits<{
  (e: 'play', song: Song): void;
  (e: 'contextmenu', event: MouseEvent, song: Song): void;
  (e: 'update:selectedPaths', newSet: Set<string>): void;
  (e: 'drag-start', payload: { event: PointerEvent; song: Song; index: number }): void;
  (e: 'load-more'): void;
}>();

// 网盘曲目（cloud://）进入任意列表即安排头部元数据预探：
// 内嵌封面/歌词/时长在播放前就回填（cloud-track-meta-ready 事件 → cloudMetaMap）
watch(
  () => props.songs,
  (list) => scheduleCloudHeadMetaBatch(list),
  { immediate: true },
);

const {
  currentViewMode, localSortMode, folderSortMode, activeRootPath, currentFolderFilter,
} = usePlayerViewState();
const {
  folderTree, searchQuery: libSearchText, librarySongs: libSongs,
} = usePlayerLibraryView();
const { addLibraryFolder, scanLibrary, refreshFolder, expandFolderPath } = useLibraryRuntimeActions();
const { isFavorite, toggleFavorite } = useLibraryCollections();

// 取消收藏走宿主页注入的三选一（仅收藏页注入；其他页面保持直接切换）
function handleFavoriteClick(song: Song) {
  if (isFavorite(song) && props.unfavoriteScopeHandler?.(song)) return;
  toggleFavorite(song);
}
const router = useRouter();
const route = useRoute();
const { openHomeArtist } = useHomeNavigation(router);
const songCoverCache = useCoverCache();
const { preloadPriorityCovers } = songCoverCache;
const { loadSongDetail } = useSongDetailCache();

const dlStore = useDownloadStore();
const {
  savedStreamPaths,
  isFetchingSong,
  startSongDownload,
  refreshSavedDownloads,
  formatCellOf,
  downloadingTitle,
  savedTitleOf,
  fetchTitleOf,
  resetSavedDownloads,
} = useSongTableDownloads({
  dlStore,
  downloadCompletedAsLocal: () => props.downloadCompletedAsLocal ?? false,
});

const {
  tableRootEl,
  scrollBodyEl,
  scrollPos,
  viewportH,
  hostOffset,
  scrollbarHot,
  scrollbarBusy,
  scrollbarAwake,
  scrollHost,
  scrollMemoryKey,
  totalRows,
  segSongs,
  viewportData,
  virtualPadTop,
  virtualPadBottom,
  rowsForRender,
  fillSegmentFloor,
  readScrollTop,
  measureViewport,
  probeScrollbarZone,
  handleScrollEvent,
  stopScrollbarTimer,
  stashScrollPos,
  regainScrollPos,
} = useSongTableVirtualScroll({
  songPaths: () => props.songPaths,
  songs: () => props.songs,
  resolveSongByPath: () => props.resolveSongByPath,
  pageScrollMode: () => props.pageScrollMode ?? false,
  scrollContainerRef: () => props.scrollContainerRef ?? null,
  disableScrollMemory: () => props.disableScrollMemory ?? false,
  memoryScopeKey: () => props.memoryScopeKey,
  indexOffset: () => props.indexOffset,
  localSortMode,
  folderSortMode,
  routePath: () => route.path,
  onLoadMore: () => emit('load-more'),
  onRowsChanged: resetSavedDownloads,
});

const {
  coverUrlFor,
  handleCoverError,
  commentOf,
  showsComment,
  reasonOf,
  prefetchComments,
  replayCoverSnapshot,
  applyCoverUrls,
  warmViewportCovers,
  stashCoverSnapshot,
  clearCoverState,
} = useSongTableCoverSnapshot({
  coverCache: songCoverCache,
  appPrefs,
  songReasons: () => props.songReasons,
  loadSongDetail,
  rowsForRender: () => rowsForRender.value,
  scrollMemoryKey: () => scrollMemoryKey.value,
  scrollHost: () => scrollHost.value,
});

// 恢复滚动位置后重放封面与量高（含一帧后的二次校准）
const resumeViewportState = async () => {
  await regainScrollPos();
  await nextTick();
  readScrollTop();
  measureViewport();
  replayCoverSnapshot();
  warmViewportCovers();

  requestAnimationFrame(() => {
    readScrollTop();
    measureViewport();
    replayCoverSnapshot();
    warmViewportCovers();
  });
};

// ==================== 字母索引导航 ====================
const {
  showAlphabetIndex: showAlphaRail,
  firstSongIndexByKey: railFirstKeys,
  activeIndexKey: railActiveKey,
  indexBarRef: railBarRef,
  isIndexDragging: railDragging,
  dragIndexKey: railDragKey,
  hoverIndexKey: railHoverKey,
  isIndexBarVisible: railShown,
  canLocateCurrentSong: canLocateNow,
  showLocateCurrentSongButton: showLocateFab,
  showScrollToTopButton: showTopFab,
  handleIndexHotspotEnter: onRailHotspotEnter,
  handleIndexHotspotMove: onRailHotspotMove,
  handleIndexHotspotLeave: onRailHotspotLeave,
  handleRootMouseMove: onRootMouseMove,
  handleRootMouseLeave: onRootMouseLeave,
  handleIndexPointerDown: onRailPointerDown,
  showIndexBar: wakeRail,
  scrollToCurrentSong: jumpToNowPlaying,
  scrollToTop: jumpToTop,
} = useSongTableAlphabetIndex({
  songs: segSongs,
  scrollTop: scrollPos,
  containerHeight: viewportH,
  containerRef: scrollHost,
  rootRef: tableRootEl,
  routePath: computed(() => route.path),
  currentViewMode,
  localSortMode,
  folderSortMode,
  activeRootPath,
  currentFolderFilter,
  folderTree,
  refreshFolder,
  expandFolderPath,
  listOffsetTop: hostOffset,
});

const railFloatClass = computed(() => (railShown.value
  ? 'opacity-100 translate-x-0 pointer-events-auto'
  : 'opacity-0 translate-x-2 pointer-events-none'));

const onTablePointerMove = (event: PointerEvent) => {
  onRootMouseMove(event);
  probeScrollbarZone(event);
};

const onTableMouseLeave = () => {
  onRootMouseLeave();
  scrollbarHot.value = false;
  scrollbarBusy.value = false;
  stopScrollbarTimer();
};

// 视口行变化 → 封面同步立即执行；预取/预热/下载标记推迟到可见区间稳定后一次，
// 避免滚动中每个中间区间都朝冷缓存发一轮并发 burst（各列表首滚卡顿 2s 的主因）
const VIEWPORT_PREFETCH_IDLE_MS = 150;
let viewportPrefetchIdleTimer: ReturnType<typeof setTimeout> | null = null;

const runViewportPrefetch = () => {
  const items = viewportData.value.items;
  preloadPriorityCovers(items.map(song => song.path));
  prefetchComments(items);
  void refreshSavedDownloads(items);
};

watch(
  () => viewportData.value.items,
  (items) => {
    applyCoverUrls(items);
    if (viewportPrefetchIdleTimer !== null) {
      clearTimeout(viewportPrefetchIdleTimer);
    }
    viewportPrefetchIdleTimer = setTimeout(() => {
      viewportPrefetchIdleTimer = null;
      runViewportPrefetch();
    }, VIEWPORT_PREFETCH_IDLE_MS);
  },
  { immediate: true },
);

// ==================== 行为处理 ====================
const triggerPlay = (song: Song) => {
  if (currentSong.value?.path === song.path && isPlaying.value) {
    return;
  }
  void launchFlyingCover(song.path, coverUrlFor(song.path));
  emit('play', song);
};

const onRowClick = (song: Song) => {
  if (!props.isBatchMode && clickToPlayMode.value === 'single') {
    triggerPlay(song);
  }
};

const onRowDblClick = (song: Song) => {
  if (!props.isBatchMode && clickToPlayMode.value !== 'single') {
    triggerPlay(song);
  }
};

const onRowContext = (event: MouseEvent, song: Song) => {
  emit('contextmenu', event, song);
};

const onRowPointerDown = (event: PointerEvent, song: Song, index: number) => {
  if (event.pointerType === 'mouse' && event.button !== 0) {
    return;
  }
  emit('drag-start', { event, song, index });
};

// 仅部分视图允许拖拽排序
const dragChipVisible = computed(() => {
  if (route.path === '/search' || route.path === '/online-detail') return false;
  return ['folder', 'playlist', 'all', 'artist', 'album', 'genre', 'year'].includes(currentViewMode.value);
});

const libraryState = useSongTableLibraryState({
  currentViewMode,
  searchQuery: libSearchText,
  librarySongs: libSongs,
  addLibraryFolder,
  scanLibrary,
});
const {
  showHeroScanCard: heroCardVisible,
  hasSearchQuery: queryActive,
  showFolderEmpty: folderIsEmpty,
  showLibraryChecking: scanChecking,
  showLibraryEmptyResult: scanEmptyResult,
  showLibraryOnboarding: needOnboarding,
  emptyStateMessage: emptyStateText,
  heroScanStatus: scanStatus,
  libraryScanPhaseLabel: heroPhaseLabel,
  retryHeroLibraryScan: redoScan,
} = libraryState;

const {
  heroTitle,
  heroPercent,
  heroPercentLabel,
  heroNote,
  heroDetail,
  emptyHint,
  checkingTitle,
  checkingDesc,
  emptyScanTitle,
  emptyScanDesc,
} = useSongTableHeroState({
  libraryState,
  libSongs,
  scanProgress,
  lastScanError,
});

const gotoArtist = (artistName: string) => {
  void openHomeArtist(artistName);
};

// ==================== 生命周期 ====================
let disposeWindowResize: (() => void) | null = null;

onMounted(() => {
  // 虚拟列表可见区间在拖拽中不必逐帧精确：缩放静止后一次性重测
  disposeWindowResize = subscribeWindowResizeSettled(measureViewport);
  measureViewport();
  fillSegmentFloor();
  void resumeViewportState();
  playRowEnterAnimation();
});

onActivated(() => {
  fillSegmentFloor();
  void resumeViewportState();
  playRowEnterAnimation();
});

onDeactivated(() => {
  stashScrollPos();
  stashCoverSnapshot();
});

onBeforeUnmount(() => {
  const host = scrollHost.value;
  // 页面滚动模式下宿主已回到顶部时无需重复记忆
  if (!(props.pageScrollMode && host && host.scrollTop === 0)) {
    stashScrollPos();
  }
  stashCoverSnapshot();
  stopScrollbarTimer();
  clearCoverState();
});

onUnmounted(() => {
  if (viewportPrefetchIdleTimer !== null) {
    clearTimeout(viewportPrefetchIdleTimer);
    viewportPrefetchIdleTimer = null;
  }
  disposeWindowResize?.();
});

defineExpose({ containerRef: scrollBodyEl });

const {
  enterAnimating,
  rowEnterStyle,
  rowShiftStyle,
  playRowEnterAnimation,
} = useSongTableRowMotion({
  songPaths: () => props.songPaths,
  songs: () => props.songs,
  staggerEnter: () => props.staggerEnter ?? false,
  viewportH,
});
</script>

<template>
  <div
    ref="tableRootEl"
    class="relative min-w-0 overflow-x-auto"
    :class="{ 'flex-1 min-h-0': !pageScrollMode }"
    @mouseleave="onTableMouseLeave"
    @pointermove="onTablePointerMove"
  >
    <div
      ref="scrollBodyEl"
      class="overflow-x-auto pb-8 pl-2.5 custom-scrollbar song-list-scroll-container"
      :class="{
        'song-list-scrollbar-active': scrollbarAwake,
        'h-full overflow-y-auto': !pageScrollMode,
      }"
      @scroll="handleScrollEvent"
    >
      <div class="relative w-full">
        <div :style="{ height: virtualPadTop }"></div>

        <div
          v-for="(song, rowOffset) in rowsForRender"
          :key="song.path"
          class="group relative flex w-full min-w-[580px] items-center gap-3 border-b border-black/5 pl-2 pr-6 [touch-action:none] select-none cursor-default hover:bg-black/5 dark:border-white/5 dark:hover:bg-white/5"
          :class="{ 'bg-red-500/10 dark:bg-red-500/20': selectedPaths.has(song.path), 'row-stagger-enter': enterAnimating }"
          :style="[rowShiftStyle(song.virtualIndex, song.path), rowEnterStyle(rowOffset)]"
          :data-index="song.virtualIndex" 
          @pointerdown="onRowPointerDown($event, song, song.virtualIndex)"
          @click="onRowClick(song)"
          @dblclick="onRowDblClick(song)"
          @contextmenu.prevent="onRowContext($event, song)"
          @dragstart.prevent 
        >
          <!-- 序号 / 播放状态 / 批量勾选 -->
          <div class="w-10 flex shrink-0 items-center justify-center">
            <div v-if="isBatchMode" class="flex items-center justify-center"> 
              <input
                type="checkbox"
                class="rounded text-[#EC4141] focus:ring-[#EC4141] pointer-events-none"
                :checked="selectedPaths.has(song.path)"
              />
            </div>
            <div v-else-if="currentSong?.path === song.path && isPlaying" class="flex w-5 h-5 items-center justify-center gap-[3px]">
              <span style="animation-delay: 0s" class="spectrum-bar w-[3px] rounded-full bg-[#EC4141]"></span>
              <span style="animation-delay: 0.2s" class="spectrum-bar w-[3px] rounded-full bg-[#EC4141]"></span>
              <span style="animation-delay: 0.4s" class="spectrum-bar w-[3px] rounded-full bg-[#EC4141]"></span>
            </div>
            <div v-else-if="currentSong?.path === song.path && !isPlaying" class="flex w-5 h-5 items-center justify-center gap-[3px]">
              <span class="w-[3px] rounded-full h-[6px] bg-[#EC4141]/60"></span>
              <span class="w-[3px] rounded-full h-[10px] bg-[#EC4141]/60"></span>
              <span class="w-[3px] rounded-full h-[4px] bg-[#EC4141]/60"></span>
            </div>
            <div v-else class="relative flex w-5 h-5 items-center justify-center">
              <span class="absolute inset-0 flex items-center justify-center text-xs font-mono text-gray-400 transition-opacity duration-150 group-hover:opacity-0 dark:text-white/40">
                {{ padRowIndex(song.virtualIndex) }}
              </span>
              <div class="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity duration-150 group-hover:opacity-100"> 
                <span v-if="dragChipVisible" class="text-gray-500 cursor-grab active:text-[#EC4141] dark:text-white/60">
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 6h16M4 12h16M4 18h16" /> 
                  </svg>
                </span>
                <span v-else class="text-gray-500 cursor-pointer hover:text-[#EC4141] dark:text-white/60" @click.stop="triggerPlay(song)" @dblclick.stop.prevent>
                  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" class="h-5 w-5" fill="currentColor">
                    <path clip-rule="evenodd" fill-rule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zM9.555 7.168A1 1 0 008 8v4a1 1 0 001.555.832l3-2a1 1 0 000-1.664l-3-2z" />
                  </svg>
                </span>
              </div>
            </div>
          </div>

          <!-- 封面 -->
          <div
            class="w-12 h-12 flex items-center justify-center shrink-0 overflow-hidden rounded-lg bg-gray-200/50 relative border border-black/5 text-gray-400 dark:bg-white/5 dark:text-white/40 dark:border-white/5"
            :data-cover-path="song.path"
          >
            <img
              v-if="coverUrlFor(song.path)"
              :src="coverUrlFor(song.path)"
              class="w-full h-full object-cover transition-opacity duration-300"
              alt="Cover"
              decoding="async"
              referrerpolicy="no-referrer"
              @error="handleCoverError"
            />
            <svg v-else xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="h-5 w-5 opacity-40 absolute inset-0 m-auto" fill="none" stroke="currentColor">
              <path d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" />
            </svg>
          </div>

          <!-- 标题 + 评论 + 推荐理由 + 歌手 -->
          <div class="flex-[1_1_40%] flex max-w-[44%] min-w-[100px] flex-col justify-center gap-0.5">
            <div class="flex min-w-0 items-baseline gap-1.5 leading-snug">
              <span class="truncate min-w-0 text-[15px] text-gray-900 font-semibold dark:text-gray-100">{{ titleTextOf(song) }}</span>
              <span
                v-if="showsComment(song)"
                class="max-w-[42%] shrink-0 truncate text-xs font-medium text-gray-500 dark:text-white/45" 
                :title="commentOf(song)"
              >（{{ commentOf(song) }}）</span>
              <span
                v-if="reasonOf(song)"
                class="max-w-[42%] shrink-0 truncate text-xs font-medium text-[#EC4141]/75 dark:text-[#EC4141]/60"
                :title="reasonOf(song)"
              >（{{ reasonOf(song) }}）</span>
            </div>
            <div class="flex items-center gap-1.5 text-xs text-gray-900 leading-snug dark:text-gray-100">
              <span v-if="currentViewMode === 'album'" class="truncate flex flex-wrap items-center gap-1" :title="song.artist">
                <template v-for="(artistName, artistIndex) in artistChips(song)" :key="`${song.path}-${artistName}`">
                  <button type="button" class="truncate transition-colors hover:text-[#EC4141]" @click.stop="gotoArtist(artistName)">{{ artistName }}</button>
                  <span v-if="artistIndex < artistChips(song).length - 1" class="opacity-60">/</span>
                </template>
              </span>
              <span v-else class="truncate" :title="song.artist">{{ song.artist }}</span>
            </div>
          </div>

          <!-- 专辑 -->
          <div :title="song.album" class="truncate flex-1 min-w-[9rem] text-xs text-gray-900 dark:text-gray-100">{{ song.album }}</div>

          <!-- 格式 + 下载状态 -->
          <div class="w-16 flex shrink-0 items-center justify-center gap-1 text-center text-xs font-mono text-gray-500 dark:text-white/50">
            <span class="truncate min-w-0" :title="formatCellOf(song)">{{ formatCellOf(song) }}</span>
            <template v-if="isStreamSong(song)">
              <div
                v-if="isFetchingSong(song)"
                class="relative w-5 h-5 shrink-0 text-[#EC4141]"
                :title="downloadingTitle()"
              >
                <svg class="w-full h-full -rotate-90" viewBox="0 0 20 20">
                  <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-opacity="0.15" stroke-width="4" />
                  <circle
                    cx="10" cy="10" r="7" fill="none" stroke="currentColor"
                    stroke-width="4" stroke-linecap="round"
                    :stroke-dasharray="43.98"
                    :stroke-dashoffset="43.98 * (1 - dlStore.progress / 100)"
                    class="transition-[stroke-dashoffset] duration-150"
                  />
                </svg>
              </div>
              <CircleCheck
                v-else-if="!downloadCompletedAsLocal && savedStreamPaths.has(song.path)"
                class="w-4 h-4 shrink-0 text-emerald-500"
                :title="savedTitleOf(song)"
              />
              <button
                v-else-if="!savedStreamPaths.has(song.path)"
                type="button"
                class="shrink-0 text-gray-400 transition-colors cursor-pointer hover:text-[#EC4141] dark:text-white/40"
                :title="fetchTitleOf(song)"
                @click.stop="startSongDownload(song)"
              >
                <Download class="w-3.5 h-3.5" />
              </button>
            </template>
          </div>

          <!-- 收藏 + 时长 -->
          <div class="flex shrink-0 items-center gap-3 text-xs font-mono text-gray-900 dark:text-gray-100" :class="{ 'pointer-events-none opacity-20': dragSession.active }">
            <button v-if="!isBatchMode" class="focus:outline-none" @click.stop="handleFavoriteClick(song)">
              <svg v-if="isFavorite(song)" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" class="h-4 w-4 text-[color:var(--favorite-color)]" fill="currentColor">
                <path clip-rule="evenodd" fill-rule="evenodd" d="M3.172 5.172a4 4 0 015.656 0L10 6.343l1.172-1.171a4 4 0 115.656 5.656L10 17.657l-6.828-6.829a4 4 0 010-5.656z" />
              </svg>
              <svg v-else xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="h-4 w-4 text-gray-400 opacity-0 group-hover:opacity-100 hover:text-gray-600 dark:text-white/40 dark:hover:text-white" fill="none" stroke="currentColor">
                <path d="M4.318 6.318a4.5 4.5 0 000 6.364L12 20.364l7.682-7.682a4.5 4.5 0 00-6.364-6.364L12 7.636l-1.318-1.318a4.5 4.5 0 00-6.364 0z" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" />
              </svg>
            </button>
            <span class="w-10 text-right">{{ formatDuration(rowDuration(song)) }}</span>
          </div>

          <!-- 来源标签 -->
          <div class="w-16 flex shrink-0 items-center justify-center">
            <span
              v-if="(isStreamSong(song) || song.path?.startsWith('cloud://')) && !(downloadCompletedAsLocal && savedStreamPaths.has(song.path))"
              class="max-w-full truncate rounded-full border border-[#EC4141]/20 bg-[#EC4141]/10 px-1.5 py-[1px] text-[10px] font-bold text-[#EC4141]"
              :title="getSongSourceTag(song).label"
            >{{ getSongSourceTag(song).label }}</span>
            <span
              v-else-if="!hideLocalSourceTag"
              class="whitespace-nowrap rounded-full border border-[#EC4141]/20 bg-[#EC4141]/10 px-1.5 py-[1px] text-[10px] font-bold text-[#EC4141]"
            >本地</span>
          </div>
        </div>

        <div :style="{ height: virtualPadBottom }"></div>
      </div>

      <!-- 空态 -->
      <div v-if="totalRows === 0" class="py-20 flex flex-col justify-center items-center select-none text-gray-500 dark:text-white/60">
        <template v-if="needOnboarding || folderIsEmpty || queryActive">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="w-16 h-16 mb-4 text-gray-300 dark:text-white/20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M4 7.25a2 2 0 012-2h3.35c.52 0 1.02.2 1.4.56l1.1 1.04c.38.36.88.56 1.4.56H18a2 2 0 012 2v7.35a2 2 0 01-2 2H6a2 2 0 01-2-2V7.25z" />
            <path d="M14.5 13.2V9.8l3.4-.7v3.4" />
            <circle r="1.45" cx="12.8" cy="13.6" />
            <circle r="1.45" cx="16.2" cy="12.9" />
          </svg>
          <p class="mb-6 text-[15px]">{{ emptyHint }}</p>
          <button v-if="needOnboarding" class="flex items-center gap-2 px-6 py-2.5 bg-[#EC4141] text-white hover:bg-[#b92f2f] rounded-full text-[14px] font-medium transition-colors shadow-sm" @click="addLibraryFolder">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
            &#28155;&#21152;&#26412;&#22320;&#38899;&#20048;</button>
        </template>
        <template v-else-if="scanChecking">
          <div class="flex h-14 w-14 items-center justify-center rounded-full bg-white/70 shadow-[0_10px_30px_rgba(15,23,42,0.08)] dark:bg-white/10"> 
            <div class="h-6 w-6 rounded-full border-2 border-[#ec4141]/25 border-t-[#ec4141] scan-spinner"></div> 
          </div>
          <p class="mt-5 text-[15px] font-medium text-gray-700 dark:text-white/80">{{ checkingTitle }}</p>
          <p class="mt-2 text-[13px] opacity-70">{{ checkingDesc }}</p>
        </template>
        <template v-else-if="scanEmptyResult">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="w-16 h-16 mb-4 text-gray-300 dark:text-white/20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
            <path d="M4 7.25a2 2 0 012-2h3.35c.52 0 1.02.2 1.4.56l1.1 1.04c.38.36.88.56 1.4.56H18a2 2 0 012 2v7.35a2 2 0 01-2 2H6a2 2 0 01-2-2V7.25z" />
            <path d="M14.5 13.2V9.8l3.4-.7v3.4" />
            <circle r="1.45" cx="12.8" cy="13.6" />
            <circle r="1.45" cx="16.2" cy="12.9" />
          </svg>
          <p class="mb-2 text-[15px]">{{ emptyScanTitle }}</p>
          <p class="text-[13px] opacity-70"> 
            {{ emptyScanDesc }}
          </p>
        </template>
        <template v-else-if="currentViewMode === 'playlist'"> 
          <p>{{ emptyStateText }}</p>
        </template>
        <template v-else> 
          <p>{{ emptyStateText }}</p>
        </template>
      </div>
    </div>

    <!-- 扫描英雄卡 -->
    <Teleport to="body"> 
      <transition name="library-hero"> 
        <div v-if="heroCardVisible" class="library-hero-overlay">
          <div :class="'library-hero-backdrop'"></div>

          <div class="library-hero-card" :class="`library-hero-card-${scanStatus}`">
            <p class="library-hero-phase">{{ heroPhaseLabel }}</p>
            <h3 class="library-hero-title">{{ heroTitle }}</h3>

            <div class="library-hero-progress-track"> 
              <div
                class="library-hero-progress-fill" 
                :class="{ 'scan-progress-indeterminate': scanProgress && scanProgress.total <= 0 && scanStatus === 'scanning' }"
                :style="{ width: `${heroPercent}%` }"
              ></div>
            </div>

            <div class="library-hero-progress-meta"> 
              <span class="library-hero-progress-note" :title="heroDetail">{{ heroDetail }}</span>
              <span class="library-hero-progress-value">{{ heroNote }} &middot; {{ heroPercentLabel }}</span>
            </div>

            <div v-if="scanStatus === 'error'" class="library-hero-actions">
              <button type="button" class="hero-primary-btn" @click="redoScan">&#37325;&#26032;&#25195;&#25551;</button>
              <button type="button" class="hero-secondary-btn" @click="addLibraryFolder">&#37325;&#26032;&#36873;&#25321;&#25991;&#20214;&#22841;</button> 
            </div>
          </div>
        </div>
      </transition> 
    </Teleport>

    <!-- 字母索引导航 -->
    <div v-if="showAlphaRail" class="pointer-events-none absolute inset-y-0 right-0 z-20 flex w-16 items-center justify-end pr-3">
      <div
        class="flex flex-col items-center gap-2 transition-all duration-300 ease-out" 
        :class="railFloatClass"
        @mouseenter="onRailHotspotEnter"
        @mousemove="onRailHotspotMove"
        @mouseleave="onRailHotspotLeave"
      >
        <div
          ref="railBarRef"
          class="flex flex-col items-center gap-[1px] rounded-full bg-white px-1 py-2 shadow-[0_8px_24px_rgba(0,0,0,0.08)] dark:bg-black" 
        >
          <button
            v-for="key in INDEX_KEYS" 
            :key="key"
            type="button" 
            class="index-nav-item" 
            :class="{
              'index-nav-item-active': railActiveKey === key,
              'index-nav-item-hover': railHoverKey === key && railActiveKey !== key && railDragKey !== key,
              'index-nav-item-drag': railDragKey === key && railActiveKey !== key,
              'index-nav-item-disabled': !railFirstKeys.has(key),
            }"
            :disabled="!railFirstKeys.has(key)"
            @mouseenter="railHoverKey = key; wakeRail()"
            @mouseleave="railHoverKey = null"
            @pointerdown="onRailPointerDown($event, key)"
          >{{ key }}</button>
        </div>
      </div>
    </div>

    <!-- 回顶 / 定位悬浮按钮 -->
    <Teleport
      :disabled="!pageScrollMode || !scrollContainerRef"
      :to="scrollContainerRef"
    >
      <div class="grid grid-cols-[36px_36px] gap-3" :class="pageScrollMode ? 'sticky bottom-6 z-[60] ml-auto mr-6 w-fit' : 'absolute right-6 bottom-6 z-30'">
        <div class="h-9 w-9">
          <transition name="locate-fab">
            <button
              v-if="appPrefs.enableScrollToTopButton && showTopFab"
              type="button"
              title="回到顶部"
              class="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200/50 bg-white/80 text-gray-500 shadow-[0_4px_16px_rgba(0,0,0,0.08)] backdrop-blur-md transition-all duration-300 hover:-translate-y-0.5 hover:bg-white hover:text-[#ec4141] hover:shadow-[0_6px_20px_rgba(0,0,0,0.12)] cursor-pointer dark:border-white/10 dark:bg-black/50 dark:text-gray-400 dark:shadow-[0_4px_16px_rgba(0,0,0,0.3)] dark:hover:bg-gray-800 dark:hover:text-[#ec4141]"
              @click="jumpToTop"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor">
                <path d="M5 12l7-7 7 7M12 5v14" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" />
              </svg>
            </button>
          </transition>
        </div>

        <div class="h-9 w-9">
          <transition name="locate-fab">
            <button
              v-if="showLocateFab"
              type="button"
              :disabled="!canLocateNow"
              title="定位当前播放歌曲"
              class="flex h-9 w-9 items-center justify-center rounded-full border border-gray-200/50 bg-white/80 text-gray-500 shadow-[0_4px_16px_rgba(0,0,0,0.08)] backdrop-blur-md transition-all duration-300 dark:border-white/10 dark:bg-black/50 dark:text-gray-400 dark:shadow-[0_4px_16px_rgba(0,0,0,0.3)]"
              :class="canLocateNow ? 'hover:bg-white hover:text-[#ec4141] hover:-translate-y-0.5 hover:shadow-[0_6px_20px_rgba(0,0,0,0.12)] cursor-pointer dark:hover:bg-gray-800 dark:hover:text-[#ec4141]' : 'cursor-not-allowed opacity-40'"
              @click="jumpToNowPlaying"
            >
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" class="h-[18px] w-[18px]" fill="none" stroke="currentColor">
                <path d="M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" />
                <circle r="3.25" cx="12" cy="12" stroke-width="1.8" />
              </svg>
            </button>
          </transition>
        </div>
      </div>
    </Teleport>

    <!-- 拖拽索引气泡 -->
    <Teleport to="body"> 
      <transition name="index-bubble"> 
        <div v-if="railDragging && railDragKey" class="pointer-events-none fixed inset-0 z-[9998] flex items-center justify-center">
          <div class="rounded-[28px] bg-black/72 px-7 py-5 text-5xl font-bold tracking-[0.12em] text-white shadow-2xl backdrop-blur-xl dark:bg-black/78">{{ railDragKey }}</div>
        </div>
      </transition> 
    </Teleport>
  </div>
</template>

<style scoped> /* 样式 */
/* ===== 滚动容器与滚动条 ===== */
.song-list-scroll-container { overflow-anchor: none; }

/* staggerEnter：进入时行自下而上错峰浮入（与歌手/专辑/榜单页同一套曲线与步长）。 */
.row-stagger-enter { animation: row-stagger-in 0.6s cubic-bezier(0.16, 1, 0.3, 1) backwards; }

@keyframes row-stagger-in {
  from { opacity: 0; transform: translateY(30px) scale(0.96); }
  to { opacity: 1; transform: translateY(0) scale(1); }
}

.song-list-scroll-container::-webkit-scrollbar { width: 10px; }
.song-list-scroll-container::-webkit-scrollbar-track { background: transparent; }
.song-list-scroll-container::-webkit-scrollbar-thumb { /* 样式 */
  border: 3px solid transparent; background-color: rgba(0,0,0,.14); background-clip: content-box; border-radius: 9999px;
}
.song-list-scroll-container::-webkit-scrollbar-thumb:hover { border-width: 2px; background-color: rgba(236,65,65,.68); }
html.dark .song-list-scroll-container::-webkit-scrollbar-thumb { background-color: rgba(255,255,255,.22); }
html.dark .song-list-scroll-container.song-list-scrollbar-active::-webkit-scrollbar-thumb { background-color: rgba(236,65,65,.72); }
html.dark .song-list-scroll-container::-webkit-scrollbar-thumb:hover { background-color: rgba(236,65,65,.82); }

/* ===== 播放频谱与扫描动画 ===== */
.spectrum-bar { animation: spectrum 1s ease-in-out infinite; }
.scan-spinner { animation: scan-spin .9s linear infinite; }

/* ===== 扫描英雄卡 ===== */
.library-hero-overlay { position: fixed; inset: 0; z-index: 170; display: flex; align-items: center; justify-content: center; padding: 1.5rem; }
.library-hero-backdrop { position: absolute; inset: 0; background: rgba(244,246,250,.72); backdrop-filter: blur(4px); }
.library-hero-card { /* 样式 */
  position: relative; z-index: 1; width: min(100%, 500px); overflow: hidden;
  padding: 1.55rem 1.6rem 1.2rem; border: 1px solid rgba(255,255,255,.68); border-radius: 20px;
  background: linear-gradient(180deg, rgba(255,255,255,.76), rgba(248,250,252,.8));
  box-shadow: 0 16px 40px rgba(15,23,42,.12), 0 2px 12px rgba(15,23,42,.05), inset 0 1px 0 rgba(255,255,255,.92);
  backdrop-filter: blur(30px) saturate(1.04); /* 样式 */
}
.library-hero-card-success { background: linear-gradient(180deg, rgba(247,252,249,.8), rgba(242,249,245,.82)); }
.library-hero-card-error { background: linear-gradient(180deg, rgba(255,248,248,.82), rgba(253,243,243,.84)); }
.library-hero-phase { margin: 0 0 .55rem; font-size: .74rem; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: rgba(79,92,112,.78); }
.library-hero-card-success .library-hero-phase { color: rgba(6,95,70,.78); }
.library-hero-card-error .library-hero-phase { color: rgba(185,28,28,.78); }
.library-hero-title { margin: 0; font-size: clamp(1.58rem, 2.7vw, 2.02rem); line-height: 1.16; letter-spacing: -.025em; color: rgb(15,23,42); }
.library-hero-progress-track { overflow: hidden; height: .52rem; border-radius: 9999px; background: rgba(15,23,42,.08); margin-top: 1rem; }
.library-hero-progress-fill { position: relative; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #0a66ff 0%, #3b82f6 100%); transition: width .3s ease-out; }
.library-hero-card-success .library-hero-progress-fill { background: linear-gradient(90deg, #059669 0%, #10b981 100%); }
.library-hero-card-error .library-hero-progress-fill { background: linear-gradient(90deg, #dc2626 0%, #f87171 100%); }
.library-hero-progress-meta { display: flex; justify-content: space-between; gap: .75rem; margin-top: .6rem; font-size: .78rem; color: rgba(71,85,105,.78); }
.library-hero-progress-note { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.library-hero-progress-value { flex-shrink: 0; color: rgba(15,23,42,.56); }
.library-hero-actions { display: flex; flex-wrap: wrap; gap: .7rem; margin-top: .9rem; }
.hero-primary-btn, /* 样式 */
.hero-secondary-btn { /* 样式 */
  display: inline-flex; align-items: center; justify-content: center; min-width: 132px; border-radius: 9999px;
  padding: .82rem 1.3rem; font-size: .94rem; font-weight: 700;
  transition: transform .18s ease, background-color .18s ease, border-color .18s ease, color .18s ease, box-shadow .18s ease;
}
.hero-primary-btn { color: white; background: linear-gradient(180deg, #1677ff, #0a66ff); box-shadow: 0 10px 20px rgba(10,102,255,.18); }
.hero-primary-btn:hover { transform: translateY(-1px); box-shadow: 0 14px 24px rgba(10,102,255,.22); }
.hero-secondary-btn { border: 1px solid rgba(15,23,42,.1); background: rgba(255,255,255,.72); color: rgb(31,41,55); }
.hero-secondary-btn:hover { transform: translateY(-1px); background: rgba(255,255,255,.94); }

@media (max-width: 720px) { /* 样式 */
  .library-hero-overlay { padding: 1rem; }
  .library-hero-card { padding: 1.45rem 1.2rem 1.15rem; }
  .library-hero-progress-meta { flex-direction: column; align-items: flex-start; }
}

/* ===== 字母索引导航 ===== */
.index-nav-item { /* 样式 */
  width: 1.05rem; height: .78rem; border-radius: 9999px; font-size: .58rem; line-height: 1;
  color: rgba(75,85,99,.85);
  transition: background-color .18s ease, color .18s ease, transform .18s ease;
}
.index-nav-item:hover { background: rgba(15,23,42,.08); color: rgb(17,24,39); }
.index-nav-item-active { background: rgba(236,65,65,.18); color: #ec4141; transform: scale(1.06); }
.index-nav-item-hover { background: rgba(15,23,42,.08); color: rgb(17,24,39); }
.index-nav-item-drag { background: rgba(15,23,42,.12); color: rgb(17,24,39); transform: scale(1.04); }
.index-nav-item-disabled { opacity: .25; cursor: not-allowed; pointer-events: none; }

/* ===== 英雄卡暗色模式 ===== */
html.dark .library-hero-backdrop { background: rgba(2,6,23,.68); backdrop-filter: blur(4px); }
html.dark .library-hero-card { /* 样式 */
  border-color: rgba(255,255,255,.08);
  background: linear-gradient(180deg, rgba(12,18,28,.8), rgba(10,16,25,.84));
  box-shadow: 0 18px 44px rgba(0,0,0,.34), inset 0 1px 0 rgba(255,255,255,.05);
}
html.dark .library-hero-card-success { background: linear-gradient(180deg, rgba(7,46,39,.84), rgba(8,58,47,.86)); }
html.dark .library-hero-card-error { background: linear-gradient(180deg, rgba(67,13,13,.84), rgba(82,18,18,.86)); }
html.dark .library-hero-title, /* 样式 */
html.dark .library-hero-progress-value { color: rgba(255,255,255,.96); }
html.dark .library-hero-phase { color: rgba(191,201,216,.8); }
html.dark .library-hero-card-success .library-hero-phase { color: rgba(110,231,183,.82); }
html.dark .library-hero-card-error .library-hero-phase { color: rgba(252,165,165,.88); }
html.dark .library-hero-progress-meta, /* 样式 */
html.dark .library-hero-progress-note { color: rgba(226,232,240,.72); }

/* ===== 字母索引暗色模式 ===== */
html.dark .index-nav-item { color: rgba(255,255,255,.72); }
html.dark .index-nav-item:hover { background: rgba(255,255,255,.1); color: rgba(255,255,255,.96); }
html.dark .index-nav-item-active { background: rgba(236,65,65,.24); color: #fda4af; }
html.dark .index-nav-item-hover { background: rgba(255,255,255,.1); color: rgba(255,255,255,.96); }
html.dark .index-nav-item-drag { background: rgba(255,255,255,.14); color: rgba(255,255,255,.98); }

/* ===== 过渡动画 ===== */
.index-bubble-enter-active, /* 样式 */
.index-bubble-leave-active { transition: opacity .18s ease, transform .18s ease; }
.index-bubble-enter-from, /* 样式 */
.index-bubble-leave-to { opacity: 0; transform: scale(.92); }

.locate-fab-enter-active, /* 样式 */
.locate-fab-leave-active { transition: opacity .18s ease, transform .18s ease; }
.locate-fab-enter-from, /* 样式 */
.locate-fab-leave-to { opacity: 0; transform: translateY(8px) scale(.94); }

.library-hero-enter-active, /* 样式 */
.library-hero-leave-active { transition: opacity .22s ease, transform .22s ease; }
.library-hero-enter-from, /* 样式 */
.library-hero-leave-to { opacity: 0; transform: scale(.98); }

/* ===== 关键帧 ===== */
.scan-progress-indeterminate { min-width: 28%; animation: scan-progress-indeterminate 1.1s ease-in-out infinite alternate; }
@keyframes scan-progress-indeterminate { from { transform: translateX(-14%); } to { transform: translateX(14%); } }
@keyframes scan-spin { to { transform: rotate(360deg); } }
html.dark .hero-secondary-btn { border-color: rgba(255,255,255,.12); background: rgba(255,255,255,.06); color: rgba(255,255,255,.9); }
html.dark .hero-secondary-btn:hover { background: rgba(255,255,255,.12); }
@keyframes spectrum { /* 样式 */
  0%,100% { height: 4px; }
  25% { height: 14px; } /* 样式 */
  50% { height: 6px; } /* 样式 */
  75% { height: 12px; } /* 样式 */
}
</style>
