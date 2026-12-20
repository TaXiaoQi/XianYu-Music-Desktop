import { computed, ref, type Ref } from 'vue';
import type { PluginSource } from '../../types';
import {
  removePluginSource,
  togglePlugin,
} from '../../services/domain/pluginEngine';
import { getCiyuanxiId } from '../../services/domain/playlistSync';
import { deleteCloudPlugins } from '../../services/domain/pluginSync';
import {
  addDownloadSkipIds,
  addUploadSkipIds,
  getSyncedPluginIds,
  isPluginSynced,
} from '../../services/domain/pluginSyncState';
import { useToast } from '../toast';
import type { SyncDeleteScope } from '../../components/overlays/SyncDeleteScopeModal.vue';

interface UsePluginRemovalOptions {
  plugins: Ref<PluginSource[]>;
  refreshPluginList: () => void;
  selectionMode: Ref<boolean>;
  exitSelectionMode: () => void;
}

/**
 * 插件卸载/删除与启停：
 * 单插件卸载、全部卸载、同步删除范围（仅云端/本机/全部）选择弹窗，以及插件详情弹窗状态。
 */
export function usePluginRemoval(options: UsePluginRemovalOptions) {
  const { plugins, refreshPluginList, selectionMode, exitSelectionMode } = options;
  const { showToast } = useToast();

  const showUninstallAllConfirm = ref(false);
  const showPluginDeleteScope = ref(false);
  const pluginDeleteScopeIds = ref<string[]>([]);
  const pluginScopeCanDeleteCloud = computed(() =>
    pluginDeleteScopeIds.value.some(id => getSyncedPluginIds().has(id)),
  );

  function openDeleteScope(ids: string[]) {
    pluginDeleteScopeIds.value = ids;
    showPluginDeleteScope.value = true;
  }

  function cancelDeleteScope() {
    showPluginDeleteScope.value = false;
  }

  function handleUninstallAll() {
    if (plugins.value.length === 0) return;
    if (getCiyuanxiId() && plugins.value.some(p => isPluginSynced(p.id))) {
      openDeleteScope(plugins.value.map(p => p.id));
      return;
    }
    showUninstallAllConfirm.value = true;
  }

  function confirmUninstallAll() {
    for (const p of [...plugins.value]) {
      removePluginSource(p.id);
    }
    refreshPluginList();
    showUninstallAllConfirm.value = false;
    showToast('已卸载全部插件', 'success');
  }

  function handleUninstallPlugin(plugin: PluginSource) {
    openDeleteScope([plugin.id]);
  }

  async function confirmPluginDeleteScope(scope: SyncDeleteScope) {
    const ids = [...pluginDeleteScopeIds.value];
    showPluginDeleteScope.value = false;
    pluginDeleteScopeIds.value = [];
    if (selectionMode.value) exitSelectionMode();
    if (ids.length === 0) return;
    const syncedIds = ids.filter(id => getSyncedPluginIds().has(id));

    if (scope === 'cloud') {
      if (syncedIds.length > 0) {
        const ok = await deleteCloudPlugins(syncedIds);
        if (!ok) {
          showToast('云端删除失败，请检查网络后重试', 'error');
          return;
        }
        addUploadSkipIds(syncedIds);
        showToast(`已从云端移除 ${syncedIds.length} 个插件，本机保留`, 'success');
      }
      return;
    }

    if (scope === 'all') {
      if (syncedIds.length > 0) {
        const ok = await deleteCloudPlugins(syncedIds);
        if (!ok) showToast('云端删除失败，其他设备可能仍会同步到该插件', 'error');
      }
      for (const id of ids) {
        removePluginSource(id);
      }
      refreshPluginList();
      showToast(`已删除 ${ids.length} 个插件`, 'success');
      return;
    }

    for (const id of ids) {
      removePluginSource(id);
    }
    // 墓碑只记已同步到云端的插件：未上云插件若也记 downloadSkip，
    // 会把该 id 永久挡在云端下载之外，无法再通过同步恢复
    if (syncedIds.length > 0) {
      addDownloadSkipIds(syncedIds);
    }
    refreshPluginList();
    showToast(`已从本机删除 ${ids.length} 个插件（云端保留）`, 'success');
  }

  async function handleTogglePlugin(plugin: PluginSource) {
    const result = await togglePlugin(plugin.id);
    if (result.success) {
      refreshPluginList();
      showToast(`${result.enabled ? '已启用' : '已禁用'} ${plugin.name}`, 'success');
    } else {
      showToast(result.message || '操作失败', 'error');
    }
  }

  // ==================== 插件详情弹窗 ====================
  const detailPlugin = ref<PluginSource | null>(null);

  function openPluginDetail(plugin: PluginSource) {
    detailPlugin.value = plugin;
  }

  return {
    showUninstallAllConfirm,
    showPluginDeleteScope,
    pluginDeleteScopeIds,
    pluginScopeCanDeleteCloud,
    openDeleteScope,
    cancelDeleteScope,
    handleUninstallAll,
    confirmUninstallAll,
    handleUninstallPlugin,
    confirmPluginDeleteScope,
    handleTogglePlugin,
    detailPlugin,
    openPluginDetail,
  };
}
