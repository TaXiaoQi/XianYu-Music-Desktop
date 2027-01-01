
import { useCollectionsStore } from '../stores/collections';
import { useLibraryStore } from '../stores/library';
import { useAuthStore } from '../stores/auth';
import {
  createDefaultAppSettings,
  mergeAppSettings,
  useSettingsStore,
} from '../stores/settings/store';
import { writeSectionTimestamps } from '../services/domain/settingsSectionTracker';
import { useStatisticsStore } from '../stores/statistics';
import { useToast } from './toast';
import { showSettingsConflict } from './useSettingsConflict';
import { getAutoSyncScheduler } from '../services/domain/autoSync';
import type { SyncResult } from '../services/domain/playlistSync';
import { ALL_QUALITY_KEYS, type AutoSyncConfig, type QualityKey } from '../types';
import { usePlaybackStore } from '../stores/playback';
import { createPlaylistSyncService } from '../services/domain/sync/playlistSyncService';
import { createPluginSyncFlow } from '../services/domain/sync/pluginSyncService';
import { createSettingsSyncFlow } from '../services/domain/sync/settingsSyncService';
import { createFavoritesSyncFlow } from '../services/domain/sync/favoritesSyncService';
import { createAutoSyncFlow } from '../services/domain/sync/autoSyncService';
import {
  type SyncV3Domain,
  type SyncV3SettingKey,
  type SyncV3SyncOptions,
  type SyncV3SyncResult,
} from '../services/domain/sync/syncV3Client';
import { createSyncV3Runtime } from '../services/domain/sync/syncV3Domains';
import { downloadCloudCredsOnLogin } from '../services/domain/cloudCredsSync';
import {
  downloadHistory,
  mergeHistory,
  uploadHistory,
} from '../services/domain/historySync';
import { getCiyuanxiId } from '../services/domain/playlistSyncSong';
import { errorText } from '../services/tauri/invoke';
import {
  autoSyncStatus,
  autoSyncDelayed,
  lastFavoritesSyncResult,
  lastFavoritesSyncTime,
  lastPluginSyncResult,
  lastPluginSyncTime,
  lastSettingsSyncResult,
  lastSettingsSyncTime,
  lastSyncResult,
  lastSyncTime,
  loginSyncCompleted,
  persistLoginSyncCompleted,
  settingsSyncProgress,
  settingsSyncing,
  syncProgress,
  syncing,
  syncToastBridge,
  syncAbortSignal,
  pluginSyncProgress,
  pluginSyncing,
  favoritesSyncProgress,
  favoritesSyncing,
} from './playlistSyncState';

const LOG = '[usePlaylistSync]';

let autoSyncInitialized = false;
let autoSyncStatusTimer: ReturnType<typeof setTimeout> | null = null;

function logSync(_msg: string, ..._args: unknown[]) {
}

function logSyncError(msg: string, ...args: unknown[]) {
  console.error(`${LOG} ${msg}`, ...args);
}

// ==================== 手动同步进度提示（复用插件导入的底部弹出进度 toast） ====================
// service 层 onProgress/onStep 经 syncToastBridge 推进弹出文案与计数；手动入口
// 由 withSyncToast 挂桥并在 finally 摘除——自动同步不挂桥，静默只写行内状态

function emitSyncProgress(msg: string, pct?: number) {
  syncToastBridge.value?.(msg, pct);
}

/** 任一域的同步在途（手动/自动共用 service 层 syncing 状态）：
 * 同步全局互斥——并发会互踩行内状态，且自动同步的进度消息会灌进手动进度 toast（消息串门） */
function anyDomainSyncing(): boolean {
  return (
    syncing.value ||
    pluginSyncing.value ||
    settingsSyncing.value ||
    favoritesSyncing.value
  );
}

function withSyncToast<TArgs extends unknown[], R>(
  fn: (...args: TArgs) => Promise<R>,
  initialText: string,
): (...args: TArgs) => Promise<R> {
  return async (...args: TArgs) => {
    if (anyDomainSyncing()) {
      useToast().showToast('已有同步任务进行中，请稍候', 'info');
      return undefined as R;
    }
    const controller = new AbortController();
    const toast = useToast().showProgressToast(initialText, {
      cancellable: true,
      onCancel: () => controller.abort(),
    });
    let lastPct = 0;
    syncToastBridge.value = (msg, pct) => {
      if (typeof pct === 'number') lastPct = pct;
      toast.update(msg, lastPct);
    };
    syncAbortSignal.value = controller.signal;
    try {
      return await fn(...args);
    } finally {
      syncToastBridge.value = null;
      syncAbortSignal.value = null;
      toast.close();
    }
  };
}

export function usePlaylistSync() {
  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();
  const authStore = useAuthStore();
  const settingsStore = useSettingsStore();
  const playbackStore = usePlaybackStore();
  const statisticsStore = useStatisticsStore();
  const { showToast } = useToast();

  // 纯登录态判断：未登录时服务层应提示「请先登录」，与互斥区分开
  function isAuthed(): boolean {
    return authStore.isLoggedIn && !!authStore.user?.ciyuanxi_id;
  }

  function canSync(): boolean {
    // 同步全局互斥：任一域在途时拒绝发起新同步（自动周期同步 tick 同样被挡）
    if (anyDomainSyncing()) return false;
    return isAuthed();
  }

  // 手动同步是用户的显式操作，绕过「上传」数据范围开关；开关仅约束自动同步的同步范围。
  let manualUploadBypass = false;
  function withManualUploadBypass<TArgs extends unknown[], T>(fn: (...args: TArgs) => Promise<T>): (...args: TArgs) => Promise<T> {
    return (...args: TArgs) => {
      manualUploadBypass = true;
      return Promise.resolve(fn(...args)).finally(() => {
        manualUploadBypass = false;
      });
    };
  }

  function isUploadEnabled(): boolean {
    return manualUploadBypass || settingsStore.settings.upload.playlists;
  }

  function isPluginUploadEnabled(): boolean {
    return manualUploadBypass || settingsStore.settings.upload.plugins;
  }

  function isSettingsUploadEnabled(): boolean {
    return manualUploadBypass || settingsStore.settings.upload.settings;
  }

  function isFavoritesUploadEnabled(): boolean {
    return manualUploadBypass || settingsStore.settings.upload.favorites;
  }

  function isQualityKey(value: unknown): value is QualityKey {
    return typeof value === 'string' && ALL_QUALITY_KEYS.some((key) => key === value);
  }

  function getCanonicalSections(): Record<string, unknown> {
    const settings = settingsStore.settings;
    return {
      volume: playbackStore.volume,
      playMode: playbackStore.playMode,
      onlineQuality: settings.audio.onlineDefaultQuality,
      libraryMinDurationSeconds: settings.libraryMinDurationSeconds,
      libraryMinFileSizeMb: settings.libraryMinFileSizeMb,
      showLyricsTranslation: settings.lyrics.showTranslation,
      lyricOffsetMs: Math.round(settings.lyricsSyncOffset * 1000),
      streamCacheSizeMB: settings.audio.streamCacheSizeMB,
      showRealQualitySizes: settings.audio.showRealQualitySizes,
    };
  }

  function applySettingSection(key: SyncV3SettingKey, value: unknown): void {
    switch (key) {
      case 'volume':
        if (typeof value === 'number' && Number.isFinite(value)) {
          playbackStore.volume = Math.max(0, Math.min(100, Math.round(value)));
        }
        return;
      case 'playMode':
        if (typeof value === 'number' && Number.isFinite(value)) {
          playbackStore.playMode = Math.max(0, Math.round(value));
        }
        return;
      case 'onlineQuality':
        if (isQualityKey(value)) {
          settingsStore.patchSettings({ audio: { onlineDefaultQuality: value } });
        }
        return;
      case 'libraryMinDurationSeconds':
        if (typeof value === 'number' && Number.isFinite(value)) {
          settingsStore.patchSettings({ libraryMinDurationSeconds: value });
        }
        return;
      case 'libraryMinFileSizeMb':
        if (typeof value === 'number' && Number.isFinite(value)) {
          settingsStore.patchSettings({ libraryMinFileSizeMb: value });
        }
        return;
      case 'showLyricsTranslation':
        if (typeof value === 'boolean') {
          settingsStore.patchSettings({ lyrics: { showTranslation: value } });
        }
        return;
      case 'lyricOffsetMs':
        if (typeof value === 'number' && Number.isFinite(value)) {
          settingsStore.patchSettings({ lyricsSyncOffset: value / 1000 });
        }
        return;
      case 'streamCacheSizeMB':
        if (typeof value === 'number' && Number.isFinite(value)) {
          settingsStore.patchSettings({ audio: { streamCacheSizeMB: value } });
        }
        return;
      case 'showRealQualitySizes':
        if (typeof value === 'boolean') {
          settingsStore.patchSettings({ audio: { showRealQualitySizes: value } });
        }
        return;
      default:
        // 桌面无原生承载字段的 canonical 键由 settings V3 适配器保留回落值
        return;
    }
  }

  const syncV3Runtime = createSyncV3Runtime({
    getUserId: () => getCiyuanxiId(),
    favorites: { collections: collectionsStore, library: libraryStore },
    playlists: { collections: collectionsStore, library: libraryStore },
    pluginsDeps: { getUserId: () => getCiyuanxiId() },
    history: collectionsStore,
    cloudCreds: { getUserId: () => getCiyuanxiId() },
    settings: {
      getUserId: () => getCiyuanxiId(),
      getCanonicalSections,
      applySection: applySettingSection,
    },
    onConflict: info => logSync(`V3 冲突重基：${info.domain}/${info.id}`),
    onLog: msg => logSync(msg),
  });

  function runV3Sync(
    domains: SyncV3Domain[],
  ): (options?: { mode?: SyncV3SyncOptions['mode']; force?: boolean }) => Promise<SyncV3SyncResult | null> {
    return options => syncV3Runtime.sync(domains, options);
  }

  async function syncAllV3(): Promise<SyncV3SyncResult | null> {
    const upload = settingsStore.settings.upload;
    const domains: SyncV3Domain[] = ['cloud_creds', 'history'];
    if (upload.playlists) domains.push('playlists', 'playlist_songs');
    if (upload.plugins) domains.push('plugins', 'subscriptions');
    if (upload.favorites) domains.push('favorites');
    if (upload.settings) domains.push('settings');
    return syncV3Runtime.sync(domains, { mode: 'sync' });
  }

  // 手动覆盖保底（灾备恢复/修复错乱）：统一走 V3 records，不再写旧整包快照。
  async function overwriteByV3(direction: 'upload' | 'download', domains: SyncV3Domain[]): Promise<void> {
    if (!isAuthed()) {
      showToast('请先登录后再同步', 'error');
      return;
    }
    if (!canSync()) {
      showToast('已有同步任务进行中，请稍候', 'info');
      return;
    }
    syncing.value = true;
    syncProgress.value = direction === 'upload' ? '正在按本地覆盖云端...' : '正在按云端覆盖本地...';
    emitSyncProgress(syncProgress.value);
    try {
      const result = direction === 'upload'
        ? await syncV3Runtime.overwriteUpload(domains)
        : await syncV3Runtime.overwriteDownload(domains);
      lastSyncTime.value = Date.now();
      logSync(`overwrite(V3 ${direction}) 完成: pushed=${result?.pushed ?? 0}, pulled=${result?.pulled ?? 0}`);
      showToast(direction === 'upload' ? '已用本地数据覆盖云端' : '已用云端数据覆盖本地', 'success');
    } catch (error) {
      const msg = errorText(error);
      logSyncError(`overwrite(V3 ${direction}) 异常: ${msg}`, error);
      showToast(`覆盖同步失败：${msg}`, 'error');
    } finally {
      syncing.value = false;
      syncProgress.value = '';
    }
  }

  const overwriteUploadV3 = withSyncToast(
    (domains: SyncV3Domain[]) => overwriteByV3('upload', domains),
    '正在覆盖上传...',
  );
  const overwriteDownloadV3 = withSyncToast(
    (domains: SyncV3Domain[]) => overwriteByV3('download', domains),
    '正在覆盖下载...',
  );

  // ==================== 各域服务（业务与 IO 在 services 层，UI 状态经端口写入） ====================

  const { uploadPlaylists, downloadPlaylists, deleteCloudPlaylistLocal } = createPlaylistSyncService({
    collections: collectionsStore,
    library: libraryStore,
    onProgress: msg => { syncProgress.value = msg; emitSyncProgress(msg); },
    getSyncSignal: () => syncAbortSignal.value,
    notify: showToast,
    log: logSync,
    logError: logSyncError,
    runV3Sync: runV3Sync(['playlists', 'playlist_songs']),
  });

  const pluginFlow = createPluginSyncFlow({
    canSync,
    isAuthed,
    isUploadEnabled: isPluginUploadEnabled,
    onProgress: msg => { pluginSyncProgress.value = msg; emitSyncProgress(msg); },
    onStep: (done, total, label) => {
      emitSyncProgress(`正在同步插件 "${label}" (${done}/${total})...`, (done / total) * 100);
    },
    getSyncSignal: () => syncAbortSignal.value,
    notify: showToast,
    setSyncing: v => { pluginSyncing.value = v; },
    setLastResult: result => { lastPluginSyncResult.value = result; },
    setLastTime: time => { lastPluginSyncTime.value = time; },
    log: logSync,
    logError: logSyncError,
    runV3Sync: runV3Sync(['plugins', 'subscriptions']),
  });

  const settingsFlow = createSettingsSyncFlow({
    canSync,
    isAuthed,
    isSettingsUploadEnabled,
    isPlaylistUploadEnabled: isUploadEnabled,
    isPluginUploadEnabled,
    getSettings: () => settingsStore.settings,
    replaceSettings: next => settingsStore.replaceSettings(next),
    mergeWithDefaults: cloudSettings =>
      mergeAppSettings(createDefaultAppSettings(), cloudSettings),
    applySectionTimestamps: timestamps => writeSectionTimestamps(timestamps),
    onProgress: msg => { settingsSyncProgress.value = msg; emitSyncProgress(msg); },
    notify: showToast,
    setSyncing: v => { settingsSyncing.value = v; },
    setLastResult: result => { lastSettingsSyncResult.value = result; },
    setLastTime: time => { lastSettingsSyncTime.value = time; },
    resolveConflict: uploadedAt => showSettingsConflict(uploadedAt),
    uploadPlaylists,
    downloadPlaylists,
    log: logSync,
    logError: logSyncError,
    runV3Sync: runV3Sync(['settings']),
  });

  const favoritesFlow = createFavoritesSyncFlow({
    canSync,
    isAuthed,
    isSelfSyncing: () => favoritesSyncing.value,
    isUploadEnabled: isFavoritesUploadEnabled,
    collections: collectionsStore,
    library: libraryStore,
    onProgress: msg => { favoritesSyncProgress.value = msg; emitSyncProgress(msg); },
    notify: showToast,
    setSyncing: v => { favoritesSyncing.value = v; },
    setLastResult: result => { lastFavoritesSyncResult.value = result; },
    setLastTime: time => { lastFavoritesSyncTime.value = time; },
    log: logSync,
    logError: logSyncError,
    runV3Sync: runV3Sync(['favorites']),
  });

  const { performAutoSync, syncOnLoginSuccess } = createAutoSyncFlow({
    getUploadConfig: () => settingsStore.settings.upload,
    tasks: {
      syncV3: syncAllV3,
      uploadPlaylists,
      downloadPlaylistsOnly: downloadPlaylists,
      // 自动同步传 silent: true 静默执行（结果 toast 仅手动同步弹出）
      uploadPluginsOnly: options => pluginFlow.uploadPluginsOnly(options),
      downloadPluginsOnly: options => pluginFlow.downloadPluginsOnly(options),
      uploadFavoritesOnly: options => favoritesFlow.uploadFavoritesOnly(options),
      uploadSettingsOnly: options => settingsFlow.uploadSettingsOnly(options),
      syncPlaylists: () => syncPlaylists(),
      syncPlugins: pluginFlow.syncPlugins,
      syncFavorites: options => favoritesFlow.syncFavorites(options),
      syncSettings: settingsFlow.syncSettings,
      syncCloudCreds: () => downloadCloudCredsOnLogin(),
      uploadHistoryOnly: async () => {
        const ciyuanxiId = getCiyuanxiId();
        if (!ciyuanxiId) return;
        await uploadHistory(ciyuanxiId, collectionsStore.recentSongs);
      },
      downloadHistoryOnly: async () => {
        const ciyuanxiId = getCiyuanxiId();
        if (!ciyuanxiId) return;
        const cloud = await downloadHistory(ciyuanxiId);
        collectionsStore.setRecentSongs(
          mergeHistory(collectionsStore.recentSongs, cloud),
        );
      },
    },
    statistics: statisticsStore,
    isLoginSyncCompleted: () => loginSyncCompleted.value,
    markLoginSyncCompleted: () => {
      loginSyncCompleted.value = true;
      persistLoginSyncCompleted();
    },
    log: logSync,
    logError: logSyncError,
  });

  // ==================== 歌单同步编排壳（syncing/syncProgress/toast） ====================

  async function syncPlaylists(): Promise<SyncResult> {
    logSync('========== syncPlaylists 开始 ==========');
    if (!isAuthed()) {
      logSyncError('syncPlaylists: 未登录或无弦予号，取消同步');
      showToast('请先登录后再同步', 'error');
      return {
        uploadedPlaylists: 0,
        downloadedPlaylists: 0,
        uploadedSongs: 0,
        downloadedSongs: 0,
        errors: ['未登录'],
      };
    }
    if (!canSync()) {
      // 其他域同步中（互斥）：静默跳过，避免误报「未登录」
      logSync('syncPlaylists: 其他同步进行中，跳过本次');
      return {
        uploadedPlaylists: 0,
        downloadedPlaylists: 0,
        uploadedSongs: 0,
        downloadedSongs: 0,
        errors: [],
      };
    }

    syncing.value = true;
    syncProgress.value = '正在同步歌单...';
    emitSyncProgress('正在同步歌单...');
    lastSyncResult.value = null;

    try {
      let uploadResult: SyncResult = {
        uploadedPlaylists: 0,
        downloadedPlaylists: 0,
        uploadedSongs: 0,
        downloadedSongs: 0,
        errors: [],
      };

      if (isUploadEnabled()) {
        logSync('syncPlaylists: 步骤 1/2 - 开始上传');
        syncProgress.value = '正在上传本地歌单到云端...';
        emitSyncProgress('正在上传本地歌单到云端...');
        uploadResult = await uploadPlaylists();
        logSync('syncPlaylists: 步骤 1/2 - 上传完成', uploadResult);
      } else {
        logSync('syncPlaylists: 步骤 1/2 - 上传未开启，跳过');
      }

      logSync('syncPlaylists: 步骤 2/2 - 开始下载');
      if (syncAbortSignal.value?.aborted) {
        logSync('syncPlaylists: 收到取消信号，跳过下载阶段');
      } else {
        syncProgress.value = '正在从云端拉取歌单...';
        emitSyncProgress('正在从云端拉取歌单...');
        const downloadResult = await downloadPlaylists();
        logSync('syncPlaylists: 步骤 2/2 - 下载完成', downloadResult);

        const combined: SyncResult = {
          uploadedPlaylists: uploadResult.uploadedPlaylists,
          downloadedPlaylists: downloadResult.downloadedPlaylists,
          uploadedSongs: uploadResult.uploadedSongs,
          downloadedSongs: downloadResult.downloadedSongs,
          errors: [...uploadResult.errors, ...downloadResult.errors],
        };

        lastSyncResult.value = combined;
        lastSyncTime.value = Date.now();

        logSync(`syncPlaylists 完成: uploaded=${combined.uploadedPlaylists}歌单/${combined.uploadedSongs}歌, downloaded=${combined.downloadedPlaylists}歌单/${combined.downloadedSongs}歌, errors=${combined.errors.length}`);
        if (combined.errors.length > 0) {
          combined.errors.forEach((err, idx) => logSyncError(`syncPlaylists error[${idx}]: ${err}`));
        }

        if (combined.errors.length > 0) {
          showToast(`歌单同步完成（${combined.errors.length} 个错误）`, 'error');
        } else {
          const parts: string[] = [];
          if (combined.uploadedPlaylists > 0) parts.push(`上传 ${combined.uploadedPlaylists} 个歌单`);
          if (combined.downloadedPlaylists > 0) parts.push(`下载 ${combined.downloadedPlaylists} 个歌单`);
          showToast(parts.length > 0 ? `歌单同步完成：${parts.join('，')}` : '歌单已是最新', 'success');
        }

        logSync('========== syncPlaylists 结束 ==========');
        return combined;
      }
      // 已取消：返回部分上传结果
      lastSyncTime.value = Date.now();
      showToast('歌单同步已取消', 'info');
      logSync('========== syncPlaylists 结束 ==========');
      return {
        uploadedPlaylists: uploadResult.uploadedPlaylists,
        downloadedPlaylists: 0,
        uploadedSongs: uploadResult.uploadedSongs,
        downloadedSongs: 0,
        errors: [],
      };
    } catch (error) {
      const msg = errorText(error);
      logSyncError(`syncPlaylists 异常: ${msg}`, error);
      showToast(`歌单同步失败：${msg}`, 'error');
      return {
        uploadedPlaylists: 0,
        downloadedPlaylists: 0,
        uploadedSongs: 0,
        downloadedSongs: 0,
        errors: [msg],
      };
    } finally {
      logSync('syncPlaylists: finally 块执行, 重置 syncing/syncProgress');
      syncing.value = false;
      syncProgress.value = '';
    }
  }

  // ==================== 自动同步调度挂载 ====================

  function patchAutoSyncConfig(patch: Partial<AutoSyncConfig>) {
    settingsStore.patchSettings({
      autoSync: patch,
    });
    getAutoSyncScheduler().restart();
  }

  function initAutoSync() {
    if (autoSyncInitialized) return;
    autoSyncInitialized = true;

    const scheduler = getAutoSyncScheduler();
    scheduler.init({
      getConfig: () => settingsStore.settings.autoSync,
      updateConfig: (patch) => settingsStore.patchSettings({ autoSync: patch }),
      canSync: () => canSync(),
      onSync: performAutoSync,
      onSyncStart: () => {
        autoSyncStatus.value = '正在自动同步...';
        autoSyncDelayed.value = false;
      },
      onSyncComplete: (success) => {
        autoSyncStatus.value = success ? '自动同步完成' : '自动同步未完成';
        if (autoSyncStatusTimer) {
          clearTimeout(autoSyncStatusTimer);
        }
        autoSyncStatusTimer = setTimeout(() => {
          autoSyncStatus.value = '';
          autoSyncStatusTimer = null;
        }, 5000);
      },
      onDelayed: (delaySeconds, attempt) => {
        autoSyncDelayed.value = true;
        const delayMin = Math.ceil(delaySeconds / 60);
        autoSyncStatus.value = `服务器繁忙，自动延后 ${delayMin} 分钟（第 ${attempt} 次）`;
        showToast(`服务器当前同步用户过多，已自动延后 ${delayMin} 分钟`, 'info');
      },
    });

    if (canSync()) {
      scheduler.start();
    }

    // 变更驱动同步（对齐移动端 SyncTrigger.markDirty + 8s 防抖）：收藏/
    // 歌单/最近播放任一本地变更都在 8s 后触发一次同步，跨端收敛从「等下
    // 个周期」提前到秒级。下载落盘也会短暂触发，空同步无变化即收敛无循环
    collectionsStore.$subscribe(() => {
      getAutoSyncScheduler().triggerSync();
    });
  }

  function checkAutoSync() {
    const scheduler = getAutoSyncScheduler();
    if (settingsStore.settings.autoSync.enabled && canSync()) {
      scheduler.restart();
    } else {
      // 自动同步关闭/未登录也维持心跳（tick 内部门控：关闭时只做听歌统计
      // 快照拉取，未登录时 start 直接不起定时器）
      scheduler.start();
    }
  }

  return {
    syncing,
    syncProgress,
    lastSyncTime,
    lastSyncResult,
    pluginSyncing,
    pluginSyncProgress,
    lastPluginSyncTime,
    lastPluginSyncResult,
    settingsSyncing,
    settingsSyncProgress,
    lastSettingsSyncTime,
    lastSettingsSyncResult,
    favoritesSyncing,
    favoritesSyncProgress,
    lastFavoritesSyncTime,
    lastFavoritesSyncResult,
    autoSyncStatus,
    autoSyncDelayed,
    canSync,
    isUploadEnabled,
    isPluginUploadEnabled,
    isSettingsUploadEnabled,
    isFavoritesUploadEnabled,
    // 手动同步入口统一弹进度 toast（自动同步走 tasks 引用的原函数，不弹）
    syncPlaylists: withSyncToast(syncPlaylists, '正在同步歌单...'),
    syncPlugins: withSyncToast(pluginFlow.syncPlugins, '正在同步插件...'),
    syncSettings: withSyncToast(settingsFlow.syncSettings, '正在同步设置...'),
    syncFavorites: withSyncToast(favoritesFlow.syncFavorites, '正在同步收藏...'),
    overwriteUpload: overwriteUploadV3,
    overwriteDownload: overwriteDownloadV3,
    uploadPluginsOnly: withSyncToast(withManualUploadBypass(pluginFlow.uploadPluginsOnly), '正在同步插件...'),
    downloadPluginsOnly: withSyncToast(pluginFlow.downloadPluginsOnly, '正在恢复插件...'),
    uploadSettingsOnly: withSyncToast(withManualUploadBypass(settingsFlow.uploadSettingsOnly), '正在同步设置...'),
    downloadSettingsOnly: withSyncToast(settingsFlow.downloadSettingsOnly, '正在下载设置...'),
    uploadFavoritesOnly: withSyncToast(withManualUploadBypass(favoritesFlow.uploadFavoritesOnly), '正在上传收藏...'),
    downloadFavoritesOnly: withSyncToast(favoritesFlow.downloadFavoritesOnly, '正在下载收藏...'),
    uploadPlaylists,
    downloadPlaylists,
    deleteCloudPlaylistLocal,
    initAutoSync,
    checkAutoSync,
    patchAutoSyncConfig,
    performAutoSync,
    syncOnLoginSuccess,
  };
}
