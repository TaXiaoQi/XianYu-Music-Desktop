import { computed, ref, type ComputedRef, type Ref } from 'vue';
import type { PluginSource } from '../../types';
import {
  checkPluginUpdate,
  log,
  performPluginUpdate,
  togglePlugin,
  type PluginUpdateCheckResult,
} from '../../services/domain/pluginEngine';
import { useToast } from '../toast';

interface UsePluginBatchActionsOptions {
  plugins: Ref<PluginSource[]>;
  filteredPlugins: ComputedRef<PluginSource[]>;
  refreshPluginList: () => void;
  updateCheckResults: Ref<Map<string, PluginUpdateCheckResult>>;
  /** 打开删除范围弹窗（由删除管理负责后续流程） */
  onRequestDelete: (ids: string[]) => void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 插件列表批量操作：进入/退出选择模式、全选当前搜索结果、
 * 批量检测并更新、批量启用/关闭与批量删除入口。
 */
export function usePluginBatchActions(options: UsePluginBatchActionsOptions) {
  const { plugins, filteredPlugins, refreshPluginList, updateCheckResults, onRequestDelete } = options;
  const { showToast } = useToast();

  const selectionMode = ref(false);
  const selectedPluginIds = ref<Set<string>>(new Set());
  const selectedPlugins = computed(() =>
    plugins.value.filter(p => selectedPluginIds.value.has(p.id)));
  const selectedCount = computed(() => selectedPlugins.value.length);
  const allFilteredSelected = computed(() =>
    filteredPlugins.value.length > 0
    && filteredPlugins.value.every(p => selectedPluginIds.value.has(p.id)));
  const batchUpdating = ref(false);
  const batchToggling = ref(false);

  function enterSelectionMode() {
    selectionMode.value = true;
    selectedPluginIds.value = new Set();
  }

  function exitSelectionMode() {
    selectionMode.value = false;
    selectedPluginIds.value = new Set();
  }

  function togglePluginSelected(plugin: PluginSource) {
    const next = new Set(selectedPluginIds.value);
    if (next.has(plugin.id)) next.delete(plugin.id);
    else next.add(plugin.id);
    selectedPluginIds.value = next;
  }

  // 全选只作用于当前搜索结果，避免搜索状态下误选不可见的插件
  function toggleSelectAll() {
    const next = new Set(selectedPluginIds.value);
    if (allFilteredSelected.value) {
      for (const p of filteredPlugins.value) next.delete(p.id);
    } else {
      for (const p of filteredPlugins.value) next.add(p.id);
    }
    selectedPluginIds.value = next;
  }

  function handleBatchDelete() {
    const ids = selectedPlugins.value.map(p => p.id);
    if (ids.length === 0 || batchUpdating.value) return;
    onRequestDelete(ids);
  }

  async function handleBatchUpdate() {
    const targets = [...selectedPlugins.value];
    if (targets.length === 0 || batchUpdating.value) return;
    batchUpdating.value = true;
    let updated = 0;
    let latest = 0;
    let failed = 0;
    try {
      for (const plugin of targets) {
        try {
          let result = updateCheckResults.value.get(plugin.id);
          if (!result || !result.hasUpdate) {
            result = (await checkPluginUpdate(plugin)) ?? undefined;
          }
          if (!result) {
            failed += 1;
            continue;
          }
          updateCheckResults.value.set(plugin.id, result);
          if (!result.hasUpdate) {
            latest += 1;
            continue;
          }
          const updateResult = await performPluginUpdate(plugin, result);
          if (updateResult.success) {
            updated += 1;
            updateCheckResults.value.delete(plugin.id);
          } else {
            failed += 1;
          }
        } catch (error: unknown) {
          failed += 1;
          log(`[SettingsPlugins] 批量更新失败: ${errorMessage(error)}`);
        }
      }
    } finally {
      batchUpdating.value = false;
    }
    await refreshPluginList();
    const parts = [`已更新 ${updated} 个`];
    if (latest > 0) parts.push(`${latest} 个已是最新`);
    if (failed > 0) parts.push(`${failed} 个失败`);
    showToast(parts.join('，'), failed > 0 ? 'error' : 'success');
  }

  // 一键启用/关闭选中的插件（批量工具栏入口）
  async function handleBatchSetEnabled(enabled: boolean) {
    if (batchToggling.value || batchUpdating.value) return;
    const targets = selectedPlugins.value.filter(p => p.enabled !== enabled);
    if (targets.length === 0) {
      if (selectedCount.value > 0) {
        showToast(enabled ? '选中插件均已启用' : '选中插件均已关闭', 'info');
      }
      return;
    }
    batchToggling.value = true;
    let ok = 0;
    let failed = 0;
    try {
      for (const plugin of targets) {
        try {
          const res = await togglePlugin(plugin.id);
          if (res.success) ok += 1;
          else failed += 1;
        } catch (error: unknown) {
          failed += 1;
          log(`[SettingsPlugins] 批量${enabled ? '启用' : '关闭'}失败: ${errorMessage(error)}`);
        }
      }
    } finally {
      batchToggling.value = false;
    }
    await refreshPluginList();
    const action = enabled ? '启用' : '关闭';
    showToast(
      failed > 0 ? `${action}完成 ${ok} 个，失败 ${failed} 个` : `已${action} ${ok} 个插件`,
      failed > 0 ? 'error' : 'success',
    );
  }

  return {
    selectionMode,
    selectedPluginIds,
    selectedPlugins,
    selectedCount,
    allFilteredSelected,
    batchUpdating,
    batchToggling,
    enterSelectionMode,
    exitSelectionMode,
    togglePluginSelected,
    toggleSelectAll,
    handleBatchDelete,
    handleBatchUpdate,
    handleBatchSetEnabled,
  };
}
