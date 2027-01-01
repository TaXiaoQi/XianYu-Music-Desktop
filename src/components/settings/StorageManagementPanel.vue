<script setup lang="ts">
// 存储管理面板：仅渲染共享 Core 返回的分类元数据与占用数据，操作委托给 storageApi。
import { computed, ref, watch } from 'vue';
import { RefreshCw, X } from 'lucide-vue-next';

import { useToast } from '../../composables/toast';
import { storageApi } from '../../services/tauri/storageApi';
import { errorText } from '../../services/tauri/invoke';
import type { StorageCategoryInfoData } from '../../services/tauri/contractsCommands';
import ConfirmModal from '../overlays/ConfirmModal.vue';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{
  close: [];
  cleared: [];
}>();

const { showToast } = useToast();

const report = ref<Awaited<ReturnType<typeof storageApi.getReport>> | null>(null);
const loading = ref(false);
const busy = ref(false);
const loadError = ref('');
const pendingConfirm = ref<{ id: string | null; title: string; content: string } | null>(null);

const categoryNames: Record<string, { title: string; subtitle: string }> = {
  stream_cache: { title: '在线播放流缓存', subtitle: '边下边存的音频分片，清理后重播重新缓存' },
  remote_audio: { title: '远程音乐库音频缓存', subtitle: 'WebDAV 等远端歌曲下载缓存' },
  video_background: { title: '视频背景缓存', subtitle: '播放页动态视频背景文件' },
  cover_cache: { title: '封面图片缓存', subtitle: '清理后同步重置封面路径索引，不删歌曲' },
  online_images: { title: '在线封面图片缓存', subtitle: '在线歌单与榜单封面图片' },
  artwork_cache: { title: '媒体通知封面缓存', subtitle: '系统媒体控制组件使用的封面缓存' },
  sheet_cache: { title: '歌单详情缓存', subtitle: '已缓存的歌单详情列表' },
  temp_files: { title: '解密与临时文件', subtitle: '播放或转码过程产生的临时文件' },
  opened_files: { title: '外部打开临时副本', subtitle: '系统外部打开音频时生成的临时副本' },
  library_snapshot: { title: '曲库启动快照', subtitle: '仅加速下次启动展示，清理后会从数据库重建' },
  library_db: { title: '曲库数据库', subtitle: '保存歌曲索引、歌单与设置，不可作为缓存删除' },
};

const groupNames: Record<string, string> = {
  media: '媒体与音频',
  covers: '封面与图片',
  online: '在线数据',
  temp: '临时文件',
  library: '曲库数据',
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
};

const groups = computed(() => {
  const order = ['media', 'covers', 'online', 'temp', 'library'];
  const map = new Map<string, StorageCategoryInfoData[]>();
  for (const item of report.value?.categories ?? []) {
    const list = map.get(item.group) ?? [];
    list.push(item);
    map.set(item.group, list);
  }
  return order
    .filter((key) => map.has(key))
    .map((key) => ({ key, title: groupNames[key] ?? key, items: map.get(key) ?? [] }));
});

const clearableBytes = computed(() => report.value?.clearableBytes ?? 0);

const refresh = async () => {
  if (loading.value) return;
  loading.value = true;
  loadError.value = '';
  try {
    report.value = await storageApi.getReport();
  } catch (error) {
    loadError.value = errorText(error);
  } finally {
    loading.value = false;
  }
};

watch(
  () => props.visible,
  (value) => {
    if (value) void refresh();
  },
);

const categoryTitle = (id: string) => categoryNames[id]?.title ?? id;
const categorySubtitle = (id: string) => categoryNames[id]?.subtitle ?? '应用私有缓存目录';

const requestClear = (item: StorageCategoryInfoData) => {
  if (!item.clearable || busy.value) return;
  pendingConfirm.value = {
    id: item.id,
    title: `清理${categoryTitle(item.id)}`,
    content: `预计释放 ${formatBytes(item.bytes)}。不会删除本地歌曲文件、歌单或数据库本体。`,
  };
};

const requestClearAll = () => {
  if (busy.value || clearableBytes.value === 0) return;
  pendingConfirm.value = {
    id: null,
    title: '清理全部安全缓存',
    content: `将清理全部可安全清理的缓存（约 ${formatBytes(clearableBytes.value)}）并重置封面索引。不会删除本地歌曲文件、歌单或数据库。`,
  };
};

const confirmPending = async () => {
  const target = pendingConfirm.value;
  pendingConfirm.value = null;
  if (!target || busy.value) return;
  busy.value = true;
  try {
    if (target.id === null) {
      const result = await storageApi.clearAll();
      const allOk = result.failedFiles === 0 && result.items.every((item) => item.ok);
      showToast(
        allOk
          ? `已释放 ${formatBytes(result.freedBytes)} 空间`
          : '部分文件清理失败，可在关闭占用后重试',
        allOk ? 'success' : 'error',
      );
    } else {
      const result = await storageApi.clearCategory(target.id);
      if (result.ok) {
        showToast(`已释放 ${formatBytes(result.freedBytes)} 空间`, 'success');
      } else {
        showToast(result.error ?? '部分文件清理失败', 'error');
      }
    }
    emit('cleared');
    await refresh();
  } catch (error) {
    showToast(`操作失败：${errorText(error)}`, 'error');
  } finally {
    busy.value = false;
  }
};

const vacuumDb = async () => {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await storageApi.vacuumDatabase();
    showToast(`数据库压缩完成，节省 ${formatBytes(result.savedBytes)}`, 'success');
    await refresh();
  } catch (error) {
    showToast(`数据库压缩失败：${errorText(error)}`, 'error');
  } finally {
    busy.value = false;
  }
};
</script>

<template>
  <Teleport to="body">
    <Transition name="modal-pop">
      <div
        v-if="props.visible"
        class="fixed inset-0 z-[9990] grid place-items-center bg-black/40 backdrop-blur-sm select-none"
        @click.self="!busy && emit('close')"
      >
        <div class="w-full max-w-xl rounded-2xl bg-white dark:bg-zinc-900 border border-black/10 dark:border-white/10 shadow-2xl overflow-hidden flex flex-col max-h-[80vh]">
          <header class="flex items-center justify-between px-6 py-4 border-b border-black/5 dark:border-white/10">
            <div>
              <h3 class="text-base font-bold text-gray-800 dark:text-white">存储管理</h3>
              <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">统一统计各缓存目录，清理不影响歌曲文件与歌单</p>
            </div>
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-gray-600 dark:text-gray-300 transition-colors"
                :disabled="loading || busy"
                title="刷新"
                @click="void refresh()"
              >
                <RefreshCw class="h-4 w-4" :class="loading ? 'animate-spin' : ''" />
              </button>
              <button
                type="button"
                class="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 text-gray-600 dark:text-gray-300 transition-colors"
                :disabled="busy"
                title="关闭"
                @click="emit('close')"
              >
                <X class="h-4 w-4" />
              </button>
            </div>
          </header>

          <div class="px-6 py-4 space-y-3 overflow-y-auto flex-1">
            <div v-if="loading && !report" class="py-10 text-center text-sm text-gray-500 dark:text-gray-400">正在统计各缓存目录…</div>
            <div v-else-if="loadError && !report" class="py-10 text-center space-y-3">
              <p class="text-sm text-[#EC4141]">{{ loadError }}</p>
              <button type="button" class="px-4 py-1.5 rounded-lg text-xs font-semibold bg-gray-100 dark:bg-white/10" @click="void refresh()">重试</button>
            </div>
            <template v-else>
              <div class="rounded-xl p-4 bg-gray-50 dark:bg-white/5 border border-black/5 dark:border-white/5 space-y-3">
                <div class="flex items-center justify-between text-sm">
                  <span class="text-gray-500 dark:text-gray-400">已用合计 <strong class="text-gray-800 dark:text-gray-100">{{ formatBytes(report?.totalBytes ?? 0) }}</strong></span>
                  <span class="text-gray-500 dark:text-gray-400">可清理 <strong class="text-[#EC4141]">{{ formatBytes(clearableBytes) }}</strong></span>
                </div>
                <div class="flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    :disabled="busy"
                    class="settings-action-button"
                    :class="busy ? 'settings-action-button--disabled' : 'settings-action-button--soft'"
                    @click="void vacuumDb()"
                  >{{ busy ? '处理中…' : '压缩曲库数据库' }}</button>
                  <button
                    type="button"
                    :disabled="busy || clearableBytes === 0"
                    class="settings-action-button"
                    :class="busy || clearableBytes === 0 ? 'settings-action-button--disabled' : 'settings-action-button--solid'"
                    @click="requestClearAll"
                  >一键清理全部</button>
                </div>
              </div>

              <div v-for="group in groups" :key="group.key" class="space-y-2 pt-1">
                <h4 class="text-xs font-semibold text-gray-400 dark:text-gray-500 px-1">{{ group.title }}</h4>
                <div class="rounded-xl divide-y divide-black/5 dark:divide-white/5 border border-black/5 dark:border-white/5">
                  <div v-for="item in group.items" :key="item.id" class="px-4 py-3 flex items-center justify-between gap-3">
                    <div class="min-w-0">
                      <div class="text-sm font-medium text-gray-800 dark:text-gray-200">{{ categoryTitle(item.id) }}</div>
                      <div class="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5">{{ categorySubtitle(item.id) }} · {{ item.files }} 个文件</div>
                    </div>
                    <div class="flex items-center gap-3 shrink-0">
                      <span class="text-xs font-semibold text-gray-700 dark:text-gray-300 tabular-nums">{{ formatBytes(item.bytes) }}</span>
                      <button
                        v-if="item.clearable"
                        type="button"
                        :disabled="busy"
                        class="settings-action-button"
                        :class="busy ? 'settings-action-button--disabled' : 'settings-action-button--solid'"
                        @click="requestClear(item)"
                      >清理</button>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>

  <ConfirmModal
    :visible="pendingConfirm !== null"
    :title="pendingConfirm?.title ?? ''"
    :content="pendingConfirm?.content ?? ''"
    @cancel="pendingConfirm = null"
    @confirm="void confirmPending()"
  />
</template>

<style scoped>
.settings-action-button {
  min-height: 32px;
  padding: 0 12px;
  border: 1px solid rgba(236, 65, 65, 0.14);
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  transition: background-color 160ms ease, opacity 160ms ease;
}
.settings-action-button--solid {
  background: rgba(236, 65, 65, 0.1);
  color: #ec4141;
}
.settings-action-button--solid:hover:not(:disabled) {
  background: rgba(236, 65, 65, 0.18);
}
.settings-action-button--soft {
  background: rgba(0, 0, 0, 0.04);
  color: #4b5563;
}
.dark .settings-action-button--soft {
  background: rgba(255, 255, 255, 0.08);
  color: #d1d5db;
}
.settings-action-button--disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
</style>
