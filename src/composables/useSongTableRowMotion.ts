import { computed, onUnmounted, ref, type Ref } from 'vue';
import type { Song } from '../types';
import { dragSession } from './dragState';
import { ROW_PX, RENDER_OVERSCAN_ROWS } from './useSongTableVirtualScroll';

interface UseSongTableRowMotionOptions {
  songPaths: () => string[] | undefined;
  songs: () => Song[];
  staggerEnter: () => boolean;
  viewportH: Ref<number>;
}

/** 拖拽排序的行位移动画与入场逐行动画（staggerEnter 开启时）。 */
export function useSongTableRowMotion(options: UseSongTableRowMotionOptions) {
  const { songPaths, songs, staggerEnter, viewportH } = options;

// ==================== 拖拽排序的行位移动画 ====================
const draggingPath = computed(() => {
  if (!dragSession.active || !dragSession.songs.length) return '';
  return dragSession.songs[0]?.path ?? '';
});

const draggingPos = computed(() => {
  if (!draggingPath.value) return -1;
  const paths = songPaths();
  if (paths) {
    return paths.findIndex(p => p === draggingPath.value);
  }
  return songs().findIndex(song => song.path === draggingPath.value);
});

const DRAG_EASE = 'transform 0.2s cubic-bezier(0.2, 0, 0, 1)';

// ==================== 入场逐行动画（staggerEnter 开启时） ====================
// 对齐歌手/专辑/榜单页手法，但表格行密集，节奏收紧（快进快出不让用户等）。
const ROW_ENTER_BASE_DELAY = 40;
const ROW_ENTER_STAGGER = 40;
const ROW_ENTER_DURATION = 400;
const enterAnimating = ref(false);
let enterTimer: ReturnType<typeof setTimeout> | undefined;

function playRowEnterAnimation() {
  if (!staggerEnter()) return;
  clearTimeout(enterTimer);
  enterAnimating.value = true;
  const rows = Math.ceil(viewportH.value / ROW_PX) + RENDER_OVERSCAN_ROWS * 2 + 1;
  enterTimer = setTimeout(() => {
    enterAnimating.value = false;
  }, ROW_ENTER_BASE_DELAY + Math.max(0, rows - 1) * ROW_ENTER_STAGGER + ROW_ENTER_DURATION + 120);
}

const rowEnterStyle = (rowOffset: number): Record<string, string | number> | undefined =>
  enterAnimating.value
    ? { animationDelay: `${ROW_ENTER_BASE_DELAY + rowOffset * ROW_ENTER_STAGGER}ms` }
    : undefined;

const rowShiftStyle = (rowIdx: number, rowPath: string): Record<string, string | number> => {
  const base: Record<string, string | number> = { height: `${ROW_PX}px` };

  if (!dragSession.active || dragSession.insertIndex === -1) {
    return base;
  }

  const fromIdx = draggingPos.value;
  const toIdx = dragSession.insertIndex;

  // 被拖拽行本身：按插入点位移并隐藏
  if (rowPath === draggingPath.value) {
    return {
      ...base,
      transform: `translateY(${(toIdx - fromIdx) * 100}%)`,
      transition: DRAG_EASE,
      opacity: 0,
      zIndex: 0,
    };
  }

  // 其余行：落在受影响区间内的让出位置
  let shift = 0;
  if (toIdx > fromIdx && rowIdx > fromIdx && rowIdx <= toIdx) {
    shift = -100;
  }
  if (toIdx < fromIdx && rowIdx >= toIdx && rowIdx < fromIdx) {
    shift = 100;
  }

  if (shift !== 0) {
    return {
      ...base,
      transform: `translateY(${shift}%)`,
      transition: DRAG_EASE,
      zIndex: 1,
    };
  }

  return {
    ...base,
    transition: DRAG_EASE,
  };
};

  onUnmounted(() => {
    clearTimeout(enterTimer);
  });

  return {
    draggingPath,
    draggingPos,
    enterAnimating,
    rowEnterStyle,
    rowShiftStyle,
    playRowEnterAnimation,
  };
}
