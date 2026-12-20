<script setup lang="ts">
import { computed, onMounted, ref, toRef } from 'vue';
import { Globe, Link2, PackageOpen, Trash2 } from 'lucide-vue-next';
import type { PluginSettings } from '../../../types';
import SettingHint from '../SettingHint.vue';
import { usePluginInstall } from '../../../composables/settings/usePluginInstall';
import { usePluginSubscriptions } from '../../../composables/settings/usePluginSubscriptions';
import PluginLocalInstallPanel from './PluginLocalInstallPanel.vue';
import PluginUrlInstallPanel from './PluginUrlInstallPanel.vue';
import PluginSubscriptionPanel from './PluginSubscriptionPanel.vue';
import PluginConfirmDialog from './PluginConfirmDialog.vue';

const props = defineProps<{
  pluginsCount: number;
  isPluginBusy: boolean;
  pluginsBakaIds: Set<string>;
  pluginSettings: PluginSettings;
  overlayZClass: string;
  refreshPluginList: () => void;
  fetchRemoteScript: (url: string, cancelled?: () => boolean) => Promise<string>;
}>();

const emit = defineEmits<{
  (e: 'uninstall-all'): void;
}>();

// ==================== 安装面板显隐 ====================
const showSubscriptionPanel = ref(false);
const showInstallFromUrlDialog = ref(false);
const showInstallFromFilePanel = ref(false);

const isPluginBusyRef = toRef(props, 'isPluginBusy');
const pluginSettingsRef = computed(() => props.pluginSettings);
const pluginsBakaIdsRef = toRef(props, 'pluginsBakaIds');

const {
  installUrl,
  isDragOverDropZone,
  setupDragDropListeners,
  handleInstallFromFile,
  handleInstallFromUrl,
} = usePluginInstall({
  fetchRemoteScript: props.fetchRemoteScript,
  refreshPluginList: props.refreshPluginList,
  pluginsBakaIds: pluginsBakaIdsRef,
  pluginSettings: pluginSettingsRef,
  showInstallFromUrlDialog,
  showInstallFromFilePanel,
  isPluginBusy: isPluginBusyRef,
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
} = usePluginSubscriptions({
  isPluginBusy: isPluginBusyRef,
  refreshPluginList: props.refreshPluginList,
  pluginSettings: pluginSettingsRef,
});

onMounted(() => {
  setupDragDropListeners();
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
</script>

<template>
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
          :disabled="pluginsCount === 0"
          :class="{ 'settings-plugin-button--disabled': pluginsCount === 0 }"
          @click="emit('uninstall-all')"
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
    </div>
  </section>
</template>

<style scoped>
.settings-plugin-toolbar {
  flex-wrap: nowrap;
}
</style>
