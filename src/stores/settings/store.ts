import { defineStore } from 'pinia';
import { computed, ref } from 'vue';

import type {
  ThemeSettings, SidebarSettings, FooterLayoutSettings, TopBarLayoutSettings,
  AudioSettings, LyricsSettings, DesktopLyricsSettings,
  DownloadSettings, UploadSettings, PluginSettings, AutoSyncConfig, LogSettings,
  ImportedLyricsFont, EqualizerPreset, AppSettings, DesktopThemeVisuals,
} from '../../types';
import { AUDIO_FILE_ASSOCIATION_EXTENSIONS } from './audioFileAssociations';
import { DEFAULT_THEME_COLOR } from '../../utils/themeColor';
import {
  normalizeImportedLyricsFonts,
  mergeDesktopLyricsSettings,
  mergeLyricsSettings,
  createDefaultDesktopLyricsSettings,
  createDefaultLyricsSettings,
} from '../../services/domain/lyricsSettingsDefaults';
import {
  type ShortcutSettingsPatch,
  createDefaultShortcutSettings,
  mergeShortcutSettings,
} from './shortcuts';
import { DEFAULT_SIDEBAR_ORDER } from './sidebarItems';
import { DEFAULT_FOOTER_LAYOUT } from './footerItems';
import { DEFAULT_TOPBAR_LAYOUT } from './topBarItems';
import { normalizeLyricsSyncOffsetSeconds } from './lyricsSyncOffset';
import { playerStorage } from '../../services/storage/playerStorage';
import { markSectionsChanged } from '../../services/domain/settingsSectionTracker';
import {
  chooseBoolean,
  pickOption,
  withFallback,
  type OptionalFields,
} from './settingsPrimitives';
import {
  mergeThemeSettings,
  normalizeForegroundStyle,
  type ThemeSettingsPatch,
} from './themeSettingsMerge';
import {
  mergeFooterLayoutSettings,
  mergeSidebarSettings,
  mergeTopBarLayoutSettings,
  type FooterLayoutSettingsPatch,
  type SidebarSettingsPatch,
  type TopBarLayoutSettingsPatch,
} from './layoutSettingsMerge';
import { mergeAudioSettings, type AudioSettingsPatch } from './audioSettingsMerge';
import {
  mergeAutoSyncConfig,
  mergeDownloadSettings,
  mergeLogSettings,
  mergePluginSettings,
  mergeUploadSettings,
  type AutoSyncConfigPatch,
  type DownloadSettingsPatch,
  type LogSettingsPatch,
  type PluginSettingsPatch,
  type UploadSettingsPatch,
} from './domainSettingsMerge';

// 兼容既有调用方：合并函数与 Patch 类型仍从 store 统一出口导出。
export {
  mergeThemeSettings,
  normalizeForegroundStyle,
  mergeAudioSettings,
  mergeSidebarSettings,
  mergeFooterLayoutSettings,
  mergeTopBarLayoutSettings,
};
export type {
  ThemeSettingsPatch,
  AudioSettingsPatch,
  SidebarSettingsPatch,
  FooterLayoutSettingsPatch,
  TopBarLayoutSettingsPatch,
};

const createUserPresetId = (): string => {
  const canUseUuid = typeof crypto !== 'undefined' && 'randomUUID' in crypto;
  const uniqueToken = canUseUuid
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  return `user_${uniqueToken}`;
};

type LyricsSettingsPatch = OptionalFields<LyricsSettings>;
type DesktopLyricsSettingsPatch = OptionalFields<DesktopLyricsSettings>;
type ImportedLyricsFontsPatch = Array<ImportedLyricsFont>;

export interface AppSettingsPatch
  extends OptionalFields<Omit<AppSettings, 'logging' | 'autoSync' | 'plugins' | 'upload' | 'download' | 'customLyricsFonts' | 'audio' | 'desktopLyrics' | 'lyrics' | 'shortcuts' | 'topBarLayout' | 'footerLayout' | 'sidebar' | 'theme'>> {
  theme?: ThemeSettingsPatch; sidebar?: SidebarSettingsPatch;
  footerLayout?: FooterLayoutSettingsPatch; topBarLayout?: TopBarLayoutSettingsPatch;
  shortcuts?: ShortcutSettingsPatch;
  lyrics?: LyricsSettingsPatch; desktopLyrics?: DesktopLyricsSettingsPatch;
  audio?: AudioSettingsPatch; customLyricsFonts?: ImportedLyricsFontsPatch;
  download?: DownloadSettingsPatch; upload?: UploadSettingsPatch;
  plugins?: PluginSettingsPatch; autoSync?: AutoSyncConfigPatch; logging?: LogSettingsPatch;
}

export type DeprecatedAppSettingsPatch = AppSettingsPatch & {
  /** 旧版「关闭即最小化到托盘」开关，仅存在于历史持久化数据中，合并时直接忽略。 */
  minimizeToTray?: boolean;
};

/* ---------------------------------------------------------------------- */
/* 归一化函数                                                               */
/* ---------------------------------------------------------------------- */

export function normalizeLibraryMinDurationSeconds(value: number | null | undefined): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return 0;
  }
  return numeric > 0 ? Math.round(numeric) : 0;
}

/** 最小文件大小（MB）：0 表示不过滤，保留一位小数，上限 500MB。 */
export function normalizeLibraryMinFileSizeMb(value: number | null | undefined): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return 0;
  }
  return Math.min(500, Math.round(numeric * 10) / 10);
}

/** 把 MB 设置换算成后端使用的字节门槛。 */
export function libraryMinFileSizeBytes(minSizeMb: number): number {
  return Math.round(normalizeLibraryMinFileSizeMb(minSizeMb) * 1024 * 1024);
}

/* ---------------------------------------------------------------------- */
/* 各设置域默认值                                                           */
/* ---------------------------------------------------------------------- */

const defaultDesktopTheme: DesktopThemeVisuals = {
  quickEntryShape: 'circle',
  icons: {},
  stickers: {},
  surfaces: {},
};

const defaultThemeSettings: ThemeSettings = {
  mode: 'system', accentColor: DEFAULT_THEME_COLOR,
  desktopTheme: defaultDesktopTheme,
  playerDetailCoverBehavior: 'hide', lastPlayerDetailCoverVisible: true,
  playerDetailStyle: 'classic', playerDetailMeshBackground: true, playerDetailMeshAntiAlias: true,
  playerDetailMeshSpeed: 1, playerDetailVinylMaterial: 'light', playerDetailVinylPlatterStyle: 'metal',
  dynamicBgType: 'none', windowMaterial: 'none', keepWindowMaterialOnBlur: true,
  useCustomTrayMenu: true, useGlassSwitch: false, lyricBlur: true, showLeaderboard: true,
  flowColorBoost: 25, flowDepth: 30, flowSpeed: 52, flowTexture: 34, windowBlurTint: 50,
  customBgPath: '', opacity: 0.8, blur: 20,
  customBackground: {
    imagePath: '', mediaType: 'image', blur: 20, opacity: 1,
    maskColor: '#000000', maskAlpha: 0.4, scale: 1, foregroundStyle: 'light',
    translateX: 0, translateY: 0,
  },
  perPageBackgrounds: {},
};

const defaultSidebarSettings: SidebarSettings = {
  showLocalMusic: true, showCloud: true, showArtists: true, showAlbums: true,
  showFavorites: true, showRecent: true, showFolders: true, showStatistics: true,
  showPlugins: true, showAccount: true,
  order: DEFAULT_SIDEBAR_ORDER.slice(),
};

const defaultFooterLayoutSettings: FooterLayoutSettings = {
  left: DEFAULT_FOOTER_LAYOUT.left.slice(),
  middleLeft: DEFAULT_FOOTER_LAYOUT.middleLeft,
  middleRight: DEFAULT_FOOTER_LAYOUT.middleRight,
  right: DEFAULT_FOOTER_LAYOUT.right.slice(),
  hidden: DEFAULT_FOOTER_LAYOUT.hidden.slice(),
};

const defaultTopBarLayoutSettings: TopBarLayoutSettings = {
  left: DEFAULT_TOPBAR_LAYOUT.left.slice(),
  right: DEFAULT_TOPBAR_LAYOUT.right.slice(),
  hidden: DEFAULT_TOPBAR_LAYOUT.hidden.slice(),
};

export const defaultAudioSettings: AudioSettings = {
  outputMode: 'shared', outputBitPerfect: false, dsdNativePassthrough: false,
  volumeBalance: {
    enabled: false, gainOffsetDb: 0, preventClipping: true,
  },
  equalizer: {
    enabled: false, preamp: 0.0, gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  },
  showEqualizerInFooter: true, onlineDefaultQuality: 'flac',
  showRealQualitySizes: false,
  onlineFailureBehavior: 'stop', onlineQualityFallbackBehavior: 'lower',
  streamCacheSizeMB: 512, streamCacheDir: '',
  fadeInOutEnabled: true, fadeInOutDurationMs: 500,
  gaplessEnabled: true, crossfadeEnabled: false, crossfadeSeconds: 5,
  skipSilenceEnabled: false,
  autoPlayOnLaunch: false,
  mvDefaultQuality: '720P',
};

const defaultDownloadSettings: DownloadSettings = {
  downloadPath: '', behavior: 'default', batchDownloadLimit: 2,
  format: 'mp3', quality: 'flac', downloadLyrics: false,
  lyricsFormat: 'lrc', lyricsStyle: 'word-by-word',
  overwriteExisting: false, keepSourceFilename: false,
  fileNameStyle: 'title-artist', rememberDownloadPath: false,
  qualityFallbackBehavior: 'lower',
  embedMetadata: true, embedLyrics: true, embedCover: true,
  mvDefaultQuality: '720P',
};

const defaultUploadSettings: UploadSettings = {
  playlists: true, history: true, favorites: true, plugins: true, settings: true,
};

const defaultPluginSettings: PluginSettings = {
  autoUpdateOnStartup: false, lazyLoad: true, skipVersionCheck: false,
  cloudSources: {},
};

const defaultAutoSyncConfig: AutoSyncConfig = { // 自动同步默认配置
  enabled: true, syncIntervalSeconds: 3600, maxDelayMinutes: 5,
  delayedCount: 0, lastSyncAttemptAt: 0, lastSyncSuccessAt: 0, nextSyncAt: 0,
}; // 默认值结束
const defaultLogSettings: LogSettings = {
  minimumLevel: 'info', retentionDays: 1, autoAnalyze: true,
};

export const defaultAppSettings: AppSettings = {
  language: 'system', closeToTray: true, launchOnStartup: false,
  launchOnStartupMinimized: false, preventSleepWhilePlaying: true,
  openLocalAudioInMiniWindow: true,
  audioFileAssociations: [...AUDIO_FILE_ASSOCIATION_EXTENSIONS],
  showDesktopLyrics: false, showQualityBadges: true, showSongComments: true,
  enableScrollToTopButton: true, libraryMinDurationSeconds: 0, libraryMinFileSizeMb: 0,
  linkFoldersToLibrary: false, lyricsSyncOffset: 0,
  organizeRoot: 'D:\\Music', enableAutoOrganize: true, organizeRule: '{Artist}/{Album}/{Title}',
  audio: defaultAudioSettings, customLyricsFonts: [],
  lyrics: createDefaultLyricsSettings(), desktopLyrics: createDefaultDesktopLyricsSettings(),
  theme: defaultThemeSettings, sidebar: defaultSidebarSettings,
  footerLayout: defaultFooterLayoutSettings, topBarLayout: defaultTopBarLayoutSettings,
  shortcuts: createDefaultShortcutSettings(),
  showTaskbarPlayer: false, taskbarPlayerCanDrag: false,
  gpuAcceleration: true, performanceMode: 'auto',
  checkUpdateOnStartup: true, showWelcomeToastOnStartup: true, writeArtistAvatarToTags: false,
  dlnaRendererEnabled: false, dlnaRendererName: '',
  airplayReceiverEnabled: false, airplayReceiverName: '',
  download: defaultDownloadSettings, upload: defaultUploadSettings,
  plugins: defaultPluginSettings, autoSync: defaultAutoSyncConfig, logging: defaultLogSettings,
  songClickAction: 'double', shareLinkValidityMinutes: 120,
  sharePlaybackFailureBehavior: 'pause',
};

/* ---------------------------------------------------------------------- */
/* 默认值工厂（生成全新副本，避免共享可变嵌套结构）                           */
/* ---------------------------------------------------------------------- */

export function createDefaultThemeSettings(): ThemeSettings {
  const snapshot = { ...defaultThemeSettings };
  snapshot.customBackground = { ...snapshot.customBackground };
  snapshot.perPageBackgrounds = {};
  snapshot.desktopTheme = {
    ...defaultDesktopTheme,
    icons: { ...defaultDesktopTheme.icons },
    stickers: { ...defaultDesktopTheme.stickers },
    surfaces: { ...defaultDesktopTheme.surfaces },
  };
  return snapshot;
}

function createDefaultSidebarSettings(): SidebarSettings {
  return { ...defaultSidebarSettings, order: defaultSidebarSettings.order.slice() };
}

function createDefaultFooterLayoutSettings(): FooterLayoutSettings {
  return {
    ...defaultFooterLayoutSettings,
    left: defaultFooterLayoutSettings.left.slice(),
    right: defaultFooterLayoutSettings.right.slice(),
    hidden: defaultFooterLayoutSettings.hidden.slice(),
  };
}

function createDefaultTopBarLayoutSettings(): TopBarLayoutSettings {
  return {
    ...defaultTopBarLayoutSettings,
    left: defaultTopBarLayoutSettings.left.slice(),
    right: defaultTopBarLayoutSettings.right.slice(),
    hidden: defaultTopBarLayoutSettings.hidden.slice(),
  };
}

export function createDefaultAudioSettings(): AudioSettings {
  const snapshot = { ...defaultAudioSettings };
  snapshot.volumeBalance = { ...defaultAudioSettings.volumeBalance };
  snapshot.equalizer = {
    ...defaultAudioSettings.equalizer,
    gains: defaultAudioSettings.equalizer.gains.slice(),
  };
  return snapshot;
}

function createDefaultDownloadSettings(): DownloadSettings {
  return { ...defaultDownloadSettings };
}

function createDefaultUploadSettings(): UploadSettings {
  return { ...defaultUploadSettings };
}

function createDefaultAutoSyncConfig(): AutoSyncConfig {
  return { ...defaultAutoSyncConfig };
}
function createDefaultLogSettings(): LogSettings {
  return { ...defaultLogSettings };
}

export function createDefaultAppSettings(): AppSettings {
  const snapshot = { ...defaultAppSettings };
  snapshot.customLyricsFonts = [];
  snapshot.audioFileAssociations = [...AUDIO_FILE_ASSOCIATION_EXTENSIONS];
  snapshot.lyrics = createDefaultLyricsSettings();
  snapshot.desktopLyrics = createDefaultDesktopLyricsSettings();
  snapshot.audio = createDefaultAudioSettings();
  snapshot.theme = createDefaultThemeSettings();
  snapshot.sidebar = createDefaultSidebarSettings();
  snapshot.footerLayout = createDefaultFooterLayoutSettings();
  snapshot.shortcuts = createDefaultShortcutSettings();
  snapshot.download = createDefaultDownloadSettings();
  snapshot.upload = createDefaultUploadSettings();
  snapshot.autoSync = createDefaultAutoSyncConfig();
  snapshot.logging = createDefaultLogSettings();
  return snapshot;
}

/* ---------------------------------------------------------------------- */
/* 应用级设置合并                                                           */
/* ---------------------------------------------------------------------- */

const APP_LANGUAGE_OPTIONS: readonly AppSettings['language'][] = ['en-US', 'zh-TW', 'zh-CN', 'system'];

/**
 * 子域合并的统一入口：patch 中该子域缺省时直接沿用 base（base 亦缺省时才落到
 * 默认值工厂），存在时先补齐 base 缺口再执行域内合并。
 */
const mergeSectionField = <S, P>(
  baseSection: S | undefined,
  patchSection: P | undefined,
  makeDefaults: () => S,
  mergeFn: (current: S, incoming: P) => S,
): S => (patchSection
  ? mergeFn(baseSection ?? makeDefaults(), patchSection)
  : baseSection ?? makeDefaults());

export const mergeAppSettings = (base: AppSettings, patch: DeprecatedAppSettingsPatch): AppSettings => {
  const patchRest: DeprecatedAppSettingsPatch = { ...patch };
  const languagePatch = patchRest.language;
  const preventSleepPatch = patchRest.preventSleepWhilePlaying;
  const showWelcomeToastPatch = patchRest.showWelcomeToastOnStartup;
  const libraryMinPatch = patchRest.libraryMinDurationSeconds;
  const libraryMinSizePatch = patchRest.libraryMinFileSizeMb;
  const lyricsPatch = patchRest.lyrics;
  const desktopLyricsPatch = patchRest.desktopLyrics;
  const fontsPatch = patchRest.customLyricsFonts;
  const themePatch = patchRest.theme;
  const sidebarPatch = patchRest.sidebar;
  const shortcutsPatch = patchRest.shortcuts;
  delete patchRest.minimizeToTray;
  delete patchRest.language;
  delete patchRest.preventSleepWhilePlaying;
  delete patchRest.showWelcomeToastOnStartup;
  delete patchRest.libraryMinDurationSeconds;
  delete patchRest.libraryMinFileSizeMb;

  return {
    ...base,
    ...patchRest,
    language: pickOption(languagePatch, base.language, APP_LANGUAGE_OPTIONS),
    preventSleepWhilePlaying: chooseBoolean(preventSleepPatch, base.preventSleepWhilePlaying),
    showWelcomeToastOnStartup: chooseBoolean(showWelcomeToastPatch, base.showWelcomeToastOnStartup),
    lyricsSyncOffset: normalizeLyricsSyncOffsetSeconds(
      withFallback(patch.lyricsSyncOffset, base.lyricsSyncOffset),
    ),
    libraryMinDurationSeconds: normalizeLibraryMinDurationSeconds(
      withFallback(libraryMinPatch, base.libraryMinDurationSeconds),
    ),
    libraryMinFileSizeMb: normalizeLibraryMinFileSizeMb(
      withFallback(libraryMinSizePatch, base.libraryMinFileSizeMb),
    ),
    lyrics: lyricsPatch ? mergeLyricsSettings(base.lyrics, lyricsPatch) : base.lyrics,
    desktopLyrics: desktopLyricsPatch
      ? mergeDesktopLyricsSettings(base.desktopLyrics, desktopLyricsPatch)
      : base.desktopLyrics,
    audio: mergeSectionField(base.audio, patch.audio, createDefaultAudioSettings, mergeAudioSettings),
    customLyricsFonts: fontsPatch ? normalizeImportedLyricsFonts(fontsPatch) : base.customLyricsFonts,
    theme: themePatch ? mergeThemeSettings(base.theme, themePatch) : base.theme,
    sidebar: sidebarPatch ? mergeSidebarSettings(base.sidebar, sidebarPatch) : base.sidebar,
    footerLayout: mergeSectionField(base.footerLayout, patch.footerLayout, createDefaultFooterLayoutSettings, mergeFooterLayoutSettings),
    topBarLayout: mergeSectionField(base.topBarLayout, patch.topBarLayout, createDefaultTopBarLayoutSettings, mergeTopBarLayoutSettings),
    shortcuts: shortcutsPatch ? mergeShortcutSettings(base.shortcuts, shortcutsPatch) : base.shortcuts,
    download: mergeSectionField(base.download, patch.download, createDefaultDownloadSettings, mergeDownloadSettings),
    upload: mergeSectionField(base.upload, patch.upload, createDefaultUploadSettings, mergeUploadSettings),
    plugins: mergeSectionField(base.plugins, patch.plugins, () => defaultPluginSettings, mergePluginSettings),
    autoSync: mergeSectionField(base.autoSync, patch.autoSync, createDefaultAutoSyncConfig, mergeAutoSyncConfig),
    logging: mergeSectionField(base.logging, patch.logging, createDefaultLogSettings, mergeLogSettings),
  };
};
/* ---------------------------------------------------------------------- */
/* Settings Store                                                           */
/* ---------------------------------------------------------------------- */

export const useSettingsStore = defineStore(
  'settings',
  () => {
    const settingsState = ref<AppSettings>(createDefaultAppSettings());
    // 以下 set*State 是 theme/sidebar/footerLayout/topBarLayout 的全部写入口
    // （含 patch* 与 computed setter），在此统一打分节变更时间戳
    const setThemeState = (next: ThemeSettings) => {
      settingsState.value = { ...settingsState.value, theme: next };
      markSectionsChanged(['theme']);
    };
    const setSidebarState = (next: SidebarSettings) => {
      settingsState.value = { ...settingsState.value, sidebar: next };
      markSectionsChanged(['sidebar']);
    };
    const setFooterLayoutState = (next: FooterLayoutSettings) => {
      settingsState.value = { ...settingsState.value, footerLayout: next };
      markSectionsChanged(['footerLayout']);
    };
    const setTopBarLayoutState = (next: TopBarLayoutSettings) => {
      settingsState.value = { ...settingsState.value, topBarLayout: next };
      markSectionsChanged(['topBarLayout']);
    };

    const audioDelay = computed(() => settingsState.value.lyricsSyncOffset);

    const theme = computed<ThemeSettings>({
      get: () => settingsState.value.theme,
      set: incoming => setThemeState(mergeThemeSettings(createDefaultThemeSettings(), incoming)),
    });
    const sidebar = computed<SidebarSettings>({
      get: () => settingsState.value.sidebar,
      set: incoming => setSidebarState(mergeSidebarSettings(createDefaultSidebarSettings(), incoming)),
    });
    const footerLayout = computed<FooterLayoutSettings>({
      get: () => settingsState.value.footerLayout,
      set: incoming => setFooterLayoutState(mergeFooterLayoutSettings(createDefaultFooterLayoutSettings(), incoming)),
    });
    const topBarLayout = computed<TopBarLayoutSettings>({
      get: () => settingsState.value.topBarLayout,
      set: incoming => setTopBarLayoutState(mergeTopBarLayoutSettings(createDefaultTopBarLayoutSettings(), incoming)),
    });

    // 不在此处打时间戳：启动恢复（restore.ts）与云端落地都走 replaceSettings，
    // 分节时间戳归属由各调用方显式决定，避免每次启动把全部分节标成「本地新改」
    const replaceSettings = (incoming: AppSettings) => {
      settingsState.value = mergeAppSettings(createDefaultAppSettings(), incoming);
    };

    const patchSettings = (partial: AppSettingsPatch) => {
      markSectionsChanged(Object.keys(partial));
      settingsState.value = mergeAppSettings(settingsState.value, partial);
    };

    function resetSettings() {
      settingsState.value = createDefaultAppSettings();
      markSectionsChanged(Object.keys(settingsState.value));
    }

    const replaceTheme = (incoming: ThemeSettings) => {
      theme.value = incoming;
    };

    const patchTheme = (partial: ThemeSettingsPatch) => {
      setThemeState(mergeThemeSettings(settingsState.value.theme, partial));
    };

    const replaceSidebar = (incoming: SidebarSettings) => {
      sidebar.value = incoming;
    };

    const patchSidebar = (partial: SidebarSettingsPatch) => {
      setSidebarState(mergeSidebarSettings(settingsState.value.sidebar, partial));
    };

    const patchFooterLayout = (partial: FooterLayoutSettingsPatch) => {
      setFooterLayoutState(mergeFooterLayoutSettings(settingsState.value.footerLayout, partial));
    };

    const patchTopBarLayout = (partial: TopBarLayoutSettingsPatch) => {
      setTopBarLayoutState(mergeTopBarLayoutSettings(settingsState.value.topBarLayout, partial));
    };

    // 均衡器预设独立存放于播放器存储，这里维护其与 audio.equalizer 的联动。
    const equalizerPresets = ref<EqualizerPreset[]>(playerStorage.readEqualizerPresets());
    const userPresets = computed(() => equalizerPresets.value.filter(preset => !preset.isBuiltin));

    const persistUserPresets = () => {
      playerStorage.writeEqualizerPresets(userPresets.value);
    };
    const snapshotEqualizer = () => settingsState.value.audio.equalizer;
    const applyEqualizerState = (next: AudioSettings['equalizer']) => {
      patchSettings({ audio: { equalizer: next } });
    };

    const saveEqualizerPreset = (name: string) => {
      const stamp = Date.now();
      const created: EqualizerPreset = {
        id: createUserPresetId(),
        name,
        preamp: snapshotEqualizer().preamp,
        gains: [...snapshotEqualizer().gains],
        isBuiltin: false,
        createdAt: stamp,
        updatedAt: stamp,
      };
      equalizerPresets.value.push(created);
      persistUserPresets();
      applyEqualizerState({ ...snapshotEqualizer(), currentPresetId: created.id });
      return created;
    };

    const updateEqualizerPreset = (presetId: string, name: string) => {
      const target = equalizerPresets.value.find(preset => preset.id === presetId);
      if (!target || target.isBuiltin) {
        return;
      }
      target.name = name;
      target.preamp = snapshotEqualizer().preamp;
      target.gains = [...snapshotEqualizer().gains];
      target.updatedAt = Date.now();
      persistUserPresets();
    };

    const deleteEqualizerPreset = (presetId: string) => {
      const targetIndex = equalizerPresets.value.findIndex(preset => preset.id === presetId);
      if (targetIndex === -1 || equalizerPresets.value[targetIndex].isBuiltin) {
        return;
      }
      equalizerPresets.value.splice(targetIndex, 1);
      persistUserPresets();
      if (snapshotEqualizer().currentPresetId === presetId) {
        applyEqualizerState({ ...snapshotEqualizer(), currentPresetId: null });
      }
    };

    const loadEqualizerPreset = (presetId: string) => {
      const preset = equalizerPresets.value.find(item => item.id === presetId);
      if (!preset) {
        return;
      }
      applyEqualizerState({
        enabled: true,
        preamp: preset.preamp,
        gains: [...preset.gains],
        currentPresetId: presetId,
      });
    };

    return {
      settings: settingsState,
      audioDelay,
      theme,
      sidebar,
      footerLayout,
      topBarLayout,
      equalizerPresets,
      userPresets,
      replaceSettings,
      patchSettings,
      resetSettings,
      replaceTheme,
      patchTheme,
      replaceSidebar,
      patchSidebar,
      patchFooterLayout,
      patchTopBarLayout,
      saveEqualizerPreset,
      updateEqualizerPreset,
      deleteEqualizerPreset,
      loadEqualizerPreset,
    };
  },
);

