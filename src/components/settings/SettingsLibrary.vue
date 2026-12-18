<template>
    <div>
        <div class="setting-item-group">
            <h2
                class="mb-3 flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200"
            >
                <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
                {{ sectionTitle }}
            </h2>
            <button
                @click="pickAndAddFolder"
                type="button"
                :disabled="scanBusy"
                class="drop-zone"
            >
                <div class="drop-zone-inner">
                    <svg
                        class="drop-zone-icon"
                        xmlns="http://www.w3.org/2000/svg"
                        width="40"
                        height="40"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                    >
                        <path
                            d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
                        />
                        <line x1="12" y1="11" x2="12" y2="17" />
                        <polyline points="9 14 12 11 15 14" />
                    </svg>

                    <template v-if="!hasFolders">
                        <p class="drop-zone-text highlight">
                            {{ dropZoneHint }}
                        </p>
                    </template>

                    <template v-else>
                        <p class="drop-zone-text">{{ dropZoneHint }}</p>
                    </template>
                </div>
            </button>

            <div class="short-audio-filter short-audio-filter--panel">
                <div class="short-audio-row">
                    <div class="short-audio-copy">
                        <div class="short-audio-title">排除短音频</div>
                        <div class="short-audio-desc">
                            低于指定秒数的音频不会加入音乐库，0 表示关闭。
                        </div>
                    </div>
                    <label class="short-audio-input-wrap">
                        <input
                            :value="minDurationSeconds"
                            @change="onMinDurationInput"
                            class="h-8 rounded-lg border border-black/10 bg-white/45 px-3 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
                            type="number"
                            min="0"
                            step="1"
                            inputmode="numeric"
                        />
                        <span>秒</span>
                    </label>
                </div>

                <div class="short-audio-row">
                    <div class="short-audio-copy">
                        <div class="short-audio-title">排除小文件</div>
                        <div class="short-audio-desc">
                            低于指定大小的音频不会加入音乐库，0 表示关闭。
                        </div>
                    </div>
                    <label class="short-audio-input-wrap">
                        <input
                            :value="minFileSizeMb"
                            @change="onMinFileSizeInput"
                            class="h-8 rounded-lg border border-black/10 bg-white/45 px-3 text-xs text-gray-800 outline-none transition placeholder:text-gray-400 focus:border-[#EC4141]/50 focus:bg-white/70 focus:ring-2 focus:ring-[#EC4141]/10 dark:border-white/10 dark:bg-white/5 dark:text-gray-100 dark:placeholder:text-white/35 dark:focus:bg-white/10"
                            type="number"
                            min="0"
                            max="500"
                            step="0.1"
                            inputmode="decimal"
                        />
                        <span>MB</span>
                    </label>
                </div>
            </div>

            <!-- 本地文件夹：点击展开/收起文件夹列表 -->
            <button
                v-if="hasFolders"
                type="button"
                class="mb-2 flex w-full items-center gap-4 rounded-xl border border-gray-200/40 bg-white/20 px-4 py-3 text-left transition-colors hover:bg-white/40 dark:border-gray-800/40 dark:bg-black/10 dark:hover:bg-white/10"
                :aria-expanded="localFoldersExpanded"
                @click="localFoldersExpanded = !localFoldersExpanded"
            >
                <span class="min-w-0 flex-1 text-sm font-medium text-gray-800 dark:text-gray-200">本地文件夹</span>
                <span class="shrink-0 text-xs text-gray-500 dark:text-gray-400">
                    共 {{ folders.length }} 个
                </span>
                <ChevronDown
                    class="h-4 w-4 shrink-0 text-gray-400 transition-transform duration-200 dark:text-gray-500"
                    :class="{ 'rotate-180': localFoldersExpanded }"
                    :stroke-width="2.2"
                />
            </button>

            <div
                v-if="hasFolders && localFoldersExpanded"
                class="mb-4 overflow-hidden rounded-2xl border border-gray-200/40 bg-white/20 dark:border-gray-800/40 dark:bg-black/10"
            >
                <div
                    v-for="folder in folders"
                    :key="folder.path"
                    class="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-white/40 dark:hover:bg-white/10"
                >
                    <svg
                        class="shrink-0 text-gray-500 dark:text-gray-400"
                        xmlns="http://www.w3.org/2000/svg"
                        width="20"
                        height="20"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                    >
                        <path
                            d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"
                        />
                    </svg>
                    <div class="min-w-0 flex-1">
                        <div class="truncate text-sm font-medium text-gray-800 dark:text-gray-200" :title="folder.path">
                            {{ folder.path }}
                        </div>
                        <div class="text-xs text-gray-500 dark:text-gray-400">
                            {{ folderStatLabel(folder) }}
                        </div>
                    </div>
                    <button
                        title="移除文件夹"
                        class="shrink-0 rounded-lg p-1.5 text-gray-400 transition hover:bg-[#EC4141]/10 hover:text-[#EC4141] dark:hover:text-[#ff8b8b]"
                        @click="askToRemoveFolder(folder.path)"
                    >
                        <svg
                            xmlns="http://www.w3.org/2000/svg"
                            width="18"
                            height="18"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            stroke-width="2"
                            stroke-linecap="round"
                            stroke-linejoin="round"
                        >
                            <polyline points="3 6 5 6 21 6" />
                            <path
                                d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"
                            />
                            <line x1="10" y1="11" x2="10" y2="17" />
                            <line x1="14" y1="11" x2="14" y2="17" />
                        </svg>
                    </button>
                </div>
            </div>

            <div class="scan-status-card" v-if="showScanCard">
                <div class="scan-status-header">
                    <div class="scan-status-title">{{ scanPhaseLabel }}</div>
                    <div class="scan-status-count" v-if="scanCountText">
                        {{ scanCountText }}
                    </div>
                </div>
                <div class="scan-status-bar">
                    <div
                        class="scan-status-bar-fill"
                        :class="scanBarClass"
                        :style="scanBarStyle"
                    ></div>
                </div>
                <div
                    class="scan-status-path"
                    v-if="scanFolderPath"
                    :title="scanFolderPath"
                >
                    {{ scanFolderPath }}
                </div>
            </div>

            <div class="scan-error-card" v-else-if="hasScanError">
                <div class="scan-error-title">上次扫描失败</div>
                <div class="scan-error-text">{{ scanError }}</div>
            </div>
        </div>

        <!-- 局域网共享：独立分组标题 -->
        <div class="setting-item-group">
            <h2
                class="mb-3 flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200"
            >
                <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
                局域网共享文件夹
            </h2>
            <div class="network-share-row">
                <div class="network-share-copy">
                    <div class="network-share-desc">
                        支持 NAS、SMB 共享和映射网络驱动器，例如 \\NAS\Music。
                    </div>
                </div>
                <button
                    class="network-share-button"
                    type="button"
                    :disabled="scanBusy"
                    @click="shareDialogVisible = true"
                >
                    输入共享路径
                </button>
            </div>
        </div>

        <!-- 网盘文件夹：独立分组标题 -->
        <div class="setting-item-group">
            <h2
                class="mb-3 flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200"
            >
                <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
                网盘文件夹
            </h2>
            <p class="mb-3 text-xs text-gray-500 dark:text-gray-400">
                浏览已绑定网盘的目录，可直接试听或下载到音乐库。
            </p>
            <CloudFolderBrowser />
        </div>

        <SettingsRemoteLibrary />

        <div class="setting-item-group">
            <h2
                class="mb-3 flex items-center gap-2 text-sm font-bold text-gray-800 dark:text-gray-200"
            >
                <span class="h-4 w-1 rounded-full bg-[#EC4141]"></span>
                回收站
            </h2>
            <div class="short-audio-filter short-audio-filter--panel">
                <div class="short-audio-row">
                    <div class="short-audio-copy">
                        <div class="short-audio-title">已移入回收站的歌曲</div>
                        <div class="short-audio-desc">
                            {{ trashSummary }}
                        </div>
                    </div>
                    <div class="flex items-center gap-2">
                        <button
                            type="button"
                            class="rounded-lg border border-black/10 px-3 py-1 text-xs transition disabled:opacity-40 dark:border-white/10"
                            :disabled="trashBusy || trashEntries.length === 0"
                            @click="restoreAllTrash"
                        >
                            全部恢复
                        </button>
                        <button
                            type="button"
                            class="rounded-lg border border-[#EC4141]/40 px-3 py-1 text-xs text-[#EC4141] transition disabled:opacity-40"
                            :disabled="trashBusy || trashEntries.length === 0"
                            @click="purgeTrash"
                        >
                            清空回收站
                        </button>
                    </div>
                </div>
                <div v-if="trashEntries.length > 0" class="mt-2 space-y-1">
                    <div
                        v-for="entry in trashEntries.slice(0, 5)"
                        :key="entry.slot"
                        class="flex items-center justify-between gap-3 text-xs text-gray-600 dark:text-gray-300"
                    >
                        <span class="truncate">{{ entry.name }}</span>
                        <button
                            type="button"
                            class="shrink-0 text-[#EC4141] disabled:opacity-40"
                            :disabled="trashBusy"
                            @click="restoreOne(entry)"
                        >
                            恢复
                        </button>
                    </div>
                    <div
                        v-if="trashEntries.length > 5"
                        class="text-xs text-gray-400 dark:text-white/35"
                    >
                        还有 {{ trashEntries.length - 5 }} 个文件，恢复或清空其一后继续显示
                    </div>
                </div>
                <div v-else class="mt-2 text-xs text-gray-400 dark:text-white/35">
                    回收站为空。删除歌曲时选择「移入回收站」会出现在这里，30 天后自动清理。
                </div>
            </div>
        </div>

        <ConfirmModal
            :content="removeConfirmText"
            title="移除文件夹"
            :visible="removeConfirmVisible"
            @cancel="removeConfirmVisible = false"
            @confirm="finalizeRemove"
        />
        <ModernInputModal
            @confirm="submitSharePath"
            title="添加局域网共享文件夹"
            placeholder="\\NAS\Music"
            confirm-text="添加"
            v-model:visible="shareDialogVisible"
        />
    </div>
</template>

<script setup lang="ts">
import { storeToRefs } from "pinia";
import { ref, computed, onMounted } from "vue";
import { ChevronDown } from "lucide-vue-next";
import { open } from "@tauri-apps/plugin-dialog";
import ConfirmModal from "../overlays/ConfirmModal.vue";
import ModernInputModal from "../common/ModernInputModal.vue";
import SettingsRemoteLibrary from "./SettingsRemoteLibrary.vue";
import CloudFolderBrowser from "./CloudFolderBrowser.vue";
import { useLibraryStore } from "../../features/library/store";
import {
    normalizeLibraryMinDurationSeconds,
    normalizeLibraryMinFileSizeMb,
    useSettingsStore,
} from "../../features/settings/store";
import { usePlayer } from "../../features/playback";
import { useToast } from "../../composables/toast";
import { removalApi, type TrashEntry } from "../../services/tauri/removalApi";
import { errorText } from '../../services/tauri/invoke';

const player = usePlayer();
const toast = useToast();
const library = useLibraryStore();
const preferences = useSettingsStore();
const { addLibraryFolderLinked, removeLibraryFolderLinked } = player;
const { showToast } = toast;

// ---- 回收站（目录布局/配额/恢复冲突策略由共享核心实现，设置页只展示与触发） ----
const trashEntries = ref<TrashEntry[]>([]);
const trashBusy = ref(false);
const trashSummary = computed(() => {
    if (trashEntries.value.length === 0) return "暂无文件";
    const bytes = trashEntries.value.reduce((sum, entry) => sum + entry.size, 0);
    const size =
        bytes >= 1024 * 1024 * 1024
            ? `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
            : bytes >= 1024 * 1024
              ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
              : `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${trashEntries.value.length} 个文件 · ${size}，保留 30 天`;
});

const loadTrash = async () => {
    try {
        trashEntries.value = await removalApi.trashList();
    } catch (err) {
        console.error("Failed to load trash:", err);
    }
};

const restoreOne = async (entry: TrashEntry) => {
    if (trashBusy.value) return;
    trashBusy.value = true;
    try {
        const outcome = await removalApi.trashRestore(entry.slot);
        if (outcome === "restored") {
            showToast(`已恢复 ${entry.name}，重新扫描曲库后可见`, "success");
        } else if (outcome === "target_exists") {
            showToast("原位置已有同名文件，未覆盖", "error");
        } else {
            showToast("回收站里的文件已不存在", "error");
        }
        await loadTrash();
    } catch (err) {
        showToast(`恢复失败: ${errorText(err)}`, "error");
    } finally {
        trashBusy.value = false;
    }
};

const restoreAllTrash = async () => {
    if (trashBusy.value) return;
    trashBusy.value = true;
    let restored = 0;
    try {
        for (const entry of [...trashEntries.value]) {
            const outcome = await removalApi.trashRestore(entry.slot);
            if (outcome === "restored") restored += 1;
        }
        if (restored > 0) {
            showToast(`已恢复 ${restored} 个文件，重新扫描曲库后可见`, "success");
        }
        await loadTrash();
    } catch (err) {
        showToast(`恢复失败: ${errorText(err)}`, "error");
    } finally {
        trashBusy.value = false;
    }
};

const purgeTrash = async () => {
    if (trashBusy.value || trashEntries.value.length === 0) return;
    trashBusy.value = true;
    try {
        const purged = await removalApi.trashPurge(
            trashEntries.value.map((entry) => entry.slot),
        );
        showToast(`已永久删除 ${purged} 个文件`, "success");
        await loadTrash();
    } catch (err) {
        showToast(`清空失败: ${errorText(err)}`, "error");
    } finally {
        trashBusy.value = false;
    }
};

onMounted(loadTrash);
const {
    libraryFolders: folders,
    libraryScanProgress: scanProgress,
    lastLibraryScanError: scanError,
} = storeToRefs(library);
const { settings } = storeToRefs(preferences);

// 页面固定文案
const sectionTitle = "添加本地音乐";
const dropZoneHint = "点击导入文件夹，或拖入音频文件/文件夹";

type LibraryFolderRow = (typeof folders.value)[number];
const folderStatLabel = (folder: LibraryFolderRow) =>
    `${folder.song_count} 首歌曲`;

// 是否仍有扫描任务在跑
const scanBusy = computed(() => {
    const progress = scanProgress.value;
    return progress != null && !progress.done && !progress.failed;
});

const hasFolders = computed(() => folders.value.length > 0);

// 文件夹列表默认收起（避免一长串路径把设置页撑爆），点「本地文件夹」行展开
const localFoldersExpanded = ref(false);

// 短音频时长阈值的双向绑定
const minDurationSeconds = computed({
    get: () => settings.value.libraryMinDurationSeconds,
    set: (next) => {
        settings.value.libraryMinDurationSeconds =
            normalizeLibraryMinDurationSeconds(next);
    },
});

const onMinDurationInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const normalized = normalizeLibraryMinDurationSeconds(
        Number.parseFloat(input.value),
    );
    input.value = `${normalized}`;
    minDurationSeconds.value = normalized;
};

// 小文件体积阈值的双向绑定（单位 MB）
const minFileSizeMb = computed({
    get: () => settings.value.libraryMinFileSizeMb,
    set: (next) => {
        settings.value.libraryMinFileSizeMb =
            normalizeLibraryMinFileSizeMb(next);
    },
});

const onMinFileSizeInput = (event: Event) => {
    const input = event.target as HTMLInputElement;
    const normalized = normalizeLibraryMinFileSizeMb(
        Number.parseFloat(input.value),
    );
    input.value = `${normalized}`;
    minFileSizeMb.value = normalized;
};

// 扫描阶段 -> 提示文案
const SCAN_PHASE_LABELS: Record<string, string> = {
    collecting: "正在扫描文件",
    parsing: "正在解析歌曲信息",
    writing: "正在写入音乐库",
    complete: "扫描完成",
    error: "扫描失败",
};
const scanPhaseLabel = computed(() => {
    const phase = scanProgress.value?.phase;
    return (phase != null && SCAN_PHASE_LABELS[phase]) || "等待扫描";
});

const showScanCard = computed(
    () => scanBusy.value && scanProgress.value != null,
);
const hasScanError = computed(() => !!scanError.value);

const scanCountText = computed(() => {
    const progress = scanProgress.value;
    if (!progress || progress.total <= 0) {
        return "";
    }
    return `${progress.current}/${progress.total}`;
});

const scanBarClass = computed(() => ({
    indeterminate: (scanProgress.value?.total ?? 0) <= 0,
}));

const scanBarStyle = computed(() => {
    const progress = scanProgress.value;
    const ratio =
        progress && progress.total > 0
            ? Math.min(
                  100,
                  Math.max(8, (progress.current / progress.total) * 100),
              )
            : 24;
    return { width: `${ratio}%` };
});

const scanFolderPath = computed(() => scanProgress.value?.folder_path ?? "");

// 移除确认弹窗状态
const removeConfirmVisible = ref(false);
const targetRemovePath = ref("");
const removeConfirmText = ref("");
// 局域网共享路径弹窗
const shareDialogVisible = ref(false);

const pickAndAddFolder = async () => {
    if (scanBusy.value) {
        return;
    }
    const picked = await open({
        directory: true,
        multiple: false,
        title: "选择音乐文件夹",
    });
    if (typeof picked !== "string" || !picked) {
        return;
    }
    const firstImport = folders.value.length === 0;
    await addLibraryFolderLinked(picked, {
        showToast: !firstImport,
        scanOptions: {
            trigger: firstImport ? "first-import" : "folder-add",
            visibility: firstImport ? "hero" : "silent",
            sourcePath: picked,
        },
    });
};

const submitSharePath = async (rawPath: string) => {
    const path = rawPath.trim().replace(/^"|"$/g, "");
    const looksLikeUnc = path.startsWith("\\\\") || path.startsWith("//");
    if (!looksLikeUnc) {
        showToast("请输入 UNC 共享路径，例如 \\\\NAS\\Music", "error");
        return;
    }
    try {
        const firstImport = folders.value.length === 0;
        await addLibraryFolderLinked(path, {
            showToast: true,
            scanOptions: {
                trigger: firstImport ? "first-import" : "folder-add",
                visibility: firstImport ? "hero" : "silent",
                sourcePath: path,
            },
        });
    } catch (err) {
        console.error("Failed to add network share:", err);
        showToast(`添加局域网共享失败: ${errorText(err)}`, "error");
    }
};

const askToRemoveFolder = (path: string) => {
    targetRemovePath.value = path;
    removeConfirmText.value = `确定要从音乐库中移除 "${path}" 吗？\n歌曲会从“本地音乐”视图中消失。`;
    removeConfirmVisible.value = true;
};

const finalizeRemove = async () => {
    removeConfirmVisible.value = false;
    const path = targetRemovePath.value;
    if (!path) {
        return;
    }
    await removeLibraryFolderLinked(path);
    targetRemovePath.value = "";
};
</script>

<style scoped> /* 样式 */

.setting-item-group {
    border-radius: 12px;
}

/* 分组标题拆分后：相邻分组之间留出纵向间距 */
.setting-item-group + .setting-item-group {
    margin-top: 20px;
}

.drop-zone { /* 样式 */
    width: 100%;
    padding: 20px;
    border: none;
    border-radius: 12px;
    display: flex;
    flex-direction: column;
    margin-bottom: 16px;
    background: rgba(0, 0, 0, 0.04);
    color: inherit;
    cursor: pointer;
    font: inherit;
    transition:
        background 0.2s ease,
        transform 0.2s ease;
}

.drop-zone:hover:not(:disabled) { /* 样式 */
    transform: translateY(-1px);
    background: rgba(0, 0, 0, 0.07);
}

.drop-zone:disabled { /* 样式 */
    opacity: 0.62;
    transform: none;
    cursor: not-allowed;
}

.drop-zone-inner { /* 样式 */
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 30px 0 20px;
}

.drop-zone-icon { /* 样式 */
    opacity: 0.5;
    color: var(--text-secondary);
    margin-bottom: 12px;
}

.drop-zone-text { /* 样式 */
    color: var(--text-secondary);
    margin: 0;
    text-align: center;
    font-size: 0.95rem;
}

.drop-zone-text.highlight { /* 样式 */
    font-weight: 600;
    color: #ec4141;
    font-size: 1rem;
}

.network-share-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 8px 16px;
    margin-bottom: 16px;
    border-radius: 12px;
    border: 1px solid rgba(229, 231, 235, 0.4);
    background: rgba(255, 255, 255, 0.2);
    transition: background-color 160ms ease;
}

.network-share-row:hover {
    background: rgba(255, 255, 255, 0.4);
}

html.dark .network-share-row {
    border-color: rgba(31, 41, 55, 0.4);
    background: rgba(0, 0, 0, 0.1);
}

html.dark .network-share-row:hover {
    background: rgba(255, 255, 255, 0.1);
}

.network-share-copy {
    min-width: 0;
}

.network-share-title { /* 样式 */
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 3px;
    font-size: 0.9rem;
}

.network-share-desc {
    line-height: 20px;
    font-size: 0.75rem;
    color: var(--text-secondary);
}

.network-share-button {
    flex-shrink: 0;
    cursor: pointer;
    padding: 4px 12px;
    border-radius: 8px;
    border: 1px solid rgba(236, 65, 65, 0.28);
    font: inherit;
    font-size: 0.75rem;
    line-height: 20px;
    background: rgba(236, 65, 65, 0.08);
    color: #ec4141;
    transition:
        background 0.2s ease,
        border-color 0.2s ease;
}

.network-share-button:hover:not(:disabled) { /* 样式 */
    background: rgba(236, 65, 65, 0.14);
    border-color: rgba(236, 65, 65, 0.5);
}

.network-share-button:disabled { /* 样式 */
    cursor: not-allowed;
    opacity: 0.5;
}

.short-audio-filter { /* 样式 */
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 12px 14px;
    margin-bottom: 16px;
    border-radius: 10px;
    background: rgba(255, 255, 255, 0.04);
    border: 1px solid rgba(255, 255, 255, 0.08);
}

/* 两个扫描过滤项合成一块面板，中间用分隔线区分 */
.short-audio-filter--panel {
    display: block;
    padding: 4px 14px;
}

.short-audio-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 14px;
    padding: 10px 0;
}

.short-audio-row + .short-audio-row {
    border-top: 1px solid rgba(148, 163, 184, 0.16);
}

.short-audio-copy {
    min-width: 0;
}

.short-audio-title { /* 样式 */
    color: var(--text-primary);
    font-weight: 600;
    margin-bottom: 3px;
    font-size: 0.9rem;
}

.short-audio-desc { /* 样式 */
    color: var(--text-secondary);
    line-height: 1.4;
    font-size: 0.78rem;
}

.short-audio-input-wrap { /* 样式 */
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-shrink: 0;
    color: var(--text-secondary);
    font-size: 0.85rem;
}

.scan-status-card, /* 样式 */
.scan-error-card { /* 样式 */
    padding: 14px 16px;
    margin-top: 14px;
    border-radius: 12px;
    border: 1px solid rgba(255, 255, 255, 0.08);
    background: rgba(255, 255, 255, 0.04);
}

.scan-status-header { /* 样式 */
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.scan-status-title, /* 样式 */
.scan-error-title { /* 样式 */
    color: var(--text-primary);
    font-weight: 600;
    font-size: 0.9rem;
}

.scan-status-count { /* 样式 */
    color: var(--text-secondary);
    font-size: 0.8rem;
}

.scan-status-bar { /* 样式 */
    height: 8px;
    margin-top: 10px;
    overflow: hidden;
    border-radius: 9999px;
    background: rgba(255, 255, 255, 0.08);
}

.scan-status-bar-fill { /* 样式 */
    height: 100%;
    border-radius: 9999px;
    transition: width 0.25s ease;
    background: linear-gradient(90deg, #ec4141, #ff7b63, #f7b267);
}

.scan-status-bar-fill.indeterminate { /* 样式 */
    min-width: 24%;
    animation: scan-status-indeterminate 1.1s ease-in-out infinite alternate;
}

.scan-status-path, /* 样式 */
.scan-error-text { /* 样式 */
    word-break: break-all;
    margin-top: 10px;
    opacity: 0.82;
    color: var(--text-secondary);
    font-size: 0.82rem;
}

.scan-error-card { /* 样式 */
    background: rgba(236, 65, 65, 0.08);
    border-color: rgba(236, 65, 65, 0.22);
}

@keyframes scan-status-indeterminate { /* 样式 */
    from {
        transform: translateX(-16%);
    }
    to {
        transform: translateX(16%);
    }
}
</style>
