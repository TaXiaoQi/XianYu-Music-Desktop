<script setup lang="ts">
import { computed, defineAsyncComponent, h, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import {
  convertLyricsToAmlLines, getLyricsFontFamily, loadSystemLyricsFonts, normalizeLyricsFontPreset,
  systemLyricsFontOptions, LYRICS_FONT_OPTIONS, DEFAULT_PLAYER_FONT_PRESET,
  type AmlPlayerLine, type LyricsFontPreset, useLyrics,
} from '../../composables/lyrics';
import { usePlayer } from '../../features/playback';
import { useSettingsStore } from '../../features/settings/store';
const WordLyricPlayer = defineAsyncComponent({
  loader: () => import('./WordLyricPlayer.vue'),
  loadingComponent: () => h('div', { class: 'word-lyric-loading-placeholder' }),
  errorComponent: () =>
    h('div', { class: 'word-lyric-load-error' }, '歌词组件加载失败，请刷新'),
  delay: 0,
  timeout: 10000,
});
import { getPlaybackSeekSecondsForLyricLine } from './seekLayout';
import type { WordLyricLineClickEvent } from './WordLyricPlayer';
import { useThemeSettings } from '../../composables/useThemeSettings';
import { AMLL_COVER_CENTER_RATIO, AMLL_FONT_SCALE_BOOST, AMLL_LINE_GAP_BOOST, AMLL_WORD_FADE_WIDTH, usePlayerDetailSkin } from '../../composables/usePlayerDetailSkin';
import { useI18n } from '../../features/i18n';
import { getLyricsStylePanelPosition } from './lyricsStylePanelPosition';
import LyricsStyleBackgroundTab from './lyricsStyle/LyricsStyleBackgroundTab.vue';
import LyricsStyleLyricsTab from './lyricsStyle/LyricsStyleLyricsTab.vue';

const props = defineProps<{
  coverHidden?: boolean;
  disabled?: boolean;
  /** 电影模式（背景视频接管外观）：由 PlayerDetail 透传，避免子组件重复计算同一份状态 */
  movieMode?: boolean;
}>();

// 歌词数据与样式设置（统一重命名，避免与桌面歌词侧概念混淆）
const {
  parsedLyrics: timeline,
  lyricsSettings: stylePrefs,
  lyricsStatus: loadState,
  showLyricsPlayerSettingsPanel: stylePanelOpen,
  rawLyrics: sourceText,
} = useLyrics();
const { seekTo: performSeek, currentTime: clockSeconds, isPlaying: nowPlaying, togglePlay: flipPlayState } = usePlayer();
const { audioDelay: latency } = storeToRefs(useSettingsStore());
const { t: translateUi } = useI18n();

// 面板与字体菜单的锚点/容器引用
const panelAnchorRef = ref<HTMLElement | null>(null);
const menuAnchorRef = ref<HTMLElement | null>(null);
const menuPanelRef = ref<HTMLElement | null>(null);
interface WordPlayerHandle {
  syncSeekLayout: (timeMs: number, lineIndex?: number) => void;
}
const wordPlayerRef = ref<WordPlayerHandle | null>(null);
const isFontMenuVisible = ref(false);
const fontMenuPositionStyle = ref<Record<string, string>>({});
const fontMenuScope = ref<'unified' | 'cjk' | 'latin'>('unified');

const panelOffsetStyle = ref<Record<string, string>>({});

const PANEL_BASE_WIDTH = 'min(320px, calc(34vw - 24px))';
const panelStyle = computed(() => ({
  // 超宽屏（≥1536px）下面板需离歌词区更远
  marginRight: window.innerWidth >= 1536 ? '22vw' : '14vw',
  width: PANEL_BASE_WIDTH,
  ...panelOffsetStyle.value,
}));

// 面板打开或容器尺寸变化时，重新计算面板落点
function syncPanelPosition() {
  const anchor = panelAnchorRef.value;
  if (!anchor) return;

  const container = anchor.parentElement;
  if (!container) return;

  panelOffsetStyle.value = getLyricsStylePanelPosition(container.getBoundingClientRect(), window.innerWidth);
}

const amlLines = computed<AmlPlayerLine[]>(() => (
  convertLyricsToAmlLines(
    timeline.value,
    stylePrefs.showTranslation,
    stylePrefs.showRomaji,
    stylePrefs.enableWordEffect,
  )
));

const songTimeMs = computed(() => Math.max(0, Math.floor((clockSeconds.value - latency.value) * 1000)));

const mountWordPlayer = computed(() => amlLines.value.length > 0 && !props.disabled);

const idleStateText = computed(() => {
  if (loadState.value === 'loading') return translateUi('lyrics.loading');
  if (loadState.value === 'error') return translateUi('lyrics.unavailable');
  return translateUi('lyrics.noSynchronized');
});

// 无时间轴的纯文本歌词：逐行 trim 后丢弃空行
const plainRows = computed(() => (
  sourceText.value
    .split(/\r?\n/)
    .map((row) => row.trim())
    .filter((row) => row.length > 0)
));
const showPlainRows = computed(() => (
  plainRows.value.length > 0
  && timeline.value.length === 0
  && loadState.value !== 'loading'
  && loadState.value !== 'error'
));


const fontOptions = computed(() => [
  ...LYRICS_FONT_OPTIONS,
  ...systemLyricsFontOptions.value,
]);

const alignClass = computed(() =>
  isAmllSkin.value ? 'lyrics-align-left' : `lyrics-align-${stylePrefs.playerAlignment}`,
);

// AMLL 皮肤沿用经典页的逐字软边宽度（0.66），其余皮肤保持既有 0.5；
// isAmllSkin 在下方主题区声明，computed 惰性求值，闭包引用安全。
const fadeWidth = computed(() =>
  stylePrefs.enableWordEffect
    ? (isAmllSkin.value ? AMLL_WORD_FADE_WIDTH : 0.5)
    : 0,
);

// AMLL 皮肤排版：字号提升、行距加宽（在用户设置之上叠加，不改用户设置本身）
const effectiveFontScale = computed(() =>
  stylePrefs.playerFontScale * (isAmllSkin.value ? AMLL_FONT_SCALE_BOOST : 1),
);
const effectiveLineGap = computed(() =>
  stylePrefs.playerLineGap + (isAmllSkin.value ? AMLL_LINE_GAP_BOOST : 0),
);
// AMLL 皮肤歌词活动行锚定封面中线（封面隐藏时居中）；其余皮肤保持 0.42
const effectiveAlignPosition = computed(() => {
  if (!isAmllSkin.value) return 0.42;
  return props.coverHidden ? 0.5 : AMLL_COVER_CENTER_RATIO;
});

// 中西文分拆时，从字体栈里裁掉通用族，再以系统字体兜底拼接
const GENERIC_FAMILY_TAIL = /,\s*(system-ui|sans-serif|ui-sans-serif).*$/i;
const playerVars = computed(() => {
  let familyStack: string;
  if (stylePrefs.playerFontSplitEnabled) {
    const latinStack = getLyricsFontFamily(stylePrefs.playerFontPresetLatin ?? DEFAULT_PLAYER_FONT_PRESET).replace(GENERIC_FAMILY_TAIL, '').trim();
    const cjkStack = getLyricsFontFamily(stylePrefs.playerFontPresetCJK ?? DEFAULT_PLAYER_FONT_PRESET).replace(GENERIC_FAMILY_TAIL, '').trim();
    familyStack = [latinStack, cjkStack, 'system-ui', 'sans-serif'].filter(Boolean).join(', ');
  } else {
    familyStack = getLyricsFontFamily(stylePrefs.playerFontPreset);
  }
  return {
    '--lyrics-font-scale': effectiveFontScale.value.toFixed(2),
    '--lyrics-font-family': familyStack,
    '--lyrics-offset-x': `${stylePrefs.playerOffsetX}%`,
    '--lyrics-offset-y': `${stylePrefs.playerOffsetY}%`,
  };
});

function assignFontPreset(value: LyricsFontPreset) {
  stylePrefs.playerFontPreset = value;
}

function assignFontPresetCJK(value: LyricsFontPreset) {
  stylePrefs.playerFontPresetCJK = value;
}

function assignFontPresetLatin(value: LyricsFontPreset) {
  stylePrefs.playerFontPresetLatin = value;
}


type StyleTab = 'background' | 'lyrics';
const activeStyleTab = ref<StyleTab>('background');

// —— 播放详情页外观（与「设置 → 主题」里的同名开关共享同一份状态）——
const { theme: themeState } = useThemeSettings();

const { isAmllSkin } = usePlayerDetailSkin();

const movieModeActive = computed(() => Boolean(props.movieMode));
/** 模糊何时失效：多边形背景开启，或电影模式（后者把 backgroundBlur 强制置 0，退出时还原） */

function flipWordEffect() {
  stylePrefs.enableWordEffect = !stylePrefs.enableWordEffect;
}

// 字体菜单选中项写入对应档位（统一 / 中文 / 外文）
function pickFontPreset(value: LyricsFontPreset) {
  const normalized = normalizeLyricsFontPreset(value);
  if (fontMenuScope.value === 'cjk') {
    assignFontPresetCJK(normalized);
  } else if (fontMenuScope.value === 'latin') {
    assignFontPresetLatin(normalized);
  } else {
    assignFontPreset(normalized);
  }
}

function launchFontMenu(scope: 'unified' | 'cjk' | 'latin', anchorEl: HTMLElement) {
  fontMenuScope.value = scope;
  menuAnchorRef.value = anchorEl;
  isFontMenuVisible.value = true;
  nextTick(() => {
    placeFontMenu();
    const menu = menuPanelRef.value;
    if (!menu) return;
    const activeItem = menu.querySelector('.active-font-preset') as HTMLElement | null;
    const scroller = menu.querySelector('.custom-scrollbar') as HTMLElement | null;
    if (!activeItem || !scroller) return;
    scroller.style.scrollBehavior = 'auto';
    scroller.scrollTop = activeItem.offsetTop + activeItem.offsetHeight / 2 - scroller.clientHeight / 2;
    scroller.style.scrollBehavior = '';
  });
}

// 菜单当前应高亮的字体档位
const currentMenuPreset = computed(() => {
  if (fontMenuScope.value === 'cjk') return stylePrefs.playerFontPresetCJK ?? DEFAULT_PLAYER_FONT_PRESET;
  if (fontMenuScope.value === 'latin') return stylePrefs.playerFontPresetLatin ?? DEFAULT_PLAYER_FONT_PRESET;
  return stylePrefs.playerFontPreset;
});

// 把菜单固定在触发按钮旁：优先右侧展开，越界则翻到左侧
function placeFontMenu() {
  const anchor = menuAnchorRef.value;
  if (!anchor) return;

  const hostPanel = anchor.closest('.pointer-events-auto');
  if (!hostPanel) return;

  const hostRect = hostPanel.getBoundingClientRect();
  const menuWidth = 280;
  const spacing = 0;

  let left = hostRect.right + spacing;
  if (left + menuWidth > window.innerWidth - 16) {
    left = Math.max(16, hostRect.left - spacing - menuWidth);
  }

  fontMenuPositionStyle.value = {
    position: 'fixed',
    left: `${Math.round(left)}px`,
    bottom: `${Math.round(window.innerHeight - hostRect.bottom)}px`,
    width: `${menuWidth}px`,
    maxHeight: `${Math.round(Math.min(420, hostRect.bottom - 16))}px`,
  };
}

function onGlobalPointerDown(event: MouseEvent) {
  const target = event.target as Node | null;
  if (!target) return;
  if (panelAnchorRef.value?.contains(target)) return;
  if (menuPanelRef.value?.contains(target)) return;
  isFontMenuVisible.value = false;
  stylePanelOpen.value = false;
}

let globalListenersBound = false;

function bindGlobalListeners() {
  if (globalListenersBound) return;

  window.addEventListener('mousedown', onGlobalPointerDown);
  window.addEventListener('resize', placeFontMenu);
  window.addEventListener('resize', syncPanelPosition);
  globalListenersBound = true;
}

function unbindGlobalListeners() {
  if (!globalListenersBound) return;

  window.removeEventListener('mousedown', onGlobalPointerDown);
  window.removeEventListener('resize', placeFontMenu);
  window.removeEventListener('resize', syncPanelPosition);
  globalListenersBound = false;
}

function resetTransientUi() {
  stylePanelOpen.value = false;
  isFontMenuVisible.value = false;
  panelOffsetStyle.value = {};
}

async function onLyricLineClick(event: WordLyricLineClickEvent) {
  const lineStartMs = event.line.startTime;
  wordPlayerRef.value?.syncSeekLayout(lineStartMs, event.lineIndex);

  const targetSeconds = getPlaybackSeekSecondsForLyricLine(lineStartMs, latency.value);
  const pausedBeforeSeek = !nowPlaying.value;
  await performSeek(targetSeconds);

  if (pausedBeforeSeek && !nowPlaying.value) {
    await flipPlayState();
  }
}

onMounted(() => {
  if (!props.disabled) {
    bindGlobalListeners();
  }
  void loadSystemLyricsFonts();
});

onUnmounted(() => {
  unbindGlobalListeners();
  resetTransientUi();
});

watch(() => props.disabled, (disabled) => {
  if (disabled) {
    unbindGlobalListeners();
    resetTransientUi();
  } else {
    bindGlobalListeners();
  }
});

watch(stylePanelOpen, async (visible) => {
  if (visible) {
    await nextTick();
    syncPanelPosition();
  } else {
    panelOffsetStyle.value = {};
  }
});

watch(() => props.coverHidden, async () => {
  if (!stylePanelOpen.value) return;
  await nextTick();
  syncPanelPosition();
});
</script>

<template>
  <div class="group/lyrics-view relative h-full min-h-0 w-full min-w-0"> 
    <div
      v-show="stylePanelOpen || amlLines.length > 0"
      ref="panelAnchorRef"
      class="pointer-events-none absolute top-2 bottom-12 right-[100%] z-[85] flex min-h-0 min-w-[260px] max-w-[320px] flex-col justify-center"
      :style="panelStyle"
    >
      <transition name="font-panel"> 
        <div
          v-if="stylePanelOpen"
          class="lyrics-settings-glass pointer-events-auto flex h-[640px] max-h-[100%] w-full flex-col rounded-3xl border border-white/15 text-white shadow-[0_28px_70px_rgba(0,0,0,0.48)]" 
          @click.stop
          @mousedown.stop 
        >
          <div class="relative flex shrink-0 border-b border-white/10 px-2 pt-2"> 
            <button
              type="button" 
              class="relative px-3 py-2 text-[12px] font-medium transition-colors" 
              :class="activeStyleTab !== 'lyrics' ? 'text-white' : 'text-white/40 hover:text-white/70'"
              @click="activeStyleTab = 'background'"
            >
              背景样式
              <span
                v-if="activeStyleTab !== 'lyrics'"
                class="absolute left-2 right-2 bottom-[-1px] h-[2px] rounded-full bg-[#EC4141]"
              ></span>
            </button>
            <button
              type="button" 
              class="relative px-3 py-2 text-[12px] font-medium transition-colors" 
              :class="activeStyleTab === 'lyrics' ? 'text-white' : 'text-white/40 hover:text-white/70'"
              @click="activeStyleTab = 'lyrics'"
            >
              歌词样式
              <span
                v-if="activeStyleTab === 'lyrics'"
                class="absolute left-2 right-2 bottom-[-1px] h-[2px] rounded-full bg-[#EC4141]"
              ></span>
            </button>
          </div>

          <div class="relative min-h-0 flex-1"> 
            <transition mode="out-in" name="tab-switch">

          <LyricsStyleBackgroundTab
            v-if="activeStyleTab === 'background'"
            key="background"
            :movie-mode-active="movieModeActive"
          />
          <LyricsStyleLyricsTab
            v-else
            key="lyrics"
            :font-menu-visible="isFontMenuVisible"
            :font-menu-scope="fontMenuScope"
            @launch-font-menu="launchFontMenu"
          >
            <template #word-effect-button>
            <button
              type="button"
              class="flex h-10 items-center justify-center rounded-2xl border px-3 text-sm font-medium transition"
              :class="!stylePrefs.enableWordEffect
                ? 'border-white/10 bg-white/[0.03] text-white/60 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                : 'border-white/25 bg-white/14 text-white shadow-[0_10px_30px_rgba(0,0,0,0.18)]'"
              @click="flipWordEffect"
            >
              逐字歌词效果
            </button>
            </template>
          </LyricsStyleLyricsTab>

        </transition>
      </div>
    </div>
  </transition>
    </div>

    <div
      v-if="amlLines.length > 0"
      class="lyrics-mask-shell h-full min-h-0 w-full min-w-0" 
      :class="alignClass"
      :style="playerVars"
    >
      <div class="lyrics-position-frame h-full min-h-0 w-full min-w-0"> 
        <WordLyricPlayer
          v-if="mountWordPlayer"
          ref="wordPlayerRef"
          class="word-lyric-host h-full min-h-0 w-full min-w-0"
          :lyric-lines="amlLines"
          :current-time="songTimeMs"
          :playing="nowPlaying"
          :disabled="props.disabled"
          :layout-version="stylePrefs.playerFontPreset"
          align-anchor="center" 
          :align-position="effectiveAlignPosition"
          :enable-spring="true" 
          :enable-blur="themeState?.lyricBlur !== false"
          :enable-scale="true" 
          :hide-passed-lines="false" 
          :word-fade-width="fadeWidth"
          :line-gap="effectiveLineGap"
          @line-click="onLyricLineClick"
        />
      </div>
    </div>

    <div
      v-else
      class="no-lyrics flex h-full w-full items-center px-10 justify-center text-2xl font-medium text-white/30"
    >
      <div
        v-if="showPlainRows"
        class="plain-lyrics h-full w-full overflow-y-auto py-6 text-center text-xl font-normal leading-relaxed text-white/70"
      >
        <p v-for="(row, rowIndex) in plainRows" :key="rowIndex" class="whitespace-pre-line">
          {{ row }}
        </p>
      </div>
      <template v-else>{{ idleStateText }}</template>
    </div>

    <Teleport to="body"> 
      <transition name="font-preset-menu"> 
        <div
          v-if="isFontMenuVisible"
          ref="menuPanelRef"
          class="lyrics-settings-glass z-[120] flex flex-col overflow-hidden rounded-3xl border border-white/15 p-2 text-white shadow-[0_28px_70px_rgba(0,0,0,0.48)]" 
          :style="fontMenuPositionStyle"
          @click.stop
          @mousedown.stop 
        >
          <div class="min-h-0 space-y-1 overflow-y-auto pr-1 custom-scrollbar"> 
            <button 
              v-for="item in fontOptions"
              :key="item.value"
              type="button" 
              class="flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-left text-sm transition" 
              :class="currentMenuPreset !== item.value
                ? 'text-white/72 hover:bg-white/[0.07] hover:text-white'
                : 'bg-white/[0.14] text-white active-font-preset'"
              @click="pickFontPreset(item.value)"
            >
              <span>{{ item.label }}</span>
              <span 
                v-if="currentMenuPreset === item.value"
                class="text-[11px] font-medium text-white/50" 
              >
                当前 
              </span> 
            </button> 
          </div>
        </div>
      </transition> 
    </Teleport>
  </div>
</template>

<style scoped> /* 样式 */
.lyrics-settings-glass { /* 样式 */
  backdrop-filter: blur(32px) saturate(135%); /* 样式 */
  -webkit-backdrop-filter: blur(32px) saturate(135%);
  background: rgba(8, 8, 12, 0.74);
}

/* 歌词区域的上下羽化遮罩 */
.lyrics-mask-shell { /* 样式 */
  position: relative; /* 样式 */
  overflow: visible;
  isolation: isolate; /* 样式 */
  box-sizing: border-box;
  --lyrics-mask-bleed: 1.5em;
  --lyrics-edge-fade: 12%;
  --lyrics-edge-softness: 8%;
  width: calc(100% + var(--lyrics-mask-bleed) * 2) !important;
  margin-inline: calc(-1 * var(--lyrics-mask-bleed));
  padding-inline: var(--lyrics-mask-bleed);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.24) var(--lyrics-edge-softness), black var(--lyrics-edge-fade), black calc(100% - var(--lyrics-edge-fade)), rgba(0, 0, 0, 0.24) calc(100% - var(--lyrics-edge-softness)), transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0%, rgba(0, 0, 0, 0.24) var(--lyrics-edge-softness), black var(--lyrics-edge-fade), black calc(100% - var(--lyrics-edge-fade)), rgba(0, 0, 0, 0.24) calc(100% - var(--lyrics-edge-softness)), transparent 100%);
  -webkit-mask-repeat: no-repeat; /* 样式 */
  mask-repeat: no-repeat; /* 样式 */
  -webkit-mask-size: 100% 100%; /* 样式 */
  mask-size: 100% 100%; /* 样式 */
}

.word-lyric-host { min-width: 0; min-height: 0; }

/* 位移层：偏移设置通过 CSS 变量生效（不加 will-change：mac 全屏缩放时
   持久层缓存旧栅格，暂停态不重绘会挂出重影；180ms 过渡本身开销极小） */
.lyrics-position-frame { /* 样式 */
  transform: translate3d(var(--lyrics-offset-x, 0%), var(--lyrics-offset-y, 0%), 0); /* 样式 */
  transition: transform 180ms ease; /* 样式 */
}

.lyrics-align-left { --lyrics-text-align: left; --lyrics-line-transform-origin: 0%; }

.lyrics-align-center { --lyrics-text-align: center; --lyrics-line-transform-origin: 50%; }

.lyrics-align-right { --lyrics-text-align: right; --lyrics-line-transform-origin: 100%; }

/* 面板进出场 */
.font-panel-enter-active, .font-panel-leave-active { transition: opacity 180ms ease, transform 180ms ease, backdrop-filter 180ms ease; will-change: transform, opacity; }

.font-panel-enter-from, .font-panel-leave-to { opacity: 0; transform: translateY(-6px) scale(0.98); backdrop-filter: blur(0px); }

/* 字体菜单进出场 */
.font-preset-menu-enter-active, .font-preset-menu-leave-active { transition: opacity 160ms ease, transform 160ms ease; }

.font-preset-menu-enter-from, .font-preset-menu-leave-to { opacity: 0; transform: translateY(-6px) scale(0.98); }

/* 页签切换 */
.tab-switch-enter-active, .tab-switch-leave-active { transition: opacity 200ms ease, transform 200ms ease; will-change: transform, opacity; }

.tab-switch-enter-from { opacity: 0; transform: translateX(12px); }

.tab-switch-leave-to { opacity: 0; transform: translateX(-12px); }
</style>
