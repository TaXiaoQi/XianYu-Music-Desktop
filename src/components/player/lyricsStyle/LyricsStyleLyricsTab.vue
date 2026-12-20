<script setup lang="ts">
import { computed } from 'vue';
import RangeSlider from '../../common/RangeSlider.vue';
import {
  LYRICS_FONT_OPTIONS, DEFAULT_PLAYER_ALIGNMENT, DEFAULT_PLAYER_FONT_PRESET, DEFAULT_PLAYER_FONT_SCALE,
  DEFAULT_PLAYER_LINE_GAP, DEFAULT_PLAYER_OFFSET_X, DEFAULT_PLAYER_OFFSET_Y,
  MIN_PLAYER_FONT_SCALE, MAX_PLAYER_FONT_SCALE, MIN_PLAYER_LINE_GAP, MAX_PLAYER_LINE_GAP,
  MIN_PLAYER_OFFSET_X, MAX_PLAYER_OFFSET_X, MIN_PLAYER_OFFSET_Y, MAX_PLAYER_OFFSET_Y,
  normalizeLyricsFontPreset, systemLyricsFontOptions,
  type LyricsFontPreset, type LyricsPlayerAlignment, useLyrics,
} from '../../../composables/lyrics';
import { useThemeSettings } from '../../../composables/useThemeSettings';

defineProps<{
  /** 字体预设菜单是否打开（由父级管理，按钮高亮用） */
  fontMenuVisible: boolean;
  fontMenuScope: 'unified' | 'cjk' | 'latin';
}>();

const emit = defineEmits<{
  (e: 'launch-font-menu', scope: 'unified' | 'cjk' | 'latin', anchorEl: HTMLElement): void;
}>();

const { lyricsSettings: stylePrefs } = useLyrics();
const { theme: themeState, patchTheme: applyThemePatch } = useThemeSettings();

const fontSizePercent = computed(() => `${Math.round(stylePrefs.playerFontScale * 100)}%`);
const rowGapPercent = computed(() => `${Math.round(stylePrefs.playerLineGap * 100)}%`);
const shiftXPercent = computed(() => describeSignedPercent(stylePrefs.playerOffsetX));
const shiftYPercent = computed(() => describeSignedPercent(stylePrefs.playerOffsetY));

const ratioToPercent = (value: number, low: number, high: number) => ((value - low) / (high - low)) * 100;

const fontSizeProgress = computed(() => ratioToPercent(stylePrefs.playerFontScale, MIN_PLAYER_FONT_SCALE, MAX_PLAYER_FONT_SCALE));
const rowGapProgress = computed(() => ratioToPercent(stylePrefs.playerLineGap, MIN_PLAYER_LINE_GAP, MAX_PLAYER_LINE_GAP));
const shiftXProgress = computed(() => ratioToPercent(stylePrefs.playerOffsetX, MIN_PLAYER_OFFSET_X, MAX_PLAYER_OFFSET_X));
const shiftYProgress = computed(() => ratioToPercent(stylePrefs.playerOffsetY, MIN_PLAYER_OFFSET_Y, MAX_PLAYER_OFFSET_Y));

const FONT_SIZE_STEP = 0.05;
const ROW_GAP_STEP = 0.05;
const SHIFT_STEP = 1;

const ALIGNMENT_CHOICES: Array<{ value: LyricsPlayerAlignment; label: string }> = [
  { value: 'left', label: '靠左' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '靠右' },
];

const fontOptions = computed(() => [
  ...LYRICS_FONT_OPTIONS,
  ...systemLyricsFontOptions.value,
]);
const activeFontLabel = computed(() => (
  fontOptions.value.find((option) => option.value === stylePrefs.playerFontPreset)?.label
  ?? normalizeLyricsFontPreset(stylePrefs.playerFontPreset)
));

const activeFontLabelCJK = computed(() => {
  const preset = stylePrefs.playerFontPresetCJK ?? DEFAULT_PLAYER_FONT_PRESET;
  return fontOptions.value.find((option) => option.value === preset)?.label
    ?? normalizeLyricsFontPreset(preset);
});

const activeFontLabelLatin = computed(() => {
  const preset = stylePrefs.playerFontPresetLatin ?? DEFAULT_PLAYER_FONT_PRESET;
  return fontOptions.value.find((option) => option.value === preset)?.label
    ?? normalizeLyricsFontPreset(preset);
});

const clampWithin = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const describeSignedPercent = (value: number) => `${value > 0 ? '+' : ''}${Math.round(value)}%`;

function assignFontSize(next: number) {
  stylePrefs.playerFontScale = Number(clampWithin(next, MIN_PLAYER_FONT_SCALE, MAX_PLAYER_FONT_SCALE).toFixed(2));
}

function assignRowGap(next: number) {
  stylePrefs.playerLineGap = Number(clampWithin(next, MIN_PLAYER_LINE_GAP, MAX_PLAYER_LINE_GAP).toFixed(2));
}

function assignShiftX(next: number) {
  stylePrefs.playerOffsetX = Number(clampWithin(next, MIN_PLAYER_OFFSET_X, MAX_PLAYER_OFFSET_X).toFixed(0));
}

function assignShiftY(next: number) {
  stylePrefs.playerOffsetY = Number(clampWithin(next, MIN_PLAYER_OFFSET_Y, MAX_PLAYER_OFFSET_Y).toFixed(0));
}

function assignAlignment(value: LyricsPlayerAlignment) {
  stylePrefs.playerAlignment = value;
}

function assignFontPreset(value: LyricsFontPreset) {
  stylePrefs.playerFontPreset = value;
}

function restoreFontPresetCJK() {
  stylePrefs.playerFontPresetCJK = DEFAULT_PLAYER_FONT_PRESET;
}

function restoreFontPresetLatin() {
  stylePrefs.playerFontPresetLatin = DEFAULT_PLAYER_FONT_PRESET;
}

function stepFontSize(delta: number) {
  assignFontSize(stylePrefs.playerFontScale + delta);
}

function restoreFontSize() {
  assignFontSize(DEFAULT_PLAYER_FONT_SCALE);
}

function restoreRowGap() {
  assignRowGap(DEFAULT_PLAYER_LINE_GAP);
}

function restoreAlignment() {
  assignAlignment(DEFAULT_PLAYER_ALIGNMENT);
}

function restoreShiftX() {
  assignShiftX(DEFAULT_PLAYER_OFFSET_X);
}

function restoreShiftY() {
  assignShiftY(DEFAULT_PLAYER_OFFSET_Y);
}

function restoreFontPreset() {
  assignFontPreset(DEFAULT_PLAYER_FONT_PRESET);
}


const lyricBlurOn = computed(() => themeState.value?.lyricBlur !== false);

function flipLyricBlur() {
  applyThemePatch({ lyricBlur: !lyricBlurOn.value });
}

function flipTranslation() {
  stylePrefs.showTranslation = !stylePrefs.showTranslation;
}

function flipRomaji() {
  stylePrefs.showRomaji = !stylePrefs.showRomaji;
}

const activeSubtitleCount = computed(() => Number(stylePrefs.showTranslation) + Number(stylePrefs.showRomaji));

const trackGradient = (progress: number) => ({
  background: `linear-gradient(to right, rgba(255,255,255,0.85) ${progress}%, rgba(255,255,255,0.12) ${progress}%)`,
});
</script>

<template>
          <div class="min-h-0 h-full overflow-y-auto px-4 py-4 custom-scrollbar"> 
          <div class="mb-3"> 
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Lyrics</div>
            <div class="mt-1.5 flex items-center justify-between"> 
              <div class="flex items-center gap-2"> 
                <span class="text-[13px] text-white/85 font-medium">字体大小</span>
                <button
                  v-if="stylePrefs.playerFontScale !== DEFAULT_PLAYER_FONT_SCALE"
                  type="button" 
                  class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                  @click="restoreFontSize"
                  title="重置"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                    <path d="M3 3v5h5"/>
                  </svg>
                </button>
              </div>
              <span class="text-xs font-medium tabular-nums text-white/60">{{ fontSizePercent }}</span>
            </div>
          </div>

          <div class="flex items-center gap-3"> 
            <button
              type="button" 
              class="flex h-8 w-8 items-center rounded-full justify-center text-xs font-light text-white/60 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
              :disabled="stylePrefs.playerFontScale <= MIN_PLAYER_FONT_SCALE"
              @click="stepFontSize(-FONT_SIZE_STEP)"
            >
              A-
            </button>

            <RangeSlider
              variant="compact-sm"
              class="h-1 flex-1"
              :style="trackGradient(fontSizeProgress)"
              :min="MIN_PLAYER_FONT_SCALE" 
              :max="MAX_PLAYER_FONT_SCALE" 
              :step="FONT_SIZE_STEP"
              :model-value="stylePrefs.playerFontScale"
              @update:model-value="assignFontSize"
            />

            <button
              type="button" 
              class="flex h-8 w-8 items-center rounded-full justify-center text-xs font-light text-white/60 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
              :disabled="stylePrefs.playerFontScale >= MAX_PLAYER_FONT_SCALE"
              @click="stepFontSize(FONT_SIZE_STEP)"
            >
              A+
            </button>
          </div>

          <div class="mt-6 mb-3"> 
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Spacing</div>
            <div class="mt-1.5 flex items-center justify-between"> 
              <div class="flex items-center gap-2"> 
                <span class="text-[13px] text-white/85 font-medium">歌词间距</span>
                <button
                  v-if="stylePrefs.playerLineGap !== DEFAULT_PLAYER_LINE_GAP"
                  type="button" 
                  class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                  @click="restoreRowGap"
                  title="重置"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                    <path d="M3 3v5h5"/>
                  </svg>
                </button>
              </div>
              <span class="text-xs font-medium tabular-nums text-white/60">{{ rowGapPercent }}</span>
            </div>
          </div>

          <div class="flex items-center gap-3"> 
            <button
              type="button" 
              class="flex h-8 w-8 items-center rounded-full justify-center text-base font-light text-white/60 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
              :disabled="stylePrefs.playerLineGap <= MIN_PLAYER_LINE_GAP"
              @click="assignRowGap(stylePrefs.playerLineGap - ROW_GAP_STEP)"
            >
              -
            </button>

            <RangeSlider
              variant="compact-sm"
              class="h-1 flex-1"
              :style="trackGradient(rowGapProgress)"
              :min="MIN_PLAYER_LINE_GAP" 
              :max="MAX_PLAYER_LINE_GAP" 
              :step="ROW_GAP_STEP"
              :model-value="stylePrefs.playerLineGap"
              @update:model-value="assignRowGap"
            />

            <button
              type="button" 
              class="flex h-8 w-8 items-center rounded-full justify-center text-base font-light text-white/60 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
              :disabled="stylePrefs.playerLineGap >= MAX_PLAYER_LINE_GAP"
              @click="assignRowGap(stylePrefs.playerLineGap + ROW_GAP_STEP)"
            >
              +
            </button>
          </div>

          <div class="mt-6 mb-3">
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Effect</div>
            <div class="mt-1.5 flex items-center justify-between gap-3">
              <span class="text-[13px] text-white/85 font-medium">歌词效果</span>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <slot name="word-effect-button" />
            <button
              type="button"
              class="flex h-10 items-center justify-center rounded-2xl border px-3 text-sm font-medium transition"
              :class="!lyricBlurOn
                ? 'border-white/10 bg-white/[0.03] text-white/60 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                : 'border-white/25 bg-white/14 text-white shadow-[0_10px_30px_rgba(0,0,0,0.18)]'"
              @click="flipLyricBlur"
            >
              歌词模糊效果
            </button>
          </div>

          <div class="mt-6 mb-3">
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Subtitles</div>
            <div class="mt-1.5 flex items-center justify-between gap-3">
              <span class="text-[13px] text-white/85 font-medium">副行显示</span>
              <span class="text-[11px] font-medium text-white/42">
                {{ activeSubtitleCount }}/2
              </span>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-2">
            <button
              type="button"
              class="flex h-10 items-center justify-center rounded-2xl border px-3 text-sm font-medium transition"
              :class="!stylePrefs.showTranslation
                ? 'border-white/10 bg-white/[0.03] text-white/60 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                : 'border-white/25 bg-white/14 text-white shadow-[0_10px_30px_rgba(0,0,0,0.18)]'"
              @click="flipTranslation"
            >
              显示翻译
            </button>

            <button
              type="button"
              class="flex h-10 items-center justify-center rounded-2xl border px-3 text-sm font-medium transition"
              :class="!stylePrefs.showRomaji
                ? 'border-white/10 bg-white/[0.03] text-white/60 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                : 'border-white/25 bg-white/14 text-white shadow-[0_10px_30px_rgba(0,0,0,0.18)]'"
              @click="flipRomaji"
            >
              显示罗马音
            </button>
          </div>
          <div class="mt-6 mb-3">
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Alignment</div>
            <div class="mt-1.5 flex items-center justify-between gap-3"> 
              <span class="text-[13px] text-white/85 font-medium">歌词位置</span>
              <button
                v-if="stylePrefs.playerAlignment !== DEFAULT_PLAYER_ALIGNMENT"
                type="button" 
                class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                @click="restoreAlignment"
                title="Reset" 
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                  <path d="M3 3v5h5"/>
                </svg>
              </button>
            </div>
          </div>

          <div class="grid grid-cols-3 gap-2"> 
            <button
              v-for="choice in ALIGNMENT_CHOICES"
              :key="choice.value"
              type="button" 
              class="flex h-9 items-center justify-center rounded-2xl border px-3 text-xs font-medium transition" 
              :class="stylePrefs.playerAlignment !== choice.value
                ? 'border-white/10 bg-white/[0.03] text-white/60 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                : 'border-white/25 bg-white/14 text-white shadow-[0_10px_30px_rgba(0,0,0,0.18)]'"
              @click="assignAlignment(choice.value)"
            >
              {{ choice.label }}
            </button>
          </div>

          <div class="mt-6 mb-3"> 
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Offset</div>
            <div class="mt-1.5 flex items-center justify-between gap-3"> 
              <span class="text-[13px] text-white/85 font-medium">歌词偏移</span>
              <div class="flex items-center gap-1"> 
                <button
                  v-if="stylePrefs.playerOffsetX !== DEFAULT_PLAYER_OFFSET_X"
                  type="button" 
                  class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                  @click="restoreShiftX"
                  title="Reset horizontal offset" 
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                    <path d="M3 3v5h5"/>
                  </svg>
                </button>
                <button
                  v-if="stylePrefs.playerOffsetY !== DEFAULT_PLAYER_OFFSET_Y"
                  type="button" 
                  class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                  @click="restoreShiftY"
                  title="Reset vertical offset" 
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                    <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                    <path d="M3 3v5h5"/>
                  </svg>
                </button>
              </div>
            </div>
          </div>

          <div class="space-y-4"> 
            <div>
              <div class="mb-2 flex items-center justify-between gap-3"> 
                <span class="text-[12px] font-medium text-white/70">水平</span> 
                <span class="text-[11px] font-medium tabular-nums text-white/48">{{ shiftXPercent }}</span>
              </div>
              <RangeSlider
                variant="compact-sm"
                class="h-1 w-full"
                :style="trackGradient(shiftXProgress)"
                :min="MIN_PLAYER_OFFSET_X" 
                :max="MAX_PLAYER_OFFSET_X" 
                :step="SHIFT_STEP"
                :model-value="stylePrefs.playerOffsetX"
                @update:model-value="assignShiftX"
              />
            </div>

            <div>
              <div class="mb-2 flex items-center justify-between gap-3"> 
                <span class="text-[12px] font-medium text-white/70">垂直</span> 
                <span class="text-[11px] font-medium tabular-nums text-white/48">{{ shiftYPercent }}</span>
              </div>
              <RangeSlider
                variant="compact-sm"
                class="h-1 w-full"
                :style="trackGradient(shiftYProgress)"
                :min="MIN_PLAYER_OFFSET_Y" 
                :max="MAX_PLAYER_OFFSET_Y" 
                :step="SHIFT_STEP"
                :model-value="stylePrefs.playerOffsetY"
                @update:model-value="assignShiftY"
              />
            </div>
          </div>

          <div class="mt-6 mb-3"> 
            <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Font</div>
            <div class="mt-2 flex items-center justify-between gap-3">
              <span class="text-[12px] text-white/55">分别设置中/外文字体</span>
              <button
                type="button"
                class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200"
                :class="!stylePrefs.playerFontSplitEnabled ? 'bg-white/15' : 'bg-[#EC4141]'"
                @click="stylePrefs.playerFontSplitEnabled = !stylePrefs.playerFontSplitEnabled"
              >
                <span
                  class="pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform duration-200"
                  :class="!stylePrefs.playerFontSplitEnabled ? 'translate-x-0.5' : 'translate-x-4'"
                />
              </button>
            </div>
          </div>

          <template v-if="!stylePrefs.playerFontSplitEnabled">
            <div class="mb-2 flex items-center justify-between gap-3">
              <span class="text-[13px] text-white/85 font-medium">歌词字体</span>
              <button
                v-if="stylePrefs.playerFontPreset !== DEFAULT_PLAYER_FONT_PRESET"
                type="button" 
                class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                @click="restoreFontPreset"
                title="Reset" 
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                  <path d="M3 3v5h5"/>
                </svg>
              </button>
            </div>
            <div class="relative overflow-visible">
              <button
                ref="menuAnchorRef"
                type="button"
                class="flex w-full items-center justify-between rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left text-sm text-white transition hover:border-white/20 hover:bg-white/[0.06]"
                :class="fontMenuVisible && fontMenuScope === 'unified' ? 'border-white/25 bg-white/[0.08] shadow-[0_18px_36px_rgba(0,0,0,0.16)]' : ''"
                @click="emit('launch-font-menu', 'unified', $event.currentTarget as HTMLElement)"
              >
                <span class="truncate">{{ activeFontLabel }}</span>
                <svg class="shrink-0 text-white/45 transition-transform duration-200" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :class="fontMenuVisible && fontMenuScope === 'unified' ? 'rotate-180 text-white/70' : ''"><path d="m6 9 6 6 6-6"/></svg>
              </button>
            </div>
          </template>

          <template v-else>
            <div class="mb-1.5 flex items-center justify-between gap-3">
              <span class="text-[13px] text-white/85 font-medium">中文字体</span>
              <button
                v-if="(stylePrefs.playerFontPresetCJK ?? DEFAULT_PLAYER_FONT_PRESET) !== DEFAULT_PLAYER_FONT_PRESET"
                type="button"
                class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                @click="restoreFontPresetCJK"
                title="Reset"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                  <path d="M3 3v5h5"/>
                </svg>
              </button>
            </div>
            <div class="relative overflow-visible mb-3">
              <button
                type="button"
                class="flex w-full items-center justify-between rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left text-sm text-white transition hover:border-white/20 hover:bg-white/[0.06]"
                :class="fontMenuVisible && fontMenuScope === 'cjk' ? 'border-white/25 bg-white/[0.08] shadow-[0_18px_36px_rgba(0,0,0,0.16)]' : ''"
                @click="emit('launch-font-menu', 'cjk', $event.currentTarget as HTMLElement)"
              >
                <span class="truncate">{{ activeFontLabelCJK }}</span>
                <svg class="shrink-0 text-white/45 transition-transform duration-200" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :class="fontMenuVisible && fontMenuScope === 'cjk' ? 'rotate-180 text-white/70' : ''"><path d="m6 9 6 6 6-6"/></svg>
              </button>
            </div>
            <div class="mb-1.5 flex items-center justify-between gap-3">
              <span class="text-[13px] text-white/85 font-medium">外文字体</span>
              <button
                v-if="(stylePrefs.playerFontPresetLatin ?? DEFAULT_PLAYER_FONT_PRESET) !== DEFAULT_PLAYER_FONT_PRESET"
                type="button"
                class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white"
                @click="restoreFontPresetLatin"
                title="Reset"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                  <path d="M3 3v5h5"/>
                </svg>
              </button>
            </div>
            <div class="relative overflow-visible">
              <button
                type="button"
                class="flex w-full items-center justify-between rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-left text-sm text-white transition hover:border-white/20 hover:bg-white/[0.06]"
                :class="fontMenuVisible && fontMenuScope === 'latin' ? 'border-white/25 bg-white/[0.08] shadow-[0_18px_36px_rgba(0,0,0,0.16)]' : ''"
                @click="emit('launch-font-menu', 'latin', $event.currentTarget as HTMLElement)"
              >
                <span class="truncate">{{ activeFontLabelLatin }}</span>
                <svg class="shrink-0 text-white/45 transition-transform duration-200" xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :class="fontMenuVisible && fontMenuScope === 'latin' ? 'rotate-180 text-white/70' : ''"><path d="m6 9 6 6 6-6"/></svg>
              </button>
            </div>
          </template>
          </div>
</template>
