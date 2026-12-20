import { computed, ref } from "vue";
import type { Song, SongDetail } from "../../../types";
import type { LyricsStorageSource } from "../../../services/tauri/contracts";
import { blankTrackEditForm, type TrackEditForm } from "../songInfo/editForm";

interface UseSongInfoEditorStateOptions {
    /** 当前目标歌曲（弹窗打开时由父级 watch 驱动加载） */
    song: () => Song | null;
}

/**
 * 歌曲信息弹窗的编辑状态：元数据编辑草稿、歌词缓冲、详情与封面来源，
 * 以及用于展示的补全歌曲对象（以扫描详情补全基础曲库记录）。
 */
export function useSongInfoEditorState(options: UseSongInfoEditorStateOptions) {
    const { song } = options;

    const stageCoverSrc = ref("");
    const savedTrackSnapshot = ref<Song | null>(null);
    const loadedDetail = ref<SongDetail | null>(null);
    const headEditing = ref(false);
    const headSaving = ref(false);
    const headEditError = ref("");
    const infoDraft = ref<TrackEditForm>(blankTrackEditForm());
    const lyricsDraft = ref("");
    const lyricsBaseline = ref("");
    const lyricsOrigin = ref<LyricsStorageSource>("empty");
    const lyricsOriginFile = ref<string | null>(null);
    const lyricsLoading = ref(false);
    const lyricsSaving = ref(false);
    const lyricsIssue = ref("");
    const lyricsTextareaRef = ref<HTMLTextAreaElement | null>(null);

    // 展示用歌曲对象：以扫描详情补全基础曲库记录
    const presentedSong = computed(() => {
        const target = song();
        if (!target) {
            return null;
        }

        const baseTrack =
            savedTrackSnapshot.value?.path === target.path
                ? savedTrackSnapshot.value
                : target;

        return {
            ...baseTrack,
            genre: loadedDetail.value?.genre ?? baseTrack.genre,
            year: loadedDetail.value?.year ?? baseTrack.year,
            container: loadedDetail.value?.container ?? baseTrack.container,
            codec: loadedDetail.value?.codec ?? baseTrack.codec,
            file_size: loadedDetail.value?.file_size ?? baseTrack.file_size,
            track_number: loadedDetail.value?.track_number,
            disc_number: loadedDetail.value?.disc_number,
        };
    });

    const headlineText = computed(() => {
        const track = presentedSong.value;
        return track ? track.title || track.name : "";
    });

    const visibleCoverSrc = computed(
        () => infoDraft.value.coverPreview || stageCoverSrc.value,
    );

    const syncDraftFromTrack = () => {
        const track = presentedSong.value;
        if (!track) {
            infoDraft.value = blankTrackEditForm();
            return;
        }

        infoDraft.value = {
            trackTitle: track.title || track.name || "",
            artistName: track.artist || "",
            albumName: track.album || "",
            trackNo: track.track_number || "",
            discNo: track.disc_number || "",
            releaseYear: track.year || "",
            newCoverPath: null,
            coverPreview: "",
        };
    };

    return {
        stageCoverSrc,
        savedTrackSnapshot,
        loadedDetail,
        headEditing,
        headSaving,
        headEditError,
        infoDraft,
        lyricsDraft,
        lyricsBaseline,
        lyricsOrigin,
        lyricsOriginFile,
        lyricsLoading,
        lyricsSaving,
        lyricsIssue,
        lyricsTextareaRef,
        presentedSong,
        headlineText,
        visibleCoverSrc,
        syncDraftFromTrack,
    };
}

export type SongInfoEditorState = ReturnType<typeof useSongInfoEditorState>;
