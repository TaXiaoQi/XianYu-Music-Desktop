<script setup lang="ts">
import { Volume2 } from 'lucide-vue-next';
import { computed } from 'vue';

const props = defineProps<{
  positionSecs: number;
  durationSecs: number;
  volumePercent: number;
}>();

const emit = defineEmits<{
  seek: [seconds: number];
  volume: [percent: number];
}>();

const formatTime = (secs: number) => {
  const safe = Number.isFinite(secs) && secs > 0 ? Math.floor(secs) : 0;
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
};

const fillPercent = computed(() => {
  if (props.durationSecs <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, props.positionSecs / props.durationSecs));
  return ratio * 100;
});

// 点击轨道直接跳转（与主窗行为一致），托盘内不做拖拽预览
const onRailPointerdown = (event: PointerEvent) => {
  if (props.durationSecs <= 0) return;
  const target = event.currentTarget as HTMLElement;
  const rect = target.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  emit('seek', ratio * props.durationSecs);
};

const onVolumeInput = (event: Event) => {
  const raw = Number.parseInt((event.target as HTMLInputElement).value, 10);
  const percent = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 0;
  emit('volume', percent);
};
</script>

<template>
  <section class="rows" aria-label="进度与音量">
    <div class="scrub">
      <span class="time">{{ formatTime(positionSecs) }}</span>
      <div
        class="rail"
        @pointerdown.stop="onRailPointerdown"
      >
        <div class="railFill" :style="{ width: `${fillPercent}%` }" />
      </div>
      <span class="time">{{ formatTime(durationSecs) }}</span>
    </div>

    <div class="vol">
      <Volume2 class="volIcon" :size="13" :stroke-width="2.2" />
      <input
        class="volSlider"
        type="range"
        min="0"
        max="100"
        :value="volumePercent"
        :style="{ '--volFill': `${Math.round(volumePercent)}%` }"
        @input.stop="onVolumeInput"
      >
      <span class="volNum">{{ Math.round(volumePercent) }}%</span>
    </div>
  </section>
</template>

<style scoped>
.rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 0 14px;
  flex-shrink: 0;
}

.scrub {
  display: flex;
  align-items: center;
  gap: 8px;
}

.time {
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--trayInkSoft);
  min-width: 26px;
}

.time:last-child {
  text-align: right;
}

.rail {
  position: relative;
  flex: 1 1 auto;
  height: 14px;
  cursor: default;
}

.rail::before {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 3px;
  transform: translateY(-50%);
  border-radius: 9999px;
  background: var(--trayRule);
}

.railFill {
  position: absolute;
  left: 0;
  top: 50%;
  height: 3px;
  transform: translateY(-50%);
  border-radius: 9999px;
  background: #EC4141;
}

.vol {
  display: flex;
  align-items: center;
  gap: 7px;
}

.volIcon {
  color: var(--trayInkSoft);
  flex-shrink: 0;
}

.volSlider {
  flex: 1 1 auto;
  height: 3px;
  appearance: none;
  -webkit-appearance: none;
  border-radius: 9999px;
  background:
    linear-gradient(to right, var(--trayInkSoft) var(--volFill, 50%), var(--trayRule) var(--volFill, 50%));
  outline: none;
  cursor: default;
}

.volSlider::-webkit-slider-thumb {
  appearance: none;
  -webkit-appearance: none;
  width: 10px;
  height: 10px;
  border-radius: 9999px;
  background: var(--trayInk);
  border: 0;
}

.volNum {
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  color: var(--trayInkSoft);
  min-width: 26px;
  text-align: right;
}
</style>
