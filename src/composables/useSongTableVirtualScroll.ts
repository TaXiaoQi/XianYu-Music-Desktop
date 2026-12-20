import { computed, ref, watch, type Ref } from 'vue';
import type { Song } from '../types';
import { listScrollCache } from '../caches/imageCaches';
import { useListScrollMemory } from './useListScrollMemory';
import { DEFAULT_SCROLLBAR_HOT_ZONE_PX, isPointerNearVerticalScrollbar } from '../utils/scrollbarActivity';

// ==================== 布局与滚动参数 ====================
export const ROW_PX = 72;                 // 单行固定高度（像素）
export const RENDER_OVERSCAN_ROWS = 20;   // 视口上下额外预渲染的行数
const SEG_PAD_ROWS = 4;            // 每个分段在视口容量之外再补的行数
const SEG_MIN_BATCH = 20;          // 分段加载的单批下限
const LOAD_MORE_TRIGGER_ROWS = 10; // 距离底部多少行时触发追加分段

interface UseSongTableVirtualScrollOptions {
  songPaths: () => string[] | undefined;
  songs: () => Song[];
  resolveSongByPath: () => ((path: string) => Song | null) | undefined;
  pageScrollMode: () => boolean;
  scrollContainerRef: () => HTMLElement | null;
  disableScrollMemory: () => boolean;
  memoryScopeKey: () => string;
  indexOffset: () => number | undefined;
  localSortMode: Ref<string>;
  folderSortMode: Ref<string>;
  routePath: () => string;
  /** 分段耗尽后请求外部追加数据 */
  onLoadMore: () => void;
  /** 数据源变化（追加/重置）时同步清空衍生缓存 */
  onRowsChanged: () => void;
}

/**
 * 歌曲表格虚拟滚动：分段懒加载、滚动位置记忆、视口窗口计算与滚动条热区联动。
 */
export function useSongTableVirtualScroll(options: UseSongTableVirtualScrollOptions) {
  const {
    songPaths,
    songs,
    resolveSongByPath,
    pageScrollMode,
    scrollContainerRef,
    disableScrollMemory,
    memoryScopeKey,
    indexOffset,
    localSortMode,
    folderSortMode,
    routePath,
    onLoadMore,
    onRowsChanged,
  } = options;

// ==================== 核心状态 ====================
const tableRootEl = ref<HTMLElement | null>(null);
const scrollBodyEl = ref<HTMLElement | null>(null);
const scrollPos = ref(0);
const viewportH = ref(600);
const hostOffset = ref(0);
const segRenderedRows = ref(0);
const scrollbarHot = ref(false);
const scrollbarBusy = ref(false);
const scrollbarAwake = computed(() => scrollbarHot.value || scrollbarBusy.value);

let scrollbarHideTimer: number | null = null;

// 页面滚动模式下，实际滚动宿主可能是外层容器
const scrollHost = computed(() =>
  pageScrollMode() ? (scrollContainerRef() ?? null) : scrollBodyEl.value,
);

// 仅记忆三类路由的滚动位置
const normalizeMemoryRoute = (path: string) =>
  ['/', '/favorites', '/recent'].includes(path) ? path : '/';
const memoryRoute = ref(normalizeMemoryRoute(routePath()));

watch(
  routePath,
  (path) => {
    if (!['/', '/favorites', '/recent'].includes(path)) {
      return;
    }
    memoryRoute.value = path;
  },
  { immediate: true },
);

// 视口容量 → 分段批量
const rowsPerViewport = () => Math.max(
  1,
  Math.ceil(viewportH.value / ROW_PX) + SEG_PAD_ROWS,
);
const segBatchRows = () => Math.max(
  SEG_MIN_BATCH,
  rowsPerViewport(),
);

// 滚动记忆键：路由 + 作用域 + 排序方式
const scrollMemoryKey = computed(() =>
  [
    'song-table',
    memoryRoute.value,
    memoryScopeKey(),
    localSortMode.value,
    folderSortMode.value,
  ].join('::'),
);

// 回卷到首个分段
const rewindSegment = () => {
  segRenderedRows.value = Math.min(totalRows.value, segBatchRows());
  scrollPos.value = 0;
  // 页面滚动模式下若已有历史滚动缓存，则不强制归零
  if (pageScrollMode() && listScrollCache.get(scrollMemoryKey.value) !== undefined) {
    return;
  }
  if (scrollHost.value) {
    scrollHost.value.scrollTop = 0;
  }
};

// 追加一个分段
const growSegment = () => {
  if (segRenderedRows.value >= totalRows.value) return;
  segRenderedRows.value = Math.min(
    totalRows.value,
    segRenderedRows.value + segBatchRows(),
  );
};

// 保证至少铺满一个分段
const fillSegmentFloor = () => {
  if (segRenderedRows.value === 0 && totalRows.value > 0) {
    rewindSegment();
    return;
  }
  if (segRenderedRows.value < segBatchRows()) {
    segRenderedRows.value = Math.min(totalRows.value, segBatchRows());
  }
};

// 数据源总行数（优先使用路径列表）
const totalRows = computed(() => songPaths()?.length ?? songs().length);

// 当前已渲染分段对应的歌曲数组
const segSongs = computed<Song[]>(() => {
  if (totalRows.value === 0) return [];
  const limit = segRenderedRows.value || rowsPerViewport();
  const cut = Math.min(totalRows.value, limit);

  const paths = songPaths();
  const resolveByPath = resolveSongByPath();
  if (paths && resolveByPath) {
    return paths
      .slice(0, cut)
      .map(path => resolveByPath(path) ?? null)
      .filter((song): song is Song => !!song);
  }
  return songs().slice(0, cut);
});

// 监听数据源变化：识别“追加”与“重置”两种形态
let lastLen = -1;
let lastHead = '';
let lastTail = '';
watch(() => songPaths() ?? songs(), (rows) => {
  const len = rows.length;
  const headRaw = len > 0 ? rows[0] : '';
  const tailRaw = len > 0 ? rows[len - 1] : '';
  const headKey = typeof headRaw === 'string' ? headRaw : headRaw?.path ?? '';
  const tailKey = typeof tailRaw === 'string' ? tailRaw : tailRaw?.path ?? '';

  if (len === lastLen && headKey === lastHead && tailKey === lastTail) {
    return;
  }

  const appending = len > lastLen && headKey === lastHead && lastLen >= 0;
  lastLen = len;
  lastHead = headKey;
  lastTail = tailKey;

  if (appending) {
    segRenderedRows.value = Math.min(totalRows.value, Math.max(segRenderedRows.value, segBatchRows()));
  } else {
    rewindSegment();
  }
  onRowsChanged();
}, { immediate: true });

const readScrollTop = () => {
  if (scrollHost.value) {
    scrollPos.value = scrollHost.value.scrollTop;
  }
};

const measureViewport = () => {
  if (scrollHost.value) {
    viewportH.value = scrollHost.value.clientHeight;
  }
  fillSegmentFloor();
};

// 页面滚动模式下测量列表相对滚动宿主的偏移
const trackHostOffset = () => {
  const inner = scrollBodyEl.value;
  const outer = scrollHost.value;
  if (pageScrollMode() && inner && outer && inner !== outer) {
    hostOffset.value = Math.max(0, inner.getBoundingClientRect().top - outer.getBoundingClientRect().top);
  } else {
    hostOffset.value = 0;
  }
};

// 滚动位置记忆
const {
  saveScrollPosition: stashScrollPos,
  restoreScrollPosition: regainScrollPos,
} = useListScrollMemory(scrollMemoryKey, scrollHost, { disabled: disableScrollMemory() });

// 页面滚动模式下，数据就绪后尝试恢复历史滚动位置
watch(
  () => (pageScrollMode() ? totalRows.value : -1),
  (count) => {
    if (pageScrollMode() && count > 0 && listScrollCache.get(scrollMemoryKey.value) !== undefined) {
      void regainScrollPos();
    }
  },
);

// ==================== 虚拟滚动窗口计算 ====================
const viewportData = computed(() => {
  const rows = Array.isArray(segSongs.value) ? segSongs.value : [];
  const count = rows.length;
  const first = Math.floor(scrollPos.value / ROW_PX);
  const visible = Math.ceil(viewportH.value / ROW_PX);
  const from = Math.max(0, first - RENDER_OVERSCAN_ROWS);
  const to = Math.min(count, first + visible + RENDER_OVERSCAN_ROWS);

  return {
    items: rows.slice(from, to).map((song, i) => ({
      ...song,
      virtualIndex: from + i + (indexOffset() ?? 0),
    })),
    paddingTop: from * ROW_PX,
    paddingBottom: (count - to) * ROW_PX,
  };
});

const virtualPadTop = computed(() => `${viewportData.value?.paddingTop ?? 0}px`);
const virtualPadBottom = computed(() => `${viewportData.value?.paddingBottom ?? 0}px`);
const rowsForRender = computed(() => viewportData.value?.items ?? []);

// ==================== 滚动条热区与滚动联动 ====================
const stopScrollbarTimer = () => {
  if (scrollbarHideTimer !== null) {
    window.clearTimeout(scrollbarHideTimer);
    scrollbarHideTimer = null;
  }
};

const wakeScrollbar = () => {
  scrollbarBusy.value = true;
  stopScrollbarTimer();
  scrollbarHideTimer = window.setTimeout(() => {
    scrollbarBusy.value = false;
    scrollbarHideTimer = null;
  }, 900);
};

const probeScrollbarZone = (event: MouseEvent | PointerEvent) => {
  if (!scrollHost.value) {
    scrollbarHot.value = false;
    return;
  }
  scrollbarHot.value = isPointerNearVerticalScrollbar(
    event.clientX,
    scrollHost.value.getBoundingClientRect(),
    DEFAULT_SCROLLBAR_HOT_ZONE_PX,
  );
};

const handleScrollEvent = (event: Event) => {
  const el = event.target as HTMLElement;
  scrollPos.value = el.scrollTop;
  trackHostOffset();
  // 接近底部时先补分段，分段耗尽再请求外部加载更多
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - ROW_PX * LOAD_MORE_TRIGGER_ROWS) {
    growSegment();
    if (segRenderedRows.value >= totalRows.value) {
      onLoadMore();
    }
  }
  wakeScrollbar();
};

// 外层滚动容器切换时重挂滚动监听
watch(
  () => scrollContainerRef(),
  (el, _oldEl, onCleanup) => {
    if (!el) return;
    el.addEventListener('scroll', handleScrollEvent, { passive: true });
    trackHostOffset();
    onCleanup(() => {
      el.removeEventListener('scroll', handleScrollEvent);
    });
  },
  { immediate: true },
);

  return {
    tableRootEl,
    scrollBodyEl,
    scrollPos,
    viewportH,
    hostOffset,
    segRenderedRows,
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
    rewindSegment,
    growSegment,
    fillSegmentFloor,
    readScrollTop,
    measureViewport,
    trackHostOffset,
    probeScrollbarZone,
    handleScrollEvent,
    stopScrollbarTimer,
    stashScrollPos,
    regainScrollPos,
  };
}
