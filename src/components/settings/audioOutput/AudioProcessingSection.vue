<script setup lang="ts">
import { CircleHelp, Minus, Plus } from 'lucide-vue-next';
import { nextTick, onMounted, onScopeDispose, ref } from 'vue';
import { useSettings } from '../../../features/settings/useSettings';
import { useSoundEffectStore } from '../../../features/playback/soundEffectStore';
import RangeSlider from '../../common/RangeSlider.vue';

const { settings } = useSettings();
const soundEffectStore = useSoundEffectStore();

// --- 音量平衡说明浮层 ---
const volumeBalanceTip = '音量平衡会读取歌曲内置 ReplayGain 标签，在切歌时自动平衡音量。默认完全按标签播放，不改变歌曲内部动态。不存在标签时则无变化。';
const showVolumeBalancePopover = ref(false);
const volumeBalancePopoverRef = ref<HTMLElement | null>(null);
const volumeBalanceTriggerRef = ref<HTMLElement | null>(null);
const volumeBalancePopoverStyle = ref<Record<string, string>>({});

function updateVolumeBalancePopoverPosition() {
  const trigger = volumeBalanceTriggerRef.value;
  const popover = volumeBalancePopoverRef.value;
  if (!trigger || !popover) return;

  const rect = trigger.getBoundingClientRect();
  const popoverWidth = popover.offsetWidth;
  const popoverHeight = popover.offsetHeight;
  const gap = 8;
  const viewportPadding = 12;

  let left = rect.right - popoverWidth;
  left = Math.min(Math.max(left, viewportPadding), window.innerWidth - popoverWidth - viewportPadding);

  const fitsBelow = rect.bottom + gap + popoverHeight <= window.innerHeight - viewportPadding;
  const top = fitsBelow
    ? rect.bottom + gap
    : Math.max(viewportPadding, rect.top - popoverHeight - gap);

  volumeBalancePopoverStyle.value = {
    left: `${left}px`,
    top: `${top}px`,
  };
}

// 说明浮层：悬停即开、移开延迟收起，点击只开不关（幂等），
// 避免「hover 误触点击 → 开→关来回跳」的观感闪烁。
let volumeBalanceCloseTimer: number | null = null;

function cancelVolumeBalanceClose() {
  if (volumeBalanceCloseTimer !== null) {
    window.clearTimeout(volumeBalanceCloseTimer);
    volumeBalanceCloseTimer = null;
  }
}

function openVolumeBalancePopover() {
  cancelVolumeBalanceClose();
  if (showVolumeBalancePopover.value) return;
  showVolumeBalancePopover.value = true;
  nextTick(() => {
    updateVolumeBalancePopoverPosition();
  });
}

function scheduleVolumeBalancePopoverClose() {
  cancelVolumeBalanceClose();
  volumeBalanceCloseTimer = window.setTimeout(() => {
    volumeBalanceCloseTimer = null;
    showVolumeBalancePopover.value = false;
  }, 160);
}

function closeVolumeBalancePopoverNow() {
  cancelVolumeBalanceClose();
  showVolumeBalancePopover.value = false;
}

function handleVolumeBalancePopoverOutsideClick(event: MouseEvent) {
  if (
    showVolumeBalancePopover.value
    && volumeBalanceTriggerRef.value
    && volumeBalancePopoverRef.value
    && !volumeBalanceTriggerRef.value.contains(event.target as Node)
    && !volumeBalancePopoverRef.value.contains(event.target as Node)
  ) {
    closeVolumeBalancePopoverNow();
  }
}

onMounted(() => {
  window.addEventListener('mousedown', handleVolumeBalancePopoverOutsideClick);
  window.addEventListener('resize', updateVolumeBalancePopoverPosition);
  window.addEventListener('scroll', updateVolumeBalancePopoverPosition, true);
});

onScopeDispose(() => {
  cancelVolumeBalanceClose();
  window.removeEventListener('mousedown', handleVolumeBalancePopoverOutsideClick);
  window.removeEventListener('resize', updateVolumeBalancePopoverPosition);
  window.removeEventListener('scroll', updateVolumeBalancePopoverPosition, true);
});

// --- 淡入淡出 / 交叉淡入淡出 ---
const showFadeDurationPanel = ref(false);

const FADE_DURATION_MIN_MS = 100;
const FADE_DURATION_MAX_MS = 2000;
const FADE_DURATION_STEP_MS = 100;
const FADE_DURATION_DEFAULT_MS = 500;

const CROSSFADE_SECONDS_MIN = 1;
const CROSSFADE_SECONDS_MAX = 12;
const CROSSFADE_SECONDS_STEP = 1;
const CROSSFADE_SECONDS_DEFAULT = 5;

const adjustCrossfadeSeconds = (delta: number) => {
  const current = settings.value.audio.crossfadeSeconds;
  const next = Math.round((current + delta) / CROSSFADE_SECONDS_STEP) * CROSSFADE_SECONDS_STEP;
  settings.value.audio.crossfadeSeconds = Math.max(
    CROSSFADE_SECONDS_MIN,
    Math.min(CROSSFADE_SECONDS_MAX, next),
  );
};

const handleCrossfadeSecondsInput = (event: Event) => {
  const target = event.target as HTMLInputElement;
  const parsed = parseFloat(target.value);
  const next = Number.isNaN(parsed)
    ? CROSSFADE_SECONDS_DEFAULT
    : Math.round(parsed / CROSSFADE_SECONDS_STEP) * CROSSFADE_SECONDS_STEP;
  settings.value.audio.crossfadeSeconds = Math.max(
    CROSSFADE_SECONDS_MIN,
    Math.min(CROSSFADE_SECONDS_MAX, next),
  );
  target.value = String(settings.value.audio.crossfadeSeconds);
};

const adjustFadeDuration = (delta: number) => {
  const current = settings.value.audio.fadeInOutDurationMs;
  const next = Math.round((current + delta) / FADE_DURATION_STEP_MS) * FADE_DURATION_STEP_MS;
  settings.value.audio.fadeInOutDurationMs = Math.max(FADE_DURATION_MIN_MS, Math.min(FADE_DURATION_MAX_MS, next));
};

const handleFadeDurationInput = (event: Event) => {
  const target = event.target as HTMLInputElement;
  const parsed = parseFloat(target.value);
  const next = Number.isNaN(parsed)
    ? FADE_DURATION_DEFAULT_MS
    : Math.round(parsed / FADE_DURATION_STEP_MS) * FADE_DURATION_STEP_MS;
  settings.value.audio.fadeInOutDurationMs = Math.max(FADE_DURATION_MIN_MS, Math.min(FADE_DURATION_MAX_MS, next));
  target.value = String(settings.value.audio.fadeInOutDurationMs);
};
</script>

<template>
    <section class="space-y-3"> 
      <h2 class="flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200"> 
        <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span> 
        音频处理
      </h2>
      <div class="flex flex-col rounded-xl overflow-hidden bg-white/20 dark:bg-black/10 border border-gray-200/40 dark:border-gray-800/40">
        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">渐入渐出</div>
            <div class="text-xs text-gray-500 dark:text-gray-400">播放/暂停时音量平滑过渡，避免爆音</div>
          </div>
          <button
            type="button" 
            class="glass-switch"
            :class="{ 'is-checked': settings.audio.fadeInOutEnabled }"
            @click="settings.audio.fadeInOutEnabled = !settings.audio.fadeInOutEnabled"
          ></button>
        </div>

        <Transition name="settings-pop-panel">
          <div v-if="settings.audio.fadeInOutEnabled" class="flex flex-col">
          <div>
            <button
              type="button"
              class="desktop-setting-row w-full pl-8"
              @click="showFadeDurationPanel = !showFadeDurationPanel"
            >
              <div class="min-w-0 flex-1 space-y-1 pr-3 text-left">
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">渐入渐出时长</div>
                <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
                  设置音量从零渐变到目标值的过渡时间，范围 0.1 ~ 2 秒。
                </div>
              </div>
              <div class="flex items-center gap-3 shrink-0">
                <div class="text-xs font-medium text-gray-600 dark:text-gray-300 tabular-nums">
                  {{ (settings.audio.fadeInOutDurationMs / 1000).toFixed(1) }} 秒
                </div>
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  class="h-4 w-4 text-gray-400 transition-transform duration-200"
                  :class="showFadeDurationPanel ? 'rotate-180' : ''"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                >
                  <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
                </svg>
              </div>
            </button>
            <transition name="settings-pop-panel">
              <div v-if="showFadeDurationPanel" class="px-4 pb-4 pl-12">
                <div class="settings-expand-panel">
                  <div class="flex flex-col gap-4 md:flex-row md:items-center">
                    <div class="flex min-w-[240px] flex-1 items-center gap-2">
                      <button
                        type="button"
                        class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
                        :disabled="settings.audio.fadeInOutDurationMs <= FADE_DURATION_MIN_MS"
                        aria-label="减少 0.1 秒"
                        @click="adjustFadeDuration(-FADE_DURATION_STEP_MS)"
                      >
                        <Minus class="h-4 w-4" />
                      </button>
                      <RangeSlider
                        v-model="settings.audio.fadeInOutDurationMs"
                        :min="FADE_DURATION_MIN_MS"
                        :max="FADE_DURATION_MAX_MS"
                        :step="FADE_DURATION_STEP_MS"
                        variant="native"
                        class="min-w-0 flex-1 h-1.5 cursor-pointer"
                      />
                      <button
                        type="button"
                        class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
                        :disabled="settings.audio.fadeInOutDurationMs >= FADE_DURATION_MAX_MS"
                        aria-label="增加 0.1 秒"
                        @click="adjustFadeDuration(FADE_DURATION_STEP_MS)"
                      >
                        <Plus class="h-4 w-4" />
                      </button>
                    </div>
                    <div class="flex items-center gap-3">
                      <input
                        :value="settings.audio.fadeInOutDurationMs"
                        type="number"
                        :min="FADE_DURATION_MIN_MS"
                        :max="FADE_DURATION_MAX_MS"
                        :step="FADE_DURATION_STEP_MS"
                        class="h-8 rounded-lg border border-black/10 bg-white/45 px-3 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
                        @change="handleFadeDurationInput"
                      />
                      <button
                        type="button"
                        class="settings-action-button settings-action-button--soft"
                        @click="settings.audio.fadeInOutDurationMs = FADE_DURATION_DEFAULT_MS"
                      >
                        恢复默认
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </transition>
          </div>
        </div>
        </Transition>

        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">无缝播放</div>
            <div class="text-xs text-gray-500 dark:text-gray-400">当前曲目播完时无缝衔接下一首，中间不留缝隙（仅本地文件生效）</div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': settings.audio.gaplessEnabled }"
            @click="settings.audio.gaplessEnabled = !settings.audio.gaplessEnabled"
          ></button>
        </div>

        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">曲间淡入淡出</div>
            <div class="text-xs text-gray-500 dark:text-gray-400">两首歌曲在切换时交叉重叠，前一首淡出、后一首淡入</div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': settings.audio.crossfadeEnabled }"
            @click="settings.audio.crossfadeEnabled = !settings.audio.crossfadeEnabled"
          ></button>
        </div>

        <div
          v-if="settings.audio.crossfadeEnabled"
          class="desktop-setting-row pl-8"
        >
          <div class="flex-1 space-y-1">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200 flex items-center gap-2">
              交叉时长
              <span class="text-xs font-semibold px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400">
                {{ settings.audio.crossfadeSeconds }} 秒
              </span>
            </div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
              两首歌重叠过渡的时间，范围 1 ~ 12 秒。
            </div>
          </div>
          <div class="flex items-center gap-3">
            <button
              type="button"
              class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
              :disabled="settings.audio.crossfadeSeconds <= CROSSFADE_SECONDS_MIN"
              aria-label="减少 1 秒"
              @click="adjustCrossfadeSeconds(-CROSSFADE_SECONDS_STEP)"
            >
              <Minus class="h-4 w-4" />
            </button>
            <RangeSlider
              v-model="settings.audio.crossfadeSeconds"
              :min="CROSSFADE_SECONDS_MIN"
              :max="CROSSFADE_SECONDS_MAX"
              :step="CROSSFADE_SECONDS_STEP"
              variant="native"
              class="w-36 h-1 rounded-lg bg-gray-200 dark:bg-gray-700 appearance-none cursor-pointer"
            />
            <button
              type="button"
              class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
              :disabled="settings.audio.crossfadeSeconds >= CROSSFADE_SECONDS_MAX"
              aria-label="增加 1 秒"
              @click="adjustCrossfadeSeconds(CROSSFADE_SECONDS_STEP)"
            >
              <Plus class="h-4 w-4" />
            </button>
            <input
              :value="settings.audio.crossfadeSeconds"
              type="number"
              :min="CROSSFADE_SECONDS_MIN"
              :max="CROSSFADE_SECONDS_MAX"
              :step="CROSSFADE_SECONDS_STEP"
              class="h-8 w-16 rounded-lg border border-black/10 bg-white/45 px-2 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
              @change="handleCrossfadeSecondsInput"
            />
            <button
              type="button"
              class="settings-action-button settings-action-button--soft"
              @click="settings.audio.crossfadeSeconds = CROSSFADE_SECONDS_DEFAULT"
            >
              恢复默认
            </button>
          </div>
        </div>

        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">跳过静音</div>
            <div class="text-xs text-gray-500 dark:text-gray-400">自动压缩曲目中过长的静音段（如现场专辑的段间空白），进度仍按原曲时间轴显示</div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': settings.audio.skipSilenceEnabled }"
            @click="settings.audio.skipSilenceEnabled = !settings.audio.skipSilenceEnabled"
          ></button>
        </div>

        <div
          class="desktop-setting-row"
        >
          <div>
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">音量平衡</div>
          </div>
          <div class="flex items-center gap-3"> 
            <button
              ref="volumeBalanceTriggerRef"
              type="button" 
              class="volume-balance-hint-btn"
              :class="{ 'volume-balance-hint-btn--active': showVolumeBalancePopover }"
              :aria-expanded="showVolumeBalancePopover"
              :aria-label="'音量平衡说明'"
              @mouseenter="openVolumeBalancePopover"
              @mouseleave="scheduleVolumeBalancePopoverClose"
              @focus="openVolumeBalancePopover"
              @blur="closeVolumeBalancePopoverNow"
              @click.stop="openVolumeBalancePopover"
            >
              <CircleHelp class="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button" 
              class="glass-switch"
              :class="{ 'is-checked': settings.audio.volumeBalance.enabled }"
              @click="settings.audio.volumeBalance.enabled = !settings.audio.volumeBalance.enabled" 
            ></button>
          </div>
        </div>

        <div
          v-if="settings.audio.volumeBalance.enabled" 
          class="flex flex-col bg-white/20 transition-all duration-300 animate-in fade-in dark:bg-black/10"
        >
          <div class="desktop-setting-row pl-8">
            <div class="flex-1 space-y-1"> 
              <div class="text-sm font-medium text-gray-800 dark:text-gray-200 flex items-center gap-2"> 
                整体增益偏移
                <span class="text-xs font-semibold px-2 py-0.5 rounded bg-gray-200 dark:bg-gray-800 text-gray-600 dark:text-gray-400"> 
                  {{ settings.audio.volumeBalance.gainOffsetDb > 0 ? '+' : '' }}{{ settings.audio.volumeBalance.gainOffsetDb }} dB 
                </span>
              </div>
              <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl"> 
                默认 0 dB，表示完全按 ReplayGain 标签播放。调高会整体更响，调低会保留更多余量。 
              </div>
            </div>
            <div class="flex items-center gap-3"> 
              <RangeSlider
                v-model="settings.audio.volumeBalance.gainOffsetDb"
                :min="-12"
                :max="6"
                :step="1"
                variant="native"
                class="w-36 h-1 rounded-lg bg-gray-200 dark:bg-gray-700 appearance-none cursor-pointer"
              />
            </div>
          </div>

          <div class="desktop-setting-row pl-8">
            <div class="flex-1 space-y-1"> 
              <div class="text-sm font-medium text-gray-800 dark:text-gray-200"> 
                防削波破音保护
              </div>
              <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl"> 
                当音量增益过大可能超出 0 dB 极限时自动降低音频信号。无峰值标签曲目会降级为不应用任何正增益。 
              </div>
            </div>
            <div class="flex items-center gap-3"> 
              <button
                type="button" 
                class="glass-switch"
                :class="{ 'is-checked': settings.audio.volumeBalance.preventClipping }"
                @click="settings.audio.volumeBalance.preventClipping = !settings.audio.volumeBalance.preventClipping" 
              ></button>
            </div>
          </div>
        </div>
        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">单声道合并</div>
            <div class="text-xs text-gray-500 dark:text-gray-400">将左右声道合并为单声道输出</div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': soundEffectStore.monoMergeEnabled }"
            @click="soundEffectStore.monoMergeEnabled = !soundEffectStore.monoMergeEnabled"
          ></button>
        </div>
      </div>
    </section>

    <Teleport to="body">
      <Transition name="settings-dropdown">
        <div
          v-if="showVolumeBalancePopover"
          ref="volumeBalancePopoverRef"
          class="volume-balance-popover"
          role="dialog"
          :style="volumeBalancePopoverStyle"
          @mouseenter="openVolumeBalancePopover"
          @mouseleave="scheduleVolumeBalancePopoverClose"
        >
          <div class="text-xs leading-relaxed text-gray-600 dark:text-gray-300">
            {{ volumeBalanceTip }}
          </div>
        </div>
      </Transition>
    </Teleport>
</template>

<style scoped>
.desktop-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 16px;
  text-align: left;
  transition: background-color 160ms ease;
}

.desktop-setting-row:hover {
  background: rgba(255, 255, 255, 0.4);
}

html.dark .desktop-setting-row:hover {
  background: rgba(255, 255, 255, 0.1);
}

.settings-expand-panel {
  margin-top: 2px;
  padding: 18px 16px 0;
}

.settings-action-button {
  min-height: 38px;
  padding: 0 16px;
  border: 1px solid rgba(236, 65, 65, 0.14);
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  transition:
    border-color 160ms ease,
    background-color 160ms ease,
    color 160ms ease,
    box-shadow 160ms ease,
    transform 160ms ease;
}

.settings-action-button:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 10px 20px rgba(236, 65, 65, 0.08);
}

.settings-action-button--soft {
  background: rgba(236, 65, 65, 0.06);
  color: #ec4141;
}

.settings-action-button--soft:hover:not(:disabled) {
  border-color: rgba(236, 65, 65, 0.34);
  background: rgba(236, 65, 65, 0.1);
}

.settings-pop-panel-enter-active,
.settings-pop-panel-leave-active {
  transition:
    opacity 220ms ease,
    transform 240ms ease,
    max-height 240ms ease;
  transform-origin: top center;
  overflow: hidden;
}

.settings-pop-panel-enter-from,
.settings-pop-panel-leave-to {
  opacity: 0;
  transform: translateY(-10px) scale(0.97);
  max-height: 0;
}

.settings-pop-panel-enter-to,
.settings-pop-panel-leave-from {
  opacity: 1;
  transform: translateY(0) scale(1);
  max-height: 360px;
}

.volume-balance-hint-btn {
  display: inline-flex;
  height: 20px;
  width: 20px;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  color: #9ca3af;
  background: transparent;
  border: none;
  cursor: pointer;
  outline: none;
  transition: color 150ms ease, background-color 150ms ease;
}

.volume-balance-hint-btn:hover,
.volume-balance-hint-btn--active {
  color: #6b7280;
  background: rgba(156, 163, 175, 0.15);
}

html.dark .volume-balance-hint-btn {
  color: #9ca3af;
}

html.dark .volume-balance-hint-btn:hover,
html.dark .volume-balance-hint-btn--active {
  color: #d1d5db;
  background: rgba(255, 255, 255, 0.08);
}

.volume-balance-popover {
  position: fixed;
  z-index: 500;
  width: 280px;
  padding: 12px 14px;
  border-radius: 12px;
  border: 1px solid rgba(0, 0, 0, 0.08);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(16px);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.18);
}

html.dark .volume-balance-popover {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(38, 38, 38, 0.95);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
}
</style>
