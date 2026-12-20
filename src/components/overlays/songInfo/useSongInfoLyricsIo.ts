import { computed } from "vue";
import type { LyricsStorageSource } from "../../../services/tauri/contracts";
import { lyricsApi } from "../../../services/tauri/lyricsApi";
import { errorText } from "../../../services/tauri/invoke";
import type { SongInfoEditorState } from "./useSongInfoEditorState";

interface UseSongInfoLyricsIoOptions {
    state: SongInfoEditorState;
    songPath: () => string | undefined;
}

/** 歌词的读取与持久化：拉取可编辑歌词（失败归一化为带 error 的空结果）与保存。 */
export function useSongInfoLyricsIo(options: UseSongInfoLyricsIoOptions) {
    const { state, songPath } = options;
    const {
        lyricsDraft,
        lyricsBaseline,
        lyricsOrigin,
        lyricsOriginFile,
        lyricsSaving,
        lyricsIssue,
    } = state;

    const lyricsDirty = computed(
        () => lyricsDraft.value !== lyricsBaseline.value,
    );

    const readEditableLyrics = (path: string) =>
        lyricsApi
            .getSongLyricsForEdit(path)
            .then((lyrics) => ({ ...lyrics, error: "" }))
            .catch((error: unknown) => ({
                lyrics: "",
                source: "empty" as LyricsStorageSource,
                sourcePath: null,
                error: errorText(error),
            }));

    const persistLyrics = async () => {
        const path = songPath();
        if (!path || lyricsSaving.value) return;

        lyricsSaving.value = true;
        lyricsIssue.value = "";

        try {
            const saved = await lyricsApi.saveSongLyrics(
                path,
                lyricsDraft.value,
                lyricsOrigin.value,
                lyricsOriginFile.value,
            );
            lyricsBaseline.value = lyricsDraft.value;
            lyricsOrigin.value = saved.source;
            lyricsOriginFile.value = saved.sourcePath;
        } catch (error) {
            lyricsIssue.value = errorText(error);
        } finally {
            lyricsSaving.value = false;
        }
    };

    return {
        lyricsDirty,
        readEditableLyrics,
        persistLyrics,
    };
}
