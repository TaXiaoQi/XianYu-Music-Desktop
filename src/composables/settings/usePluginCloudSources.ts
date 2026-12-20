import { computed, onUnmounted, ref, watch, type ComputedRef, type Ref } from 'vue';
import type { PluginSource } from '../../types';
import { useSettings } from '../../features/settings/useSettings';
import { cloudProviders } from '../../services/cloud/cloudRegistry';
import { CloudCredentialsStore } from '../../services/cloud/cloudCredentialsStore';
import { log } from '../../services/domain/pluginEngine';
import { errorText } from '../../services/tauri/invoke';
import { useToast } from '../toast';
import type { SortableSourceRow } from './usePluginDragSort';

interface UsePluginCloudSourcesOptions {
  /** 已安装插件按搜索过滤后的列表 */
  filteredPlugins: ComputedRef<PluginSource[]>;
  searchQuery: Ref<string>;
}

/**
 * 网盘伪音源行（每个已绑定网盘一条，支持开关/排序/解绑）：
 * 账号数量统计、排序位草稿、与插件列表合并展示，以及删除确认流程。
 */
export function usePluginCloudSources(options: UsePluginCloudSourcesOptions) {
  const { filteredPlugins, searchQuery } = options;
  const { settings, patchSettings } = useSettings();
  const { showToast } = useToast();

  const cloudAccountCounts = ref<Record<string, number>>({});
  // 拖拽中各网盘的排序位草稿（前方插件数），落手时持久化
  const cloudSortIndexDrafts = ref<Record<string, number | null>>({});
  let unsubCloudCreds: (() => void) | null = null;

  async function refreshCloudAccountCounts() {
    const counts: Record<string, number> = {};
    for (const p of cloudProviders) {
      try {
        counts[p.id] = (await CloudCredentialsStore.instance.accountsFor(p.id)).length;
      } catch { counts[p.id] = 0; /* 单个网盘查询失败不影响其余 */ }
    }
    cloudAccountCounts.value = counts;
    cloudSortIndexDrafts.value = { ...cloudSortIndexDrafts.value };
  }

  // 设置里的网盘排序位变化（如换设备同步）时同步草稿
  watch(() => settings.value.plugins.cloudSources, (overrides) => {
    const next: Record<string, number | null> = { ...cloudSortIndexDrafts.value };
    for (const pid of Object.keys(overrides)) {
      next[pid] = overrides[pid]?.sortIndex ?? null;
    }
    cloudSortIndexDrafts.value = next;
  }, { deep: true });

  const cloudNameFor = (providerId: string) =>
    cloudProviders.find((p) => p.id === providerId)?.displayName ?? providerId;
  const cloudEnabledFor = (providerId: string) =>
    settings.value.plugins.cloudSources[providerId]?.enabled !== false;
  const cloudDescriptionFor = (providerId: string) => {
    if (!cloudEnabledFor(providerId)) return '已关闭，搜索不再拉取该网盘';
    const n = cloudAccountCounts.value[providerId] ?? 0;
    return n > 0 ? `已绑定 ${n} 个账号` : '未绑定账号';
  };

  function toggleCloudSource(providerId: string) {
    patchSettings({
      plugins: {
        cloudSources: {
          [providerId]: {
            enabled: !cloudEnabledFor(providerId),
            sortIndex: cloudSortIndexDrafts.value[providerId] ?? null,
          },
        },
      },
    });
  }

  function persistCloudSortIndexes(indexes: Record<string, number | null>) {
    const overrides: Record<string, { enabled: boolean; sortIndex: number | null }> = {};
    for (const [pid, idx] of Object.entries(indexes)) {
      overrides[pid] = { enabled: cloudEnabledFor(pid), sortIndex: idx };
    }
    if (Object.keys(overrides).length === 0) return;
    patchSettings({ plugins: { cloudSources: overrides } });
  }

  /**
   * 展示行 = 已安装插件 + 已绑定网盘的伪音源行。
   * 网盘行按排序位草稿（前方插件数）插入到对应插件之后；搜索过滤时只显示插件行（与拖拽禁用一致）。
   */
  const displayRows = computed<SortableSourceRow[]>(() => {
    const rows: SortableSourceRow[] = filteredPlugins.value.map((p) => ({ key: p.id, plugin: p }));
    if (searchQuery.value.trim()) return rows;
    const cloudRows: SortableSourceRow[] = cloudProviders
      .filter((p) => (cloudAccountCounts.value[p.id] ?? 0) > 0)
      .map((p) => ({ key: `cloud:${p.id}`, cloud: { providerId: p.id } }));
    // cloud 插在第一个 sortOrder >= idx 的插件之前；null=末尾；同位保持注册顺序
    cloudRows.sort((a, b) => {
      const ia = cloudSortIndexDrafts.value[a.cloud!.providerId] ?? Number.MAX_SAFE_INTEGER;
      const ib = cloudSortIndexDrafts.value[b.cloud!.providerId] ?? Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
    let ci = 0;
    const merged: SortableSourceRow[] = [];
    for (const row of rows) {
      const pIdx = row.plugin?.sortOrder ?? 0;
      while (ci < cloudRows.length) {
        const cIdx = cloudSortIndexDrafts.value[cloudRows[ci].cloud!.providerId];
        if (cIdx == null || cIdx > pIdx) break;
        merged.push(cloudRows[ci++]);
      }
      merged.push(row);
    }
    while (ci < cloudRows.length) merged.push(cloudRows[ci++]);
    return merged;
  });

  // ==================== 删除网盘音源（同时解绑该网盘已绑定账号） ====================
  const pendingCloudProviderId = ref<string | null>(null);
  const pendingCloudName = computed(() =>
    pendingCloudProviderId.value ? cloudNameFor(pendingCloudProviderId.value) : '');
  const pendingCloudAccountCount = computed(() =>
    pendingCloudProviderId.value ? (cloudAccountCounts.value[pendingCloudProviderId.value] ?? 0) : 0);

  function requestRemoveCloudSource(providerId: string) {
    pendingCloudProviderId.value = providerId;
  }

  function cancelRemoveCloudSource() {
    pendingCloudProviderId.value = null;
  }

  async function confirmRemoveCloudSource() {
    const providerId = pendingCloudProviderId.value;
    if (!providerId) return;
    pendingCloudProviderId.value = null;
    try {
      const accounts = await CloudCredentialsStore.instance.accountsFor(providerId);
      for (const account of accounts) {
        await CloudCredentialsStore.instance.removeAccount(providerId, account.accountId);
      }
      showToast(`已删除「${cloudNameFor(providerId)}」音源并解绑 ${accounts.length} 个账号`);
      await refreshCloudAccountCounts();
    } catch (err) {
      log(`[SettingsPlugins] 解绑网盘账号失败: ${errorText(err)}`);
      showToast('删除失败，请重试');
    }
  }

  /** 组件挂载后启动：拉取各网盘账号数并订阅凭据变更 */
  function startCloudAccountSync() {
    void refreshCloudAccountCounts();
    unsubCloudCreds = CloudCredentialsStore.instance.subscribe(() => {
      void refreshCloudAccountCounts();
    });
  }

  onUnmounted(() => {
    unsubCloudCreds?.();
    unsubCloudCreds = null;
  });

  return {
    cloudAccountCounts,
    cloudSortIndexDrafts,
    refreshCloudAccountCounts,
    cloudNameFor,
    cloudEnabledFor,
    cloudDescriptionFor,
    toggleCloudSource,
    persistCloudSortIndexes,
    displayRows,
    pendingCloudProviderId,
    pendingCloudName,
    pendingCloudAccountCount,
    requestRemoveCloudSource,
    cancelRemoveCloudSource,
    confirmRemoveCloudSource,
    startCloudAccountSync,
  };
}
