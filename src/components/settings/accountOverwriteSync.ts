import { computed, ref } from 'vue';
import type { usePlaylistSync } from '../../composables/usePlaylistSync';
import { useCollectionsStore } from '../../stores/collections';
import { useLibraryStore } from '../../stores/library';
import { signedRequest } from '../../services/auth/authService';
import { fileSyncDownload } from '../../services/domain/playlistSync';
import { getCiyuanxiId } from '../../services/domain/playlistSyncSong';
import { downloadFavorites } from '../../services/domain/favoritesSync';
import {
  getStoredPlugins,
  getSubscriptions,
  loadPlugins,
} from '../../services/domain/pluginEngine';
import { errorText } from '../../services/tauri/invoke';

type PlaylistSync = ReturnType<typeof usePlaylistSync>;

// ==================== 手动覆盖同步：确认弹窗 ====================
// 手动按钮=强制覆盖（上传覆盖云端/下载覆盖本地），自动同步仍走对比合并。
export type OverwriteAction =
  | 'playlist-upload' | 'playlist-download'
  | 'plugin-upload' | 'plugin-download'
  | 'settings-upload' | 'settings-download'
  | 'favorites-upload' | 'favorites-download';

export const OVERWRITE_CONFIRM_TEXT: Record<OverwriteAction, { title: string; message: string }> = {
  'playlist-upload': { title: '覆盖上传歌单', message: '将用本地歌单全量覆盖云端，云端多出的歌单会被移除，操作不可逆，确定继续吗？' },
  'playlist-download': { title: '覆盖下载歌单', message: '将用云端歌单全量覆盖本地，本地多出的歌单会被移除，操作不可逆，确定继续吗？' },
  'plugin-upload': { title: '覆盖上传插件', message: '将用本地插件全量覆盖云端，云端多出的插件与订阅会被移除，操作不可逆，确定继续吗？' },
  'plugin-download': { title: '覆盖下载插件', message: '将清空本地插件与订阅，并按云端内容重新安装，操作不可逆，确定继续吗？' },
  'settings-upload': { title: '覆盖上传设置', message: '将用本地设置覆盖云端设置，操作不可逆，确定继续吗？' },
  'settings-download': { title: '覆盖下载设置', message: '将用云端设置覆盖本地设置，操作不可逆，确定继续吗？' },
  'favorites-upload': { title: '覆盖上传收藏', message: '将用本地收藏全量覆盖云端，云端多出的收藏会被移除，操作不可逆，确定继续吗？' },
  'favorites-download': { title: '覆盖下载收藏', message: '将用云端收藏全量覆盖本地，本地多出的收藏会被移除，操作不可逆，确定继续吗？' },
};

// ==================== 手动覆盖同步：云端 vs 本地数量对比 ====================
// 与移动端 account_settings_page 对齐：弹窗内异步取双端数量做直观对比，
// 覆盖源数量全为 0 时红字警告，避免云端空数据误覆盖本地（设置域无数值语义不对比）
interface OverwriteStatRow {
  label: string;
  unit: string;
  cloud: number;
  local: number;
}

const OVERWRITE_STAT_ACTIONS = new Set<OverwriteAction>([
  'playlist-upload', 'playlist-download',
  'plugin-upload', 'plugin-download',
  'favorites-upload', 'favorites-download',
]);

/** 数量明细："3 个歌单、120 首歌曲" */
function statDetail(rows: OverwriteStatRow[], cloudSide: boolean): string {
  return rows.map(r => `${cloudSide ? r.cloud : r.local} ${r.unit}${r.label}`).join('、');
}

/**
 * 手动覆盖同步流程：确认弹窗、双端数量对比取数、确认后按动作分发。
 */
export function useAccountOverwriteSync(playlistSync: PlaylistSync) {
  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();

  const showOverwriteConfirm = ref(false);
  const pendingOverwriteAction = ref<OverwriteAction | null>(null);
  const overwriteStatsLoading = ref(false);
  const overwriteStats = ref<{ rows: OverwriteStatRow[]; error?: string } | null>(null);

  const overwriteSourceIsCloud = computed(
    () => pendingOverwriteAction.value?.endsWith('download') ?? false,
  );

  /** 弹窗正文：取数成功后用「将用云端 N…覆盖本地 M…」带数量的动态描述，
   * 替换静态文案；取数失败（rows 为空）回退静态文案 */
  const overwriteMessage = computed(() => {
    const action = pendingOverwriteAction.value;
    if (!action) return '';
    const rows = overwriteStats.value?.rows ?? [];
    if (rows.length === 0 || !OVERWRITE_STAT_ACTIONS.has(action)) {
      return OVERWRITE_CONFIRM_TEXT[action].message;
    }
    const source = overwriteSourceIsCloud.value
      ? `云端 ${statDetail(rows, true)}`
      : `本地 ${statDetail(rows, false)}`;
    const target = overwriteSourceIsCloud.value
      ? `本地 ${statDetail(rows, false)}`
      : `云端 ${statDetail(rows, true)}`;
    return `将用${source}覆盖${target}，操作不可逆，确定继续吗？`;
  });

  /** 本地歌单歌曲数：与上传收集口径一致（songs 元数据 ∪ songPaths∩曲库） */
  function countLocalPlaylistSongs(): number {
    const byPath = new Map(libraryStore.songList.map(s => [s.path, s]));
    let total = 0;
    for (const pl of collectionsStore.playlists) {
      const seen = new Set<string>();
      for (const s of pl.songs ?? []) seen.add(s.path);
      for (const p of pl.songPaths) if (byPath.has(p)) seen.add(p);
      total += seen.size;
    }
    return total;
  }

  async function fetchOverwriteStats(action: OverwriteAction): Promise<OverwriteStatRow[]> {
    const ciyuanxiId = getCiyuanxiId();
    if (!ciyuanxiId) throw new Error('未登录或未获取到弦予号');
    if (action.startsWith('playlist')) {
      const data = await fileSyncDownload(ciyuanxiId);
      const cloudPls = data?.playlists ?? [];
      return [
        {
          label: '歌单', unit: '个',
          cloud: cloudPls.length,
          local: collectionsStore.playlists.length,
        },
        {
          label: '歌曲', unit: '首',
          cloud: cloudPls.reduce((n, pl) => n + (pl.songs?.length ?? 0), 0),
          local: countLocalPlaylistSongs(),
        },
      ];
    }
    if (action.startsWith('favorites')) {
      const cloudSongs = await downloadFavorites(ciyuanxiId);
      return [{
        label: '歌曲', unit: '首',
        cloud: cloudSongs.length,
        local: collectionsStore.favoritePaths.length,
      }];
    }
    // 插件：云端只读快照（plugin_sync_download 无副作用），本地需先载入插件引擎
    await loadPlugins();
    const snapshot = await signedRequest<{ plugins?: unknown[]; subscriptions?: unknown[] }>(
      'plugin_sync_download',
      { user_id: ciyuanxiId },
    );
    return [
      {
        label: '插件', unit: '个',
        cloud: (snapshot?.plugins ?? []).length,
        local: getStoredPlugins().filter(p => !p.isBuiltin).length,
      },
      {
        label: '订阅', unit: '条',
        cloud: (snapshot?.subscriptions ?? []).length,
        local: getSubscriptions().length,
      },
    ];
  }

  function requestOverwrite(action: OverwriteAction) {
    pendingOverwriteAction.value = action;
    showOverwriteConfirm.value = true;
    if (!OVERWRITE_STAT_ACTIONS.has(action)) {
      overwriteStats.value = null;
      overwriteStatsLoading.value = false;
      return;
    }
    // 秒开弹窗，取数期间显示 loading；失败仅提示不阻断（覆盖动作自身失败会安全退出）
    overwriteStatsLoading.value = true;
    overwriteStats.value = null;
    fetchOverwriteStats(action)
      .then(rows => {
        overwriteStats.value = { rows };
      })
      .catch((err: unknown) => {
        const msg = errorText(err);
        overwriteStats.value = { rows: [], error: msg };
      })
      .finally(() => {
        overwriteStatsLoading.value = false;
      });
  }

  function confirmOverwrite() {
    const action = pendingOverwriteAction.value;
    showOverwriteConfirm.value = false;
    pendingOverwriteAction.value = null;
    if (!action) return;
    switch (action) {
      case 'playlist-upload':
        void playlistSync.overwriteUpload(['playlists', 'playlist_songs']);
        break;
      case 'playlist-download':
        void playlistSync.overwriteDownload(['playlists', 'playlist_songs']);
        break;
      case 'plugin-upload':
        void playlistSync.overwriteUpload(['plugins', 'subscriptions']);
        break;
      case 'plugin-download':
        void playlistSync.overwriteDownload(['plugins', 'subscriptions']);
        break;
      case 'settings-upload':
        void playlistSync.overwriteUpload(['settings']);
        break;
      case 'settings-download':
        void playlistSync.overwriteDownload(['settings']);
        break;
      case 'favorites-upload':
        void playlistSync.overwriteUpload(['favorites']);
        break;
      case 'favorites-download':
        void playlistSync.overwriteDownload(['favorites']);
        break;
    }
  }

  return {
    showOverwriteConfirm,
    pendingOverwriteAction,
    overwriteStatsLoading,
    overwriteStats,
    overwriteMessage,
    requestOverwrite,
    confirmOverwrite,
  };
}
