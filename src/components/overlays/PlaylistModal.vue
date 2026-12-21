<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted, nextTick, computed } from 'vue';
import { listen } from '@tauri-apps/api/event';
import { Cloud, Loader2, FileJson, FolderOpen, FileUp } from 'lucide-vue-next';
import type { Playlist, Song } from '../../types';
import type { PlaylistImportResult } from '../../services/domain/playlistImport';
import { SUPPORTED_IMPORT_EXTENSIONS } from '../../services/domain/backupImport';
import type { ImportedPlaylist } from '../../services/domain/backupImport';
import type { PreparedPluginBackupImport } from '../../services/domain/pluginBackupImport';
import { modalDragInterceptActive } from '../../composables/dragState';
import CloudFolderBrowser from '../settings/CloudFolderBrowser.vue';
import { useBackupImportTab } from './playlistModal/useBackupImportTab';
import { useLocalFolderImportTab } from './playlistModal/useLocalFolderImportTab';
import { useNetworkImportTab } from './playlistModal/useNetworkImportTab';

type TabType = 'create' | 'networkImport' | 'localFolderImport' | 'backupImport';

const props = defineProps<{
  visible: boolean;
  playlists: Playlist[];
  mode?: 'create' | 'import' | 'all';
}>();

const emit = defineEmits<{
  (event: 'update:visible', value: boolean): void;
  (event: 'create', name: string): void;
  (
    event: 'import',
    payload: { result: PlaylistImportResult; rename?: string },
  ): void;
  (event: 'import-local', payload: { name: string; songs: Song[] }): void;
  (event: 'import-backup', payload: ImportedPlaylist[]): void;
  (event: 'import-backup-online', payload: PreparedPluginBackupImport): void;
}>();

const getDefaultTab = (): TabType => {
  const mode = props.mode ?? 'all';
  return mode === 'import' ? 'backupImport' : 'create';
};

const activeTab = ref<TabType>(getDefaultTab());
const isClosing = ref(false);
const isOpening = ref(true);

const createName = ref('');
const createInputRef = ref<HTMLInputElement | null>(null);

// 各导入页共享同一忙碌态：任一步进行中时禁用关闭/切换与重复提交。
const importing = ref(false);

/** 200ms 关闭动画后执行提交回调并关闭弹窗。 */
const finishImport = (commit: () => void) => {
  isClosing.value = true;
  setTimeout(() => {
    commit();
    emit('update:visible', false);
    isClosing.value = false;
  }, 200);
};

const {
  backupFilePath,
  backupFileName,
  backupDetectedFormat,
  backupPreviewPlaylists,
  backupImportError,
  backupPluginResult,
  backupIsJson,
  canConfirm: backupCanConfirm,
  confirmText: backupConfirmText,
  reset: resetBackupImport,
  handleChooseBackupFile,
  loadBackupFile,
  confirmImport: confirmBackupImport,
} = useBackupImportTab({
  importing,
  finishImport,
  onImportBackupOnline: payload => emit('import-backup-online', payload),
  onImportBackup: payload => emit('import-backup', payload),
});

const {
  localPlaylistName,
  localPlaylistNameRef,
  localFolderPath,
  localImportError,
  cloudBrowserExpanded,
  cloudPicked,
  hasCloudAccount,
  cloudPickedLabel,
  refreshCloudBound,
  handleCloudPick,
  handleChooseLocalFolder,
  handleDroppedPaths,
  canConfirm: localCanConfirm,
  confirmText: localConfirmText,
  reset: resetLocalImport,
  confirmImport: confirmLocalImport,
} = useLocalFolderImportTab({
  importing,
  finishImport,
  onImportLocal: payload => emit('import-local', payload),
});

const {
  importInput,
  importInputRef,
  importSources,
  selectedSource,
  sourceDropdownOpen,
  importRename,
  importRenameRef,
  importError,
  importPreview,
  currentSourceType,
  selectedSourceName,
  canConfirm: networkCanConfirm,
  confirmText: networkConfirmText,
  reset: resetNetworkImport,
  handleSelectSource,
  toggleSourceDropdown,
  closeSourceDropdown,
  confirmImport: confirmNetworkImport,
} = useNetworkImportTab({
  importing,
  finishImport,
  onImport: payload => emit('import', payload),
});

const allTabs: { type: TabType; label: string }[] = [
  { type: 'create', label: '新建歌单' },
  { type: 'backupImport', label: '备份导入' },
  { type: 'localFolderImport', label: '本地导入' },
  { type: 'networkImport', label: '云端导入' },
];

const tabs = computed(() => {
  const mode = props.mode ?? 'all';
  if (mode === 'create') return allTabs.filter(t => t.type === 'create');
  if (mode === 'import') return allTabs.filter(t => t.type !== 'create');
  return allTabs;
});

// ==================== 拖放事件监听 ====================

const isDragOver = ref(false);
let unlistenDragDrop: (() => void) | null = null;
let unlistenDragOver: (() => void) | null = null;
let unlistenDragLeave: (() => void) | null = null;

const tabAcceptsDrag = computed(
  () => activeTab.value === 'localFolderImport' || activeTab.value === 'backupImport',
);

async function setupDragListeners() {
  modalDragInterceptActive.value = true;

  unlistenDragDrop = await listen<{ paths: string[] }>('tauri://drag-drop', async (event) => {
    isDragOver.value = false;
    const paths = event.payload?.paths ?? [];
    if (paths.length === 0) return;
    await handleDropPaths(paths);
  });

  unlistenDragOver = await listen('tauri://drag-over', () => {
    if (tabAcceptsDrag.value) isDragOver.value = true;
  });

  unlistenDragLeave = await listen('tauri://drag-leave', () => {
    isDragOver.value = false;
  });
}

function teardownDragListeners() {
  modalDragInterceptActive.value = false;
  isDragOver.value = false;
  unlistenDragDrop?.();
  unlistenDragOver?.();
  unlistenDragLeave?.();
  unlistenDragDrop = null;
  unlistenDragOver = null;
  unlistenDragLeave = null;
}

async function handleDropPaths(paths: string[]) {
  if (activeTab.value === 'backupImport') {
    const supportedFile = paths.find((p) => {
      const ext = p.toLowerCase().match(/\.([^.]+)$/)?.[1] || '';
      return SUPPORTED_IMPORT_EXTENSIONS.includes(ext);
    });
    if (supportedFile) {
      await loadBackupFile(supportedFile);
    } else {
      backupImportError.value = `请拖入支持的文件格式（${SUPPORTED_IMPORT_EXTENSIONS.map((e) => '.' + e).join(' / ')}）`;
    }
  } else if (activeTab.value === 'localFolderImport') {
    await handleDroppedPaths(paths);
  }
}

// ==================== 弹窗生命周期 ====================

watch(
  () => [props.visible, props.mode] as const,
  async (val) => {
    const [visible] = val;
    if (visible) {
      activeTab.value = getDefaultTab();
      createName.value = '';
      resetNetworkImport();
      resetLocalImport();
      resetBackupImport();
      void refreshCloudBound();
      importing.value = false;
      await setupDragListeners();
      await nextTick();
      focusCurrentTab();
    } else {
      isClosing.value = false;
      teardownDragListeners();
    }
  },
  { immediate: true },
);

onUnmounted(() => {
  teardownDragListeners();
});

watch(activeTab, async () => {
  await nextTick();
  focusCurrentTab();
});

const focusCurrentTab = () => {
  if (activeTab.value === 'create' && createInputRef.value) {
    createInputRef.value.focus();
  } else if (activeTab.value === 'networkImport' && importInputRef.value) {
    importInputRef.value.focus();
  } else if (activeTab.value === 'localFolderImport' && localPlaylistNameRef.value) {
    localPlaylistNameRef.value.focus();
  }
};

const handleClose = () => {
  if (importing.value) return;
  isClosing.value = true;
  setTimeout(() => {
    emit('update:visible', false);
    isClosing.value = false;
  }, 200);
};

// ==================== 确认操作 ====================

const handleConfirm = async () => {
  if (activeTab.value === 'create') {
    if (!createName.value.trim()) return;
    finishImport(() => emit('create', createName.value.trim()));
  } else if (activeTab.value === 'networkImport') {
    await confirmNetworkImport();
  } else if (activeTab.value === 'localFolderImport') {
    await confirmLocalImport();
  } else if (activeTab.value === 'backupImport') {
    confirmBackupImport();
  }
};

const canConfirm = computed(() => {
  if (activeTab.value === 'create') return createName.value.trim().length > 0;
  if (activeTab.value === 'networkImport') return networkCanConfirm.value;
  if (activeTab.value === 'localFolderImport') return localCanConfirm.value;
  if (activeTab.value === 'backupImport') return backupCanConfirm.value;
  return false;
});

const confirmText = computed(() => {
  if (activeTab.value === 'create') return '创建';
  if (activeTab.value === 'networkImport') return networkConfirmText.value;
  if (activeTab.value === 'localFolderImport') return localConfirmText.value;
  if (activeTab.value === 'backupImport') return backupConfirmText.value;
  if (importing.value) return '导入中…';
  return '导入';
});

const handleKeydown = (e: KeyboardEvent) => {
  if (!props.visible) return;
  if (e.key === 'Escape' && !importing.value) {
    handleClose();
  } else if (e.key === 'Enter' && !sourceDropdownOpen.value && !importing.value) {
    void handleConfirm();
  }
};

onMounted(() => {
  window.addEventListener('keydown', handleKeydown);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      isOpening.value = false;
    });
  });
});
onUnmounted(() => window.removeEventListener('keydown', handleKeydown));
</script>

<template>
  <Teleport to="body"> 
    <div
      v-if="visible" 
      class="fixed inset-0 z-[10000] flex items-center justify-center p-4" 
      :class="{ 'pointer-events-none': isClosing }" 
    >
      <div
        class="absolute inset-0 bg-black/40 backdrop-blur-sm transition-opacity duration-300 ease-out" 
        :class="isClosing ? 'opacity-0' : (isOpening ? 'opacity-0' : 'opacity-100')"
        @click="handleClose" 
      ></div>

      <div
        class="relative bg-white/80 dark:bg-gray-900/90 backdrop-blur-md rounded-2xl shadow-2xl w-full max-w-md overflow-hidden transform transition-all duration-300" 
        style="transition-timing-function: cubic-bezier(0.34, 1.56, 0.64, 1)" 
        :class="[
          isClosing ? 'scale-95 opacity-0 translate-y-4' : (isOpening ? 'scale-95 opacity-0 translate-y-4' : 'scale-100 opacity-100 translate-y-0'),
          'border border-white/20 ring-1 ring-black/5' 
        ]"
      >
        <div v-if="tabs.length > 1" class="relative px-6 pt-5 pb-0 border-b border-gray-200 dark:border-gray-700">
          <div class="flex items-center gap-4"> 
            <button
              v-for="tab in tabs" 
              :key="tab.type" 
              type="button" 
              class="relative whitespace-nowrap pb-3 text-sm font-medium transition-colors" 
              :class="activeTab === tab.type 
                ? 'text-[#EC4141]' 
                : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'" 
              @click="activeTab = tab.type" 
            >
              {{ tab.label }} 
              <span
                class="absolute left-0 right-0 -bottom-px h-[2px] bg-[#EC4141] rounded-full transition-all duration-300 ease-out" 
                :class="activeTab === tab.type ? 'opacity-100 scale-x-100' : 'opacity-0 scale-x-0'" 
              ></span>
            </button>
          </div>
        </div>

        <div
          class="relative px-6 py-5 flex flex-col transition-[height] duration-300 ease-out"
          :class="activeTab === 'create' ? 'h-auto' : 'h-[340px]'"
        >
          <div class="flex-1 flex flex-col overflow-y-auto px-1 -mx-1">
          <Transition name="tab-fade" mode="out-in"> 
            <div v-if="activeTab === 'create'" key="create" class="flex-1 flex flex-col justify-center space-y-2">
              <label class="block text-xs font-medium text-gray-600 dark:text-gray-300">歌单名称</label> 
              <input
                ref="createInputRef" 
                v-model="createName" 
                type="text"
                placeholder="请输入歌单名称" 
                class="w-full px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-[#EC4141] focus:border-transparent transition-all text-gray-900 dark:text-white placeholder-gray-400 text-sm" 
              />
              <p class="text-xs leading-relaxed text-gray-400 dark:text-white/40"> 
                创建一个空白歌单，之后可以手动添加歌曲或从其他来源导入。
              </p>
            </div>

            <div v-else-if="activeTab === 'networkImport'" key="network-import" class="flex-1 flex flex-col space-y-3">
              <div class="space-y-1.5"> 
                <label class="block text-xs font-medium text-gray-600 dark:text-gray-300">选择音源</label> 
                <div class="relative">
                  <button
                    type="button" 
                    :disabled="importing"
                    class="w-full flex items-center justify-between px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700 text-sm transition-all hover:border-gray-300 dark:hover:border-gray-600 disabled:opacity-50"
                    @click="toggleSourceDropdown"
                  >
                    <span class="text-gray-900 dark:text-white">{{ selectedSourceName }}</span>
                    <svg
                      class="w-4 h-4 text-gray-400 transition-transform duration-200"
                      :class="{ 'rotate-180': sourceDropdownOpen }"
                      fill="none" viewBox="0 0 24 24" stroke="currentColor"
                    >
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>

                  <Transition name="dropdown-fade">
                    <div
                      v-if="sourceDropdownOpen"
                      class="absolute z-20 left-0 right-0 mt-1 rounded-xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-lg overflow-hidden max-h-60 overflow-y-auto"
                    >
                      <button
                        v-for="src in importSources"
                        :key="src.key"
                        type="button"
                        class="w-full flex items-center justify-between px-4 py-2.5 text-sm transition-colors"
                        :class="selectedSource === src.key
                          ? 'bg-red-50 dark:bg-red-500/10 text-[#EC4141] font-medium'
                          : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/5'"
                        @click="handleSelectSource(src.key)"
                      >
                        <span>{{ src.name }}</span>
                        <svg
                          v-if="selectedSource === src.key"
                          class="w-4 h-4"
                          fill="none" viewBox="0 0 24 24" stroke="currentColor"
                        >
                          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
                        </svg>
                      </button>
                    </div>
                  </Transition>

                  <div
                    v-if="sourceDropdownOpen"
                    class="fixed inset-0 z-10"
                    @click="closeSourceDropdown"
                  ></div>
                </div>
              </div>
              <div class="space-y-1.5"> 
                <label class="block text-xs font-medium text-gray-600 dark:text-gray-300"> 
                  {{ currentSourceType === 'musicfree'
                    ? '歌单名称或关键词'
                    : currentSourceType === 'favorites'
                      ? '收藏夹链接或 ID'
                      : '歌单链接或 ID' }}
                </label>
                <input
                  ref="importInputRef" 
                  v-model="importInput" 
                  type="text"
                  :disabled="importing" 
                  :placeholder="currentSourceType === 'musicfree'
                    ? '输入歌单名称搜索并导入'
                    : currentSourceType === 'favorites'
                      ? '粘贴收藏夹分享链接或输入收藏夹 ID'
                      : '粘贴歌单分享链接或输入歌单 ID'"
                  class="w-full px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-[#EC4141] focus:border-transparent transition-all text-gray-900 dark:text-white placeholder-gray-400 text-sm disabled:opacity-50" 
                  @input="importPreview = null"
                />
              </div>
              <div class="space-y-1.5"> 
                <label class="block text-xs font-medium text-gray-600 dark:text-gray-300"> 
                  歌单重命名 <span class="text-gray-400 dark:text-gray-500 font-normal">（可选）</span> 
                </label> 
                <input
                  ref="importRenameRef" 
                  v-model="importRename" 
                  type="text"
                  :disabled="importing" 
                  placeholder="导入后给歌单起个新名字" 
                  class="w-full px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-[#EC4141] focus:border-transparent transition-all text-gray-900 dark:text-white placeholder-gray-400 text-sm disabled:opacity-50" 
                />
              </div>
              <div
                v-if="importPreview"
                class="flex items-center gap-3 p-3 rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700"
              >
                <img
                  v-if="importPreview.info?.img"
                  :src="importPreview.info.img"
                  referrerpolicy="no-referrer"
                  class="w-12 h-12 rounded-lg object-cover shrink-0"
                />
                <div
                  v-else
                  class="w-12 h-12 rounded-lg bg-gray-200 dark:bg-gray-700 shrink-0 flex items-center justify-center"
                >
                  <svg class="w-5 h-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2z" />
                  </svg>
                </div>
                <div class="flex-1 min-w-0">
                  <div class="text-sm font-medium text-gray-900 dark:text-white truncate">
                    {{ importPreview.info?.name || '未命名歌单' }}
                  </div>
                  <div class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                    共 {{ importPreview.songs.length }} 首歌曲 · 确认无误后点击「确认导入」
                  </div>
                </div>
                <button
                  type="button"
                  :disabled="importing" 
                  class="shrink-0 px-3 py-1.5 rounded-lg text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-200/60 dark:hover:bg-white/10 transition-colors disabled:opacity-50"
                  @click="importPreview = null"
                >
                  重新搜索
                </button>
              </div>

              <div class="text-xs text-gray-400 dark:text-white/40 leading-relaxed"> 
                {{ currentSourceType === 'favorites'
                  ? '打开哔哩哔哩，找到想导入的收藏夹，复制链接粘贴到上方，先搜索预览，确认无误后再导入。'
                  : '打开对应平台 App，找到想导入的歌单，点击分享并复制链接，粘贴到上方，先搜索预览，确认无误后再导入。仅支持公开歌单。' }}
              </div> 
              <div 
                v-if="importError" 
                class="flex items-start gap-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 text-xs" 
              > 
                <span>{{ importError }}</span> 
              </div> 
            </div>

            <div
              v-else-if="activeTab === 'localFolderImport'" 
              key="local-folder-import" 
              class="flex-1 flex flex-col space-y-4"
            >
              <div class="space-y-1.5"> 
                <label class="block text-xs font-medium text-gray-600 dark:text-gray-300"> 
                  歌单名称 <span class="text-[#EC4141]">*</span> 
                </label>
                <input
                  ref="localPlaylistNameRef" 
                  v-model="localPlaylistName" 
                  type="text"
                  :disabled="importing" 
                  placeholder="请输入新歌单名称" 
                  class="w-full px-4 py-2.5 rounded-xl bg-gray-50 dark:bg-black/20 border border-gray-200 dark:border-gray-700 focus:outline-none focus:ring-2 focus:ring-[#EC4141] focus:border-transparent transition-all text-gray-900 dark:text-white placeholder-gray-400 text-sm disabled:opacity-50" 
                />
              </div>

              <div class="space-y-1.5 flex-1 flex flex-col">
                <label class="block text-xs font-medium text-gray-600 dark:text-gray-300">
                  音乐文件夹 <span class="text-[#EC4141]">*</span>
                </label>
                <button
                  type="button"
                  :disabled="importing"
                  class="drop-zone"
                  :class="{
                    'drop-zone--active': isDragOver,
                    'drop-zone--filled': localFolderPath.length > 0 || !!cloudPicked,
                  }"
                  @click="handleChooseLocalFolder"
                >
                  <div class="drop-zone-inner">
                    <FolderOpen v-if="localFolderPath" class="drop-zone-icon drop-zone-icon--filled" />
                    <FolderOpen v-else class="drop-zone-icon" />
                    <p v-if="localFolderPath" class="drop-zone-text filled-text">
                      {{ localFolderPath.split(/[\\/]/).pop() || localFolderPath }}
                    </p>
                    <p v-else-if="cloudPicked" class="drop-zone-text filled-text">
                      {{ cloudPickedLabel }}
                    </p>
                    <p v-else class="drop-zone-text">
                      点击选择文件夹，或拖入文件夹
                    </p>
                  </div>
                </button>

                <!-- 网盘文件夹（已绑定网盘才显示；与本地文件夹互斥，后选生效） -->
                <div v-if="hasCloudAccount" class="rounded-xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10">
                  <button
                    type="button"
                    class="flex w-full items-center gap-2.5 px-4 py-3 text-left transition-colors hover:bg-white/40 dark:hover:bg-white/10"
                    :aria-expanded="cloudBrowserExpanded"
                    :disabled="importing"
                    @click="cloudBrowserExpanded = !cloudBrowserExpanded"
                  >
                    <Cloud class="h-4 w-4 shrink-0" :class="cloudPicked ? 'text-[#EC4141]' : 'text-gray-400 dark:text-gray-500'" :stroke-width="2.2" />
                    <span class="min-w-0 flex-1 truncate text-sm font-medium text-gray-800 dark:text-gray-200">
                      {{ cloudPicked ? cloudPickedLabel : '选择网盘文件夹' }}
                    </span>
                    <span v-if="cloudPicked" class="shrink-0 text-xs text-[#EC4141]" @click.stop="cloudPicked = null">
                      清除
                    </span>
                    <svg
                      class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 dark:text-gray-500"
                      :class="{ 'rotate-180': cloudBrowserExpanded }"
                      fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.2"
                    >
                      <path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
                    </svg>
                  </button>
                  <div v-if="cloudBrowserExpanded" class="max-h-64 overflow-y-auto border-t border-black/5 dark:border-white/10">
                    <CloudFolderBrowser pick-mode @pick="handleCloudPick" />
                  </div>
                </div>
              </div>

              <p class="text-xs leading-relaxed text-gray-400 dark:text-white/40">
                {{ cloudPicked
                  ? '将递归读取所选网盘文件夹及其子文件夹中的音乐文件，并创建为一个独立歌单，歌曲保留网盘引用，播放时在线获取。'
                  : '将递归读取所选文件夹及其子文件夹中的音乐文件，并创建为一个独立歌单。' }}
              </p>

              <div
                v-if="localImportError" 
                class="flex items-start gap-2 rounded-lg bg-red-50 p-2.5 text-xs text-red-600 dark:bg-red-500/10 dark:text-red-400" 
              >
                <span>{{ localImportError }}</span> 
              </div>
            </div>

            <div
              v-else-if="activeTab === 'backupImport'"
              key="backup-import"
              class="flex-1 flex flex-col space-y-4"
            >
              <div class="space-y-1.5 flex-1 flex flex-col">
                <label class="block text-xs font-medium text-gray-600 dark:text-gray-300"> 
                  备份/播放列表文件 <span class="text-[#EC4141]">*</span>
                </label>
                <button
                  type="button"
                  :disabled="importing" 
                  class="drop-zone flex-1"
                  :class="{
                    'drop-zone--active': isDragOver,
                    'drop-zone--filled': backupFilePath.length > 0,
                  }"
                  @click="handleChooseBackupFile"
                >
                  <div class="drop-zone-inner">
                    <FileJson v-if="backupFilePath" class="drop-zone-icon drop-zone-icon--filled" />
                    <FileUp v-else class="drop-zone-icon" />
                    <p v-if="backupFilePath" class="drop-zone-text filled-text">
                      {{ backupFileName }}
                    </p>
                    <p v-else class="drop-zone-text">
                      点击选择文件，或拖入 .json / .zip / .m3u / .m3u8 / .txt 文件
                    </p>
                  </div>
                </button>
              </div>

              <div
                v-if="!backupIsJson && backupPreviewPlaylists.length > 0"
                class="space-y-2"
              >
                <div class="flex items-center gap-2 text-xs font-medium text-green-600 dark:text-green-400">
                  <FileJson class="h-4 w-4" />
                  {{ backupDetectedFormat }}
                </div>
                <div class="max-h-32 overflow-y-auto space-y-1.5 rounded-xl bg-gray-50 dark:bg-black/20 p-2.5">
                  <div
                    v-for="(pl, idx) in backupPreviewPlaylists"
                    :key="idx"
                    class="flex items-center justify-between text-xs"
                  >
                    <span class="truncate text-gray-700 dark:text-gray-300">{{ pl.name }}</span>
                    <span class="shrink-0 text-gray-400 dark:text-gray-500">{{ pl.songs.length }} 首</span>
                  </div>
                </div>
              </div>

              <div
                v-if="backupIsJson && backupPluginResult"
                class="space-y-2"
              >
                <div class="flex items-center gap-2 text-xs font-medium text-green-600 dark:text-green-400">
                  <FileJson class="h-4 w-4" />
                  {{ backupDetectedFormat }}
                </div>
                <div v-if="backupPluginResult.associations.length" class="space-y-1">
                  <div
                    v-for="assoc in backupPluginResult.associations"
                    :key="assoc.pluginId + assoc.platform"
                    class="flex items-center justify-between rounded-lg bg-gray-50 dark:bg-black/20 px-2.5 py-1.5 text-xs"
                  >
                    <div class="min-w-0">
                      <span class="truncate font-medium text-gray-700 dark:text-gray-300">{{ assoc.pluginName }}</span>
                      <span class="ml-1 text-gray-400 dark:text-gray-500">{{ assoc.platform }}</span>
                    </div>
                    <div class="shrink-0 flex items-center gap-1.5">
                      <span class="text-gray-500 dark:text-gray-400">{{ assoc.songCount }} 首</span>
                      <span v-if="!assoc.enabled" class="text-amber-500 text-[10px]">未启用</span>
                    </div>
                  </div>
                </div>
                <div v-if="backupPluginResult.missingPlugins.length" class="space-y-1">
                  <div
                    v-for="missing in backupPluginResult.missingPlugins"
                    :key="missing.platform"
                    class="flex items-center justify-between rounded-lg bg-amber-50 dark:bg-amber-500/10 px-2.5 py-1.5 text-xs"
                  >
                    <span class="text-amber-700 dark:text-amber-300">需要 {{ missing.platform }} 插件</span>
                    <span class="shrink-0 text-amber-600 dark:text-amber-400">{{ missing.songCount }} 首未导入</span>
                  </div>
                </div>
              </div>

              <p class="text-xs leading-relaxed text-gray-400 dark:text-white/40"> 
                支持 BakaMusic / MusicFree / 洛雪音乐 JSON 备份（自动识别本地文件和在线插件）、ZIP 压缩包、M3U / M3U8 播放列表、椒盐音乐导出格式。JSON 备份会自动匹配已安装的在线音源插件，有本地文件路径的歌曲直接作为本地歌曲导入。
              </p>

              <div
                v-if="backupImportError"
                class="flex items-start gap-2 rounded-lg bg-red-50 p-2.5 text-xs text-red-600 dark:bg-red-500/10 dark:text-red-400" 
              >
                <span>{{ backupImportError }}</span>
              </div>
            </div>
          </Transition> 
          </div>
        </div>

        <div class="px-4 py-3 bg-gray-50/50 dark:bg-white/5 flex gap-3 flex-col sm:flex-row-reverse"> 
          <button
            @click="handleConfirm" 
            :disabled="!canConfirm" 
            class="w-full inline-flex justify-center items-center gap-2 rounded-xl border border-transparent shadow-sm px-4 py-2 text-base font-medium text-white focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-[#EC4141] sm:text-sm transition-all duration-200 bg-[#EC4141] hover:bg-red-600 disabled:opacity-50 disabled:cursor-not-allowed" 
          >
            <Loader2 v-if="importing" class="h-4 w-4 animate-spin" /> 
            {{ confirmText }} 
          </button>
          <button
            @click="handleClose" 
            :disabled="importing" 
            class="w-full inline-flex justify-center rounded-xl border border-gray-300 shadow-sm px-4 py-2 bg-white text-base font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500 sm:text-sm transition-all duration-200 dark:bg-gray-800 dark:text-gray-200 dark:border-gray-600 dark:hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed" 
          >
            取消
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped> /* 样式 */
.tab-fade-enter-active, /* 样式 */
.tab-fade-leave-active { /* 样式 */
  transition: opacity 0.2s ease, transform 0.2s ease; /* 样式 */
}
.tab-fade-enter-from { /* 样式 */
  opacity: 0;
  transform: translateX(8px); /* 样式 */
}
.tab-fade-leave-to { /* 样式 */
  opacity: 0;
  transform: translateX(-8px); /* 样式 */
}

.dropdown-fade-enter-active,
.dropdown-fade-leave-active {
  transition: opacity 0.15s ease, transform 0.15s ease;
}
.dropdown-fade-enter-from {
  opacity: 0;
  transform: translateY(-4px);
}
.dropdown-fade-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

/* ==================== 共享拖放区域样式（与音乐库设置页拖拽框材质统一） ==================== */
.drop-zone {
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 20px;
  border: none;
  border-radius: 12px;
  background: #f9fafb;
  color: inherit;
  cursor: pointer;
  font: inherit;
  transition: background 0.2s ease, transform 0.2s ease;
}

.drop-zone:hover:not(:disabled) {
  background: #f3f4f6;
  transform: translateY(-1px);
}

.drop-zone--active {
  background: rgba(236, 65, 65, 0.06);
  transform: scale(1.01);
}

.drop-zone--filled {
  background: #f3f4f6;
}

.drop-zone--filled:hover:not(:disabled) {
  background: #e5e7eb;
}

.drop-zone:disabled {
  cursor: not-allowed;
  opacity: 0.62;
  transform: none;
}

.drop-zone-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1;
  padding: 20px 0 16px;
}

.drop-zone-icon {
  width: 40px;
  height: 40px;
  color: rgba(71, 85, 105, 0.5);
  margin-bottom: 12px;
  transition: color 0.2s ease;
}

.drop-zone--active .drop-zone-icon {
  color: #EC4141;
}

.drop-zone-icon--filled {
  color: rgba(34, 197, 94, 0.9);
}

.drop-zone-text {
  font-size: 0.95rem;
  color: rgba(71, 85, 105, 0.7);
  margin: 0;
  text-align: center;
  transition: color 0.2s ease;
}

.drop-zone--active .drop-zone-text {
  color: #EC4141;
  font-weight: 600;
}

.drop-zone-text.filled-text {
  color: rgb(55 65 81);
  font-weight: 500;
  word-break: break-all;
}

</style>

<style>
/* ==================== 深色模式 - 拖放区域 ==================== */
html.dark .drop-zone {
  background: rgba(0, 0, 0, 0.2);
  border: 1.5px dashed rgba(255, 255, 255, 0.2);
}

html.dark .drop-zone:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.25);
  border-color: rgba(255, 255, 255, 0.35);
  border-style: solid;
}

html.dark .drop-zone--filled {
  background: rgba(0, 0, 0, 0.25);
}

html.dark .drop-zone--filled:hover:not(:disabled) {
  background: rgba(0, 0, 0, 0.3);
}

html.dark .drop-zone-icon {
  color: rgba(255, 255, 255, 0.4);
}

html.dark .drop-zone-text {
  color: rgba(255, 255, 255, 0.5);
}

html.dark .drop-zone-text.filled-text {
  color: rgb(229 231 235);
}
</style>
