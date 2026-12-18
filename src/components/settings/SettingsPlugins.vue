<script setup lang="ts">
import { computed, defineAsyncComponent, provide, ref, watch, onMounted, onUnmounted } from 'vue';
import { Puzzle, Trash2, RefreshCw, Search, PackageOpen, Globe, Link2, FileCode2, Power, PowerOff, ListChecks } from 'lucide-vue-next';
import { useToast } from '../../composables/toast';
import type { PluginSource } from '../../types';
import { getStoredPlugins, loadPlugins, removePluginSource, togglePlugin, log, pluginsVersion, checkPluginUpdate, performPluginUpdate } from '../../services/domain/pluginEngine';
import { pluginApi } from '../../services/tauri/pluginApi';
import { useSettings } from '../../features/settings/useSettings';
import { cloudProviders } from '../../services/cloud/cloudRegistry';
import { CloudCredentialsStore } from '../../services/cloud/cloudCredentialsStore';
import SettingHint, { SETTING_HINT_Z_INDEX } from './SettingHint.vue';
import { getCiyuanxiId } from '../../services/domain/playlistSync';
import { deleteCloudPlugins } from '../../services/domain/pluginSync';
import { getSyncedPluginIds, isPluginSynced, addDownloadSkipIds, addUploadSkipIds } from '../../services/domain/pluginSyncState';
import type { SyncDeleteScope } from '../overlays/SyncDeleteScopeModal.vue';
import { usePluginList } from '../../composables/settings/usePluginList';
import { usePluginBadges } from '../../composables/settings/usePluginBadges';
import { usePluginDragSort, type SortableSourceRow } from '../../composables/settings/usePluginDragSort';
import { usePluginInstall, PluginInstallCancelled } from '../../composables/settings/usePluginInstall';
import { usePluginSubscriptions } from '../../composables/settings/usePluginSubscriptions';
import { usePluginUpdates } from '../../composables/settings/usePluginUpdates';
import PluginLocalInstallPanel from './plugins/PluginLocalInstallPanel.vue';
import PluginUrlInstallPanel from './plugins/PluginUrlInstallPanel.vue';
import PluginSubscriptionPanel from './plugins/PluginSubscriptionPanel.vue';
import PluginCard from './plugins/PluginCard.vue';
import CloudSourceCard from './plugins/CloudSourceCard.vue';
import SortableRow from './plugins/SortableRow.vue';
import PluginDetailDialog from './plugins/PluginDetailDialog.vue';
import PluginConfirmDialog from './plugins/PluginConfirmDialog.vue';
import { errorText } from '../../services/tauri/invoke';

const SyncDeleteScopeModal = defineAsyncComponent(() => import('../overlays/SyncDeleteScopeModal.vue'));

/** WebView fetch 的 body 下载超时：对齐移动端 bodyTimeout（60s） */
const BODY_DOWNLOAD_TIMEOUT_MS = 60_000;

/**
 * 取远程脚本文本。
 *
 * 优先走 Rust 原生请求：WebView 的 fetch 受同源策略约束，而不少音源站点只在错误响应上
 * 带 CORS 头（正常的 200 反而不带），浏览器侧必然被拦；原生请求还会带上统一 UA，避免被
 * 站点按 UA 拦截（移动端同类问题即由「改用带头的原生请求」解决）。启用网络代理时也只有
 * Rust 的网络栈走代理，浏览器 fetch 不受代理覆盖。
 * WebView fetch 仅作兜底，留给个别依赖浏览器会话/证书的场景。
 *
 * cancelled 为在线链接安装的取消探针：在请求发起前与失败回退的间隙响应取消，
 * 避免取消后仍继续空转后续请求（对齐移动端 fetchPluginScriptWithRetry 语义）。
 */
async function fetchRemoteScript(url: string, cancelled?: () => boolean): Promise<string> {
  if (cancelled?.()) throw new PluginInstallCancelled();
  try {
    return await pluginApi.fetchPluginUrl(url);
  } catch (e: any) {
    if (cancelled?.()) throw new PluginInstallCancelled();
    log(`[fetchRemoteScript] 原生请求失败，回退 WebView fetch: ${e?.message || e}`);
  }

  if (cancelled?.()) throw new PluginInstallCancelled();
  try {
    // body 下载超时兜底：connection/响应头超时只覆盖到收到响应头，body 中途断流时
    // text() 会永久挂起（导入进度条卡死的根因，对齐移动端 bodyTimeout 修复）
    const ctrl = new AbortController();
    const bodyTimer = setTimeout(() => ctrl.abort(), BODY_DOWNLOAD_TIMEOUT_MS);
    try {
      const resp = await fetch(url, { method: 'GET', headers: { 'Accept': '*/*' }, signal: ctrl.signal });
      if (resp.ok) return await resp.text();
      log(`[fetchRemoteScript] WebView fetch 返回 HTTP ${resp.status}`);
    } finally {
      clearTimeout(bodyTimer);
    }
  } catch (e: any) {
    if (cancelled?.()) throw new PluginInstallCancelled();
    log(`[fetchRemoteScript] WebView fetch 失败（跨域被拦时即为此项）: ${e?.message || e}`);
  }

  log(`[fetchRemoteScript] 两种取数方式均失败: ${url}`);
  return '';
}
const props = withDefaults(defineProps<{
  overlayZClass?: string;
}>(), {
  overlayZClass: 'z-[200]',
});

const overlayZMatch = props.overlayZClass.match(/z-\[(\d+)\]/);
if (overlayZMatch) {
  provide(SETTING_HINT_Z_INDEX, parseInt(overlayZMatch[1], 10) + 100);
}

const { showToast } = useToast();
const { settings, patchSettings } = useSettings();

const pluginSettings = computed(() => settings.value.plugins);
function togglePluginSetting(key: 'autoUpdateOnStartup' | 'lazyLoad' | 'skipVersionCheck') {
  patchSettings({
    plugins: { [key]: !pluginSettings.value[key] },
  });
}

// ==================== 已安装插件列表 ====================
const {
  plugins,
  searchQuery,
  isPluginBusy,
  filteredPlugins,
  refreshPluginList,
  pluginStatsLabel,
  subBrandLabelById,
} = usePluginList();

const {
  pluginsWithUserVars,
  pluginsBakaIds,
  refreshUserVarBadges,
  refreshBakaBadges,
} = usePluginBadges();

// ==================== 网盘伪音源行（每个已绑定网盘一条，支持开关/排序/解绑） ====================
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

const {
  draggingIndex,
  listRef,
  startDragging,
  stopDragging,
} = usePluginDragSort({
  plugins,
  rows: displayRows,
  searchQuery,
  cloudSortIndexDrafts,
  persistCloudSortIndexes,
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

// ==================== 安装面板显隐 ====================
const showSubscriptionPanel = ref(false);
const showInstallFromUrlDialog = ref(false);
const showInstallFromFilePanel = ref(false);

const {
  installUrl,
  isDragOverDropZone,
  setupDragDropListeners,
  handleInstallFromFile,
  handleInstallFromUrl,
} = usePluginInstall({
  fetchRemoteScript,
  refreshPluginList,
  pluginsBakaIds,
  pluginSettings,
  showInstallFromUrlDialog,
  showInstallFromFilePanel,
  isPluginBusy,
});

const {
  subscriptions,
  showAddSubscriptionInput,
  newSubscriptionUrl,
  newSubscriptionName,
  syncingAll,
  editingSubId,
  editingSubName,
  showRemoveSubscriptionConfirm,
  pendingRemoveSubscription,
  handleAddSubscription,
  confirmAddSubscription,
  handleInstallFromSubscription,
  handleSyncAllSubscriptions,
  startEditSubName,
  saveSubName,
  cancelEditSubName,
  handleRemoveSubscription,
  confirmRemoveSubscription,
} = usePluginSubscriptions({ isPluginBusy, refreshPluginList, pluginSettings });

const {
  updateCheckResults,
  checkingUpdates,
  updatingPluginId,
  handleUpdatePlugin,
  handleCheckAllUpdates,
} = usePluginUpdates({ refreshPluginList });

// ==================== 批量操作 ====================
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
  pluginDeleteScopeIds.value = ids;
  showPluginDeleteScope.value = true;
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
      } catch (e: any) {
        failed += 1;
        log(`[SettingsPlugins] 批量更新失败: ${e?.message || e}`);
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
      } catch (e: any) {
        failed += 1;
        log(`[SettingsPlugins] 批量${enabled ? '启用' : '关闭'}失败: ${e?.message || e}`);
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

onMounted(async () => {
  await loadPlugins(pluginSettings.value.lazyLoad);
  plugins.value = getStoredPlugins();
  void refreshUserVarBadges();
  void refreshBakaBadges();
  void refreshCloudAccountCounts();
  unsubCloudCreds = CloudCredentialsStore.instance.subscribe(() => {
    void refreshCloudAccountCounts();
  });
  setupDragDropListeners();
});

watch(pluginsVersion, () => {
  void refreshUserVarBadges();
  void refreshBakaBadges();
});

onUnmounted(() => {
  stopDragging();
  unsubCloudCreds?.();
  unsubCloudCreds = null;
});

function toggleSubscriptionPanel() {
  const willOpen = !showSubscriptionPanel.value;
  if (willOpen) {
    showInstallFromUrlDialog.value = false;
    showInstallFromFilePanel.value = false;
  }
  showSubscriptionPanel.value = willOpen;
}

function toggleInstallFromUrlDialog() {
  const willOpen = !showInstallFromUrlDialog.value;
  if (willOpen) {
    showSubscriptionPanel.value = false;
    showInstallFromFilePanel.value = false;
  }
  showInstallFromUrlDialog.value = willOpen;
}

function toggleInstallFromFilePanel() {
  const willOpen = !showInstallFromFilePanel.value;
  if (willOpen) {
    showSubscriptionPanel.value = false;
    showInstallFromUrlDialog.value = false;
  }
  showInstallFromFilePanel.value = willOpen;
  isDragOverDropZone.value = false;
}

// ==================== 插件管理 ====================
const showUninstallAllConfirm = ref(false);

const showPluginDeleteScope = ref(false);
const pluginDeleteScopeIds = ref<string[]>([]);
const pluginScopeCanDeleteCloud = computed(() =>
  pluginDeleteScopeIds.value.some(id => getSyncedPluginIds().has(id)),
);

function handleUninstallAll() {
  if (plugins.value.length === 0) return;
  if (getCiyuanxiId() && plugins.value.some(p => isPluginSynced(p.id))) {
    pluginDeleteScopeIds.value = plugins.value.map(p => p.id);
    showPluginDeleteScope.value = true;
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
  pluginDeleteScopeIds.value = [plugin.id];
  showPluginDeleteScope.value = true;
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
</script>

<template>
  <div class="w-full space-y-8">
    <section class="space-y-3">
      <h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2">
        <span class="w-1 h-4 bg-[#EC4141] rounded-full"></span>
        插件安装
      </h2>

      <div class="flex flex-col gap-3 rounded-xl">
        <div class="flex items-center justify-between gap-4 p-4">
          <div class="space-y-1 min-w-0">
            <div class="text-sm font-medium text-gray-800 dark:text-gray-200">通过插件扩展音乐源</div>
            <div class="text-xs text-amber-600 dark:text-amber-400">第三方插件由独立开发者编写，运行时将获取网络请求与音源检索能力。请仅从信任的来源安装或订阅。</div>
          </div>
          <SettingHint severity="warning" text="支持从本地文件或网络 URL 安装 JS 插件，安装后可通过插件拉取在线音乐、歌单、歌词等内容；请仅使用信任的来源。" />
        </div>

        <div class="p-4 flex items-center gap-2 settings-plugin-toolbar">
          <button
            type="button"
            class="settings-plugin-button"
            :class="{ 'settings-plugin-button--active': showInstallFromFilePanel }"
            @click="toggleInstallFromFilePanel"
          >
            <PackageOpen class="h-4 w-4" />
            本地安装
          </button>

          <button
            type="button"
            class="settings-plugin-button"
            :class="{ 'settings-plugin-button--active': showInstallFromUrlDialog }"
            @click="toggleInstallFromUrlDialog"
          >
            <Globe class="h-4 w-4" />
            网络链接
          </button>

          <button
            type="button"
            class="settings-plugin-button"
            :class="{ 'settings-plugin-button--active': showSubscriptionPanel }"
            @click="toggleSubscriptionPanel"
          >
            <Link2 class="h-4 w-4" />
            订阅管理
          </button>

          <button
            type="button"
            class="settings-plugin-button settings-plugin-button--danger settings-plugin-button--uninstall"
            :disabled="plugins.length === 0"
            :class="{ 'settings-plugin-button--disabled': plugins.length === 0 }"
            @click="handleUninstallAll"
          >
            <Trash2 class="h-4 w-4" />
            卸载全部
          </button>
        </div>

        <PluginLocalInstallPanel
          :visible="showInstallFromFilePanel"
          :is-drag-over-drop-zone="isDragOverDropZone"
          @select="handleInstallFromFile"
          @cancel="toggleInstallFromFilePanel"
        />

        <PluginUrlInstallPanel
          v-model="installUrl"
          :visible="showInstallFromUrlDialog"
          @install="handleInstallFromUrl"
          @cancel="toggleInstallFromUrlDialog(); installUrl = ''"
        />

        <PluginSubscriptionPanel
          v-model:editing-sub-name="editingSubName"
          v-model:new-subscription-url="newSubscriptionUrl"
          v-model:new-subscription-name="newSubscriptionName"
          :visible="showSubscriptionPanel"
          :subscriptions="subscriptions"
          :show-add-subscription-input="showAddSubscriptionInput"
          :syncing-all="syncingAll"
          :is-plugin-busy="isPluginBusy"
          :editing-sub-id="editingSubId"
          @sync-all="handleSyncAllSubscriptions"
          @toggle-add="handleAddSubscription"
          @confirm-add="confirmAddSubscription"
          @install="handleInstallFromSubscription"
          @remove="handleRemoveSubscription"
          @edit-name="startEditSubName"
          @save-name="saveSubName"
          @cancel-name="cancelEditSubName"
        />
      </div>
    </section>

    <section class="space-y-3">
      <h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2">
        <span class="w-1 h-4 bg-[#EC4141] rounded-full"></span>
        插件设置
      </h2>
      <div class="overflow-hidden rounded-xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
        <div class="flex items-center justify-between p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
          <div class="flex items-center gap-3 min-w-0">
            <RefreshCw class="h-4 w-4 text-gray-400 shrink-0" />
            <p class="truncate text-sm font-medium text-gray-800 dark:text-gray-200">启动时自动更新插件</p>
          </div>
          <div class="flex items-center gap-3">
            <SettingHint severity="warning" text="软件启动时自动检查并安装插件更新" />
            <button
              type="button"
              class="glass-switch"
              :class="{ 'is-checked': pluginSettings.autoUpdateOnStartup }"
              @click="togglePluginSetting('autoUpdateOnStartup')"
            ></button>
          </div>
        </div>
        <div class="flex items-center justify-between p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
          <div class="flex items-center gap-3 min-w-0">
            <Puzzle class="h-4 w-4 text-gray-400 shrink-0" />
            <p class="truncate text-sm font-medium text-gray-800 dark:text-gray-200">插件懒加载</p>
          </div>
          <div class="flex items-center gap-3">
            <SettingHint text="首次使用时才初始化插件，加快启动速度" />
            <button
              type="button"
              class="glass-switch"
              :class="{ 'is-checked': pluginSettings.lazyLoad }"
              @click="togglePluginSetting('lazyLoad')"
            ></button>
          </div>
        </div>
        <div class="flex items-center justify-between p-4 transition-colors hover:bg-white/40 dark:hover:bg-white/10">
          <div class="flex items-center gap-3 min-w-0">
            <FileCode2 class="h-4 w-4 text-gray-400 shrink-0" />
            <p class="truncate text-sm font-medium text-gray-800 dark:text-gray-200">安装时不校验版本</p>
          </div>
          <div class="flex items-center gap-3">
            <SettingHint severity="warning" text="允许安装相同或更低版本的插件" />
            <button
              type="button"
              class="glass-switch"
              :class="{ 'is-checked': pluginSettings.skipVersionCheck }"
              @click="togglePluginSetting('skipVersionCheck')"
            ></button>
          </div>
        </div>
      </div>
    </section>

    <section class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-bold text-gray-800 dark:text-gray-200 flex items-center gap-2">
          <span class="w-1 h-4 bg-[#EC4141] rounded-full"></span>
          已安装音源
        </h2>
        <div class="flex items-center gap-3">
          <div class="text-xs text-gray-500 dark:text-white/55">
            {{ selectionMode ? `已选 ${selectedCount} 个` : pluginStatsLabel }}
          </div>

          <template v-if="!selectionMode">
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              :disabled="checkingUpdates || plugins.length === 0"
              :class="{ 'settings-plugin-button--disabled': checkingUpdates || plugins.length === 0 }"
              @click="handleCheckAllUpdates"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': checkingUpdates }" />
              {{ checkingUpdates ? '检查中...' : '检查全部更新' }}
            </button>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              :disabled="plugins.length === 0"
              :class="{ 'settings-plugin-button--disabled': plugins.length === 0 }"
              @click="enterSelectionMode"
            >
              <ListChecks class="h-3.5 w-3.5" />
              批量操作
            </button>
          </template>

          <template v-else>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              :disabled="filteredPlugins.length === 0"
              :class="{ 'settings-plugin-button--disabled': filteredPlugins.length === 0 }"
              @click="toggleSelectAll"
            >
              {{ allFilteredSelected ? '取消全选' : '全选' }}
            </button>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              :disabled="selectedCount === 0 || batchToggling || batchUpdating"
              :class="{ 'settings-plugin-button--disabled': selectedCount === 0 || batchToggling || batchUpdating }"
              @click="handleBatchSetEnabled(true)"
            >
              <Power class="h-3.5 w-3.5" />
              {{ batchToggling ? '处理中...' : '启用选中' }}
            </button>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              :disabled="selectedCount === 0 || batchToggling || batchUpdating"
              :class="{ 'settings-plugin-button--disabled': selectedCount === 0 || batchToggling || batchUpdating }"
              @click="handleBatchSetEnabled(false)"
            >
              <PowerOff class="h-3.5 w-3.5" />
              关闭选中
            </button>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              :disabled="selectedCount === 0 || batchUpdating || batchToggling"
              :class="{ 'settings-plugin-button--disabled': selectedCount === 0 || batchUpdating || batchToggling }"
              @click="handleBatchUpdate"
            >
              <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': batchUpdating }" />
              {{ batchUpdating ? '处理中...' : '检测并更新' }}
            </button>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--danger settings-plugin-button--sm"
              :disabled="selectedCount === 0 || batchUpdating || batchToggling"
              :class="{ 'settings-plugin-button--disabled': selectedCount === 0 || batchUpdating || batchToggling }"
              @click="handleBatchDelete"
            >
              <Trash2 class="h-3.5 w-3.5" />
              删除
            </button>
            <button
              type="button"
              class="settings-plugin-button settings-plugin-button--secondary settings-plugin-button--sm"
              @click="exitSelectionMode"
            >
              取消
            </button>
          </template>
        </div>
      </div>

      <div class="relative">
        <Search class="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400 dark:text-white/40" />
        <input
          v-model="searchQuery"
          type="text"
          placeholder="搜索音源名称、平台或作者"
          class="h-8 w-full rounded-lg border border-black/10 bg-white/45 pl-8 pr-3 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
        />
      </div>

      <div
        v-if="plugins.length === 0"
        class="flex flex-col items-center justify-center py-12 text-center"
      >
        <div class="w-16 h-16 rounded-2xl bg-gray-100 dark:bg-white/5 flex items-center justify-center mb-4">
          <Puzzle class="h-7 w-7 text-gray-400 dark:text-white/40" />
        </div>
        <div class="text-sm font-medium text-gray-600 dark:text-gray-300">还没有安装任何音源</div>
        <div class="text-xs text-gray-400 dark:text-white/45 mt-1.5">
          从本地文件、网络 URL 或订阅源安装音源后，会在这里显示
        </div>
      </div>

      <div
        v-else-if="filteredPlugins.length === 0"
        class="flex flex-col items-center justify-center py-8 text-center"
      >
        <div class="text-sm text-gray-500 dark:text-white/60">未找到匹配的音源</div>
      </div>

      <div
        v-else
        ref="listRef"
        class="flex flex-col rounded-xl overflow-hidden bg-white/20 dark:bg-black/10 border border-gray-200/40 dark:border-gray-800/40"
      >
      <TransitionGroup name="plugin-sort" tag="div" class="flex flex-col">
        <SortableRow v-for="(row, index) in displayRows" :key="row.key">
          <CloudSourceCard
            v-if="row.cloud"
            :index="index"
            :dragging="draggingIndex === index"
            :search-query="searchQuery"
            :selectable="selectionMode"
            :name="cloudNameFor(row.cloud.providerId)"
            :description="cloudDescriptionFor(row.cloud.providerId)"
            :enabled="cloudEnabledFor(row.cloud.providerId)"
            @drag-start="startDragging"
            @toggle="toggleCloudSource(row.cloud.providerId)"
            @remove="requestRemoveCloudSource(row.cloud.providerId)"
          />
          <PluginCard
            v-else-if="row.plugin"
            :plugin="row.plugin"
            :index="index"
            :dragging="draggingIndex === index"
            :search-query="searchQuery"
            :is-baka="pluginsBakaIds.has(row.plugin.id)"
            :has-user-vars="pluginsWithUserVars.has(row.plugin.id)"
            :sub-brand-label="subBrandLabelById.get(row.plugin.id)"
            :update-check="updateCheckResults.get(row.plugin.id)"
            :updating="updatingPluginId === row.plugin.id"
            :selectable="selectionMode"
            :selected="selectedPluginIds.has(row.plugin.id)"
            @drag-start="startDragging"
            @open-detail="openPluginDetail"
            @update="handleUpdatePlugin"
            @uninstall="handleUninstallPlugin"
            @toggle="handleTogglePlugin"
            @select="togglePluginSelected"
          />
        </SortableRow>
      </TransitionGroup>
      </div>
    </section>

    <PluginConfirmDialog
      :visible="showUninstallAllConfirm"
      title="卸载全部插件"
      confirm-text="确认卸载"
      :overlay-z-class="overlayZClass"
      @cancel="showUninstallAllConfirm = false"
      @confirm="confirmUninstallAll"
    >
      确认要卸载全部 <strong class="text-[#EC4141]">{{ plugins.length }}</strong> 个插件吗？卸载后无法恢复，需重新安装。
    </PluginConfirmDialog>

    <SyncDeleteScopeModal
      v-model:visible="showPluginDeleteScope"
      title="卸载插件"
      description="请选择删除范围"
      :can-delete-cloud="pluginScopeCanDeleteCloud"
      disabled-hint="该插件暂无云端副本，此选项不可用"
      @cancel="showPluginDeleteScope = false"
      @scope="confirmPluginDeleteScope"
    />

    <PluginConfirmDialog
      :visible="showRemoveSubscriptionConfirm"
      title="移除订阅"
      confirm-text="确认移除"
      :overlay-z-class="overlayZClass"
      @cancel="showRemoveSubscriptionConfirm = false"
      @confirm="confirmRemoveSubscription"
    >
      确认要移除订阅 <strong class="text-[#EC4141]">{{ pendingRemoveSubscription?.name }}</strong> 吗？移除后需重新添加。
    </PluginConfirmDialog>

    <PluginConfirmDialog
      :visible="pendingCloudProviderId !== null"
      :title="`删除网盘音源「${pendingCloudName}」`"
      confirm-text="确认删除"
      :overlay-z-class="overlayZClass"
      @cancel="cancelRemoveCloudSource"
      @confirm="confirmRemoveCloudSource"
    >
      确认要删除该网盘音源吗？将同时解绑其下 <strong class="text-[#EC4141]">{{ pendingCloudAccountCount }}</strong> 个已绑定的网盘账号，绑定信息将无法恢复。
    </PluginConfirmDialog>

    <PluginDetailDialog
      :plugin="detailPlugin"
      :overlay-z-class="overlayZClass"
      @close="detailPlugin = null"
    />
  </div>
</template>

<style scoped>
.settings-plugin-toolbar {
  flex-wrap: nowrap;
}
</style>

<style>
/* ==================== 子组件共用样式（PluginCard/安装面板/弹窗等，类名保持不变） ==================== */
.settings-plugin-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 0 16px;
  border: 1px solid rgba(229, 231, 235, 0.4);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.55);
  color: rgba(55, 65, 81, 0.85);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  transition:
    border-color 160ms ease,
    background-color 160ms ease,
    color 160ms ease,
    box-shadow 160ms ease,
    transform 160ms ease;
  cursor: pointer;
}

.settings-plugin-button:hover:not(:disabled) {
  transform: translateY(-1px);
  border-color: rgba(148, 163, 184, 0.4);
  background: rgba(255, 255, 255, 0.85);
  color: rgb(31 41 55);
  box-shadow: 0 8px 18px rgba(15, 23, 42, 0.08);
}

.settings-plugin-button--active {
  border-color: rgba(236, 65, 65, 0.5);
  background: rgba(236, 65, 65, 0.14); /* 样式 */
  color: #c42f2f;
}

.settings-plugin-button--active:hover:not(:disabled) {
  border-color: rgba(236, 65, 65, 0.6); /* 样式 */
  background: rgba(236, 65, 65, 0.18); /* 样式 */
}

.settings-plugin-button--uninstall {
  margin-left: auto;
}

.settings-plugin-button--secondary {
  border-color: rgba(148, 163, 184, 0.24);
  background: rgba(255, 255, 255, 0.55);
  color: rgba(55, 65, 81, 0.85);
}

.settings-plugin-button--secondary:hover:not(:disabled) {
  border-color: rgba(148, 163, 184, 0.4);
  background: rgba(255, 255, 255, 0.85);
  color: rgb(31 41 55);
  box-shadow: 0 8px 18px rgba(15, 23, 42, 0.08);
}

.settings-plugin-button--danger {
  border-color: rgba(220, 38, 38, 0.5);
  background: #dc2626;
  color: #fff;
}

.settings-plugin-button--danger:hover:not(:disabled) {
  border-color: rgba(220, 38, 38, 0.7);
  background: #c42f2f;
  box-shadow: 0 10px 20px rgba(220, 38, 38, 0.2);
}

.settings-plugin-button--ghost {
  border-color: rgba(148, 163, 184, 0.2);
  background: transparent;
  color: rgba(100, 116, 139, 0.9);
}

.settings-plugin-button--ghost:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.4);
  color: rgb(31 41 55);
}

.settings-plugin-button--sm {
  min-height: 32px;
  padding: 0 12px;
  font-size: 11px;
}

.settings-plugin-button--disabled,
.settings-plugin-button:disabled {
  border-color: rgba(148, 163, 184, 0.14);
  background: rgba(255, 255, 255, 0.35);
  color: rgba(100, 116, 139, 0.7);
  cursor: not-allowed;
  box-shadow: none;
  transform: none;
}

.settings-plugin-menu {
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 12px 28px rgba(15, 23, 42, 0.14);
  backdrop-filter: blur(12px);
}

.settings-plugin-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  color: rgba(55, 65, 81, 0.9);
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease;
  cursor: pointer;
}

.settings-plugin-menu-item:hover:not(:disabled) {
  background: rgba(236, 65, 65, 0.1);
  color: #c42f2f;
}

.settings-plugin-menu-item:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.dark .settings-plugin-menu {
  border-color: rgba(255, 255, 255, 0.1);
  background: rgba(32, 32, 34, 0.95);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
}

.dark .settings-plugin-menu-item {
  color: rgba(229, 231, 235, 0.9);
}

.dark .settings-plugin-menu-item:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.settings-plugin-icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 32px;
  width: 32px;
  border-radius: 999px;
  color: rgba(75, 85, 99, 0.85);
  transition: background-color 160ms ease, color 160ms ease, transform 160ms ease;
  cursor: pointer;
}

.settings-plugin-icon-button:hover {
  background: rgba(15, 23, 42, 0.06);
  color: rgb(17 24 39);
  transform: translateY(-1px);
}

.settings-plugin-icon-button--danger:hover {
  background: rgba(220, 38, 38, 0.1);
  color: rgb(220 38 38);
}

.settings-plugin-icon-button--updating {
  cursor: progress;
  opacity: 0.7;
  transform: none;
}

.settings-plugin-icon-button--updating:hover {
  background: transparent;
  transform: none;
}

.settings-plugin-icon-button--update-available {
  background: rgba(236, 65, 65, 0.12); /* 样式 */
  color: #ec4141; /* 样式 */
}

.settings-plugin-icon-button--update-available:hover {
  background: rgba(236, 65, 65, 0.2); /* 样式 */
  color: #c42f2f;
}

.settings-plugin-input {
  min-height: 38px;
  padding: 0 14px;
  border: 1px solid rgba(148, 163, 184, 0.24);
  border-radius: 12px;
  background: rgba(255, 255, 255, 0.72);
  color: rgb(55 65 81);
  font-size: 13px;
  outline: none;
  transition: border-color 160ms ease, box-shadow 160ms ease, background-color 160ms ease;
}

.settings-plugin-input:focus {
  border-color: rgba(236, 65, 65, 0.34);
  box-shadow: 0 0 0 3px rgba(236, 65, 65, 0.08);
}

.settings-plugin-input--inline { /* 样式 */
  width: 100%; /* 样式 */
  min-height: 28px; /* 样式 */
  padding: 2px 10px; /* 样式 */
  border-radius: 8px; /* 样式 */
  font-size: 13px; /* 样式 */
} /* 样式 */
.settings-plugin-inline-panel {
  border-top: 1px solid rgba(255, 255, 255, 0.3);
  padding-top: 14px;
}

.settings-plugin-tag {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  white-space: nowrap;
  word-break: keep-all;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  color: rgba(55, 65, 81, 0.9);
  font-size: 10px;
  font-weight: 500;
  line-height: 1.4;
}

/* 类型标签按格式配色（对齐移动端）；定义在基础样式之后以同优先级覆盖灰色底 */
.settings-plugin-tag--lx {
  background: rgba(34, 197, 94, 0.1);
  color: #15803d;
}

.settings-plugin-tag--anime {
  background: rgba(168, 85, 247, 0.1);
  color: #7e22ce;
}

.settings-plugin-tag--baka {
  background: rgba(59, 130, 246, 0.1);
  color: #1d4ed8;
}

.settings-plugin-tag--musicfree {
  background: rgba(249, 115, 22, 0.1); /* 样式 */
  color: #c2410c;
}

.settings-plugin-tag--accent {
  background: rgba(236, 65, 65, 0.12);
  color: #ec4141;
}

.settings-plugin-tag--vars {
  display: inline-flex; /* 样式 */
  align-items: center; /* 样式 */
  flex-shrink: 0;
  white-space: nowrap;
  word-break: keep-all;
  gap: 3px;
  background: rgba(59, 130, 246, 0.12);
  color: #3b82f6;
}

.settings-plugin-tag--brand {
  background: rgba(230, 162, 60, 0.15);
  color: #e6a23c;
  box-shadow: inset 0 0 0 1px rgba(230, 162, 60, 0.4);
}

/* 免费音源品牌标签（全豆要/次合代等）：沿用 BakaMusic 标签配色 */
.settings-plugin-tag--free {
  background: rgba(59, 130, 246, 0.1);
  color: #1d4ed8;
}

.settings-pop-panel-enter-active,
.settings-pop-panel-leave-active {
  transition:
    opacity 220ms ease,
    transform 240ms ease,
    max-height 240ms ease;
  transform-origin: top center;
  overflow: hidden;
}

.settings-pop-panel-enter-from,
.settings-pop-panel-leave-to {
  opacity: 0;
  transform: translateY(-10px) scale(0.97);
  max-height: 0;
}

.settings-pop-panel-enter-to,
.settings-pop-panel-leave-from {
  opacity: 1;
  transform: translateY(0) scale(1);
  max-height: 400px;
}

.settings-plugin-import-btn { /* 样式 */
  display: inline-flex; /* 样式 */
  align-items: center; /* 样式 */
  gap: 4px; /* 样式 */
  height: 30px; /* 样式 */
  padding: 0 12px; /* 样式 */
  border: 1px solid rgba(249, 115, 22, 0.24); /* 样式 */
  border-radius: 999px; /* 样式 */
  background: rgba(249, 115, 22, 0.06); /* 样式 */
  color: rgb(249, 115, 22); /* 样式 */
  font-size: 11px; /* 样式 */
  font-weight: 600; /* 样式 */
  transition: /* 样式 */
    border-color 160ms ease, /* 样式 */
    background-color 160ms ease, /* 样式 */
    color 160ms ease, /* 样式 */
    transform 160ms ease; /* 样式 */
  cursor: pointer; /* 样式 */
  white-space: nowrap; /* 样式 */
} /* 样式 */
.settings-plugin-import-btn:hover { /* 样式 */
  transform: translateY(-1px); /* 样式 */
  border-color: rgba(249, 115, 22, 0.4); /* 样式 */
  background: rgba(249, 115, 22, 0.12); /* 样式 */
} /* 样式 */
@media (max-width: 640px) { /* 样式 */
  .settings-plugin-import-btn__text { /* 样式 */
    display: none; /* 样式 */
  } /* 样式 */
  .settings-plugin-import-btn { /* 样式 */
    padding: 0 8px; /* 样式 */
  } /* 样式 */
} /* 样式 */
.plugin-detail-card { /* 样式 */
  width: min(92vw, 460px); /* 样式 */
  background: #ffffff; /* 样式 */
  color: #1f2937; /* 样式 */
  border-radius: 16px; /* 样式 */
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.18), 0 4px 16px rgba(0, 0, 0, 0.08); /* 样式 */
  overflow: hidden; /* 样式 */
  border: 1px solid rgba(0, 0, 0, 0.06); /* 样式 */
}

.plugin-detail-header { /* 样式 */
  display: flex; /* 样式 */
  align-items: center; /* 样式 */
  justify-content: space-between; /* 样式 */
  gap: 12px;
  padding: 16px 18px; /* 样式 */
  border-bottom: 1px solid rgba(0, 0, 0, 0.06); /* 样式 */
}

.plugin-detail-close { /* 样式 */
  display: inline-flex; /* 样式 */
  align-items: center; /* 样式 */
  justify-content: center; /* 样式 */
  width: 32px; /* 样式 */
  height: 32px; /* 样式 */
  border-radius: 999px; /* 样式 */
  color: rgba(75, 85, 99, 0.8); /* 样式 */
  transition: background-color 160ms ease, color 160ms ease; /* 样式 */
  cursor: pointer; /* 样式 */
  flex-shrink: 0; /* 样式 */
}

.plugin-detail-close:hover { /* 样式 */
  background: rgba(15, 23, 42, 0.06); /* 样式 */
  color: rgb(17 24 39); /* 样式 */
}

.plugin-detail-body { /* 样式 */
  padding: 14px 18px 18px; /* 样式 */
  display: flex; /* 样式 */
  flex-direction: column; /* 样式 */
  gap: 14px;
}

.plugin-detail-row { /* 样式 */
  display: flex; /* 样式 */
  align-items: flex-start; /* 样式 */
  gap: 14px;
}

.plugin-detail-label { /* 样式 */
  flex-shrink: 0; /* 样式 */
  width: 64px; /* 样式 */
  font-size: 12px; /* 样式 */
  font-weight: 600; /* 样式 */
  color: rgba(100, 116, 139, 0.9); /* 样式 */
  padding-top: 2px; /* 样式 */
}

.plugin-detail-value { /* 样式 */
  min-width: 0; /* 样式 */
  flex: 1;
  font-size: 13px; /* 样式 */
  color: #1f2937; /* 样式 */
  line-height: 1.55; /* 样式 */
  word-break: break-word; /* 样式 */
}

.plugin-detail-link { /* 样式 */
  display: inline-flex; /* 样式 */
  align-items: center; /* 样式 */
  gap: 6px;
  min-width: 0; /* 样式 */
  flex: 1;
  padding: 6px 10px; /* 样式 */
  border-radius: 8px; /* 样式 */
  background: rgba(236, 65, 65, 0.06); /* 样式 */
  color: #ec4141; /* 样式 */
  font-size: 12px; /* 样式 */
  font-weight: 500; /* 样式 */
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; /* 样式 */
  transition: background-color 160ms ease; /* 样式 */
  cursor: pointer; /* 样式 */
  border: none; /* 样式 */
}

.plugin-detail-link:hover { /* 样式 */
  background: rgba(236, 65, 65, 0.12); /* 样式 */
}

.plugin-detail-enter-active, /* 样式 */
.plugin-detail-leave-active { /* 样式 */
  transition: opacity 0.2s ease; /* 样式 */
}

.plugin-detail-enter-active .plugin-detail-card, /* 样式 */
.plugin-detail-leave-active .plugin-detail-card { /* 样式 */
  transition: opacity 0.22s cubic-bezier(0.34, 1.56, 0.64, 1), transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1); /* 样式 */
}

.plugin-detail-enter-from, /* 样式 */
.plugin-detail-leave-to { /* 样式 */
  opacity: 0;
}

.plugin-detail-enter-from .plugin-detail-card, /* 样式 */
.plugin-detail-leave-to .plugin-detail-card { /* 样式 */
  opacity: 0;
  transform: scale(0.92) translateY(8px); /* 样式 */
}

/* ==================== 暗色模式适配 ==================== */
.dark .plugin-drag-handle { /* 样式 */
  color: rgba(255, 255, 255, 0.5); /* 样式 */
}

.dark .plugin-drag-handle:hover { /* 样式 */
  color: rgba(255, 255, 255, 0.8); /* 样式 */
  background: rgba(255, 255, 255, 0.1); /* 样式 */
}

.dark .settings-plugin-card--dragging { /* 样式 */
  background: rgba(236, 65, 65, 0.16); /* 样式 */
  box-shadow: inset 0 0 0 1px rgba(236, 65, 65, 0.35); /* 样式 */
}

.dark .settings-plugin-button {
  border-color: rgba(255, 255, 255, 0.1); /* 样式 */
  background: rgba(255, 255, 255, 0.05); /* 样式 */
  color: rgba(255, 255, 255, 0.85); /* 样式 */
}

.dark .settings-plugin-button:hover:not(:disabled) {
  border-color: rgba(255, 255, 255, 0.18); /* 样式 */
  background: rgba(255, 255, 255, 0.09); /* 样式 */
  color: rgba(255, 255, 255, 0.96); /* 样式 */
}

.dark .settings-plugin-button--secondary { /* 样式 */
  border-color: rgba(255, 255, 255, 0.1); /* 样式 */
  background: rgba(255, 255, 255, 0.05); /* 样式 */
  color: rgba(255, 255, 255, 0.85); /* 样式 */
}

.dark .settings-plugin-button--secondary:hover:not(:disabled) { /* 样式 */
  border-color: rgba(255, 255, 255, 0.18); /* 样式 */
  background: rgba(255, 255, 255, 0.09); /* 样式 */
  color: rgba(255, 255, 255, 0.96); /* 样式 */
}

.dark .settings-plugin-button--active { /* 样式 */
  border-color: rgba(236, 65, 65, 0.55); /* 样式 */
  background: rgba(236, 65, 65, 0.2); /* 样式 */
  color: #ff8b8b; /* 样式 */
}

.dark .settings-plugin-button--active:hover:not(:disabled) { /* 样式 */
  border-color: rgba(236, 65, 65, 0.65); /* 样式 */
  background: rgba(236, 65, 65, 0.24); /* 样式 */
}

.dark .settings-plugin-button--ghost { /* 样式 */
  border-color: rgba(255, 255, 255, 0.1); /* 样式 */
  color: rgba(255, 255, 255, 0.65); /* 样式 */
}

.dark .settings-plugin-button--ghost:hover:not(:disabled) { /* 样式 */
  background: rgba(255, 255, 255, 0.06); /* 样式 */
  color: rgba(255, 255, 255, 0.9); /* 样式 */
}

.dark .settings-plugin-button--disabled, /* 样式 */
.dark .settings-plugin-button:disabled { /* 样式 */
  border-color: rgba(255, 255, 255, 0.08); /* 样式 */
  background: rgba(255, 255, 255, 0.04); /* 样式 */
  color: rgba(255, 255, 255, 0.35); /* 样式 */
}

.dark .settings-plugin-button--danger {
  border-color: rgba(220, 38, 38, 0.5);
  background: #dc2626;
  color: #fff;
}

.dark .settings-plugin-button--danger:hover:not(:disabled) {
  border-color: rgba(220, 38, 38, 0.7);
  background: #c42f2f;
}

.dark .settings-plugin-input { /* 样式 */
  border-color: rgba(255, 255, 255, 0.1); /* 样式 */
  background: rgba(255, 255, 255, 0.05); /* 样式 */
  color: rgba(255, 255, 255, 0.92); /* 样式 */
}

.dark .settings-plugin-input:focus { /* 样式 */
  border-color: rgba(236, 65, 65, 0.4); /* 样式 */
  box-shadow: 0 0 0 3px rgba(236, 65, 65, 0.14); /* 样式 */
}

.dark .settings-plugin-inline-panel { /* 样式 */
  border-top-color: rgba(255, 255, 255, 0.08); /* 样式 */
}

.dark .settings-plugin-dropzone { /* 样式 */
  border-color: rgba(255, 255, 255, 0.15); /* 样式 */
  background: rgba(255, 255, 255, 0.03); /* 样式 */
}

.dark .settings-plugin-dropzone:hover { /* 样式 */
  border-color: rgba(236, 65, 65, 0.45); /* 样式 */
  background: rgba(236, 65, 65, 0.06); /* 样式 */
}

.dark .settings-plugin-dropzone--active { /* 样式 */
  border-color: rgba(236, 65, 65, 0.6); /* 样式 */
  background: rgba(236, 65, 65, 0.1); /* 样式 */
}

.dark .settings-plugin-dropzone-icon { /* 样式 */
  background: rgba(236, 65, 65, 0.14); /* 样式 */
  color: #ff6b6b; /* 样式 */
}

.dark .settings-plugin-dropzone--active .settings-plugin-dropzone-icon { /* 样式 */
  background: rgba(236, 65, 65, 0.22); /* 样式 */
}

.dark .settings-plugin-dropzone-title { /* 样式 */
  color: rgba(255, 255, 255, 0.9); /* 样式 */
}

.dark .settings-plugin-dropzone-hint { /* 样式 */
  color: rgba(255, 255, 255, 0.45); /* 样式 */
}

.dark .settings-plugin-empty { /* 样式 */
  color: rgba(255, 255, 255, 0.4); /* 样式 */
}

.dark .settings-plugin-card { /* 样式 */
  border-bottom-color: rgba(255, 255, 255, 0.06);
}

.dark .settings-plugin-card:hover { /* 样式 */
  background: rgba(255, 255, 255, 0.05); /* 样式 */
}

.dark .settings-plugin-tag { /* 样式 */
  background: rgba(255, 255, 255, 0.08); /* 样式 */
  color: rgba(255, 255, 255, 0.8); /* 样式 */
}

.dark .settings-plugin-tag--lx {
  background: rgba(34, 197, 94, 0.15);
  color: #86efac;
}

.dark .settings-plugin-tag--anime {
  background: rgba(168, 85, 247, 0.15);
  color: #d8b4fe;
}

.dark .settings-plugin-tag--baka {
  background: rgba(59, 130, 246, 0.15);
  color: #93c5fd;
}

.dark .settings-plugin-tag--free {
  background: rgba(59, 130, 246, 0.15);
  color: #93c5fd;
}

.dark .settings-plugin-tag--musicfree {
  background: rgba(249, 115, 22, 0.15);
  color: #fdba74;
}

.dark .settings-plugin-tag--accent { /* 样式 */
  background: rgba(236, 65, 65, 0.18); /* 样式 */
  color: #ff8b8b; /* 样式 */
}

.dark .settings-plugin-tag--vars {
  background: rgba(96, 165, 250, 0.18);
  color: #93c5fd;
}

.dark .settings-plugin-tag--brand {
  background: rgba(230, 162, 60, 0.18);
  color: #f0b25a;
}

.dark .settings-plugin-icon-button { /* 样式 */
  color: rgba(255, 255, 255, 0.85); /* 样式 */
}

.dark .settings-plugin-icon-button:hover { /* 样式 */
  background: rgba(255, 255, 255, 0.12); /* 样式 */
  color: rgba(255, 255, 255, 1); /* 样式 */
}

.dark .settings-plugin-icon-button--danger:hover { /* 样式 */
  background: rgba(220, 38, 38, 0.18); /* 样式 */
  color: #ff6b6b; /* 样式 */
}

.dark .settings-plugin-icon-button--update-available { /* 样式 */
  background: rgba(236, 65, 65, 0.2); /* 样式 */
  color: #ff8b8b; /* 样式 */
}

.dark .settings-plugin-icon-button--update-available:hover { /* 样式 */
  background: rgba(236, 65, 65, 0.28); /* 样式 */
  color: #ffa6a6; /* 样式 */
}

.dark .settings-plugin-import-btn { /* 样式 */
  border-color: rgba(249, 115, 22, 0.2); /* 样式 */
  background: rgba(249, 115, 22, 0.1); /* 样式 */
  color: rgb(251, 146, 60); /* 样式 */
}

.dark .settings-plugin-import-btn:hover { /* 样式 */
  border-color: rgba(249, 115, 22, 0.36); /* 样式 */
  background: rgba(249, 115, 22, 0.16); /* 样式 */
}

.dark .plugin-detail-card { /* 样式 */
  background: #262626;
  color: rgba(255, 255, 255, 0.92); /* 样式 */
  border-color: rgba(255, 255, 255, 0.08); /* 样式 */
}

.dark .plugin-detail-header { /* 样式 */
  border-bottom-color: rgba(255, 255, 255, 0.08); /* 样式 */
}

.dark .plugin-detail-close { /* 样式 */
  color: rgba(255, 255, 255, 0.7); /* 样式 */
}

.dark .plugin-detail-close:hover { /* 样式 */
  background: rgba(255, 255, 255, 0.08); /* 样式 */
  color: rgba(255, 255, 255, 0.96); /* 样式 */
}

.dark .plugin-detail-label { /* 样式 */
  color: rgba(255, 255, 255, 0.5); /* 样式 */
}

.dark .plugin-detail-value { /* 样式 */
  color: rgba(255, 255, 255, 0.88); /* 样式 */
}

.dark .plugin-detail-link { /* 样式 */
  background: rgba(236, 65, 65, 0.14); /* 样式 */
  color: #ff8b8b; /* 样式 */
}

.dark .plugin-detail-link:hover { /* 样式 */
  background: rgba(236, 65, 65, 0.22); /* 样式 */
}

.dark .plugin-detail-user-vars {
  border-top-color: rgba(255, 255, 255, 0.06);
}

.dark .plugin-detail-var-label {
  color: rgba(255, 255, 255, 0.8); /* 样式 */
}

.dark .plugin-detail-var-desc {
  color: rgba(255, 255, 255, 0.4); /* 样式 */
}

.dark .plugin-detail-var-input,
.dark .plugin-detail-var-select {
  border-color: rgba(255, 255, 255, 0.1); /* 样式 */
  background: rgba(255, 255, 255, 0.05); /* 样式 */
  color: rgba(255, 255, 255, 0.9); /* 样式 */
}

.dark .plugin-detail-var-input:focus,
.dark .plugin-detail-var-select:focus {
  border-color: rgba(236, 65, 65, 0.5);
  background: rgba(236, 65, 65, 0.08);
}

.dark .plugin-detail-var-cancel {
  border-color: rgba(255, 255, 255, 0.1); /* 样式 */
  background: rgba(255, 255, 255, 0.06); /* 样式 */
  color: rgba(255, 255, 255, 0.72);
}

.dark .plugin-detail-var-cancel:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1); /* 样式 */
}

/* 拖拽排序的 FLIP 补间动画：move class 加在 SortableRow 包装层（TransitionGroup
   直接子节点）上，需全局规则才能同时带动插件行与网盘行 */
.plugin-sort-move {
  transition: transform 280ms cubic-bezier(0.22, 1, 0.36, 1);
  will-change: transform;
}

@media (prefers-reduced-motion: reduce) {
  .plugin-sort-move {
    transition: none;
  }
}

/* 卡片包进包装层后 :last-child 判定失效（卡片恒为包装层唯一子节点），
   分隔线改由包装层按行位置控制 */
.plugin-sortable-row:not(:last-child) .settings-plugin-card {
  border-bottom: 1px solid rgba(148, 163, 184, 0.12); /* 样式 */
}
</style>
