import { ref, type Ref } from "vue";
import { errorMessageText } from '../utils/errorMessage';
import { storeToRefs } from "pinia";

import { removalApi } from "../services/tauri/removalApi";
import { usePlaybackStore } from "../features/playback/store";
import type { Playlist, Song } from "../types";
import { removeSongPathsFromPlaybackState } from "../features/playback/playbackCleanup";
import { useSettings } from "../features/settings/useSettings";
import { isDownloadableOnlineSong } from "../services/domain/downloadService";
import { downloadToLocal } from "./useDownloadToLocal";
import { runBatchTaskPool } from "./batchTaskPool";

/** 确认弹窗的一次请求描述 */
interface ConfirmDialogRequest {
    /** 弹窗标题 */
    title: string;
    /** 确认按钮文案 */
    confirmText: string;
    /** 正文提示 */
    message: string;
    /** 确认后执行的动作 */
    action: () => void | Promise<void>;
}

/** 首页批量操作组合函数的入参契约 */
interface HomeBatchActionsContext {
    /** 当前视图模式（all / playlist / folder 等） */
    currentViewMode: Ref<string>;
    /** 批量勾选的歌曲路径集合 */
    selectedPaths: Ref<Set<string>>;
    /** 是否处于批量勾选状态 */
    isBatchMode: Ref<boolean>;
    /** 是否处于管理模式（决定删除是否落盘） */
    isManagementMode: Ref<boolean>;
    /** 曲库主列表 */
    canonicalSongs: Ref<Song[]>;
    /** 曲库源列表 */
    sourceSongs: Ref<Song[]>;
    /** 收藏路径列表 */
    favoritePaths: Ref<string[]>;
    /** 用户歌单列表 */
    playlists: Ref<Playlist[]>;
    /** 将文件移动到目标文件夹，返回成功数 */
    moveFilesToFolder: (
        paths: string[],
        targetFolder: string,
    ) => Promise<number>;
    /** 将歌曲移出播放历史 */
    removeFromHistory: (songPaths: string[]) => Promise<void>;
    /** 轻提示 */
    showToast: (message: string, type?: "success" | "error" | "info") => void;
    /** 读取当前路由路径 */
    getRoutePath: () => string;
    /** 依据路径解析歌曲实体（缺省时回退到列表查找） */
    resolveSongByPath?: (path: string) => Song | null;
}

/** 首页批量操作：勾选歌曲的删除 / 移动 / 下载等动作集合 */
export function useHomeBatchActions(input: HomeBatchActionsContext) {
    const {
        currentViewMode: activeViewMode,
        selectedPaths: pickedPaths,
        isBatchMode: batchModeOn,
        isManagementMode: manageModeOn,
        canonicalSongs: masterSongList,
        sourceSongs: rawSongList,
        favoritePaths: lovedPaths,
        playlists: userPlaylists,
        moveFilesToFolder: relocateFiles,
        removeFromHistory: dropFromHistory,
        showToast: notify,
        getRoutePath: readRoutePath,
        resolveSongByPath: findSongByPath,
    } = input;

    const isMoveDialogShown = ref(false);
    const isConfirmShown = ref(false);
    const confirmHeading = ref("移除歌曲");
    const confirmLabel = ref("移除");
    const confirmBodyText = ref("");
    const pendingAction = ref<() => void | Promise<void>>(() => {});

    const playbackStore = usePlaybackStore();
    const { playQueue, tempQueue, currentSong } = storeToRefs(playbackStore);
    const { settings } = useSettings();

    /** 退出批量态：清空勾选集合 */
    function clearPickedState() {
        pickedPaths.value.clear();
        batchModeOn.value = false;
    }

    /** 收起确认弹窗 */
    function dismissConfirm() {
        isConfirmShown.value = false;
    }

    /** 弹出确认框并暂存待执行动作 */
    const openConfirm = ({
        title,
        confirmText,
        message,
        action,
    }: ConfirmDialogRequest) => {
        confirmHeading.value = title;
        confirmLabel.value = confirmText;
        confirmBodyText.value = message;
        pendingAction.value = action;
        isConfirmShown.value = true;
    };

    /** 从歌曲列表中剔除被勾选路径 */
    const withoutPicked = (songs: Song[], banned: Set<string>) =>
        songs.filter((song) => !banned.has(song.path));

    /** 执行"仅移出列表"式删除：曲库根目录清两份列表，收藏页只清收藏路径 */
    async function applyLibraryRemoval() {
        const banned = new Set(pickedPaths.value);

        // 记录级出库要写进共享核心（excluded_by_user）：只改内存列表的话，
        // 下次刷新曲库 / 重扫时这些歌会原样回来（三端统一口径）。
        if (banned.size > 0) {
            try {
                await removalApi.setHidden([...banned], true);
            } catch (error) {
                console.error("Failed to hide songs from library:", error);
            }
        }

        if (activeViewMode.value === "all" && readRoutePath() === "/") {
            masterSongList.value = withoutPicked(masterSongList.value, banned);
            rawSongList.value = withoutPicked(rawSongList.value, banned);
        } else if (readRoutePath() === "/favorites") {
            lovedPaths.value = lovedPaths.value.filter(
                (path) => !banned.has(path),
            );
        }

        clearPickedState();
        dismissConfirm();
    }

    /** 执行磁盘移除（默认档：移入回收站，可恢复），并同步清理各处引用 */
    async function applyDiskRemoval() {
        const pendingPaths = Array.from(pickedPaths.value);
        if (pendingPaths.length === 0) {
            return;
        }

        const removedPaths = new Set<string>();
        try {
            // 三档语义与回收站都在共享核心实现，桌面端只调一次命令
            const report = await removalApi.moveToTrash(pendingPaths);
            for (const outcome of report.outcomes) {
                if (outcome.ok) {
                    removedPaths.add(outcome.path);
                }
            }
            if (removedPaths.size > 0) {
                await removalApi.setHidden([...removedPaths], true);
            }
            if (report.note) {
                notify(report.note, "info");
            }
        } catch (error) {
            console.error("Failed to move songs to trash:", error);
        }

        if (removedPaths.size > 0) {
            masterSongList.value = withoutPicked(
                masterSongList.value,
                removedPaths,
            );
            rawSongList.value = withoutPicked(rawSongList.value, removedPaths);
            lovedPaths.value = lovedPaths.value.filter(
                (path) => !removedPaths.has(path),
            );
            removeSongPathsFromPlaybackState(
                { playQueue, tempQueue, currentSong },
                removedPaths,
            );
            await dropFromHistory([...removedPaths]);
            userPlaylists.value.forEach((collection) => {
                collection.songPaths = collection.songPaths.filter(
                    (path) => !removedPaths.has(path),
                );
            });

            notify(`已移入回收站 ${removedPaths.size} 首本地歌曲`, "success");
        }

        const failedTally = pendingPaths.length - removedPaths.size;
        if (failedTally > 0) {
            notify(`${failedTally} 首歌曲移入回收站失败`, "error");
        }

        clearPickedState();
        dismissConfirm();
    }

    /** 执行永久删除（第三档：不可恢复；UI 侧需强确认） */
    async function applyPermanentRemoval() {
        const pendingPaths = Array.from(pickedPaths.value);
        if (pendingPaths.length === 0) {
            return;
        }

        const removedPaths = new Set<string>();
        try {
            const report = await removalApi.deleteFiles(pendingPaths);
            for (const outcome of report.outcomes) {
                if (outcome.ok) {
                    removedPaths.add(outcome.path);
                }
            }
            if (removedPaths.size > 0) {
                await removalApi.setHidden([...removedPaths], true);
            }
            if (report.note) {
                notify(report.note, "info");
            }
        } catch (error) {
            console.error("Failed to delete songs permanently:", error);
        }

        if (removedPaths.size > 0) {
            masterSongList.value = withoutPicked(
                masterSongList.value,
                removedPaths,
            );
            rawSongList.value = withoutPicked(rawSongList.value, removedPaths);
            lovedPaths.value = lovedPaths.value.filter(
                (path) => !removedPaths.has(path),
            );
            removeSongPathsFromPlaybackState(
                { playQueue, tempQueue, currentSong },
                removedPaths,
            );
            await dropFromHistory([...removedPaths]);
            userPlaylists.value.forEach((collection) => {
                collection.songPaths = collection.songPaths.filter(
                    (path) => !removedPaths.has(path),
                );
            });

            notify(`已永久删除 ${removedPaths.size} 首本地歌曲`, "success");
        }

        const failedTally = pendingPaths.length - removedPaths.size;
        if (failedTally > 0) {
            notify(`${failedTally} 首歌曲删除失败`, "error");
        }

        clearPickedState();
        dismissConfirm();
    }

    /** 请求移出所选歌曲（先经确认弹窗） */
    function openRemovalDialog() {
        if (pickedPaths.value.size === 0) {
            return;
        }

        const pickedTally = pickedPaths.value.size;
        openConfirm({
            title: "移除歌曲",
            confirmText: "移除",
            message: `确定要移除选中的 ${pickedTally} 首歌曲吗？`,
            action: applyLibraryRemoval,
        });
    }

    /** 请求把所选本地歌曲移入回收站（先经确认弹窗） */
    function openDiskRemovalDialog() {
        if (pickedPaths.value.size === 0) {
            return;
        }

        const pickedTally = pickedPaths.value.size;
        openConfirm({
            title: "移入回收站",
            confirmText: "移入回收站",
            message: `确定要把选中的 ${pickedTally} 首本地歌曲移入回收站吗？文件会在回收站保留 30 天，期间可以恢复。`,
            action: applyDiskRemoval,
        });
    }

    /** 请求永久删除所选本地歌曲的文件（第三档，强确认且不可恢复） */
    function openPermanentRemovalDialog() {
        if (pickedPaths.value.size === 0) {
            return;
        }

        const pickedTally = pickedPaths.value.size;
        openConfirm({
            title: "永久删除文件",
            confirmText: "永久删除",
            message: `确定要永久删除选中的 ${pickedTally} 首本地歌曲吗？此操作会直接删除磁盘上的真实文件，无法恢复。`,
            action: applyPermanentRemoval,
        });
    }

    /** 依据是否处于管理模式分流删除方式 */
    function dispatchFolderRemoval() {
        if (manageModeOn.value) {
            openDiskRemovalDialog();
            return;
        }

        openRemovalDialog();
    }

    /** 执行确认弹窗暂存的动作，结束后收起弹窗 */
    async function runConfirmedAction() {
        await pendingAction.value();
        dismissConfirm();
    }

    /** 存在勾选时打开"移动到文件夹"弹窗 */
    function openMoveDialog() {
        if (pickedPaths.value.size > 0) {
            isMoveDialogShown.value = true;
        }
    }

    /** 按路径定位歌曲实体：外部解析器优先，其次源列表、曲库列表 */
    function locatePickedSong(path: string): Song | null {
        const viaResolver = findSongByPath?.(path);
        if (viaResolver) {
            return viaResolver;
        }

        return (
            rawSongList.value.find((song) => song.path === path) ??
            masterSongList.value.find((song) => song.path === path) ??
            null
        );
    }

    /** 批量下载所选在线歌曲：跳过缺失 / 本地项，按并发上限执行 */
    async function startBatchDownload() {
        const pickedList = [...pickedPaths.value];
        if (pickedList.length === 0) {
            return;
        }

        const pickedSongs = pickedList
            .map((path) => locatePickedSong(path))
            .filter((song): song is Song => song !== null);
        const unresolvedTally = pickedList.length - pickedSongs.length;
        const downloadableSongs = pickedSongs.filter(isDownloadableOnlineSong);
        const localSkippedTally = pickedSongs.length - downloadableSongs.length;

        if (unresolvedTally > 0) {
            notify(`${unresolvedTally} 首歌曲信息缺失，已跳过`, "error");
        }
        if (localSkippedTally > 0) {
            notify(`已跳过 ${localSkippedTally} 首本地歌曲`, "info");
        }
        if (downloadableSongs.length === 0) {
            notify("没有可下载的在线歌曲", "info");
            return;
        }

        const plannedLanes = settings.value.download.batchDownloadLimit ?? 2;
        const laneTotal = Math.min(5, Math.max(1, Math.round(plannedLanes)));
        notify(
            `开始批量下载 ${downloadableSongs.length} 首歌曲（同时 ${laneTotal} 首）`,
            "info",
        );

        const fulfilledTally = await runBatchTaskPool(
            downloadableSongs.map((song) => () => downloadToLocal(song)),
            laneTotal,
        );
        const failedTally = downloadableSongs.length - fulfilledTally;

        notify(
            failedTally > 0
                ? `批量下载完成：成功 ${fulfilledTally} 首，失败 ${failedTally} 首`
                : `批量下载完成：成功 ${fulfilledTally} 首`,
            failedTally > 0 ? "info" : "success",
        );

        clearPickedState();
    }

    /** 确认移动：把勾选歌曲迁入目标文件夹 */
    async function applyBatchMove(targetFolder: string, folderName: string) {
        try {
            const movedTally = await relocateFiles(
                [...pickedPaths.value],
                targetFolder,
            );
            notify(
                `已成功移动 ${movedTally} 首歌曲到 "${folderName}"`,
                "success",
            );
            isMoveDialogShown.value = false;
            clearPickedState();
        } catch (error: unknown) {
            notify(`移动失败: ${errorMessageText(error)}`, "error");
        }
    }

    return {
        showMoveToFolderModal: isMoveDialogShown,
        showConfirm: isConfirmShown,
        confirmTitle: confirmHeading,
        confirmButtonText: confirmLabel,
        confirmMessage: confirmBodyText,
        requestBatchDelete: openRemovalDialog,
        handleFolderBatchDelete: dispatchFolderRemoval,
        requestPermanentDelete: openPermanentRemovalDialog,
        executeConfirmAction: runConfirmedAction,
        handleBatchMove: openMoveDialog,
        handleBatchDownload: startBatchDownload,
        confirmBatchMove: applyBatchMove,
        openConfirm,
    };
}
