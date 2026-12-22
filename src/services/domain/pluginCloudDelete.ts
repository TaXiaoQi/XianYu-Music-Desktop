// 云端删除插件（从 pluginSync 拆出，打破 pluginEngineStore ↔ pluginSync 动态循环依赖）。
import { signedRequest } from '../auth/authService';
import { errorText } from '../tauri/invoke';
import { getCiyuanxiId } from './playlistSyncSong';
import { removeDownloadSkipIds, removeSyncedPluginIds } from './pluginSyncState';

export async function deleteCloudPlugins(
    pluginIds: string[],
): Promise<boolean> {
    if (pluginIds.length === 0) return true;
    const ciyuanxiId = getCiyuanxiId();
    if (!ciyuanxiId) {
        console.error('[PluginSync] deleteCloudPlugins: 未获取到弦予 ID');
        return false;
    }
    try {
        await signedRequest<{ deleted: number; plugin_count: number }>(
            "plugin_sync_delete",
            { user_id: ciyuanxiId, plugin_ids: pluginIds },
            { fetchTimeoutMs: 55_000, timeoutMs: 60_000 },
        );
        removeSyncedPluginIds(pluginIds);
        removeDownloadSkipIds(pluginIds);
        return true;
    } catch (e) {
        console.error('[PluginSync] deleteCloudPlugins: 云端删除失败:', errorText(e));
        return false;
    }
}
