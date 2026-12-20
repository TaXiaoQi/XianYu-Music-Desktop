<script setup lang="ts">
import { computed, ref } from 'vue';
import RangeSlider from '../../common/RangeSlider.vue';
import { fileApi } from '../../../services/tauri/fileApi';
import { useToast } from '../../../composables/toast';
import { errorText } from '../../../services/tauri/invoke';
import { toEnglishWhenEnglish } from '../../../features/i18n';
import {
  MIN_BACKGROUND_BLUR, MAX_BACKGROUND_BLUR,
  DEFAULT_BACKGROUND_BLUR, DEFAULT_CUSTOM_BACKGROUND_IMAGE,
  useLyrics,
} from '../../../composables/lyrics';
import { useThemeSettings } from '../../../composables/useThemeSettings';
import { usePlayer } from '../../../features/playback';

const props = defineProps<{
  /** 电影模式（背景视频接管外观） */
  movieModeActive: boolean;
}>();

const { lyricsSettings: stylePrefs } = useLyrics();
const { currentSongPath: activeSongPath } = usePlayer();
const { showToast: notify } = useToast();
const { theme: themeState, patchTheme: applyThemePatch } = useThemeSettings();

// 把区间内取值换算成滑杆轨道的填充百分比
const ratioToPercent = (value: number, low: number, high: number) => ((value - low) / (high - low)) * 100;

const clampWithin = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

const backgroundBlurPercent = computed(() => `${Math.round(stylePrefs.backgroundBlur)}%`);
const backgroundBlurProgress = computed(() => ratioToPercent(stylePrefs.backgroundBlur, MIN_BACKGROUND_BLUR, MAX_BACKGROUND_BLUR));

function assignBackgroundBlur(next: number) {
  stylePrefs.backgroundBlur = clampWithin(next, MIN_BACKGROUND_BLUR, MAX_BACKGROUND_BLUR);
}

function restoreBackgroundBlur() {
  assignBackgroundBlur(DEFAULT_BACKGROUND_BLUR);
}

function clearCustomBackgroundImage() {
  stylePrefs.customBackgroundImage = DEFAULT_CUSTOM_BACKGROUND_IMAGE;
}

const vinylStyleOn = computed(() => themeState.value?.playerDetailStyle === 'vinyl');
const meshBackdropOn = computed(() => themeState.value?.playerDetailMeshBackground === true);

function flipVinylStyle() {
  // 三态皮肤里快捷切换键只翻转 classic ↔ vinyl；amll 皮肤下按下即回到 classic
  applyThemePatch({
    playerDetailStyle: themeState.value?.playerDetailStyle === 'classic' ? 'vinyl' : 'classic',
  });
}

function flipMeshBackground() {
  applyThemePatch({ playerDetailMeshBackground: !meshBackdropOn.value });
}

// 歌词模糊效果（与设置 → 外观 → 播放页设置中的开关同源，themeState.lyricBlur）

/** 流动速度倍率的滑块范围（渲染侧 PlayerDetailMeshBackground 还会夹取一次兜底） */
const MESH_SPEED_MIN = 0;
const MESH_SPEED_MAX = 3;
const meshBackgroundSpeed = computed(() => themeState.value?.playerDetailMeshSpeed ?? 1);
const meshBackgroundSpeedProgress = computed(
  () => ((meshBackgroundSpeed.value - MESH_SPEED_MIN) / (MESH_SPEED_MAX - MESH_SPEED_MIN)) * 100,
);

function setMeshBackgroundSpeed(value: number) {
  applyThemePatch({ playerDetailMeshSpeed: value });
}
/** 电影模式下外观由背景视频接管：黑胶与多边形背景在 PlayerDetail 里都带 !isMovieMode 抑制 */

const blurSettingOff = computed(() => meshBackdropOn.value || props.movieModeActive);
/** 失效原因提示：两处共用同一句文案 */
const blurDisabledHint = computed(() => (
  props.movieModeActive
    ? '电影模式下由背景视频接管，外观设置不生效'
    : '已启用多边形流光背景，模糊设置不生效'
));

const pickBackgroundImage = async () => {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({
    multiple: false,
    title: toEnglishWhenEnglish('选择背景图片'),
    filters: [{ name: toEnglishWhenEnglish('图片'), extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }],
  });
  if (picked && typeof picked === 'string') {
    stylePrefs.customBackgroundImage = picked;
  }
};

const writingSongBackground = ref(false);
const persistSongBackground = async () => {
  const songPath = activeSongPath.value;
  const bgPath = stylePrefs.customBackgroundImage;
  if (!songPath) {
    notify('当前没有播放的歌曲', 'error');
    return;
  }
  if (!bgPath) {
    notify('请先选择自定义背景图片', 'error');
    return;
  }
  writingSongBackground.value = true;
  try {
    await fileApi.saveSongBackground(songPath, bgPath);
    notify('已将背景图写入当前歌曲', 'success');
  } catch (err) {
    notify(`写入失败: ${errorText(err)}`, 'error');
  } finally {
    writingSongBackground.value = false;
  }
};

const clearSongBackground = async () => {
  const songPath = activeSongPath.value;
  if (!songPath) {
    notify('当前没有播放的歌曲', 'error');
    return;
  }
  try {
    await fileApi.clearSongBackground(songPath);
    notify('已清除当前歌曲的背景图', 'success');
  } catch (err) {
    notify(`清除失败: ${errorText(err)}`, 'error');
  }
};

const trackGradient = (progress: number) => ({
  background: `linear-gradient(to right, rgba(255,255,255,0.85) ${progress}%, rgba(255,255,255,0.12) ${progress}%)`,
});
</script>

<template>
          <div class="min-h-0 h-full overflow-y-auto px-4 py-4 custom-scrollbar">
            <div class="mb-6">
              <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Skin</div>

              <div
                class="transition-opacity duration-200"
                :class="movieModeActive ? 'opacity-40 pointer-events-none select-none' : ''"
                :aria-disabled="movieModeActive"
              >
                <div class="mt-2 flex items-center justify-between gap-3">
                  <span class="text-[13px] text-white/85 font-medium">黑胶唱片</span>
                  <button
                    type="button"
                    class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200"
                    :class="!vinylStyleOn ? 'bg-white/15' : 'bg-[#EC4141]'"
                    :disabled="movieModeActive"
                    @click="flipVinylStyle"
                  >
                    <span
                      class="pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform duration-200"
                      :class="!vinylStyleOn ? 'translate-x-0.5' : 'translate-x-4'"
                    />
                  </button>
                </div>

                <div class="mt-3 flex items-center justify-between gap-3">
                  <span class="text-[13px] text-white/85 font-medium">多边形流光背景</span>
                  <button
                    type="button"
                    class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200"
                    :class="!meshBackdropOn ? 'bg-white/15' : 'bg-[#EC4141]'"
                    :disabled="movieModeActive"
                    @click="flipMeshBackground"
                  >
                    <span
                      class="pointer-events-none inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform duration-200"
                      :class="!meshBackdropOn ? 'translate-x-0.5' : 'translate-x-4'"
                    />
                  </button>
                </div>
              </div>

              <div v-if="movieModeActive" class="mt-1.5 text-[10px] text-[#EC4141]/85">{{ blurDisabledHint }}</div>
              <div v-else class="mt-1.5 text-[10px] text-white/30">与「设置 → 主题」里的同名开关是同一份设置</div>

              <div v-if="meshBackdropOn" class="mt-3">
                <div class="flex items-center justify-between">
                  <span class="text-[13px] font-medium text-white/85">流动速度</span>
                  <span class="text-xs font-medium tabular-nums text-white/60">{{ meshBackgroundSpeed.toFixed(1) }}×</span>
                </div>
                <div class="mt-2 flex items-center gap-3">
                  <span class="text-[10px] text-white/40 w-6 text-right">0×</span>
                  <RangeSlider
                    variant="compact-sm"
                    class="h-1 flex-1"
                    :style="{ background: `linear-gradient(to right, rgba(255,255,255,0.85) ${meshBackgroundSpeedProgress}%, rgba(255,255,255,0.12) ${meshBackgroundSpeedProgress}%)` }"
                    :min="MESH_SPEED_MIN"
                    :max="MESH_SPEED_MAX"
                    :step="0.1"
                    :disabled="movieModeActive"
                    :model-value="meshBackgroundSpeed"
                    @update:model-value="setMeshBackgroundSpeed"
                  />
                  <span class="text-[10px] text-white/40 w-6">3×</span>
                </div>
                <div class="mt-1.5 text-[10px] text-white/30">数值越大流动越快，0 为静止</div>
              </div>
            </div>
            <!-- 多边形流光背景会整体替换模糊封面背景；电影模式下模糊同样被强制归零，两种情况都禁用此设置 -->
            <div
              class="transition-opacity duration-200"
              :class="blurSettingOff ? 'opacity-40 pointer-events-none select-none' : ''"
              :aria-disabled="blurSettingOff"
            >
              <div class="mb-3">
                <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Blur</div>
                <div class="mt-1.5 flex items-center justify-between">
                  <div class="flex items-center gap-2">
                    <span class="text-[13px] text-white/85 font-medium">背景模糊程度</span>
                    <button
                      v-if="stylePrefs.backgroundBlur !== DEFAULT_BACKGROUND_BLUR"
                      type="button"
                      class="flex h-5 w-5 items-center rounded-full justify-center text-white/40 transition hover:bg-white/10 hover:text-white disabled:cursor-not-allowed"
                      :disabled="blurSettingOff"
                      @click="restoreBackgroundBlur"
                      title="重置"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                        <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/>
                        <path d="M3 3v5h5"/>
                      </svg>
                    </button>
                  </div>
                  <span class="text-xs font-medium tabular-nums text-white/60">{{ backgroundBlurPercent }}</span>
                </div>
              </div>

              <div class="flex items-center gap-3">
                <span class="text-[10px] text-white/40 w-6 text-right">0%</span>
                <RangeSlider
                  variant="compact-sm"
                  class="h-1 flex-1"
                  :style="trackGradient(backgroundBlurProgress)"
                  :min="MIN_BACKGROUND_BLUR"
                  :max="MAX_BACKGROUND_BLUR"
                  :step="1"
                  :disabled="blurSettingOff"
                  :model-value="stylePrefs.backgroundBlur"
                  @update:model-value="assignBackgroundBlur"
                />
                <span class="text-[10px] text-white/40 w-6">100%</span>
              </div>
              <div class="mt-1.5 text-[10px] text-white/30">数值越小越清晰，越大越模糊</div>
            </div>
            <div v-if="blurSettingOff" class="mt-1.5 text-[10px] text-[#EC4141]/85">{{ blurDisabledHint }}</div>

            <div class="mt-6 mb-3"> 
              <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Custom</div>
              <div class="mt-1.5"> 
                <span class="text-[13px] text-white/85 font-medium">自定义背景</span>
              </div>
            </div>

            <div class="flex items-center gap-2"> 
              <button
                type="button" 
                class="flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-white/10 text-white/85 hover:bg-white/20 transition-colors" 
                @click="pickBackgroundImage"
              >选择图片</button> 
              <button
                v-if="stylePrefs.customBackgroundImage"
                type="button" 
                class="flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-white/5 text-white/50 hover:bg-white/10 transition-colors" 
                @click="clearCustomBackgroundImage"
              >清除</button> 
            </div>
            <div v-if="stylePrefs.customBackgroundImage" class="mt-2 text-[10px] text-white/30 truncate" :title="stylePrefs.customBackgroundImage">
              {{ stylePrefs.customBackgroundImage }}
            </div>
            <div v-else class="mt-2 text-[10px] text-white/30">未设置自定义背景，使用歌曲封面作为背景</div> 

            <div class="mt-4 pt-4 border-t border-white/8">
              <div class="text-[9px] font-semibold uppercase text-white/30 tracking-[0.3em]">Per-Song</div>
              <div class="mt-1.5"> 
                <span class="text-[13px] text-white/85 font-medium">单曲背景</span>
                <span class="ml-1.5 text-[10px] text-white/30">为当前歌曲单独保存背景图</span>
              </div>
              <div class="mt-2 flex items-center gap-2">
                <button
                  type="button" 
                  :disabled="writingSongBackground || !stylePrefs.customBackgroundImage"
                  class="flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-[#EC4141]/80 text-white hover:bg-[#EC4141] disabled:cursor-not-allowed disabled:opacity-30 transition-colors"
                  @click="persistSongBackground"
                >写入歌曲</button>
                <button
                  type="button" 
                  class="flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg bg-white/5 text-white/50 hover:bg-white/10 transition-colors"
                  @click="clearSongBackground"
                >清除歌曲背景</button>
              </div>
              <div class="mt-2 text-[10px] text-white/25">写入后该歌曲将使用独立背景，不影响全局设置</div>
            </div>
          </div>

</template>
