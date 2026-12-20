<script setup lang="ts">
import { Check, ChevronDown, CircleHelp, Minus, Plus } from 'lucide-vue-next';
import { computed, nextTick, onMounted, onScopeDispose, ref } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { useSettings } from '../../../features/settings/useSettings';
import { useSoundEffectStore } from '../../../features/playback/soundEffectStore';
import { usePluginHostStore } from '../../../features/pluginHost/store';
import { useI18n } from '../../../features/i18n';
import { useToast } from '../../../composables/toast';
import { useSettingsInlineDropdown } from '../../../composables/settings/useSettingsInlineDropdown';
import { playbackApi } from '../../../services/tauri/playbackApi';
import type { AudioOutputStatus, AudioDevice, AudioDeviceFormats } from '../../../services/tauri/contracts';
import { playerStorage, playerStorageKeys } from '../../../services/storage/playerStorage';
import {
  buildAudioOutputDeviceOptions,
  getSelectedOutputDeviceLabel,
} from '../audioOutputDeviceLabels';
import RangeSlider from '../../common/RangeSlider.vue';
import SettingHint from '../SettingHint.vue';
import {
  LYRICS_SYNC_OFFSET_MAX_MS,
  LYRICS_SYNC_OFFSET_MIN_MS,
  LYRICS_SYNC_OFFSET_STEP_MS,
  normalizeLyricsSyncOffsetMs,
} from '../../../features/settings/lyricsSyncOffset';

const { settings, patchSettings } = useSettings();
const soundEffectStore = useSoundEffectStore();
const pluginHostStore = usePluginHostStore();
const { showToast } = useToast();
const { isEnglish, t } = useI18n();

type OutputDropdownId = 'outputDevice';
const {
  openId: openSettingsDropdownId,
  panelRef: settingsDropdownPanelRef,
  panelStyle: settingsDropdownPanelStyle,
  registerTrigger: registerSettingsDropdownTrigger,
  toggle: toggleSettingsDropdown,
  close: closeSettingsDropdown,
} = useSettingsInlineDropdown<OutputDropdownId>();

const rackMasterEnabled = computed(() => pluginHostStore.rackConfig.masterEnabled);
const outputExclusivePathActive = computed(
  () => isWasapiExclusiveEnabled.value
    || isDsdNativePassthroughEnabled.value
    || isBitPerfectEnabled.value,
);
const toggleRackMaster = () => {
  if (outputExclusivePathActive.value) return;
  pluginHostStore.setMasterEnabled(!pluginHostStore.rackConfig.masterEnabled);
};

// --- 音效插件机架 说明（灰色感叹号 popover） ---
const rackSupportPopoverRef = ref<HTMLElement | null>(null);
const rackSupportTriggerRef = ref<HTMLElement | null>(null);
const showRackSupportPopover = ref(false);
const rackSupportPopoverStyle = ref<Record<string, string>>({});

function updateRackSupportPopoverPosition() {
  const trigger = rackSupportTriggerRef.value;
  const popover = rackSupportPopoverRef.value;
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

  rackSupportPopoverStyle.value = {
    left: `${left}px`,
    top: `${top}px`,
  };
}

function toggleRackSupportPopover() {
  showRackSupportPopover.value = !showRackSupportPopover.value;
  if (showRackSupportPopover.value) {
    nextTick(() => {
      updateRackSupportPopoverPosition();
    });
  }
}

function handleRackSupportPopoverOutsideClick(event: MouseEvent) {
  if (
    showRackSupportPopover.value
    && rackSupportTriggerRef.value
    && !rackSupportTriggerRef.value.contains(event.target as Node)
    && rackSupportPopoverRef.value
    && !rackSupportPopoverRef.value.contains(event.target as Node)
  ) {
    showRackSupportPopover.value = false;
  }
}

onMounted(() => {
  window.addEventListener('mousedown', handleRackSupportPopoverOutsideClick);
  window.addEventListener('resize', updateRackSupportPopoverPosition);
  window.addEventListener('scroll', updateRackSupportPopoverPosition, true);
});

onScopeDispose(() => {
  window.removeEventListener('mousedown', handleRackSupportPopoverOutsideClick);
  window.removeEventListener('resize', updateRackSupportPopoverPosition);
  window.removeEventListener('scroll', updateRackSupportPopoverPosition, true);
});

// --- 播放设置 ---
const songClickActionEnabled = computed(() => settings.value.songClickAction !== 'single');
const toggleSongClickAction = () => {
  settings.value.songClickAction = songClickActionEnabled.value ? 'single' : 'double';
};
const showLyricsSyncOffsetPanel = ref(false);

const audioOutputStatus = ref<AudioOutputStatus | null>(null);
const audioOutputDevices = ref<AudioDevice[]>([]);
const selectedOutputDeviceId = ref<string>('');
const isChangingOutputDevice = ref(false);
/** macOS 检测（同 windowMaterial 模式）：Mac 上独占输出走 Core Audio hog mode */
const IS_MACOS_PLATFORM = typeof navigator !== 'undefined' && navigator.userAgent.includes('Macintosh');
/** Linux 检测：独占输出走 ALSA hw 直通（DSD 原生直通不可用） */
const IS_LINUX_PLATFORM = typeof navigator !== 'undefined' && navigator.userAgent.includes('Linux') && !navigator.userAgent.includes('Android');
const exclusiveModeLabel = IS_MACOS_PLATFORM
  ? '独占模式（Core Audio）'
  : IS_LINUX_PLATFORM
    ? '独占模式（ALSA hw 直通）'
    : 'WASAPI 独占模式';
const exclusiveModeLabelEn = IS_MACOS_PLATFORM
  ? 'Exclusive mode (Core Audio)'
  : IS_LINUX_PLATFORM
    ? 'Exclusive mode (ALSA hw passthrough)'
    : 'WASAPI exclusive mode';
/** 中文句内拼接：标签以拉丁词开头（Windows）时补前导空格，中文开头（Mac）则紧贴 */
const exclusiveLabelInline = IS_MACOS_PLATFORM ? exclusiveModeLabel : ` ${exclusiveModeLabel}`;
const wasapiExclusiveSideEffectTip = '开启后会独占播放设备：其他软件可能无声；设备断开或被占用时会自动回退默认播放。';
let unlistenAudioOutput: UnlistenFn | null = null;
let audioOutputListenerDisposed = false;

// --- macOS 聚合设备（多台输出设备同步输出） ---
const aggregateDeviceNames = ref<string[]>([]);
const isCreatingAggregate = ref(false);
const createdAggregates = ref<Array<{ id: number; name: string }>>([]);

const toggleAggregateDeviceName = (deviceName: string) => {
  const index = aggregateDeviceNames.value.indexOf(deviceName);
  if (index >= 0) {
    aggregateDeviceNames.value.splice(index, 1);
  } else {
    aggregateDeviceNames.value.push(deviceName);
  }
};

const createAggregate = async () => {
  if (aggregateDeviceNames.value.length < 2) {
    showToast(isEnglish.value ? 'Select at least two devices' : '至少勾选两台设备', 'error');
    return;
  }
  isCreatingAggregate.value = true;
  try {
    const [id, name] = await playbackApi.createAggregateDevice({
      name: '',
      subDeviceNames: [...aggregateDeviceNames.value],
    });
    createdAggregates.value.push({ id, name });
    // 重新枚举设备（聚合设备已出现在系统设备列表）并自动选中
    await loadAudioOutputDevices();
    await handleOutputDeviceSelect(name);
    showToast(isEnglish.value ? 'Aggregate device created' : '聚合设备已创建并选中', 'success');
    aggregateDeviceNames.value = [];
  } catch (error) {
    console.error('Failed to create aggregate device:', error);
    showToast(isEnglish.value ? 'Could not create aggregate device' : '创建聚合设备失败', 'error');
  } finally {
    isCreatingAggregate.value = false;
  }
};

const destroyAggregate = async (id: number) => {
  try {
    await playbackApi.destroyAggregateDevice(id);
    createdAggregates.value = createdAggregates.value.filter(aggregate => aggregate.id !== id);
    await loadAudioOutputDevices();
    showToast(isEnglish.value ? 'Aggregate device removed' : '聚合设备已销毁', 'success');
  } catch (error) {
    console.error('Failed to destroy aggregate device:', error);
    showToast(isEnglish.value ? 'Could not remove aggregate device' : '销毁聚合设备失败', 'error');
  }
};

const lyricsSyncOffsetMs = computed({
  get: () => normalizeLyricsSyncOffsetMs(settings.value.lyricsSyncOffset * 1000),
  set: (value: number | string) => {
    const numericValue = typeof value === 'string' ? parseFloat(value) : value;
    const next = normalizeLyricsSyncOffsetMs(numericValue);
    settings.value.lyricsSyncOffset = next / 1000;
  }
});

const handleLyricsSyncOffsetChange = (event: Event) => {
  const target = event.target as HTMLInputElement;
  const numericValue = parseFloat(target.value);
  const next = normalizeLyricsSyncOffsetMs(numericValue);
  target.value = String(next);
  lyricsSyncOffsetMs.value = next;
};

const lyricsSyncOffsetLabel = computed(() => {
  const offset = lyricsSyncOffsetMs.value;
  if (offset === 0) return '0 ms';
  return `${offset > 0 ? '+' : ''}${offset} ms`;
});

const isWasapiExclusiveEnabled = computed(
  () => settings.value.audio.outputMode === 'wasapiExclusive',
);

let suppressModeReplay = false;

const defaultOutputDeviceName = computed(() => isEnglish.value ? 'System Default' : '系统默认');
const outputDeviceOptions = computed(() => buildAudioOutputDeviceOptions(
  audioOutputDevices.value,
  defaultOutputDeviceName.value,
));

const selectedOutputDeviceLabel = computed(() => (
  getSelectedOutputDeviceLabel(
    outputDeviceOptions.value,
    selectedOutputDeviceId.value,
    audioOutputStatus.value,
    defaultOutputDeviceName.value,
  )
));

const applyAudioOutputStatus = (
  status: AudioOutputStatus,
  opts?: { skipModeSync?: boolean },
) => {
  audioOutputStatus.value = status;
  selectedOutputDeviceId.value = status.selected_device_id ?? '';

  if (
    !opts?.skipModeSync
    && !suppressModeReplay
    && settings.value.audio.outputMode !== status.requested_output_mode
  ) {
    patchSettings({
      audio: {
        ...settings.value.audio,
        outputMode: status.requested_output_mode,
      },
    });
  }
};

const loadAudioOutputDevices = async () => {
  const [devices, status] = await Promise.all([
    playbackApi.getOutputDevices(),
    playbackApi.getCurrentOutputDevice(),
  ]);
  audioOutputDevices.value = devices;
  applyAudioOutputStatus(status);
};

const handleOutputDeviceSelect = async (deviceId: string) => {
  if (isChangingOutputDevice.value) return;
  closeSettingsDropdown();
  if (deviceId === selectedOutputDeviceId.value) return;
  isChangingOutputDevice.value = true;
  try {
    const nextDeviceId = deviceId || null;
    await playbackApi.setOutputDevice(nextDeviceId);
    if (nextDeviceId) {
      playerStorage.setString(playerStorageKeys.outputDevice, nextDeviceId);
      playerStorage.setString(playerStorageKeys.outputDeviceMode, 'manual');
    } else {
      playerStorage.remove(playerStorageKeys.outputDevice);
      playerStorage.setString(playerStorageKeys.outputDeviceMode, 'default');
    }
    selectedOutputDeviceId.value = deviceId;
    applyAudioOutputStatus(await playbackApi.getCurrentOutputDevice());
  } catch (error) {
    console.error('Failed to update audio output device:', error);
    showToast(isEnglish.value ? 'Could not switch the playback device' : '切换播放设备失败', 'error');
    selectedOutputDeviceId.value = audioOutputStatus.value?.selected_device_id ?? '';
  } finally {
    isChangingOutputDevice.value = false;
  }
};

const toggleWasapiExclusive = async () => {
  if (rackMasterEnabled.value) return;
  const next = isWasapiExclusiveEnabled.value ? 'shared' : 'wasapiExclusive';
  const isNowShared = next === 'shared';
  settings.value.audio.outputMode = next;
  suppressModeReplay = true;
  if (isNowShared) {
    if (isDsdNativePassthroughEnabled.value) {
      settings.value.audio.dsdNativePassthrough = false;
    }
    if (isBitPerfectEnabled.value) {
      settings.value.audio.outputBitPerfect = false;
    }
  }
  try {
    await playbackApi.setAudioOutputMode(next);
    applyAudioOutputStatus(await playbackApi.getCurrentOutputDevice(), { skipModeSync: true });
  } catch (error) {
    console.error('Failed to update audio output mode:', error);
    showToast(isEnglish.value ? 'Could not switch the audio output mode' : '切换音频输出模式失败', 'error');
  } finally {
    suppressModeReplay = false;
  }
};

// --- Bit-perfect 输出 ---
const isBitPerfectEnabled = computed(() => settings.value.audio.outputBitPerfect === true);

// --- DSD 原生直通 ---
const isDsdNativePassthroughEnabled = computed(
  () => settings.value.audio.dsdNativePassthrough === true,
);
const dsdNativePassthroughTip = isEnglish.value
  ? `When enabled, DSF (DSD) files are streamed via DoP 1.0 (1-bit DSD packed into 24-bit PCM frames) directly to a DSD-DAC. Only works with .dsf files + ${exclusiveModeLabelEn} (DSD64→353kHz / DSD128→705kHz). Opening this switch automatically enables ${exclusiveModeLabelEn}. Falls back to PCM if the device does not support DoP rates.`
  : `开启后，播放 DSF (DSD) 文件时以 DoP 1.0 协议将 1-bit DSD 原生码流封装进 24-bit PCM，直接交给支持 DoP 的 DSD-DAC 逐位解码输出。仅对 .dsf 文件 +${exclusiveLabelInline}生效（DSD64→353kHz / DSD128→705kHz），开启时会自动切到${exclusiveLabelInline}。当前设备不支持 DoP 采样率时仍会自动回退到 PCM。`;

const toggleDsdNativePassthrough = async () => {
  if (rackMasterEnabled.value) return;
  const next = !isDsdNativePassthroughEnabled.value;
  if (next) {
    const exclusiveOk = await ensureWasapiExclusive();
    if (!exclusiveOk) {
      showToast(
        isEnglish.value
          ? `Could not enable ${exclusiveModeLabelEn}; DSD passthrough stays off`
          : `无法开启${exclusiveLabelInline}，原生 DSD 直通未启用`,
        'error',
      );
      return;
    }
    settings.value.audio.dsdNativePassthrough = true;
    showToast(
      isEnglish.value
        ? `DSD passthrough enabled: audio output switched to ${exclusiveModeLabelEn}`
        : `已开启原生 DSD 直通：音频输出已切换为${exclusiveLabelInline}`,
      'info',
    );
  } else {
    settings.value.audio.dsdNativePassthrough = false;
  }
};
const audioDeviceFormats = ref<AudioDeviceFormats[]>([]);
const bitPerfectTip = isEnglish.value
  ? `Forces ${exclusiveModeLabelEn} output: samples are output at the source sample rate (no resampling); lossless FLAC/WAV/AIFF are output as native integer depth, others as Float32. Enabling this switch automatically turns off all sound effects (including EQ); your volume is left untouched. Only works when the source sample rate is natively supported by the device; otherwise the exclusive request fails and falls back automatically.`
  : `强制使用${exclusiveLabelInline}输出：解码样本按源采样率(不重采样)直接输出；对 FLAC/WAV/AIFF 无损会按源原生位深以整数直出，其余按 Float32。开启时会自动关闭所有音效（含均衡器），不修改你的音量。仅当源采样率被设备原生支持时才可实现；设备不支持该采样率时独占会请求失败并自动回退。`;

const summaryDeviceFormats = computed(() => {
  const id = selectedOutputDeviceId.value || audioOutputStatus.value?.selected_device_id || '';
  const entry = audioDeviceFormats.value.find(d => d.id === id)
    || audioDeviceFormats.value.find(d => d.name === audioOutputStatus.value?.active_device_name)
    || audioDeviceFormats.value[0];
  if (!entry) return null;
  const rates = new Set<number>();
  entry.formats.forEach(f => {
    rates.add(f.min_sample_rate);
    rates.add(f.max_sample_rate);
  });
  const formats = new Set(entry.formats.map(f => f.sample_format));
  return {
    name: entry.name,
    rates: [...rates].sort((a, b) => a - b),
    formats: [...formats].sort(),
  };
});

const loadAudioDeviceFormats = async () => {
  audioDeviceFormats.value = await playbackApi.getAudioDeviceFormats().catch(() => []);
};

const ensureWasapiExclusive = async (): Promise<boolean> => {
  if (isWasapiExclusiveEnabled.value) return true;
  try {
    await playbackApi.setAudioOutputMode('wasapiExclusive');
    applyAudioOutputStatus(await playbackApi.getCurrentOutputDevice());
    return isWasapiExclusiveEnabled.value;
  } catch (error) {
    console.error('Failed to force exclusive mode:', error);
    return false;
  }
};

const toggleBitPerfect = async () => {
  if (rackMasterEnabled.value) return;
  const next = !isBitPerfectEnabled.value;
  if (next) {
    const exclusiveOk = await ensureWasapiExclusive();
    if (!exclusiveOk) {
      showToast(
        isEnglish.value
          ? `Could not enable ${exclusiveModeLabelEn}; Bit-perfect stays off`
          : `无法开启${exclusiveLabelInline}，Bit-perfect 未启用`,
        'error',
      );
      return;
    }
    settings.value.audio.outputBitPerfect = true;
    soundEffectStore.bypassAll = true;
    showToast(
      isEnglish.value
        ? 'Bit-perfect output enabled: all sound effects turned off'
        : '已开启 Bit-perfect 输出：已自动关闭所有音效',
      'info',
    );
  } else {
    settings.value.audio.outputBitPerfect = false;
  }
};

const resetLyricsSyncOffset = () => {
  lyricsSyncOffsetMs.value = 0;
};

const adjustLyricsSyncOffset = (delta: number) => {
  lyricsSyncOffsetMs.value = lyricsSyncOffsetMs.value + delta;
};

onMounted(async () => {
  await loadAudioOutputDevices().catch(error => {
    console.warn('Failed to load audio output devices:', error);
  });
  await loadAudioDeviceFormats();
  const stop = await listen<AudioOutputStatus>('audio-output-device-changed', event => {
    applyAudioOutputStatus(event.payload);
  });
  // 组件可能在 listen() resolve 前就被卸载：直接反注册，避免监听器泄漏。
  if (audioOutputListenerDisposed) stop();
  else unlistenAudioOutput = stop;
});

onScopeDispose(() => {
  audioOutputListenerDisposed = true;
  unlistenAudioOutput?.();
  unlistenAudioOutput = null;
});
</script>

<template>
    <section class="space-y-3">
      <h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2">
        <span class="w-1 h-4 bg-[#EC4141] rounded-full"></span>
        播放设置
      </h2>
      <div class="settings-playback-group flex flex-col overflow-hidden rounded-xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
        <div class="desktop-setting-row">
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">自动播放</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">打开软件后自动继续上次的播放进度</div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': settings.audio.autoPlayOnLaunch }"
            @click="settings.audio.autoPlayOnLaunch = !settings.audio.autoPlayOnLaunch"
          ></button>
        </div>
        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ t('general.songClickAction') }}</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">{{ t('general.songClickActionHint') }}</div>
          </div>
          <button
            type="button" 
            class="glass-switch"
            :class="{ 'is-checked': songClickActionEnabled }"
            @click="toggleSongClickAction"
          ></button>
        </div>
        <div class="desktop-setting-row"> 
          <div>
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">播放时阻止电脑睡眠</div> 
          </div>
          <button
            type="button" 
            class="glass-switch"
            :class="{ 'is-checked': settings.preventSleepWhilePlaying }"
            @click="patchSettings({ preventSleepWhilePlaying: !settings.preventSleepWhilePlaying })" 
          ></button>
        </div>
        <div class="desktop-setting-row">
          <div>
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">播放设备</div>
          </div>
          <button
            type="button"
            :ref="(el) => registerSettingsDropdownTrigger('outputDevice', el)"
            :disabled="isChangingOutputDevice"
            class="flex max-w-[260px] shrink-0 items-center min-w-[176px] justify-between gap-2 rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
            @click="toggleSettingsDropdown('outputDevice')"
          >
            <span class="truncate">{{ selectedOutputDeviceLabel }}</span>
            <ChevronDown
              class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200"
              :class="openSettingsDropdownId === 'outputDevice' ? 'rotate-180' : ''"
              aria-hidden="true"
            />
          </button>
        </div>
        <!-- macOS 聚合设备：两台及以上输出设备合成为一路同步输出 -->
        <div v-if="IS_MACOS_PLATFORM" class="desktop-setting-row">
          <div class="min-w-0 flex-1">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">聚合输出（多设备同步）</div>
            <div class="text-xs text-gray-500 dark:text-gray-400 max-w-xl">
              勾选两台及以上输出设备后创建聚合设备，创建后自动切换为当前播放设备；销毁后设备恢复独立输出。
            </div>
            <div class="mt-2 flex flex-wrap gap-2">
              <button
                v-for="device in outputDeviceOptions.filter(d => d.id)"
                :key="device.id"
                type="button"
                class="rounded-full border px-3 py-1 text-xs transition-colors"
                :class="aggregateDeviceNames.includes(device.id)
                  ? 'border-emerald-400/60 bg-emerald-400/15 text-emerald-600 dark:text-emerald-300'
                  : 'border-gray-200/40 bg-white/20 text-gray-600 hover:bg-white/30 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300 dark:hover:bg-white/10'"
                @click="toggleAggregateDeviceName(device.id)"
              >{{ device.name }}</button>
            </div>
            <div v-if="aggregateDeviceNames.length >= 2" class="mt-2">
              <button
                type="button"
                :disabled="isCreatingAggregate"
                class="rounded-lg border border-gray-200/40 bg-white/20 px-3 py-1.5 text-xs font-medium text-gray-700 shadow-sm backdrop-blur-md transition-colors hover:bg-white/30 disabled:cursor-not-allowed disabled:opacity-60 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-200 dark:hover:bg-white/10"
                @click="createAggregate"
              >{{ isCreatingAggregate ? '创建中…' : '创建聚合设备' }}</button>
            </div>
            <div v-if="createdAggregates.length" class="mt-2 space-y-1">
              <div
                v-for="aggregate in createdAggregates"
                :key="aggregate.id"
                class="flex items-center gap-3 text-xs text-gray-500 dark:text-gray-400"
              >
                <span class="truncate">{{ aggregate.name }}（ID {{ aggregate.id }}）</span>
                <button
                  type="button"
                  class="shrink-0 text-rose-500 hover:underline"
                  @click="destroyAggregate(aggregate.id)"
                >销毁</button>
              </div>
            </div>
          </div>
        </div>
        <div>
          <button
            type="button" 
            @click="showLyricsSyncOffsetPanel = !showLyricsSyncOffsetPanel"
            class="desktop-setting-row w-full"
          >
            <div class="min-w-0">
              <div class="text-sm font-medium text-gray-800 dark:text-gray-200">歌词同步补偿</div>
            </div>
            <div class="flex items-center gap-3 shrink-0">
              <SettingHint
                text="正值让歌词更晚显示，负值让歌词更早显示。用于修正不同输出设备的播放缓冲差异，默认值为 0 ms。"
                :focusable="false"
              />
              <div class="text-xs font-medium text-gray-600 dark:text-gray-300 tabular-nums">
                {{ lyricsSyncOffsetLabel }}
              </div>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                class="h-4 w-4 text-gray-400 transition-transform duration-200"
                :class="showLyricsSyncOffsetPanel ? 'rotate-180' : ''"
                viewBox="0 0 20 20"
                fill="currentColor"
              >
                <path fill-rule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clip-rule="evenodd" />
              </svg>
            </div>
          </button>
          <transition name="settings-pop-panel">
            <div v-if="showLyricsSyncOffsetPanel" class="px-4 pb-4">
              <div class="settings-expand-panel">
                <div class="flex flex-col gap-4 md:flex-row md:items-center">
                  <div class="flex min-w-[240px] flex-1 items-center gap-2"> 
                    <button
                      type="button" 
                      class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
                      :disabled="lyricsSyncOffsetMs <= LYRICS_SYNC_OFFSET_MIN_MS" 
                      aria-label="歌词偏移减少 5 毫秒" 
                      @click="adjustLyricsSyncOffset(-LYRICS_SYNC_OFFSET_STEP_MS)" 
                    >
                      <Minus class="h-4 w-4" /> 
                    </button>
                    <RangeSlider
                      v-model="lyricsSyncOffsetMs" 
                      :min="LYRICS_SYNC_OFFSET_MIN_MS" 
                      :max="LYRICS_SYNC_OFFSET_MAX_MS" 
                      :step="LYRICS_SYNC_OFFSET_STEP_MS" 
                      variant="native"
                      class="min-w-0 flex-1 h-1.5 cursor-pointer"
                    />
                    <button
                      type="button" 
                      class="grid h-8 w-8 shrink-0 place-items-center rounded-full border border-gray-200/40 bg-white/20 text-gray-600 transition hover:border-[#EC4141] hover:bg-white/30 hover:text-[#EC4141] disabled:cursor-not-allowed disabled:opacity-35 dark:border-gray-800/40 dark:bg-black/10 dark:text-gray-300"
                      :disabled="lyricsSyncOffsetMs >= LYRICS_SYNC_OFFSET_MAX_MS" 
                      aria-label="歌词偏移增加 5 毫秒" 
                      @click="adjustLyricsSyncOffset(LYRICS_SYNC_OFFSET_STEP_MS)" 
                    >
                      <Plus class="h-4 w-4" /> 
                    </button>
                  </div>
                  <div class="flex items-center gap-3">
                    <input
                      :value="lyricsSyncOffsetMs"
                      type="number"
                      :min="LYRICS_SYNC_OFFSET_MIN_MS" 
                      :max="LYRICS_SYNC_OFFSET_MAX_MS" 
                      :step="LYRICS_SYNC_OFFSET_STEP_MS" 
                      class="h-8 rounded-lg border border-black/10 bg-white/45 px-3 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
                      @change="handleLyricsSyncOffsetChange"
                    />
                    <button
                      type="button" 
                      @click="resetLyricsSyncOffset"
                      class="settings-action-button settings-action-button--soft"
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
          <div>
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ exclusiveModeLabel }}</div>
          </div>
          <div class="flex items-center gap-3"> 
            <SettingHint severity="warning" :text="wasapiExclusiveSideEffectTip" />
            <button
              type="button"
              class="glass-switch"
              :class="[
                isWasapiExclusiveEnabled ? 'is-checked' : '',
                rackMasterEnabled ? 'opacity-50 cursor-not-allowed' : '',
              ]"
              :disabled="rackMasterEnabled"
              @click="toggleWasapiExclusive"
            ></button>
          </div>
        </div>
        <transition name="settings-pop-panel">
          <div v-if="isWasapiExclusiveEnabled" class="pb-4">
            <div v-if="!IS_LINUX_PLATFORM" class="desktop-setting-row pl-8">
              <div>
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">原生 DSD 直通</div>
              </div>
              <div class="flex items-center gap-3">
                <SettingHint :text="dsdNativePassthroughTip" />
                <button
                  type="button"
                  class="glass-switch"
                  :class="[
                    isDsdNativePassthroughEnabled ? 'is-checked' : '',
                    rackMasterEnabled ? 'opacity-50 cursor-not-allowed' : '',
                  ]"
                  :disabled="rackMasterEnabled"
                  @click="toggleDsdNativePassthrough"
                ></button>
              </div>
            </div>
            <div class="desktop-setting-row pl-8">
              <div>
                <div class="text-sm font-medium text-gray-800 dark:text-gray-200">Bit-perfect 输出</div>
              </div>
              <div class="flex items-center gap-3">
                <SettingHint :text="bitPerfectTip" />
                <button
                  type="button"
                  class="glass-switch"
                  :class="[
                    isBitPerfectEnabled ? 'is-checked' : '',
                    rackMasterEnabled ? 'opacity-50 cursor-not-allowed' : '',
                  ]"
                  :disabled="rackMasterEnabled"
                  @click="toggleBitPerfect"
                ></button>
              </div>
            </div>
            <transition name="settings-fade">
              <div v-if="isBitPerfectEnabled" class="px-10 pb-2 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
                <p class="mb-1 text-gray-700 dark:text-gray-200">
                  设备原生能力（
                  {{ summaryDeviceFormats?.name || '当前设备' }}
                  ）：
                </p>
                <p>
                  采样率支持：{{ summaryDeviceFormats ? summaryDeviceFormats.rates.join(' / ') + ' Hz' : '加载中…' }}
                </p>
                <p>
                  样本格式：{{ summaryDeviceFormats ? summaryDeviceFormats.formats.join(' / ') : '加载中…' }}
                </p>
                <p class="mt-1">
                  仅当歌曲采样率在此列表中时，Bit-perfect 才会以源采样率直出；否则独占模式请求会失败并自动回退。
                </p>
              </div>
            </transition>
          </div>
        </transition>
        <div class="desktop-setting-row"> 
          <div class="min-w-0 flex-1 space-y-1 pr-3">
            <div class="flex items-center gap-1.5">
              <span class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ t('pluginHost.enableRack') }}</span>
            </div>
          </div>
          <div class="flex shrink-0 items-center gap-3">
            <button
              type="button" 
              ref="rackSupportTriggerRef"
              class="grid h-5 w-5 shrink-0 place-items-center rounded-md text-gray-400 transition hover:bg-black/5 hover:text-gray-600 dark:text-white/40 dark:hover:bg-white/10 dark:hover:text-white/70"
              :aria-expanded="showRackSupportPopover"
              @click.stop="toggleRackSupportPopover"
            >
              <CircleHelp class="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button" 
              class="glass-switch"
              :class="[
                rackMasterEnabled ? 'is-checked' : '',
                outputExclusivePathActive ? 'opacity-50 cursor-not-allowed' : '',
              ]"
              :disabled="outputExclusivePathActive"
              @click="toggleRackMaster"
            ></button>
          </div>
        </div>
        <div
          v-if="showRackSupportPopover"
          ref="rackSupportPopoverRef"
          class="volume-balance-popover"
          role="tooltip"
          :style="rackSupportPopoverStyle"
          @click.stop
        >
          <p class="text-xs leading-relaxed">{{ t('pluginHost.rackDesc') }}</p>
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
          <template v-if="openSettingsDropdownId === 'outputDevice'">
            <button
              v-for="device in outputDeviceOptions"
              :key="device.id || 'default'"
              type="button"
              class="settings-inline-dropdown-item"
              :class="{ 'is-active': selectedOutputDeviceId === device.id }"
              @click="handleOutputDeviceSelect(device.id)"
            >
              <span class="min-w-0 flex-1 truncate">{{ device.name }}</span>
              <Check
                v-if="selectedOutputDeviceId === device.id"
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

.settings-playback-group {
  overflow: hidden;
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

.settings-fade-enter-active,
.settings-fade-leave-active {
  transition: opacity 160ms ease;
}
.settings-fade-enter-from,
.settings-fade-leave-to {
  opacity: 0;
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
