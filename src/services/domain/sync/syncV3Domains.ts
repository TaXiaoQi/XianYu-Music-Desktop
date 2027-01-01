import { asRawRecord } from '../../../utils/rawData';
import { getDeviceId } from '../usageStatsDevice';
import {
  readSectionTimestamps,
  writeSectionTimestamps,
} from '../settingsSectionTracker';
import {
  createSyncV3Engine,
  isSyncV3SettingKey,
  settingsLocalWins,
  SYNC_V3_SETTING_KEYS,
  type SyncV3Baseline,
  type SyncV3Domain,
  type SyncV3DomainAdapter,
  type SyncV3Engine,
  type SyncV3Record,
  type SyncV3SettingKey,
  type SyncV3SyncOptions,
  type SyncV3SyncResult,
} from './syncV3Client';
import {
  createFavoritesV3Adapter,
  type FavoritesV3Deps,
} from './syncV3Favorites';
import {
  createPlaylistsDomainAdapters,
  type PlaylistsV3Deps,
} from './syncV3Playlists';
import { createPluginsDomainAdapters } from './syncV3Plugins';
import {
  createCloudCredsV3Adapter,
  createHistoryV3Adapter,
  type CloudCredsV3Deps,
  type HistoryV3CollectionsPort,
} from './syncV3Misc';

export interface SettingsV3Deps {
  getUserId(): string | null;
  getCanonicalSections(): Record<string, unknown>;
  applySection(key: SyncV3SettingKey, value: unknown): void;
  deviceId?: string;
}

export interface SyncV3RuntimeDeps {
  getUserId(): string | null;
  deviceId?: string;
  favorites: FavoritesV3Deps;
  playlists: PlaylistsV3Deps;
  pluginsDeps: { getUserId(): string | null };
  history: HistoryV3CollectionsPort;
  cloudCreds: CloudCredsV3Deps;
  settings: SettingsV3Deps;
  onConflict?: (info: { domain: SyncV3Domain; id: string }) => void;
  onLog?(message: string): void;
}

const SETTING_ALIASES: Record<SyncV3SettingKey, readonly string[]> = {
  volume: ['volume'],
  playMode: ['playMode'],
  keepScreenOn: ['keepScreenOn'],
  onlineQuality: ['onlineQuality', 'onlineDefaultQuality', 'audio'],
  libraryMinDurationSeconds: ['libraryMinDurationSeconds'],
  libraryMinFileSizeMb: ['libraryMinFileSizeMb'],
  showLyricsTranslation: ['showLyricsTranslation', 'lyrics'],
  lyricFontSize: ['lyricFontSize', 'lyrics'],
  lyricOffsetMs: ['lyricOffsetMs', 'lyricsSyncOffset', 'lyrics'],
  streamCacheSizeMB: ['streamCacheSizeMB', 'audio'],
  autoResumeAfterInterruption: ['autoResumeAfterInterruption', 'audio'],
  showRealQualitySizes: ['showRealQualitySizes', 'audio'],
};

function localSettingMs(key: SyncV3SettingKey, timestamps: Record<string, number>): number {
  for (const alias of SETTING_ALIASES[key]) {
    const value = timestamps[alias];
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

function loadRecord(raw: string | null): Record<string, unknown> {
  try {
    return asRawRecord(raw ? JSON.parse(raw) as unknown : null) ?? {};
  } catch {
    return {};
  }
}

function loadNumberMap(raw: string | null): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(loadRecord(raw))) {
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) result[key] = value;
  }
  return result;
}

export function createSettingsV3Adapter(deps: SettingsV3Deps): SyncV3DomainAdapter {
  const deviceId = deps.deviceId ?? getDeviceId();

  function storageKeys(): { values: string; clocks: string } {
    const userId = deps.getUserId() ?? 'anonymous';
    return {
      values: `xianyu_sync_v3_settings_values_${userId}`,
      clocks: `xianyu_sync_v3_settings_clocks_${userId}`,
    };
  }

  function loadValues(): Record<string, unknown> {
    return loadRecord(safeGet(storageKeys().values));
  }

  function loadClocks(): Record<string, number> {
    return loadNumberMap(safeGet(storageKeys().clocks));
  }

  function save(fallbackValues: Record<string, unknown>, clocks: Record<string, number>): void {
    const keys = storageKeys();
    try {
      localStorage.setItem(keys.values, JSON.stringify(fallbackValues));
      localStorage.setItem(keys.clocks, JSON.stringify(clocks));
    } catch {
      // 本地存储不可用时只保留本会话状态
    }
  }

  async function applySettings(records: SyncV3Record[], force: boolean): Promise<void> {
    const fallbackValues = loadValues();
    const clocks = loadClocks();
    for (const record of records) {
      if (record.deleted) continue;
      const key = record.record_id;
      if (!isSyncV3SettingKey(key)) continue;
      const settingKey = key;
      const timestamps = readSectionTimestamps();
      const localMs = localSettingMs(settingKey, timestamps);
      const clock = clocks[settingKey] ?? 0;
      if (!force && clock > 0 && settingsLocalWins(localMs, clock, deviceId, '')) continue;
      deps.applySection(settingKey, record.payload);
      fallbackValues[settingKey] = record.payload;
      const settledMs = force ? Date.now() : localMs;
      clocks[settingKey] = settledMs;
      save(fallbackValues, clocks);
      // 增量应用恢复比较基线避免回推；覆盖应用对齐到覆盖时刻，保证云端值成为最新。
      const aligned: Record<string, number> = { [settingKey]: settledMs };
      for (const alias of SETTING_ALIASES[settingKey]) aligned[alias] = settledMs;
      writeSectionTimestamps(aligned);
    }
  }

  return {
    domain: 'settings',
    syncDeletes: false,
    normalizeBaseline: false,
    async collect(_baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
      const current = deps.getCanonicalSections();
      const fallbackValues = loadValues();
      const records: Record<string, unknown> = {};
      for (const key of SYNC_V3_SETTING_KEYS) {
        const value = current[key] !== undefined ? current[key] : fallbackValues[key];
        if (value !== undefined) records[key] = value;
      }
      return records;
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      await applySettings(records, false);
    },
    async applyOverwrite(records: SyncV3Record[]): Promise<void> {
      await applySettings(records, true);
    },
  };
}

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function createSyncV3Runtime(deps: SyncV3RuntimeDeps): {
  sync(domains: SyncV3Domain[], options?: SyncV3SyncOptions): Promise<SyncV3SyncResult | null>;
  overwriteUpload(domains: SyncV3Domain[]): Promise<SyncV3SyncResult | null>;
  overwriteDownload(domains: SyncV3Domain[]): Promise<SyncV3SyncResult | null>;
  getEngine(): SyncV3Engine | null;
} {
  let engine: SyncV3Engine | null = null;
  let engineUserId = '';
  const playlistAdapters = createPlaylistsDomainAdapters(deps.playlists);
  const pluginAdapters = createPluginsDomainAdapters(deps.pluginsDeps);
  const favoritesAdapter = createFavoritesV3Adapter(deps.favorites);
  const historyAdapter = createHistoryV3Adapter(deps.history);
  const cloudAdapter = createCloudCredsV3Adapter(deps.cloudCreds);
  const settingsAdapter = createSettingsV3Adapter(deps.settings);

  const adapters: Partial<Record<SyncV3Domain, SyncV3DomainAdapter>> = {
    // playlists 必须先于 playlist_songs，保证曲目落地前元数据/cloudId 已就位
    playlists: playlistAdapters.playlists,
    playlist_songs: playlistAdapters.playlistSongs,
    favorites: favoritesAdapter,
    plugins: pluginAdapters.plugins,
    subscriptions: pluginAdapters.subscriptions,
    settings: settingsAdapter,
    history: historyAdapter,
    cloud_creds: cloudAdapter,
  };

  function getEngine(): SyncV3Engine | null {
    const userId = deps.getUserId();
    if (!userId) return null;
    if (!engine || engineUserId !== userId) {
      engineUserId = userId;
      engine = createSyncV3Engine({
        userId,
        deviceId: deps.deviceId ?? getDeviceId(),
        onConflict: (info) => deps.onConflict?.({ domain: info.mutation.domain, id: info.mutation.id }),
        onInvalid: (mutation) => deps.onLog?.(`syncV3 invalid mutation dropped: ${mutation.domain}/${mutation.id}`),
        onLog: deps.onLog,
      });
    }
    return engine;
  }

  async function sync(
    domains: SyncV3Domain[],
    options?: SyncV3SyncOptions,
  ): Promise<SyncV3SyncResult | null> {
    const currentEngine = getEngine();
    if (!currentEngine) return null;
    return currentEngine.syncDomains(domains, adapters, options);
  }

  async function overwriteUpload(domains: SyncV3Domain[]): Promise<SyncV3SyncResult | null> {
    const currentEngine = getEngine();
    if (!currentEngine) return null;
    return currentEngine.overwriteUpload(domains, adapters);
  }

  async function overwriteDownload(domains: SyncV3Domain[]): Promise<SyncV3SyncResult | null> {
    const currentEngine = getEngine();
    if (!currentEngine) return null;
    return currentEngine.overwriteDownload(domains, adapters);
  }

  return { sync, overwriteUpload, overwriteDownload, getEngine };
}
