import { computed } from 'vue';
import { usePlaylistSync } from '../../composables/usePlaylistSync';
import { useToast } from '../../composables/toast';
import { useSettingsStore } from '../../features/settings/store';

type PlaylistSync = ReturnType<typeof usePlaylistSync>;

const pad = (n: number) => n.toString().padStart(2, '0');

const formatDateTime = (timestamp: number) => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/**
 * 账号页同步状态展示与自动同步配置。
 * 将各同步域的时间/摘要/错误格式化，以及自动同步开关与间隔输入的处理集中在此。
 */
export function useAccountSyncStatus(playlistSync: PlaylistSync) {
  const settingsStore = useSettingsStore();
  const { showToast } = useToast();

  const formattedLastSync = computed(() => {
    if (!playlistSync.lastSyncTime.value) return null;
    return formatDateTime(playlistSync.lastSyncTime.value);
  });
  const syncSummary = computed(() => {
    const r = playlistSync.lastSyncResult.value;
    if (!r) return null;
    const parts: string[] = [];
    if (r.uploadedPlaylists > 0) parts.push(`上传 ${r.uploadedPlaylists} 个歌单`);
    if (r.downloadedPlaylists > 0) parts.push(`下载 ${r.downloadedPlaylists} 个歌单`);
    if (r.uploadedSongs > 0) parts.push(`${r.uploadedSongs} 首歌曲`);
    if (r.downloadedSongs > 0) parts.push(`${r.downloadedSongs} 首歌曲`);
    if (r.errors.length > 0) parts.push(`${r.errors.length} 个错误`);
    return parts.length > 0 ? parts.join('，') : '无变更';
  });
  const syncErrors = computed(() => {
    const r = playlistSync.lastSyncResult.value;
    if (!r || r.errors.length === 0) return [];
    return r.errors;
  });
  const formattedLastPluginSync = computed(() => {
    if (!playlistSync.lastPluginSyncTime.value) return null;
    return formatDateTime(playlistSync.lastPluginSyncTime.value);
  });
  const pluginSyncSummary = computed(() => {
    const r = playlistSync.lastPluginSyncResult.value;
    if (!r) return null;
    const parts: string[] = [];
    if (r.uploadedPlugins > 0) parts.push(`上传 ${r.uploadedPlugins} 个插件`);
    if (r.downloadedPlugins > 0) parts.push(`恢复 ${r.downloadedPlugins} 个插件`);
    if (r.errors.length > 0) parts.push(`${r.errors.length} 个错误`);
    return parts.length > 0 ? parts.join('，') : '无变更';
  });
  const pluginSyncErrors = computed(() => {
    const r = playlistSync.lastPluginSyncResult.value;
    if (!r || r.errors.length === 0) return [];
    return r.errors;
  });
  const formattedLastSettingsSync = computed(() => {
    if (!playlistSync.lastSettingsSyncTime.value) return null;
    return formatDateTime(playlistSync.lastSettingsSyncTime.value);
  });
  const settingsSyncSummary = computed(() => {
    const r = playlistSync.lastSettingsSyncResult.value;
    if (!r) return null;
    const parts: string[] = [];
    if (r.uploaded) parts.push('已上传');
    if (r.downloaded) parts.push('已下载');
    if (r.errors.length > 0) parts.push(`${r.errors.length} 个错误`);
    return parts.length > 0 ? parts.join('，') : '无变更';
  });
  const settingsSyncErrors = computed(() => {
    const r = playlistSync.lastSettingsSyncResult.value;
    if (!r || r.errors.length === 0) return [];
    return r.errors;
  });
  const formattedLastFavoritesSync = computed(() => {
    if (!playlistSync.lastFavoritesSyncTime.value) return null;
    return formatDateTime(playlistSync.lastFavoritesSyncTime.value);
  });
  const favoritesSyncSummary = computed(() => {
    const r = playlistSync.lastFavoritesSyncResult.value;
    if (!r) return null;
    const parts: string[] = [];
    if (r.uploadedSongs > 0) parts.push(`上传 ${r.uploadedSongs} 首`);
    if (r.downloadedSongs > 0) parts.push(`下载 ${r.downloadedSongs} 首`);
    if (r.errors.length > 0) parts.push(`${r.errors.length} 个错误`);
    return parts.length > 0 ? parts.join('，') : '无变更';
  });
  const favoritesSyncErrors = computed(() => {
    const r = playlistSync.lastFavoritesSyncResult.value;
    if (!r || r.errors.length === 0) return [];
    return r.errors;
  });

  const nextSyncTimeDisplay = computed(() => {
    const nextSyncAt = settingsStore.settings.autoSync.nextSyncAt;
    if (!nextSyncAt || nextSyncAt <= 0) return null;
    const date = new Date(nextSyncAt);
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  });

  const uploadItems: Array<{ key: keyof typeof settingsStore.settings.upload; label: string; desc: string }> = [
    { key: 'playlists', label: '歌单', desc: '自动同步本地创建与编辑的歌单' },
    { key: 'favorites', label: '收藏', desc: '自动同步我的收藏歌曲' },
    { key: 'plugins', label: '插件', desc: '自动同步已安装的插件配置' },
    { key: 'settings', label: '本地设置', desc: '自动同步播放设置、歌词设置、快捷键等偏好配置' },
  ];

  function toggleUpload(key: keyof typeof settingsStore.settings.upload) {
    settingsStore.patchSettings({
      upload: {
        ...settingsStore.settings.upload,
        [key]: !settingsStore.settings.upload[key],
      },
    });
  }

  function toggleAutoSync() {
    const enabled = !settingsStore.settings.autoSync.enabled;
    playlistSync.patchAutoSyncConfig({ enabled });
    if (enabled) {
      showToast('自动同步已开启', 'success');
    } else {
      showToast('自动同步已关闭', 'info');
    }
  }

  function updateAutoSyncIntervalSeconds(event: Event) {
    const target = event.target as HTMLInputElement;
    const hours = Math.max(0, Math.min(168, Math.round(parseFloat(target.value) || 0)));
    if (hours === 0) {
      showToast('同步间隔不能为 0，已自动设为 1 小时', 'info');
      playlistSync.patchAutoSyncConfig({ syncIntervalSeconds: 3600 });
      target.value = '1';
      return;
    }
    target.value = String(hours);
    playlistSync.patchAutoSyncConfig({ syncIntervalSeconds: hours * 3600 });
  }

  function updateAutoSyncMaxDelay(event: Event) {
    const target = event.target as HTMLInputElement;
    const value = Math.max(1, Math.min(720, Math.round(parseFloat(target.value) || 1)));
    target.value = String(value);
    playlistSync.patchAutoSyncConfig({ maxDelayMinutes: value });
  }

  return {
    formattedLastSync,
    syncSummary,
    syncErrors,
    formattedLastPluginSync,
    pluginSyncSummary,
    pluginSyncErrors,
    formattedLastSettingsSync,
    settingsSyncSummary,
    settingsSyncErrors,
    formattedLastFavoritesSync,
    favoritesSyncSummary,
    favoritesSyncErrors,
    nextSyncTimeDisplay,
    uploadItems,
    toggleUpload,
    toggleAutoSync,
    updateAutoSyncIntervalSeconds,
    updateAutoSyncMaxDelay,
  };
}
