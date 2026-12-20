import { convertFileSrc as toAssetPreviewUrl } from "@tauri-apps/api/core";
import { open as pickLocalFile } from "@tauri-apps/plugin-dialog";
import { appApi } from "../../../services/tauri/appApi";
import { lyricsApi } from "../../../services/tauri/lyricsApi";
import { errorText } from "../../../services/tauri/invoke";
import { useLibraryStore } from "../../../features/library/store";
import type { SongInfoEditorState } from "./useSongInfoEditorState";

interface UseSongInfoMetaEditorOptions {
    state: SongInfoEditorState;
    songPath: () => string | undefined;
    showToast: (message: string, type?: "success" | "error" | "info") => void;
    /** 换封面后刷新舞台封面 */
    reloadStageCover: (path: string) => Promise<string>;
    clearCoverCaches: () => void;
}

/** 元数据（头部）编辑：进入/退出编辑、选封面与保存落库。 */
export function useSongInfoMetaEditor(options: UseSongInfoMetaEditorOptions) {
    const {
        state,
        songPath,
        showToast,
        reloadStageCover,
        clearCoverCaches,
    } = options;
    const {
        stageCoverSrc,
        savedTrackSnapshot,
        loadedDetail,
        headEditing,
        headSaving,
        headEditError,
        infoDraft,
        syncDraftFromTrack,
    } = state;
    const libraryStore = useLibraryStore();

    const beginHeadlineEdit = () => {
        headEditError.value = "";
        syncDraftFromTrack();
        headEditing.value = true;
    };

    const abortHeadlineEdit = () => {
        if (headSaving.value) return;
        headEditError.value = "";
        headEditing.value = false;
        syncDraftFromTrack();
    };

    const trimToNull = (value: string) => value.trim() || null;

    const handleChooseCover = async () => {
        if (!headEditing.value) return;

        const picked = await pickLocalFile({
            multiple: false,
            directory: false,
            title: "选择歌曲封面",
            filters: [
                {
                    name: "图片",
                    extensions: ["jpg", "jpeg", "png", "webp", "gif", "bmp"],
                },
            ],
        });

        if (!picked || Array.isArray(picked)) {
            return;
        }

        infoDraft.value.newCoverPath = picked;
        infoDraft.value.coverPreview = toAssetPreviewUrl(picked);
    };

    const persistSongInfo = async () => {
        const path = songPath();
        if (!path || headSaving.value) return;

        const nextTitle = infoDraft.value.trackTitle.trim();
        if (!nextTitle) {
            headEditError.value = "歌名不能为空";
            return;
        }

        headSaving.value = true;
        headEditError.value = "";

        try {
            const result = await lyricsApi.saveSongInfo(path, {
                title: nextTitle,
                artist: infoDraft.value.artistName.trim(),
                album: infoDraft.value.albumName.trim(),
                trackNumber: trimToNull(infoDraft.value.trackNo),
                discNumber: trimToNull(infoDraft.value.discNo),
                year: trimToNull(infoDraft.value.releaseYear),
                coverPath: infoDraft.value.newCoverPath,
            });

            savedTrackSnapshot.value = result.song;
            loadedDetail.value = result.detail;
            libraryStore.setSongRecord(result.song);

            if (infoDraft.value.newCoverPath) {
                await appApi.clearCoverCache();
                clearCoverCaches();
                stageCoverSrc.value = (await reloadStageCover(path)) || "";
            }

            headEditing.value = false;
            syncDraftFromTrack();
            showToast("歌曲信息已保存", "success");
        } catch (error) {
            const message = errorText(error);
            headEditError.value = message;
            showToast(`保存歌曲信息失败: ${message}`, "error");
        } finally {
            headSaving.value = false;
        }
    };

    return {
        beginHeadlineEdit,
        abortHeadlineEdit,
        handleChooseCover,
        persistSongInfo,
    };
}
