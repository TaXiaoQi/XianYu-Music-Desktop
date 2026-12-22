import type {
  AutoSyncConfig,
  CloudSourceOverride,
  DownloadSettings,
  LogSettings,
  PluginSettings,
  UploadSettings,
} from '../../types';
import { ALL_QUALITY_KEYS } from '../../types';
import {
  chooseBoolean,
  pickOption,
  pickString,
  resolveMvQuality,
  type OptionalFields,
} from './settingsPrimitives';

export type DownloadSettingsPatch = OptionalFields<DownloadSettings>;
export type UploadSettingsPatch = OptionalFields<UploadSettings>;
export type PluginSettingsPatch = OptionalFields<PluginSettings>;
export type AutoSyncConfigPatch = OptionalFields<AutoSyncConfig>;
export type LogSettingsPatch = OptionalFields<LogSettings>;

export const mergeUploadSettings = (base: UploadSettings, patch: UploadSettingsPatch): UploadSettings => ({
  playlists: chooseBoolean(patch.playlists, base.playlists),
  history: chooseBoolean(patch.history, base.history),
  favorites: chooseBoolean(patch.favorites, base.favorites),
  plugins: chooseBoolean(patch.plugins, base.plugins),
  settings: chooseBoolean(patch.settings, base.settings),
});

type DownloadEnumField = 'format' | 'behavior' | 'quality' | 'lyricsFormat' | 'lyricsStyle' | 'fileNameStyle';

const DOWNLOAD_ENUM_OPTIONS: Record<DownloadEnumField, readonly string[]> = {
  format: ['aac', 'wav', 'mp3', 'flac'],
  behavior: ['ask', 'default'],
  quality: ALL_QUALITY_KEYS,
  lyricsFormat: ['txt', 'lrc'],
  lyricsStyle: ['line-by-line', 'word-by-word'],
  fileNameStyle: ['title-artist-album', 'artist-title', 'title-artist'],
};

const QUALITY_FALLBACK_DIRECTIONS: readonly DownloadSettings['qualityFallbackBehavior'][] = ['higher', 'lower'];

const resolveDownloadEnumField = <K extends DownloadEnumField>(
  field: K,
  base: DownloadSettings,
  patch: DownloadSettingsPatch,
): DownloadSettings[K] => {
  const candidate: unknown = patch[field];
  const allowed = DOWNLOAD_ENUM_OPTIONS[field];
  if (typeof candidate !== 'string' || !allowed.includes(candidate)) {
    return base[field];
  }
  return candidate as DownloadSettings[K];
};

const clampBatchLimit = (candidate: number | undefined, fallback: number): number => {
  const parsed = Number(candidate);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.max(1, Math.min(5, Math.round(parsed)));
};

export const mergeDownloadSettings = (base: DownloadSettings, patch: DownloadSettingsPatch): DownloadSettings => ({
  downloadPath: pickString(patch.downloadPath, base.downloadPath),
  behavior: resolveDownloadEnumField('behavior', base, patch),
  batchDownloadLimit: clampBatchLimit(patch.batchDownloadLimit, base.batchDownloadLimit ?? 2),
  format: resolveDownloadEnumField('format', base, patch),
  quality: resolveDownloadEnumField('quality', base, patch),
  downloadLyrics: chooseBoolean(patch.downloadLyrics, base.downloadLyrics),
  lyricsFormat: resolveDownloadEnumField('lyricsFormat', base, patch),
  lyricsStyle: resolveDownloadEnumField('lyricsStyle', base, patch),
  overwriteExisting: chooseBoolean(patch.overwriteExisting, base.overwriteExisting),
  keepSourceFilename: chooseBoolean(patch.keepSourceFilename, base.keepSourceFilename),
  fileNameStyle: resolveDownloadEnumField('fileNameStyle', base, patch),
  rememberDownloadPath: chooseBoolean(patch.rememberDownloadPath, base.rememberDownloadPath),
  qualityFallbackBehavior: pickOption(patch.qualityFallbackBehavior, base.qualityFallbackBehavior, QUALITY_FALLBACK_DIRECTIONS),
  embedMetadata: chooseBoolean(patch.embedMetadata, base.embedMetadata),
  embedLyrics: chooseBoolean(patch.embedLyrics, base.embedLyrics),
  embedCover: chooseBoolean(patch.embedCover, base.embedCover),
  mvDefaultQuality: resolveMvQuality(patch.mvDefaultQuality, base.mvDefaultQuality),
});

const mergeCloudSourceOverrides = (
  base: Record<string, CloudSourceOverride>,
  patch: Record<string, CloudSourceOverride> | undefined,
): Record<string, CloudSourceOverride> => {
  if (!patch) return base;
  const out: Record<string, CloudSourceOverride> = { ...base };
  for (const [pid, override] of Object.entries(patch)) {
    if (!override) continue;
    const prev = out[pid];
    out[pid] = {
      enabled: chooseBoolean(override.enabled, prev?.enabled ?? true),
      sortIndex: override.sortIndex === null
        ? null
        : (typeof override.sortIndex === 'number'
          ? Math.max(0, Math.floor(override.sortIndex))
          : (prev?.sortIndex ?? null)),
    };
  }
  return out;
};

export const mergePluginSettings = (base: PluginSettings, patch: PluginSettingsPatch): PluginSettings => ({
  autoUpdateOnStartup: chooseBoolean(patch.autoUpdateOnStartup, base.autoUpdateOnStartup),
  lazyLoad: chooseBoolean(patch.lazyLoad, base.lazyLoad),
  skipVersionCheck: chooseBoolean(patch.skipVersionCheck, base.skipVersionCheck),
  cloudSources: mergeCloudSourceOverrides(base.cloudSources, patch.cloudSources),
});

export const mergeAutoSyncConfig = (base: AutoSyncConfig, patch: AutoSyncConfigPatch): AutoSyncConfig => {
  const nonNegativeOr = (candidate: number | undefined, fallback: number): number =>
    (typeof candidate === 'number' && candidate >= 0 ? candidate : fallback);
  const numberOr = (candidate: number | undefined, fallback: number): number =>
    (typeof candidate === 'number' ? candidate : fallback);
  return {
    enabled: chooseBoolean(patch.enabled, base.enabled),
    syncIntervalSeconds: nonNegativeOr(patch.syncIntervalSeconds, base.syncIntervalSeconds),
    maxDelayMinutes: nonNegativeOr(patch.maxDelayMinutes, base.maxDelayMinutes),
    delayedCount: numberOr(patch.delayedCount, base.delayedCount),
    lastSyncAttemptAt: numberOr(patch.lastSyncAttemptAt, base.lastSyncAttemptAt),
    lastSyncSuccessAt: numberOr(patch.lastSyncSuccessAt, base.lastSyncSuccessAt),
    nextSyncAt: numberOr(patch.nextSyncAt, base.nextSyncAt),
  };
};

const LOG_LEVEL_OPTIONS: readonly LogSettings['minimumLevel'][] = ['error', 'warn', 'info', 'debug'];

export const mergeLogSettings = (base: LogSettings, patch: LogSettingsPatch): LogSettings => ({
  minimumLevel: pickOption(patch.minimumLevel, base.minimumLevel, LOG_LEVEL_OPTIONS),
  retentionDays: 1, autoAnalyze: chooseBoolean(patch.autoAnalyze, base.autoAnalyze),
});
