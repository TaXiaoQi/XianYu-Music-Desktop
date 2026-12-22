import { defineStore } from 'pinia';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { computed, ref, watch } from 'vue';
import { playbackApi } from '../../services/tauri/playbackApi';
import { usePlaybackStore } from '../../stores/playback';

/**
 * AB 循环状态：UI 时间轴秒数（不含 CUE 文件偏移）。
 * 后端区间是文件绝对时间，存取时按 cue_start_offset 换算。
 */
export const useAbLoopStore = defineStore('abLoop', () => {
  const playbackStore = usePlaybackStore();

  const enabled = ref(false);
  const a = ref(0);
  const b = ref(0);
  const wraps = ref(0);
  /** 已标记但尚未配对的 A 点（用户先按 [ 再按 ]） */
  const pendingA = ref<number | null>(null);

  let unlisten: UnlistenFn | null = null;
  let initialized = false;

  const cueOffsetSec = () => (playbackStore.currentSong?.cue_start_offset || 0) / 1000;

  const isActive = computed(() => enabled.value && b.value > a.value);

  async function ensureInit(): Promise<void> {
    if (initialized) return;
    initialized = true;
    unlisten = await listen<{ wraps: number }>('playback:ab-looped', (event) => {
      wraps.value = event.payload?.wraps ?? wraps.value + 1;
    });
    // 启动时恢复后端现存区间（如热重载后的会话）
    try {
      const snapshot = await playbackApi.getAbLoop();
      enabled.value = snapshot.enabled;
      a.value = Math.max(0, snapshot.a - cueOffsetSec());
      b.value = Math.max(0, snapshot.b - cueOffsetSec());
      wraps.value = snapshot.wraps;
    } catch {
      // 后端不可用时保持本地空态
    }
  }

  /** 换曲即作废（后端 Play 命令同样会清，本地仅对齐展示态） */
  watch(
    () => playbackStore.currentSong?.path,
    (_next, prev) => {
      if (prev !== undefined) {
        enabled.value = false;
        a.value = 0;
        b.value = 0;
        wraps.value = 0;
        pendingA.value = null;
      }
    },
  );

  /** 标记 A 点（UI 秒）；已有生效区间时先清除再标记 */
  async function markA(timeSec: number): Promise<void> {
    await ensureInit();
    const clamped = Math.max(0, timeSec);
    if (enabled.value) {
      await playbackApi.clearAbLoop();
      enabled.value = false;
      b.value = 0;
      wraps.value = 0;
    }
    pendingA.value = clamped;
    a.value = clamped;
  }

  /** 标记 B 点（UI 秒）：A/B 齐备即提交后端；返回是否生效（无 A 点或 B<=A 时失败） */
  async function markB(timeSec: number): Promise<boolean> {
    await ensureInit();
    const startSec = pendingA.value ?? a.value;
    const clamped = Math.max(0, timeSec);
    if (clamped <= startSec) {
      pendingA.value = null;
      return false;
    }
    const offset = cueOffsetSec();
    await playbackApi.setAbLoop({ a: startSec + offset, b: clamped + offset });
    a.value = startSec;
    b.value = clamped;
    wraps.value = 0;
    pendingA.value = null;
    enabled.value = true;
    return true;
  }

  async function clear(): Promise<void> {
    pendingA.value = null;
    if (!enabled.value && a.value === 0 && b.value === 0) return;
    enabled.value = false;
    a.value = 0;
    b.value = 0;
    wraps.value = 0;
    try {
      await playbackApi.clearAbLoop();
    } catch {
      // 忽略：后端可能已随换曲清除
    }
  }

  /** 供 seek 逻辑判断落点是否在区间外 */
  function rangeOutside(timeSec: number): boolean {
    return isActive.value && (timeSec < a.value - 0.05 || timeSec > b.value + 0.05);
  }

  /** 供播放运行时做墙钟回跳判断 */
  function activeRange(): { a: number; b: number } | null {
    return isActive.value ? { a: a.value, b: b.value } : null;
  }

  function dispose(): void {
    unlisten?.();
    unlisten = null;
    initialized = false;
  }

  return {
    enabled,
    a,
    b,
    wraps,
    pendingA,
    isActive,
    ensureInit,
    markA,
    markB,
    clear,
    rangeOutside,
    activeRange,
    dispose,
  };
});
