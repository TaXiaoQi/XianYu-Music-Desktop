<script setup lang="ts">
import { Check, ChevronDown, Minus, Plus } from 'lucide-vue-next';
import { computed, ref } from 'vue';
import { useSettings } from '../../../features/settings/useSettings';
import { usePlaybackStore } from '../../../features/playback/store';
import { useI18n } from '../../../features/i18n';
import { useToast } from '../../../composables/toast';
import { useSettingsInlineDropdown } from '../../../composables/settings/useSettingsInlineDropdown';
import { ALL_QUALITY_KEYS, MV_QUALITY_KEYS, MV_QUALITY_META, QUALITY_META } from '../../../types';
import type { MvQualityKey, OnlineDefaultQuality, OnlineFailureBehavior, OnlineQualityFallbackBehavior } from '../../../types';
import RangeSlider from '../../common/RangeSlider.vue';

const { settings, patchSettings } = useSettings();
const playbackStore = usePlaybackStore();
const { showToast } = useToast();
const { isEnglish } = useI18n();

type OnlineDropdownId =
  | 'fallbackBehavior'
  | 'failureBehavior'
  | 'shareFailureBehavior'
  | 'onlineQuality'
  | 'mvQuality';
const {
  openId: openSettingsDropdownId,
  panelRef: settingsDropdownPanelRef,
  panelStyle: settingsDropdownPanelStyle,
  registerTrigger: registerSettingsDropdownTrigger,
  toggle: toggleSettingsDropdown,
  close: closeSettingsDropdown,
} = useSettingsInlineDropdown<OnlineDropdownId>();

const FAILURE_BEHAVIOR_OPTIONS = computed<{ label: string; value: OnlineFailureBehavior }[]>(() => isEnglish.value ? [
  { label: 'Skip to Next Track', value: 'skip' },
  { label: 'Stop Playback', value: 'stop' },
  { label: 'Auto Switch Source', value: 'autoswitch' },
] : [
  { label: '跳到下一首', value: 'skip' },
  { label: '停止播放',   value: 'stop' },
  { label: '自动换源',   value: 'autoswitch' },
]);

const QUALITY_FALLBACK_OPTIONS = computed<{ label: string; value: OnlineQualityFallbackBehavior }[]>(() => isEnglish.value ? [
  { label: 'Pause Playback', value: 'pause' },
  { label: 'Play Lower Quality', value: 'lower' },
  { label: 'Play Higher Quality', value: 'higher' },
] : [
  { label: '暂停播放',     value: 'pause' },
  { label: '播放更低音质', value: 'lower' },
  { label: '播放更高音质', value: 'higher' },
]);

type ShareFailureBehavior = 'pause' | 'replace';
const SHARE_FAILURE_BEHAVIOR_OPTIONS = computed<{ label: string; value: ShareFailureBehavior }[]>(() => isEnglish.value ? [
  { label: 'Pause Playback', value: 'pause' },
  { label: 'Replace & Replay', value: 'replace' },
] : [
  { label: '暂停播放', value: 'pause' },
  { label: '替换播放', value: 'replace' },
]);

const shareValidityMinutes = computed(() =>
  Math.max(5, Math.min(1440, settings.value.shareLinkValidityMinutes ?? 120)),
);
const shareValidityLabel = computed(() => {
  const v = shareValidityMinutes.value;
  if (v % 60 === 0) return `${v / 60} 小时`;
  return `${v} 分钟`;
});

const handleValidityChange = (value: number) => {
  const num = Math.round(value);
  if (Number.isNaN(num)) return;
  patchSettings({ shareLinkValidityMinutes: Math.max(5, Math.min(1440, num)) });
};

const ENGLISH_QUALITY_LABELS: Partial<Record<OnlineDefaultQuality, string>> = {
  mgg: 'Low', '128k': 'Standard', '192k': 'Medium', '320k': 'HQ', flac: 'SQ',
  flac24bit: 'Hi-Res', hires: 'Hi-Res', vinyl: 'Vinyl', dolby: 'Dolby Atmos',
  atmos: 'Premium', atmos_plus: 'Premium Atmos', master: 'Master',
};
const qualityLabel = (key: OnlineDefaultQuality) => (
  isEnglish.value ? ENGLISH_QUALITY_LABELS[key] ?? QUALITY_META[key].label : QUALITY_META[key].label
);

const isPlayingOnlineSong = () => {
  const song = playbackStore.currentSong;
  if (!song) return false;
  const path = song.cue_source_path || song.path;
  return path.startsWith('lx://') || path.startsWith('plugin://') || path.startsWith('http');
};

const patchOnlineQuality = (value: OnlineDefaultQuality) => {
  patchSettings({ audio: { ...settings.value.audio, onlineDefaultQuality: value } });
  localStorage.setItem('online_quality', value);
  playbackStore.setSessionQualityOverride(null);
  if (isPlayingOnlineSong()) {
    const available = playbackStore.currentAvailableQualities;
    if (available && !available.includes(value)) {
      showToast(isEnglish.value
        ? `This track does not support ${qualityLabel(value)}. The new setting will apply to the next track.`
        : `当前歌曲不支持 ${QUALITY_META[value].label}，新设置将在下一首生效`, 'info');
    } else {
      showToast(isEnglish.value ? 'The quality setting will apply to the next track' : '音质设置将在下一首歌曲生效', 'info');
    }
  }
};

const handleQualitySelect = (value: OnlineDefaultQuality) => {
  closeSettingsDropdown();
  patchOnlineQuality(value);
};

const handleMvQualitySelect = (value: MvQualityKey) => {
  closeSettingsDropdown();
  patchSettings({ audio: { ...settings.value.audio, mvDefaultQuality: value } });
};

const handleFailureBehaviorSelect = (value: OnlineFailureBehavior) => {
  closeSettingsDropdown();
  patchSettings({ audio: { ...settings.value.audio, onlineFailureBehavior: value } });
};

const handleShareFailureBehaviorSelect = (value: ShareFailureBehavior) => {
  closeSettingsDropdown();
  patchSettings({ sharePlaybackFailureBehavior: value });
};

const handleFallbackBehaviorSelect = (value: OnlineQualityFallbackBehavior) => {
  closeSettingsDropdown();
  patchQualityFallback(value);
};

const patchQualityFallback = (value: OnlineQualityFallbackBehavior) => {
  patchSettings({ audio: { ...settings.value.audio, onlineQualityFallbackBehavior: value } });
  if (isPlayingOnlineSong()) {
    showToast(isEnglish.value ? 'The fallback behavior will apply to the next track' : '回退行为将在下一首歌曲生效', 'info');
  }
};

const showShareValidityPanel = ref(false);
const SHARE_VALIDITY_DEFAULT_MINUTES = 120;

const handleValidityInput = (event: Event) => {
  const target = event.target as HTMLInputElement;
  const parsed = parseFloat(target.value);
  const next = Number.isNaN(parsed) ? SHARE_VALIDITY_DEFAULT_MINUTES : Math.round(parsed / 5) * 5;
  handleValidityChange(next);
  target.value = String(shareValidityMinutes.value);
};
</script>

<template>
    <section class="space-y-3">
      <h2 class="flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200">
        <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
        在线播放
      </h2>
      <div class="flex flex-col rounded-xl overflow-hidden bg-white/20 dark:bg-black/10 border border-gray-200/40 dark:border-gray-800/40">

        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">默认播放音质</div>
          </div>
          <button
            type="button"
            :ref="(el) => registerSettingsDropdownTrigger('onlineQuality', el)"
            class="flex shrink-0 items-center min-w-[176px] justify-between gap-2 rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
            @click="toggleSettingsDropdown('onlineQuality')"
          >
            <span>{{ qualityLabel(settings.audio.onlineDefaultQuality) }}</span>
            <ChevronDown
              class="h-4 w-4 text-gray-400 transition-transform duration-200"
              :class="openSettingsDropdownId === 'onlineQuality' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">显示真实音质体积</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
              开启后每首在线歌会向音源多请求约 5~8 次（预解析全部档位并探测真实体积），可能触发音源限流；关闭时仅按需解析，体积显示插件自报值。
            </div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': settings.audio.showRealQualitySizes }"
            @click="patchSettings({ audio: { ...settings.audio, showRealQualitySizes: !settings.audio.showRealQualitySizes } })"
          ></button>
        </div>

        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">MV 默认画质</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
              开启 MV 背景视频时优先使用的画质档位，实际以片源提供为准。
            </div>
          </div>
          <button
            type="button"
            :ref="(el) => registerSettingsDropdownTrigger('mvQuality', el)"
            class="flex shrink-0 items-center min-w-[176px] justify-between gap-2 rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
            @click="toggleSettingsDropdown('mvQuality')"
          >
            <span>{{ settings.audio.mvDefaultQuality ?? '720P' }}</span>
            <ChevronDown
              class="h-4 w-4 text-gray-400 transition-transform duration-200"
              :class="openSettingsDropdownId === 'mvQuality' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">默认音质播放失败行为</div>
          </div>
          <button
            type="button"
            :ref="(el) => registerSettingsDropdownTrigger('fallbackBehavior', el)"
            class="flex shrink-0 items-center min-w-[176px] justify-between gap-2 rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
            @click="toggleSettingsDropdown('fallbackBehavior')"
          >
            <span>{{ QUALITY_FALLBACK_OPTIONS.find(o => o.value === settings.audio.onlineQualityFallbackBehavior)?.label }}</span>
            <ChevronDown
              class="h-4 w-4 text-gray-400 transition-transform duration-200"
              :class="openSettingsDropdownId === 'fallbackBehavior' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">起播失败行为</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
              在线歌曲起播失败时的处理方式；选「自动换源」时按同平台插件重试与跨平台换源重播同一首歌（全插件通用）。
            </div>
          </div>
          <button
            type="button"
            :ref="(el) => registerSettingsDropdownTrigger('failureBehavior', el)"
            class="flex shrink-0 items-center min-w-[176px] justify-between gap-2 rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
            @click="toggleSettingsDropdown('failureBehavior')"
          >
            <span>{{ FAILURE_BEHAVIOR_OPTIONS.find(o => o.value === settings.audio.onlineFailureBehavior)?.label }}</span>
            <ChevronDown
              class="h-4 w-4 text-gray-400 transition-transform duration-200"
              :class="openSettingsDropdownId === 'failureBehavior' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

        <div>
          <button
            type="button"
            class="desktop-setting-row w-full"
            @click="showShareValidityPanel = !showShareValidityPanel"
          >
            <div class="min-w-0 flex-1 space-y-1 pr-3 text-left">
              <div class="text-sm font-medium text-gray-800 dark:text-gray-200">分享链接有效时长</div>
              <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
                分享链接过期后即被服务端丢弃，他人将无法打开（5 分钟 ~ 24 小时）。
              </div>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <div class="text-xs font-medium text-gray-600 dark:text-gray-300 tabular-nums">
                {{ shareValidityLabel }}
              </div>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-4 w-4 text-gray-400 transition-transform duration-200"
                :class="showShareValidityPanel ? 'rotate-180' : ''"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
              </svg>
            </div>
          </button>
          <transition name="settings-pop-panel">
            <div v-if="showShareValidityPanel" class="px-4 pb-4">
              <div class="settings-expand-panel">
                <div class="flex flex-col gap-4 md:flex-row md:items-center">
                  <div class="flex min-w-[240px] flex-1 items-center gap-2">
                    <button
                      type="button"
                      class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
                      :disabled="shareValidityMinutes <= 5"
                      aria-label="减少 5 分钟"
                      @click="handleValidityChange(shareValidityMinutes - 5)"
                    >
                      <Minus class="h-4 w-4" />
                    </button>
                    <RangeSlider
                      :model-value="shareValidityMinutes"
                      :min="5"
                      :max="1440"
                      :step="5"
                      variant="native"
                      class="min-w-0 flex-1 h-1.5 cursor-pointer"
                      @update:model-value="handleValidityChange"
                    />
                    <button
                      type="button"
                      class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
                      :disabled="shareValidityMinutes >= 1440"
                      aria-label="增加 5 分钟"
                      @click="handleValidityChange(shareValidityMinutes + 5)"
                    >
                      <Plus class="h-4 w-4" />
                    </button>
                  </div>
                  <div class="flex items-center gap-3">
                    <input
                      :value="shareValidityMinutes"
                      type="number"
                      :min="5"
                      :max="1440"
                      :step="5"
                      class="h-8 rounded-lg border border-black/10 bg-white/45 px-3 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
                      @change="handleValidityInput"
                    />
                    <button
                      type="button"
                      class="settings-action-button settings-action-button--soft"
                      @click="handleValidityChange(SHARE_VALIDITY_DEFAULT_MINUTES)"
                    >
                      恢复默认
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </transition>
        </div>

        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">分享链接播放失败行为</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
              通过分享链接播放的歌曲起播失败时：暂停播放，或按来源信息走插件换源重播同一首歌。
            </div>
          </div>
          <button
            type="button"
            :ref="(el) => registerSettingsDropdownTrigger('shareFailureBehavior', el)"
            class="flex shrink-0 items-center min-w-[176px] justify-between gap-2 rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
            @click="toggleSettingsDropdown('shareFailureBehavior')"
          >
            <span>{{ SHARE_FAILURE_BEHAVIOR_OPTIONS.find(o => o.value === settings.sharePlaybackFailureBehavior)?.label }}</span>
            <ChevronDown
              class="h-4 w-4 text-gray-400 transition-transform duration-200"
              :class="openSettingsDropdownId === 'shareFailureBehavior' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>

      </div>
    </section>

    <Teleport to="body">
      <Transition name="settings-dropdown">
        <div
          v-if="openSettingsDropdownId"
          ref="settingsDropdownPanelRef"
          class="settings-inline-dropdown custom-scrollbar"
          :style="settingsDropdownPanelStyle"
        >
          <template v-if="openSettingsDropdownId === 'fallbackBehavior'">
            <button
              v-for="option in QUALITY_FALLBACK_OPTIONS"
              :key="option.value"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': settings.audio.onlineQualityFallbackBehavior === option.value }"
              @click="handleFallbackBehaviorSelect(option.value)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ option.label }}</span>
              </span>
              <Check
                v-if="settings.audio.onlineQualityFallbackBehavior === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </template>

          <template v-else-if="openSettingsDropdownId === 'failureBehavior'">
            <button
              v-for="option in FAILURE_BEHAVIOR_OPTIONS"
              :key="option.value"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': settings.audio.onlineFailureBehavior === option.value }"
              @click="handleFailureBehaviorSelect(option.value)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ option.label }}</span>
              </span>
              <Check
                v-if="settings.audio.onlineFailureBehavior === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </template>

          <template v-else-if="openSettingsDropdownId === 'shareFailureBehavior'">
            <button
              v-for="option in SHARE_FAILURE_BEHAVIOR_OPTIONS"
              :key="option.value"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': settings.sharePlaybackFailureBehavior === option.value }"
              @click="handleShareFailureBehaviorSelect(option.value)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ option.label }}</span>
              </span>
              <Check
                v-if="settings.sharePlaybackFailureBehavior === option.value"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </template>

          <template v-else-if="openSettingsDropdownId === 'onlineQuality'">
            <button
              v-for="key in ALL_QUALITY_KEYS"
              :key="key"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': settings.audio.onlineDefaultQuality === key }"
              :title="QUALITY_META[key].description"
              @click="handleQualitySelect(key)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ qualityLabel(key) }}</span>
              </span>
              <Check
                v-if="settings.audio.onlineDefaultQuality === key"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </template>

          <template v-else-if="openSettingsDropdownId === 'mvQuality'">
            <button
              v-for="key in MV_QUALITY_KEYS"
              :key="key"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': (settings.audio.mvDefaultQuality ?? '720P') === key }"
              :title="MV_QUALITY_META[key].description"
              @click="handleMvQualitySelect(key)"
            >
              <span class="min-w-0 flex-1">
                <span class="block truncate">{{ MV_QUALITY_META[key].label }}</span>
              </span>
              <Check
                v-if="(settings.audio.mvDefaultQuality ?? '720P') === key"
                class="h-3.5 w-3.5 shrink-0"
                aria-hidden="true"
              />
            </button>
          </template>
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
</style>
