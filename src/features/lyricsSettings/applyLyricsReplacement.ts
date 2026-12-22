// 歌词替换的应用编排（feature 层）：
// 保存/更新歌词并同步 library / playback store、刷新歌词视图。
// 原位于 services/domain/lyricsReplacement.ts，因依赖 feature store 与 UI
// 编排，迁至 lyricsSettings feature 以保持 domain 层无反向依赖。
import type { Song } from '../../types';
import { lyricsApi } from '../../services/tauri/lyricsApi';
import { loadLyrics } from '../../composables/lyrics';
import { useLibraryStore } from '../../stores/library';
import { usePlaybackStore } from '../../stores/playback';

const ONLINE_PATH_RE = /^[a-z][a-z\d+.-]*:\/\//i;

const isRuntimeOnlyLyricsSong = (song: Song) =>
    song.source_type === 'remote' || ONLINE_PATH_RE.test(song.path);

export async function applyLyricsReplacement(
    song: Song,
    lyricsRaw: string,
): Promise<'saved' | 'runtime'> {
    const normalizedLyrics = lyricsRaw.replace(/^\uFEFF/, '').trim();
    if (!normalizedLyrics) throw new Error('歌词内容为空');

    const playbackStore = usePlaybackStore();
    if (playbackStore.currentSong?.path !== song.path) {
        throw new Error('当前播放歌曲已经切换，请重新选择歌曲');
    }

    if (!isRuntimeOnlyLyricsSong(song)) {
        const currentStorage = await lyricsApi.getSongLyricsForEdit(song.path);
        await lyricsApi.saveSongLyrics(
            song.path,
            normalizedLyrics,
            currentStorage.source,
            currentStorage.sourcePath,
        );
        await loadLyrics(normalizedLyrics);
        return 'saved';
    }

    const libraryStore = useLibraryStore();
    song.lyrics_raw = normalizedLyrics;
    libraryStore.patchSongMeta(song.path, { lyrics_raw: normalizedLyrics });
    playbackStore.patchQueueSongMeta(song.path, {
        lyrics_raw: normalizedLyrics,
    });
    playbackStore.currentSong = {
        ...playbackStore.currentSong,
        lyrics_raw: normalizedLyrics,
    };
    await loadLyrics(normalizedLyrics);
    return 'runtime';
}
