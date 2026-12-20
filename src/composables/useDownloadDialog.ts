import { effectScope, ref, watch, onUnmounted } from "vue";
import type { DownloadQuality, Song } from "../types";
import { useSettings } from "../features/settings/useSettings";

const isDownloadDialogVisible = ref(false);
const currentDownloadSong = ref<Song | null>(null);
const currentDownloadInitialQuality = ref<DownloadQuality | null>(null);

const SK_AUDIO = "dl_dialog_audio";
const SK_LYRICS = "dl_dialog_lyrics";
const SK_COVER = "dl_dialog_cover";
const SK_INIT = "dl_dialog_initialized";

const readBool = (key: string, fallback: boolean): boolean => {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "true";
};

const downloadAudio = ref(readBool(SK_AUDIO, true));
const downloadLyrics = ref(readBool(SK_LYRICS, true));
const downloadCover = ref(readBool(SK_COVER, true));

let selectionInitialized = localStorage.getItem(SK_INIT) === "true";
let closeDialogTimer: ReturnType<typeof setTimeout> | null = null;

// 模块级单例状态的持久化监听：挂在独立的 detached scope 上，
// 不随调用方组件销毁（MainShell 会随界面语言切换重挂，绑定在组件 scope 上会丢失）。
const persistenceScope = effectScope(true);
persistenceScope.run(() => {
    watch(downloadAudio, (v) => localStorage.setItem(SK_AUDIO, String(v)));
    watch(downloadLyrics, (v) => localStorage.setItem(SK_LYRICS, String(v)));
    watch(downloadCover, (v) => localStorage.setItem(SK_COVER, String(v)));
});

function initSelectionIfNeeded() {
    if (selectionInitialized) return;
    const { settings } = useSettings();
    downloadAudio.value = true;
    downloadLyrics.value = settings.value.download.downloadLyrics;
    downloadCover.value = settings.value.download.embedCover;
    selectionInitialized = true;
    localStorage.setItem(SK_INIT, "true");
}

export function useDownloadDialog() {
    onUnmounted(() => {
        if (closeDialogTimer) {
            clearTimeout(closeDialogTimer);
            closeDialogTimer = null;
        }
    });

    const clearCloseDialogTimer = () => {
        if (closeDialogTimer) {
            clearTimeout(closeDialogTimer);
            closeDialogTimer = null;
        }
    };

    const openDownloadDialog = (
        song: Song,
        initialQuality?: DownloadQuality,
    ) => {
        // 重新打开时取消上一次关闭留下的延迟清空，避免把新曲目数据清掉
        clearCloseDialogTimer();
        currentDownloadSong.value = song;
        currentDownloadInitialQuality.value = initialQuality ?? null;
        initSelectionIfNeeded();
        isDownloadDialogVisible.value = true;
    };

    const closeDownloadDialog = () => {
        isDownloadDialogVisible.value = false;
        clearCloseDialogTimer();
        closeDialogTimer = setTimeout(() => {
            currentDownloadSong.value = null;
            currentDownloadInitialQuality.value = null;
            closeDialogTimer = null;
        }, 300);
    };

    return {
        isDownloadDialogVisible,
        currentDownloadSong,
        currentDownloadInitialQuality,
        openDownloadDialog,
        closeDownloadDialog,
        downloadAudio,
        downloadLyrics,
        downloadCover,
    };
}
