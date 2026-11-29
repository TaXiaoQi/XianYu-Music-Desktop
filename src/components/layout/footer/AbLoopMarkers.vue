<script setup lang="ts">
import { computed } from 'vue';

/**
 * AB 循环进度条标记：A/B 三角标记与区间高亮带。
 * 纯展示层（pointer-events-none），不拦截进度条拖拽。
 */
const props = defineProps<{
  /** A 点（UI 秒） */
  a: number;
  /** B 点（UI 秒） */
  b: number;
  /** 当前曲目总时长（秒） */
  duration: number;
}>();

const aPercent = computed(() => {
  if (props.duration <= 0) return 0;
  return Math.max(0, Math.min(100, (props.a / props.duration) * 100));
});
const bPercent = computed(() => {
  if (props.duration <= 0) return 0;
  return Math.max(0, Math.min(100, (props.b / props.duration) * 100));
});
const bandWidthPercent = computed(() =>
  Math.max(0, bPercent.value - aPercent.value),
);
</script>

<template>
  <div class="pointer-events-none absolute inset-0 z-30">
    <!-- 区间高亮带 -->
    <div
      class="absolute inset-y-0 rounded-full bg-emerald-400/25"
      :style="{ left: aPercent + '%', width: bandWidthPercent + '%' }"
    ></div>
    <!-- A 点标记（左上角三角） -->
    <div
      class="absolute bottom-full -translate-x-1/2"
      :style="{ left: aPercent + '%' }"
    >
      <div
        class="flex h-3 w-3 items-center justify-center rounded-t-sm bg-emerald-400 shadow-[0_1px_3px_rgba(0,0,0,0.3)]"
        title="A"
      >
        <span class="text-[8px] font-bold leading-none text-zinc-900">A</span>
      </div>
    </div>
    <!-- B 点标记 -->
    <div
      class="absolute bottom-full -translate-x-1/2"
      :style="{ left: bPercent + '%' }"
    >
      <div
        class="flex h-3 w-3 items-center justify-center rounded-t-sm bg-rose-400 shadow-[0_1px_3px_rgba(0,0,0,0.3)]"
        title="B"
      >
        <span class="text-[8px] font-bold leading-none text-zinc-900">B</span>
      </div>
    </div>
  </div>
</template>
