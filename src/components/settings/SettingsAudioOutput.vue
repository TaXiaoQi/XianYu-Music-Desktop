<script setup lang="ts">
import { Check, ChevronDown, CircleHelp, Minus, Plus } from 'lucide-vue-next';
import { useSettings } from '../../features/settings/useSettings';
import { usePlaybackStore } from '../../features/playback/store';
import { useSoundEffectStore } from '../../features/playback/soundEffectStore';
import { usePluginHostStore } from '../../features/pluginHost/store';
import { useI18n } from '../../features/i18n';
import { useToast } from '../../composables/toast';
import SettingsPluginHost from './SettingsPluginHost.vue';
import { ALL_QUALITY_KEYS, MV_QUALITY_KEYS, MV_QUALITY_META, QUALITY_META } from '../../types';
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { playbackApi } from '../../services/tauri/playbackApi';
import type { AudioOutputStatus, AudioDevice, AudioDeviceFormats } from '../../services/tauri/contracts';
import type { MvQualityKey, OnlineDefaultQuality, OnlineFailureBehavior, OnlineQualityFallbackBehavior } from '../../types';
import { playerStorage, playerStorageKeys } from '../../services/storage/playerStorage';
import {
  buildAudioOutputDeviceOptions,
  getSelectedOutputDeviceLabel,
} from './audioOutputDeviceLabels';
import RangeSlider from '../common/RangeSlider.vue';
import SettingHint from './SettingHint.vue';
import {
  LYRICS_SYNC_OFFSET_MAX_MS,
  LYRICS_SYNC_OFFSET_MIN_MS,
  LYRICS_SYNC_OFFSET_STEP_MS,
  normalizeLyricsSyncOffsetMs,
} from '../../features/settings/lyricsSyncOffset';

const { settings, patchSettings } = useSettings();
const playbackStore = usePlaybackStore();
const soundEffectStore = useSoundEffectStore();
const pluginHostStore = usePluginHostStore();
const { showToast } = useToast();
const { isEnglish, t } = useI18n();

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
  window.addEventListener('mousedown', handleRackSupportPopoverOutsideClick);
  window.addEventListener('mousedown', handleSettingsDropdownOutsideClick);
  window.addEventListener('resize', updateVolumeBalancePopoverPosition);
  window.addEventListener('resize', updateRackSupportPopoverPosition);
  window.addEventListener('resize', handleSettingsDropdownViewportChange);
  window.addEventListener('scroll', updateVolumeBalancePopoverPosition, true);
  window.addEventListener('scroll', updateRackSupportPopoverPosition, true);
  window.addEventListener('scroll', handleSettingsDropdownViewportChange, true);
});

onScopeDispose(() => {
  window.removeEventListener('mousedown', handleVolumeBalancePopoverOutsideClick);
  window.removeEventListener('mousedown', handleRackSupportPopoverOutsideClick);
  window.removeEventListener('mousedown', handleSettingsDropdownOutsideClick);
  window.removeEventListener('resize', updateVolumeBalancePopoverPosition);
  window.removeEventListener('resize', updateRackSupportPopoverPosition);
  window.removeEventListener('resize', handleSettingsDropdownViewportChange);
  window.removeEventListener('scroll', updateVolumeBalancePopoverPosition, true);
  window.removeEventListener('scroll', updateRackSupportPopoverPosition, true);
  window.removeEventListener('scroll', handleSettingsDropdownViewportChange, true);
});

// --- 设置行内联下拉（fixed 定位跟随触发按钮，避免被 overflow-hidden 分组裁切） ---
type SettingsDropdownId =
  | 'fallbackBehavior'
  | 'failureBehavior'
  | 'shareFailureBehavior'
  | 'outputDevice'
  | 'onlineQuality'
  | 'mvQuality';
const openSettingsDropdownId = ref<SettingsDropdownId | null>(null);
const settingsDropdownTriggerEls = new Map<SettingsDropdownId, HTMLElement>();
const settingsDropdownPanelRef = ref<HTMLElement | null>(null);
const settingsDropdownPanelStyle = ref<Record<string, string>>({});

const registerSettingsDropdownTrigger = (id: SettingsDropdownId, el: unknown) => {
  if (el instanceof HTMLElement) settingsDropdownTriggerEls.set(id, el);
  else settingsDropdownTriggerEls.delete(id);
};

const toggleSettingsDropdown = (id: SettingsDropdownId) => {
  openSettingsDropdownId.value = openSettingsDropdownId.value === id ? null : id;
  if (openSettingsDropdownId.value) {
    nextTick(updateSettingsDropdownPosition);
  }
};

const closeSettingsDropdown = () => {
  openSettingsDropdownId.value = null;
};

function updateSettingsDropdownPosition() {
  const id = openSettingsDropdownId.value;
  const trigger = id ? settingsDropdownTriggerEls.get(id) : null;
  const panel = settingsDropdownPanelRef.value;
  if (!trigger || !panel) return;

  const rect = trigger.getBoundingClientRect();
  // 与设置页行内下拉标准一致：面板宽度跟随触发器（内容更宽时以内容为准，下限 176px），
  // 右缘与触发器对齐，避免面板比触发器窄的观感。
  // 宽度先取整再参与 left 计算：首次定位与后续重定位口径一致，避免面板轻微横移
  const panelWidth = Math.round(Math.max(rect.width, panel.offsetWidth, 176));
  const panelHeight = panel.offsetHeight;
  const gap = 6;
  const viewportPadding = 12;

  let left = rect.right - panelWidth;
  left = Math.min(Math.max(left, viewportPadding), window.innerWidth - panelWidth - viewportPadding);

  const fitsBelow = rect.bottom + gap + panelHeight <= window.innerHeight - viewportPadding;
  const top = fitsBelow
    ? rect.bottom + gap
    : Math.max(viewportPadding, rect.top - panelHeight - gap);

  settingsDropdownPanelStyle.value = {
    left: `${left}px`,
    top: `${top}px`,
    width: `${panelWidth}px`,
  };
}

function handleSettingsDropdownOutsideClick(event: MouseEvent) {
  if (!openSettingsDropdownId.value || !settingsDropdownPanelRef.value) return;
  const target = event.target as Node;
  if (settingsDropdownPanelRef.value.contains(target)) return;
  const trigger = settingsDropdownTriggerEls.get(openSettingsDropdownId.value);
  if (trigger?.contains(target)) return;
  openSettingsDropdownId.value = null;
}

function handleSettingsDropdownViewportChange(event?: Event) {
  if (!openSettingsDropdownId.value) return;
  // 面板自身内容滚动不重定位：捕获阶段会收到面板内部 scroll 事件，
  // 此时重定位会因滚动条出现/亚像素取整让面板整体轻微横移
  if (event?.target instanceof Node && settingsDropdownPanelRef.value?.contains(event.target)) return;
  updateSettingsDropdownPosition();
}

// 超过 5 项时面板限高滚动，并在展开时把当前选中项滚入可视区
watch(openSettingsDropdownId, async (id) => {
  if (!id) return;
  await nextTick();
  const panel = settingsDropdownPanelRef.value;
  if (!panel) return;
  const items = panel.querySelectorAll<HTMLElement>('.settings-inline-dropdown-item');
  if (items.length > 5) {
    panel.style.maxHeight = `${items[0].offsetHeight * 5}px`;
  } else {
    panel.style.maxHeight = '';
  }
  // 限高后高度变了，重新定位一次：首次定位按未限高的全量高度算的 top 会让面板悬空
  updateSettingsDropdownPosition();
  panel.querySelector('.settings-inline-dropdown-item.is-active')
    ?.scrollIntoView({ block: 'nearest' });
});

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

// --- 播放设置 ---
const songClickActionEnabled = computed(() => settings.value.songClickAction !== 'single');
const toggleSongClickAction = () => {
  settings.value.songClickAction = songClickActionEnabled.value ? 'single' : 'double';
};
const showLyricsSyncOffsetPanel = ref(false);
const showFadeDurationPanel = ref(false);
const showShareValidityPanel = ref(false);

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

const SHARE_VALIDITY_DEFAULT_MINUTES = 120;

const handleValidityInput = (event: Event) => {
  const target = event.target as HTMLInputElement;
  const parsed = parseFloat(target.value);
  const next = Number.isNaN(parsed) ? SHARE_VALIDITY_DEFAULT_MINUTES : Math.round(parsed / 5) * 5;
  handleValidityChange(next);
  target.value = String(shareValidityMinutes.value);
};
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
  unlistenAudioOutput = await listen<AudioOutputStatus>('audio-output-device-changed', event => {
    applyAudioOutputStatus(event.payload);
  });
});

onScopeDispose(() => {
  unlistenAudioOutput?.();
  unlistenAudioOutput = null;
});
</script>

<template>
  <div class="w-full space-y-8 animate-in fade-in slide-in-from-bottom-2 duration-300"> 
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

          <template v-else-if="openSettingsDropdownId === 'outputDevice'">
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
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">打开本地音频文件时默认使用 mini 小窗</div>
          </div>
          <button
            type="button"
            class="glass-switch"
            :class="{ 'is-checked': settings.openLocalAudioInMiniWindow }"
            @click="patchSettings({ openLocalAudioInMiniWindow: !settings.openLocalAudioInMiniWindow })"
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

    <SettingsPluginHost />
  </div>
</template>

<style scoped> /* 样式 */
.desktop-setting-row { /* 样式 */
  display: flex; /* 样式 */
  align-items: center; /* 样式 */
  justify-content: space-between; /* 样式 */
  gap: 16px;
  padding: 16px; /* 样式 */
  text-align: left; /* 样式 */
  transition: background-color 160ms ease; /* 样式 */
}

.desktop-setting-row:hover { /* 样式 */
  background: rgba(255, 255, 255, 0.4);
}

:global(.dark) .desktop-setting-row:hover { /* 样式 */
  background: rgba(255, 255, 255, 0.1);
}

.settings-expand-panel {
  margin-top: 2px;
  padding: 18px 16px 0;
}

.settings-playback-group {
  overflow: hidden;
}


.settings-number-input {
  width: 98px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.72);
  padding: 10px 12px;
  color: rgb(55 65 81);
  font-size: 13px;
  outline: none;
  transition: border-color 160ms ease, box-shadow 160ms ease, background-color 160ms ease;
}

.settings-number-input:focus {
  border-color: rgba(236, 65, 65, 0.3);
  box-shadow: 0 0 0 3px rgba(236, 65, 65, 0.08);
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

.settings-action-button--disabled {
  border-color: rgba(148, 163, 184, 0.12);
  background: rgba(255, 255, 255, 0.36);
  color: rgba(100, 116, 139, 0.8);
  cursor: not-allowed;
  box-shadow: none;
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

:global(.dark) .settings-expand-panel {
}

:global(.dark) .settings-number-input {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.92);
}

:global(.dark) .settings-number-input:focus {
  border-color: rgba(236, 65, 65, 0.34);
  box-shadow: 0 0 0 3px rgba(236, 65, 65, 0.12);
}

:global(.dark) .settings-action-button--disabled {
  border-color: rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.05);
  color: rgba(255, 255, 255, 0.45);
}

.volume-balance-hint-btn {
  display: inline-flex;
  height: 20px;
  width: 20px;
  flex: 0 0 auto;
  align-items: center; /* 样式 */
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

:global(.dark) .volume-balance-hint-btn {
  color: #9ca3af;
}

:global(.dark) .volume-balance-hint-btn:hover,
:global(.dark) .volume-balance-hint-btn--active {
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

:global(.dark) .volume-balance-popover {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(38, 38, 38, 0.95);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
}

</style>
