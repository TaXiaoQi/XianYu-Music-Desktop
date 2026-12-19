import { listen } from "@tauri-apps/api/event";
import { onMounted, onScopeDispose, watch, type Ref } from "vue";
import { storeToRefs } from "pinia";

import {
    clearPaletteCache,
    extractDominantColors,
} from "../../composables/colorExtraction";
import type { LibraryScanProgress, LibrarySong, Song } from "../../types";
import {
    playerStorage,
    playerStorageKeys,
    type AlbumSortMode,
    type AlbumDetailSortMode,
    type ArtistSortMode,
    type FolderSortMode,
    type LocalSortMode,
    type PlaylistSortMode,
} from "../../services/storage/playerStorage";
import {
    playbackApi,
    createEqualizerSignature,
} from "../../services/tauri/playbackApi";
import { sessionApi } from "../../services/tauri/sessionApi";
import { tauriInvoke } from "../../services/tauri/invoke";
import { notificationApi } from "../../services/tauri/notificationApi";
import { remoteLibraryApi } from "../../services/tauri/remoteLibraryApi";
import { useCollectionsStore } from "../collections/store";
import { useLibraryStore } from "../library/store";
import { useToast } from "../../composables/toast";
import { usePlaybackStore } from "./store";
import { usePlaybackSessionSync } from "./usePlaybackSessionSync";
import { useSoundEffectStore } from "./soundEffectStore";
import { useSettingsStore } from "../settings/store";
import { defaultDominantColors, useUiStore } from "../../shared/stores/ui";
import { isRemoteSong } from "../../utils/remoteSong";

interface SeekCompletedPayload {
    request_id: number;
    time: number;
}

type RemoteLyricsCacheReadyPayload =
    | string
    | {
          uri: string;
          song?: Song | null;
      };

interface LibraryScanBatchPayload {
    songs: Song[];
    deleted_paths: string[];
    folder_path: string;
    folder_index: number;
    folder_total: number;
}

interface HandoffPlaybackPayload {
    title: string | null;
    artist: string | null;
    path: string | null;
}

interface CreatePlayerLifecycleDeps {
    bootstrapLibrary: () => Promise<void>;
    togglePlay: () => void | Promise<void>;
    nextSong: () => void;
    prevSong: () => void;
    playSong: (song: Song) => void | Promise<void>;
    seekTo: (time: number) => void | Promise<void>;
    stopPlayback: () => void | Promise<void>;
    applyLibraryScanBatch: (payload: LibraryScanBatchPayload) => void;
    flushBufferedLibraryScanBatch: () => void;
    handleSeekCompleted: (payload: SeekCompletedPayload) => void;
    schedulePersistedState: () => void;
    flushPersistedState: () => Promise<void>;
    restorePathBackedState: (
        rustSession?:
            | import("../../services/tauri/sessionApi").PlaybackSessionData
            | null,
    ) => Promise<void>;
    restoreRecentHistory: () => Promise<void>;
    refreshStateSongReferences: () => void;
    loadLyrics: () => void | Promise<void>;
    disposePlayerPlayback: () => void;
    disposeLibraryRuntime: () => void;
    disposePlayerPersistence: () => void;
    disposeLibraryBatch: () => void;
    lastSongPathKey: string;
    legacyLastSongKey: string;
}

let dominantColorTaskId = 0;
let dominantColorSignature = "";

interface SortSettingsRefs {
    artistSortMode: Ref<ArtistSortMode>;
    albumSortMode: Ref<AlbumSortMode>;
    albumDetailSortMode: Ref<AlbumDetailSortMode>;
    artistCustomOrder: Ref<string[]>;
    albumCustomOrder: Ref<string[]>;
    folderSortMode: Ref<FolderSortMode>;
    folderCustomOrder: Ref<Record<string, string[]>>;
    localSortMode: Ref<LocalSortMode>;
    localCustomOrder: Ref<string[]>;
    playlistSortMode: Ref<PlaylistSortMode>;
}

const restoreOutputDevice = async () => {
    const storedOutputDevice = playerStorage.getString(
        playerStorageKeys.outputDevice,
    );
    const storedOutputMode = playerStorage.getString(
        playerStorageKeys.outputDeviceMode,
    );

    if (
        (storedOutputMode === "manual" ||
            (!storedOutputMode && storedOutputDevice)) &&
        storedOutputDevice
    ) {
        await playbackApi.setOutputDevice(storedOutputDevice).catch((error) => {
            console.warn("Failed to restore output device:", error);
        });
        return;
    }

    await playbackApi.setOutputDevice(null).catch((error) => {
        console.warn("Failed to restore default output device mode:", error);
    });
};

const restoreSortSettings = ({
    artistSortMode,
    albumSortMode,
    albumDetailSortMode,
    artistCustomOrder,
    albumCustomOrder,
    folderSortMode,
    folderCustomOrder,
    localSortMode,
    localCustomOrder,
    playlistSortMode,
}: SortSettingsRefs) => {
    const storedArtistSort = playerStorage.getString(
        playerStorageKeys.artistSortMode,
    );
    if (storedArtistSort) {
        artistSortMode.value = storedArtistSort as ArtistSortMode;
    }

    const storedAlbumSort = playerStorage.getString(
        playerStorageKeys.albumSortMode,
    );
    if (
        storedAlbumSort &&
        ["count", "name", "artist", "custom"].includes(storedAlbumSort)
    ) {
        albumSortMode.value = storedAlbumSort as AlbumSortMode;
    }

    const storedAlbumDetailSort = playerStorage.getString(
        playerStorageKeys.albumDetailSortMode,
    );
    if (
        storedAlbumDetailSort &&
        [
            "track_number",
            "track_number_desc",
            "title",
            "artist",
            "added_at",
            "added_at_asc",
            "file_modified_at",
            "file_modified_at_asc",
        ].includes(storedAlbumDetailSort)
    ) {
        albumDetailSortMode.value =
            storedAlbumDetailSort as AlbumDetailSortMode;
    }

    const storedArtistOrder = playerStorage.readStringArray(
        playerStorageKeys.artistCustomOrder,
    );
    if (storedArtistOrder) {
        artistCustomOrder.value = storedArtistOrder;
    }

    const storedAlbumOrder = playerStorage.readStringArray(
        playerStorageKeys.albumCustomOrder,
    );
    if (storedAlbumOrder) {
        albumCustomOrder.value = storedAlbumOrder;
    }

    const storedFolderSort = playerStorage.getString(
        playerStorageKeys.folderSortMode,
    );
    if (
        storedFolderSort &&
        [
            "title",
            "name",
            "artist",
            "track_number",
            "added_at",
            "added_at_asc",
            "custom",
        ].includes(storedFolderSort)
    ) {
        folderSortMode.value = storedFolderSort as FolderSortMode;
    }

    const storedLocalSort = playerStorage.getString(
        playerStorageKeys.localSortMode,
    );
    if (
        storedLocalSort &&
        [
            "title",
            "artist",
            "added_at",
            "added_at_asc",
            "file_modified_at",
            "file_modified_at_asc",
            "custom",
        ].includes(storedLocalSort)
    ) {
        localSortMode.value = storedLocalSort as LocalSortMode;
    } else if (storedLocalSort === "name") {
        localSortMode.value = "title";
    } else if (storedLocalSort === "default") {
        localSortMode.value = "title";
    }

    const storedPlaylistSort = playerStorage.getString(
        playerStorageKeys.playlistSortMode,
    );
    if (
        storedPlaylistSort &&
        ["title", "name", "artist", "added_at", "custom"].includes(
            storedPlaylistSort,
        )
    ) {
        playlistSortMode.value = storedPlaylistSort as PlaylistSortMode;
    }

    const storedFolderOrder = playerStorage.readObject<
        Record<string, string[]>
    >(playerStorageKeys.folderCustomOrder);
    if (storedFolderOrder) {
        folderCustomOrder.value = storedFolderOrder;
    }

    const storedLocalOrder = playerStorage.readStringArray(
        playerStorageKeys.localCustomOrder,
    );
    if (storedLocalOrder) {
        localCustomOrder.value = storedLocalOrder;
    }
};

export const createPlayerLifecycle = ({
    bootstrapLibrary,
    togglePlay,
    nextSong,
    prevSong,
    playSong,
    seekTo,
    stopPlayback,
    applyLibraryScanBatch,
    flushBufferedLibraryScanBatch,
    handleSeekCompleted,
    schedulePersistedState,
    flushPersistedState,
    restorePathBackedState,
    restoreRecentHistory,
    refreshStateSongReferences,
    loadLyrics,
    disposePlayerPlayback,
    disposeLibraryRuntime,
    disposePlayerPersistence,
    disposeLibraryBatch,
    lastSongPathKey,
    legacyLastSongKey,
}: CreatePlayerLifecycleDeps) => {
    let lifecycleInitDone = false;
    let disposeSessionSync: (() => void) | null = null;
    const { showToast } = useToast();
    const collectionsStore = useCollectionsStore();
    const libraryStore = useLibraryStore();
    const playbackStore = usePlaybackStore();
    const settingsStore = useSettingsStore();
    const uiStore = useUiStore();
    const { settings } = storeToRefs(settingsStore);
    // 均衡器开关双向同步：音效弹窗 soundEffectStore.eqEnabled 为实体开关，
    // settings.audio.equalizer.enabled 为设置侧镜像（供设置页 UI 读写）。
    // 启动以音效快照恢复值为准；之后任一侧变化互写，相等时跳过防循环。
    const soundEffectStoreForEq = useSoundEffectStore();
    watch(
        () => soundEffectStoreForEq.eqEnabled,
        (v) => {
            if (settings.value.audio.equalizer.enabled !== v) {
                settings.value.audio.equalizer.enabled = v;
            }
        },
        { immediate: true },
    );
    watch(
        () => settings.value.audio.equalizer.enabled,
        (v) => {
            if (typeof v === "boolean" && soundEffectStoreForEq.eqEnabled !== v) {
                soundEffectStoreForEq.eqEnabled = v;
            }
        },
    );
    const {
        sourceSongPaths,
        watchedFolders,
        artistSortMode,
        albumSortMode,
        albumDetailSortMode,
        artistCustomOrder,
        albumCustomOrder,
        folderSortMode,
        folderCustomOrder,
        localSortMode,
        localCustomOrder,
    } = storeToRefs(libraryStore);
    const { favoritePaths, favoriteCollections, playlists, playlistSortMode } =
        storeToRefs(collectionsStore);
    const {
        currentCover,
        currentSong,
        currentSongPath,
        currentTime,
        isPlaying,
        playMode,
        playQueuePaths,
        volume,
    } = storeToRefs(playbackStore);
    const { dominantColors } = storeToRefs(uiStore);
    // 启动水合守卫：playlists 从磁盘恢复前禁止武装持久化，否则启动期间的
    // 曲库扫描/设置恢复会以空 playlists 触发全量 flush，覆盖磁盘上的歌单数据
    let playlistsHydrated = false;
    const scheduleStatePersistence = () => {
        if (!playlistsHydrated) return;
        schedulePersistedState();
    };
    const syncLoudnessSettings = async () => {
        const volumeBalance = settings.value.audio.volumeBalance;
        const song = currentSong.value;
        await playbackApi
            .updateLoudnessSettings({
                enabled: volumeBalance.enabled,
                songId: song?.id ?? null,
                songPath: song ? song.cue_source_path || song.path : null,
                gainOffsetDb: volumeBalance.gainOffsetDb,
                preventClipping: volumeBalance.preventClipping,
            })
            .catch((err) => {
                console.warn("Failed to update loudness settings:", err);
            });
    };

    const syncEqualizerSettings = async () => {
        const soundEffectStore = useSoundEffectStore();
        const eqFreqLabels = [
            "31",
            "62",
            "125",
            "250",
            "500",
            "1k",
            "2k",
            "4k",
            "8k",
            "16k",
        ] as const;
        const gains = eqFreqLabels.map(
            (label) => soundEffectStore.eqBands[label] ?? 0,
        );
        const enabled = !soundEffectStore.bypassAll && soundEffectStore.eqEnabled;
        const preamp = 0;
        const eq = { enabled, preamp, gains };

        const currentParamsSignature = createEqualizerSignature(
            eq.enabled,
            eq.preamp,
            eq.gains,
        );

        const lastSynced = playbackApi.getLastSyncedParams();

        if (currentParamsSignature === lastSynced) {
            return;
        }

        await playbackApi
            .setEqualizerSettings(eq.enabled, eq.preamp, eq.gains)
            .catch((err) => {
                console.warn("Failed to update equalizer settings:", err);
            });
    };

    const syncPlaybackFeatures = async () => {
        const audio = settings.value.audio;
        await playbackApi
            .setPlaybackFeatures({
                crossfadeEnabled: audio.crossfadeEnabled,
                crossfadeSeconds: audio.crossfadeSeconds,
                skipSilenceEnabled: audio.skipSilenceEnabled,
            })
            .catch((err) => {
                console.warn("Failed to update playback features:", err);
            });
    };

    onMounted(async () => {
        await bootstrapLibrary();
    });

    const normalizeText = (value: string) => value.trim().toLowerCase();

    /**
     * Handoff 接续（Rust handoff.rs emit `handoff:playback`）：iPhone 正在播
     * 的歌在 Mac 曲库中按元数据匹配续播。两端曲库相互独立，iOS 本地 path
     * 仅同名同路径时直接命中；否则按 title（含包含关系，容忍文件名差异）+
     * artist 评分取最优。无命中时 toast 提示，不打断当前播放。
     */
    const handleHandoffPlayback = (payload: HandoffPlaybackPayload) => {
        const songList = libraryStore.songList;
        if (payload.path) {
            const pathHit = songList.find((song) => song.path === payload.path);
            if (pathHit) {
                void playSong(pathHit);
                return;
            }
        }
        const handoffTitle = normalizeText(payload.title ?? "");
        if (!handoffTitle) {
            return;
        }
        const handoffArtist = normalizeText(payload.artist ?? "");
        let best: { song: Song; score: number } | null = null;
        for (const song of songList) {
            const songTitle = normalizeText(song.title || song.name || "");
            if (!songTitle) {
                continue;
            }
            const titleExact = songTitle === handoffTitle;
            const titleFuzzy =
                songTitle.includes(handoffTitle) ||
                handoffTitle.includes(songTitle);
            if (!titleExact && !titleFuzzy) {
                continue;
            }
            const artistNames = [
                song.artist,
                ...(song.artist_names ?? []),
                ...(song.effective_artist_names ?? []),
            ]
                .map(normalizeText)
                .filter(Boolean);
            const artistMatch =
                !!handoffArtist && artistNames.includes(handoffArtist);
            const score = (titleExact ? 2 : 0) + (artistMatch ? 1 : 0);
            if (!best || score > best.score) {
                best = { song, score };
            }
        }
        if (best) {
            void playSong(best.song);
        } else {
            showToast(`接续播放：曲库中未找到「${payload.title ?? ""}」`);
            // 应用可能未被用户注视（Handoff/Spotlight 触发场景），补一条系统
            // 通知避免错过；未授权/失败时 notificationApi 内部静默降级
            void notificationApi.sendNotification(
                "接续播放",
                `曲库中未找到「${payload.title ?? ""}」`,
            );
        }
    };

    const init = () => {
        if (lifecycleInitDone) {
            return;
        }
        lifecycleInitDone = true;

        const listenerRegistrations = [
            listen("player:play", () => {
                if (!isPlaying.value) {
                    void togglePlay();
                }
            }),
            listen("player:pause", () => {
                if (isPlaying.value) {
                    void togglePlay();
                }
            }),
            listen("player:next", () => {
                nextSong();
            }),
            listen("player:prev", () => {
                prevSong();
            }),
            listen<HandoffPlaybackPayload>("handoff:playback", (event) => {
                handleHandoffPlayback(event.payload);
            }),
            listen<number>("player:seek-to", (event) => {
                const time = Number(event.payload);
                if (Number.isFinite(time) && time >= 0) {
                    void seekTo(time);
                }
            }),
            listen("player:stop", () => {
                void stopPlayback();
            }),
            listen<LibraryScanBatchPayload>("library-scan-batch", (event) => {
                applyLibraryScanBatch(event.payload);
            }),
            listen<LibraryScanProgress>("library-scan-progress", (event) => {
                libraryStore.setLibraryScanProgress({
                    ...event.payload,
                    message: event.payload.message ?? null,
                });

                if (event.payload.failed) {
                    libraryStore.setLastLibraryScanError(
                        event.payload.message ?? "Library scan failed",
                    );
                }

                if (event.payload.done) {
                    flushBufferedLibraryScanBatch();
                }
            }),
            listen<SeekCompletedPayload>("seek_completed", (event) => {
                handleSeekCompleted(event.payload);
            }),
            listen<RemoteLyricsCacheReadyPayload>(
                "remote-lyrics-cache-ready",
                (event) => {
                    const payload = event.payload;
                    const uri =
                        typeof payload === "string" ? payload : payload.uri;
                    const song =
                        typeof payload === "string" ? null : payload.song;
                    if (song?.path) {
                        libraryStore.setSongRecord(song);
                    }
                    if (currentSong.value?.path === uri) {
                        void loadLyrics();
                    }
                },
            ),
        ];

        watch(volume, (value) => {
            playerStorage.writeNumber(playerStorageKeys.volume, value);
        });

        watch(playMode, (value) => {
            playerStorage.writeNumber(playerStorageKeys.playMode, value);
        });

        watch(sourceSongPaths, scheduleStatePersistence);
        watch(playQueuePaths, scheduleStatePersistence);
        watch(watchedFolders, scheduleStatePersistence);
        watch(favoritePaths, scheduleStatePersistence);
        watch(favoriteCollections, scheduleStatePersistence, { deep: true });

        let lastPlaylistSongsSignature = "";
        watch(
            playlists,
            (newPlaylists) => {
                scheduleStatePersistence();
                const songGroups: LibrarySong[][] = [];
                let currentSignature = "";
                for (const pl of newPlaylists) {
                    if (pl.songs && pl.songs.length > 0) {
                        songGroups.push(pl.songs);
                        currentSignature += `${pl.id}:${pl.songs.length};`;
                    }
                }
                if (
                    currentSignature !== lastPlaylistSongsSignature &&
                    songGroups.length > 0
                ) {
                    lastPlaylistSongsSignature = currentSignature;
                    libraryStore.setExtraSongsBatch(songGroups);
                }
            },
            { deep: true },
        );
        watch(() => JSON.stringify(settings.value), scheduleStatePersistence);
        watch(
            () => settings.value.audio.volumeBalance,
            () => {
                void syncLoudnessSettings();
            },
            { deep: true },
        );
        watch(
            () => settings.value.audio.equalizer,
            () => {
                void syncEqualizerSettings();
            },
            { deep: true },
        );
        watch(
            () => [
                settings.value.audio.crossfadeEnabled,
                settings.value.audio.crossfadeSeconds,
                settings.value.audio.skipSilenceEnabled,
            ],
            () => {
                void syncPlaybackFeatures();
            },
        );
        watch(artistCustomOrder, scheduleStatePersistence);
        watch(albumCustomOrder, scheduleStatePersistence);
        watch(
            () => JSON.stringify(folderCustomOrder.value),
            scheduleStatePersistence,
        );
        watch(localCustomOrder, scheduleStatePersistence);

        watch(artistSortMode, (value) => {
            playerStorage.setString(playerStorageKeys.artistSortMode, value);
        });
        watch(albumSortMode, (value) => {
            playerStorage.setString(playerStorageKeys.albumSortMode, value);
        });
        watch(albumDetailSortMode, (value) => {
            playerStorage.setString(
                playerStorageKeys.albumDetailSortMode,
                value,
            );
        });
        watch(folderSortMode, (value) => {
            playerStorage.setString(playerStorageKeys.folderSortMode, value);
        });
        watch(localSortMode, (value) => {
            playerStorage.setString(playerStorageKeys.localSortMode, value);
        });
        watch(playlistSortMode, (value) => {
            playerStorage.setString(playerStorageKeys.playlistSortMode, value);
        });

        watch(currentSongPath, (path) => {
            if (path) {
                playerStorage.setString(lastSongPathKey, path);
                playerStorage.remove(legacyLastSongKey);
                return;
            }

            playerStorage.remove(lastSongPathKey);
            playerStorage.remove(legacyLastSongKey);
        });

        // Spotlight 索引（macOS，spotlight.rs command）：切歌且非空时把当前
        // 曲写入系统 Spotlight，搜索结果点击回流走 handoff:playback 的 path
        // 精确命中分支。500ms 去抖（快速切歌只索引最终落点）+ 同 path 跳过；
        // 当前曲清空（播放队列自然耗尽）或组件销毁（应用退出）时清空索引。
        let lastSpotlightPath = "";
        let spotlightIndexTimer: ReturnType<typeof setTimeout> | null = null;
        const clearSpotlightIndex = () => {
            if (!lastSpotlightPath) {
                return;
            }
            lastSpotlightPath = "";
            void tauriInvoke("spotlight_clear").catch((error) => {
                console.warn("Failed to clear Spotlight index:", error);
            });
        };
        watch(currentSong, (song) => {
            if (spotlightIndexTimer) {
                clearTimeout(spotlightIndexTimer);
                spotlightIndexTimer = null;
            }
            const path = song?.path ?? "";
            if (!song || !path) {
                clearSpotlightIndex();
                return;
            }
            if (path === lastSpotlightPath) {
                return;
            }
            spotlightIndexTimer = setTimeout(() => {
                spotlightIndexTimer = null;
                // 去抖窗口内可能又切了歌：只索引仍有效的当前曲
                if (
                    currentSong.value?.path !== path ||
                    path === lastSpotlightPath
                ) {
                    return;
                }
                lastSpotlightPath = path;
                void tauriInvoke("spotlight_index_song", {
                    path,
                    title: song.title || song.name,
                    artist: song.artist,
                    duration: song.duration,
                }).catch((error) => {
                    console.warn("Failed to index song in Spotlight:", error);
                });
            }, 500);
        });
        watch(playQueuePaths, (queue) => {
            // 队列清空且无在播曲 → 索引已无意义，清掉（仅当前曲时保留）
            if (queue.length === 0 && !currentSong.value) {
                clearSpotlightIndex();
            }
        });

        const updateDominantColors = async (cover: string) => {
            const needsCoverPalette =
                settings.value.theme.dynamicBgType === "flow" ||
                settings.value.desktopLyrics.colorScheme === "auto";

            if (!needsCoverPalette || !cover) {
                dominantColorTaskId += 1;
                dominantColorSignature = "";
                dominantColors.value = [...defaultDominantColors];
                return;
            }

            const signature = JSON.stringify({
                cover,
                colorBoost: settings.value.theme.flowColorBoost,
                depth: settings.value.theme.flowDepth,
            });

            if (signature === dominantColorSignature) {
                return;
            }

            const taskId = ++dominantColorTaskId;
            const colors = await extractDominantColors(cover, 4, {
                colorBoost: settings.value.theme.flowColorBoost,
                depth: settings.value.theme.flowDepth,
            });
            if (taskId !== dominantColorTaskId) return;
            dominantColorSignature = signature;
            dominantColors.value = colors;
        };

        watch(
            currentCover,
            (nextCover) => {
                void updateDominantColors(nextCover);
            },
            { immediate: true },
        );

        let lastPrecachedRemotePath = "";
        let cachedQueueIndex = -1;
        let cachedQueueVersion = -1;

        const ensureQueueIndex = (path: string) => {
            const version = playQueuePaths.value.length;
            if (cachedQueueVersion === version && cachedQueueIndex >= 0) {
                return cachedQueueIndex;
            }
            cachedQueueVersion = version;
            cachedQueueIndex = playQueuePaths.value.indexOf(path);
            return cachedQueueIndex;
        };

        watch(currentSongPath, () => {
            cachedQueueIndex = -1;
            cachedQueueVersion = -1;
        });

        watch([currentSong, currentTime], ([song, time]) => {
            if (
                !isPlaying.value ||
                !song ||
                song.duration <= 0 ||
                time / song.duration < 0.6
            ) {
                return;
            }

            if (!isRemoteSong(song)) {
                return;
            }

            const index = ensureQueueIndex(song.path);
            const nextPath =
                index >= 0 ? playQueuePaths.value[index + 1] : null;
            if (!nextPath || nextPath === lastPrecachedRemotePath) {
                return;
            }

            if (!nextPath.startsWith("remote://")) {
                return;
            }

            lastPrecachedRemotePath = nextPath;
            remoteLibraryApi.precacheRemoteSong(nextPath).catch((error) => {
                console.warn("Failed to precache remote song:", error);
            });
        });

        const remoteAutoSyncKey = "xianyu_remote_auto_sync_at";
        const remoteAutoSyncIntervalMs = 24 * 60 * 60 * 1000;
        let remoteAutoSyncTimer: ReturnType<typeof setInterval> | null = null;
        let remoteAutoSyncStartupTimer: number | null = null;
        let remoteAutoSyncRunning = false;
        const runRemoteAutoSync = async () => {
            if (remoteAutoSyncRunning) return;
            remoteAutoSyncRunning = true;
            try {
                const sources = await remoteLibraryApi.getRemoteSources();
                for (const source of sources) {
                    if (!source.enabled) continue;
                    const key = `${remoteAutoSyncKey}:${source.id}`;
                    const lastSyncAt = Number(localStorage.getItem(key) || "0");
                    if (Date.now() - lastSyncAt < remoteAutoSyncIntervalMs)
                        continue;
                    await remoteLibraryApi.syncRemoteSource(source.id);
                    localStorage.setItem(key, String(Date.now()));
                }
            } catch (error) {
                console.warn("Failed to auto sync remote library:", error);
            } finally {
                remoteAutoSyncRunning = false;
            }
        };

        let flowTweakTimer: ReturnType<typeof setTimeout> | null = null;
        let lastPersistedPlaybackTime = Number.NaN;

        const persistCurrentPlaybackTime = () => {
            if (!currentSong.value) return;
            const nextTime = Math.max(0, currentTime.value);
            if (Math.abs(nextTime - lastPersistedPlaybackTime) < 0.5) return;
            lastPersistedPlaybackTime = nextTime;
            playerStorage.writeNumber(playerStorageKeys.lastTime, nextTime);
        };

        watch(
            [
                () => settings.value.theme.flowColorBoost,
                () => settings.value.theme.flowDepth,
            ],
            () => {
                if (flowTweakTimer) clearTimeout(flowTweakTimer);
                flowTweakTimer = setTimeout(async () => {
                    void updateDominantColors(currentCover.value);
                }, 500);
            },
        );

        watch(
            () => settings.value.theme.dynamicBgType,
            (dynamicBgType) => {
                if (dynamicBgType !== "flow") {
                    clearPaletteCache();
                    void updateDominantColors(currentCover.value);
                    return;
                }

                void updateDominantColors(currentCover.value);
            },
        );

        watch(
            () => settings.value.desktopLyrics.colorScheme,
            () => {
                void updateDominantColors(currentCover.value);
            },
        );

        watch(isPlaying, (playing) => {
            if (!playing) {
                persistCurrentPlaybackTime();
            }
        });

        watch(
            [isPlaying, () => settings.value.preventSleepWhilePlaying],
            ([playing, preventSleepWhilePlaying]) => {
                playbackApi
                    .setPreventSleep(playing && preventSleepWhilePlaying)
                    .catch((error) => {
                        console.warn(
                            "Failed to update system sleep prevention:",
                            error,
                        );
                    });
            },
            { immediate: true },
        );

        const playbackTimePersistTimer = setInterval(
            persistCurrentPlaybackTime,
            2000,
        );

        const beforeUnloadHandler = () => {
            if (playlistsHydrated) {
                flushPersistedState().catch(() => {});
            }
            persistCurrentPlaybackTime();
            sessionApi.flushPlaybackSession().catch(() => {});
        };

        onMounted(async () => {
            // 歌单恢复必须最先执行：后续任何状态变更触发的持久化都以完整数据落盘
            try {
                collectionsStore.setPlaylists(
                    await playerStorage.readPlaylistsAsync(),
                );
            } catch (err) {
                console.warn("[restore] readPlaylistsAsync failed:", err);
            }
            playlistsHydrated = true;
            scheduleStatePersistence();

            const storedVolume = playerStorage.readNumber(
                playerStorageKeys.volume,
            );
            if (storedVolume !== null) {
                volume.value = storedVolume;
                await playbackApi.setVolume(volume.value / 100);
            }

            const storedPlayMode = playerStorage.readNumber(
                playerStorageKeys.playMode,
            );
            if (storedPlayMode !== null && [0, 1, 2].includes(storedPlayMode)) {
                playMode.value = storedPlayMode;
            }

            await restoreOutputDevice();

            libraryStore.setWatchedFolders(
                playerStorage.readStringArray(
                    playerStorageKeys.watchedFolders,
                ) ?? [],
            );

            collectionsStore.setFavoritePaths(
                playerStorage.readStringArray(playerStorageKeys.favorites) ??
                    [],
            );

            collectionsStore.setFavoriteCollections(
                playerStorage.readFavoriteCollections(),
            );

            const favoriteSongMeta = playerStorage.readFavoriteSongMeta();
            collectionsStore.setFavoriteSongMetaMap(favoriteSongMeta);
            const extraSongs = Object.values(favoriteSongMeta);

            const recentSongMeta = playerStorage.readRecentSongMeta();
            collectionsStore.setRecentSongMetaMap(recentSongMeta);
            const recentExtraSongs = Object.values(recentSongMeta);

            const queueSongMeta = playerStorage.readQueueSongMeta();
            const queueExtraSongs = Object.values(queueSongMeta);

            let rustSession: Awaited<
                ReturnType<typeof sessionApi.loadPlaybackSession>
            > | null = null;
            try {
                rustSession = await sessionApi.loadPlaybackSession();
            } catch (err) {
                console.warn(
                    "[restore] loadPlaybackSession failed, falling back to localStorage:",
                    err,
                );
            }

            const rustQueueExtraSongs = rustSession?.queueSongMeta
                ? Object.values(rustSession.queueSongMeta)
                : [];

            const extraSongGroups = [
                extraSongs,
                recentExtraSongs,
                queueExtraSongs,
                rustQueueExtraSongs,
            ].filter((g) => g.length > 0);
            if (extraSongGroups.length > 0) {
                libraryStore.setExtraSongsBatch(extraSongGroups);
            }

            restoreSortSettings({
                artistSortMode,
                albumSortMode,
                albumDetailSortMode,
                artistCustomOrder,
                albumCustomOrder,
                folderSortMode,
                folderCustomOrder,
                localSortMode,
                localCustomOrder,
                playlistSortMode,
            });
            await playbackApi
                .setAudioOutputMode(settings.value.audio.outputMode)
                .catch((error) => {
                    console.warn("Failed to restore audio output mode:", error);
                });
            const vb = settings.value.audio.volumeBalance;
            if (vb) {
                await syncLoudnessSettings();
            }
            await syncEqualizerSettings();
            await syncPlaybackFeatures();

            await restorePathBackedState(rustSession);
            await restoreRecentHistory();
            refreshStateSongReferences();

            if (currentSong.value) {
                void loadLyrics();
            }

            if (
                rustSession?.currentPositionSecs &&
                rustSession.currentPositionSecs > 0
            ) {
                currentTime.value = rustSession.currentPositionSecs;
            } else {
                const storedLastTime = playerStorage.readNumber(
                    playerStorageKeys.lastTime,
                );
                if (storedLastTime !== null) {
                    currentTime.value = storedLastTime;
                }
            }

            // 「自动播放」：恢复完成后自动续播。启动态 isSongLoaded=false，
            // togglePlay 会按未加载分支走 playSong 从 currentTime 起播。
            if (settings.value.audio.autoPlayOnLaunch && currentSong.value) {
                void togglePlay();
            }

            disposeSessionSync = usePlaybackSessionSync().init();

            window.addEventListener("beforeunload", beforeUnloadHandler);
            remoteAutoSyncStartupTimer = window.setTimeout(() => {
                remoteAutoSyncStartupTimer = null;
                void runRemoteAutoSync();
            }, 30_000);
            remoteAutoSyncTimer = setInterval(
                () => void runRemoteAutoSync(),
                60 * 60 * 1000,
            );
        });

        onScopeDispose(() => {
            if (flowTweakTimer) {
                clearTimeout(flowTweakTimer);
            }
            if (remoteAutoSyncTimer) {
                clearInterval(remoteAutoSyncTimer);
                remoteAutoSyncTimer = null;
            }
            if (remoteAutoSyncStartupTimer) {
                clearTimeout(remoteAutoSyncStartupTimer);
                remoteAutoSyncStartupTimer = null;
            }
            persistCurrentPlaybackTime();
            void playbackApi.setPreventSleep(false).catch(() => {});
            // 应用退出：清空 Spotlight 索引（无在播曲后条目已无回流意义）
            if (spotlightIndexTimer) {
                clearTimeout(spotlightIndexTimer);
                spotlightIndexTimer = null;
            }
            lastSpotlightPath = "";
            void tauriInvoke("spotlight_clear").catch(() => {});
            clearInterval(playbackTimePersistTimer);
            dominantColorTaskId += 1;
            dominantColorSignature = "";
            disposeSessionSync?.();
            void Promise.all(listenerRegistrations).then((unlisteners) => {
                unlisteners.forEach((unlisten) => unlisten());
            });
            window.removeEventListener("beforeunload", beforeUnloadHandler);
            disposePlayerPlayback();
            disposeLibraryRuntime();
            disposePlayerPersistence();
            disposeLibraryBatch();
        });
    };

    return {
        init,
    };
};
