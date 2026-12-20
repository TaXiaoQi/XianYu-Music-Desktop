<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, provide, watch } from 'vue';
import { Puzzle, Trash2, RefreshCw, Search, Power, PowerOff, ListChecks } from 'lucide-vue-next';
import type { PluginSource } from '../../types';
import { getStoredPlugins, loadPlugins, log, pluginsVersion } from '../../services/domain/pluginEngine';
import { pluginApi } from '../../services/tauri/pluginApi';
import { useSettings } from '../../features/settings/useSettings';
import { SETTING_HINT_Z_INDEX } from './SettingHint.vue';
import { usePluginList } from '../../composables/settings/usePluginList';
import { usePluginBadges } from '../../composables/settings/usePluginBadges';
import { usePluginDragSort } from '../../composables/settings/usePluginDragSort';
import { PluginInstallCancelled } from '../../composables/settings/usePluginInstall';
import { usePluginUpdates } from '../../composables/settings/usePluginUpdates';
import { usePluginCloudSources } from '../../composables/settings/usePluginCloudSources';
import { usePluginBatchActions } from '../../composables/settings/usePluginBatchActions';
import { usePluginRemoval } from '../../composables/settings/usePluginRemoval';
import PluginCard from './plugins/PluginCard.vue';
import CloudSourceCard from './plugins/CloudSourceCard.vue';
import SortableRow from './plugins/SortableRow.vue';
import PluginDetailDialog from './plugins/PluginDetailDialog.vue';
import PluginConfirmDialog from './plugins/PluginConfirmDialog.vue';
import PluginInstallSection from './plugins/PluginInstallSection.vue';
import PluginSettingsSection from './plugins/PluginSettingsSection.vue';
import './plugins/pluginGlobalStyles.css';

const SyncDeleteScopeModal = defineAsyncComponent(() => import('../overlays/SyncDeleteScopeModal.vue'));

/** WebView fetch 的 body 下载超时：对齐移动端 bodyTimeout（60s） */
const BODY_DOWNLOAD_TIMEOUT_MS = 60_000;

function errorDetail(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string' && message) return message;
  }
  return String(error);
}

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
  } catch (e: unknown) {
    if (cancelled?.()) throw new PluginInstallCancelled();
    log(`[fetchRemoteScript] 原生请求失败，回退 WebView fetch: ${errorDetail(e)}`);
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
  } catch (e: unknown) {
    if (cancelled?.()) throw new PluginInstallCancelled();
    log(`[fetchRemoteScript] WebView fetch 失败（跨域被拦时即为此项）: ${errorDetail(e)}`);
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

const { settings } = useSettings();

const pluginSettings = computed(() => settings.value.plugins);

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

const {
  cloudSortIndexDrafts,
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
} = usePluginCloudSources({ filteredPlugins, searchQuery });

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

const {
  updateCheckResults,
  checkingUpdates,
  updatingPluginId,
  handleUpdatePlugin,
  handleCheckAllUpdates,
} = usePluginUpdates({ refreshPluginList });

// ==================== 批量操作 / 插件删除 ====================
let openPluginDeleteScope: (ids: string[]) => void = () => {};

const {
  selectionMode,
  selectedPluginIds,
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
} = usePluginBatchActions({
  plugins,
  filteredPlugins,
  refreshPluginList,
  updateCheckResults,
  onRequestDelete: (ids) => openPluginDeleteScope(ids),
});

const {
  showUninstallAllConfirm,
  showPluginDeleteScope,
  pluginScopeCanDeleteCloud,
  handleUninstallAll,
  confirmUninstallAll,
  handleUninstallPlugin,
  confirmPluginDeleteScope,
  handleTogglePlugin,
  detailPlugin,
  openPluginDetail,
  openDeleteScope,
} = usePluginRemoval({
  plugins,
  refreshPluginList,
  selectionMode,
  exitSelectionMode,
});
openPluginDeleteScope = openDeleteScope;

onMounted(async () => {
  await loadPlugins(pluginSettings.value.lazyLoad);
  plugins.value = getStoredPlugins();
  void refreshUserVarBadges();
  void refreshBakaBadges();
  startCloudAccountSync();
});

watch(pluginsVersion, () => {
  void refreshUserVarBadges();
  void refreshBakaBadges();
});

onUnmounted(() => {
  stopDragging();
});
</script>

<template>
  <div class="w-full space-y-8">
    <PluginInstallSection
      :plugins-count="plugins.length"
      :is-plugin-busy="isPluginBusy"
      :plugins-baka-ids="pluginsBakaIds"
      :plugin-settings="pluginSettings"
      :overlay-z-class="overlayZClass"
      :refresh-plugin-list="refreshPluginList"
      :fetch-remote-script="fetchRemoteScript"
      @uninstall-all="handleUninstallAll"
    />

    <PluginSettingsSection />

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
