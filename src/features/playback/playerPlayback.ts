import {storeToRefs} from 'pinia';
import {watch} from 'vue';
import type {Song} from '../../types';
import {playbackApi} from '../../services/tauri/playbackApi';
import {useDlnaCastStore} from './castStore';
import {useAbLoopStore} from './abLoopStore';
import {usePlaybackStore} from '../../stores/playback';
import {useSettingsStore} from '../../stores/settings/store';
import {useLibraryStore} from '../../stores/library';
import {useUiStore} from '../../stores/ui';
import {useCoverCache} from '../../composables/useCoverCache';
import {useRenderingPower} from '../../composables/renderingPower';
import {useToast} from '../../composables/toast';
import {listen} from '@tauri-apps/api/event';
import {reportUserBehavior} from '../../services/domain/usageStats';
import {
  trackDailyRecommendPlaybackFinish,
  trackDailyRecommendPlaybackPlay,
} from '../../services/domain/dailyRecommendEvents';
import {useAuthStore} from '../../stores/auth';
import { preloadLyricsPlayer } from '../../services/domain/lyricsPlayerPreloader';
import {sanitizeMediaUrl} from '../../utils/mediaUrl';
import {getDisplayCoverUrl, resolveLocalCoverDataUrl} from '../../services/domain/coverProxy';
import {createPlaybackRuntime} from './playbackRuntime';
import {createPlaybackVolumeController} from './playbackVolume';
import {createPlaybackStatistics} from './playbackStatistics';
import {createOnlineLyricsLoader} from './onlineLyricsLoader';
import {createOnlinePlaybackFailureController} from './onlinePlaybackFailure';
import type {PlaySongOptions} from './playerPlaybackTypes';
import {getSmtcTitle} from './playbackPlaySongSupport';
import {createPlaybackTimers} from './playbackTimers';
import {createPreviewPlayback} from './previewPlayback';
import {createPlaybackSeek} from './playbackSeek';
import type {PeekedNextSource, PeekedNextTrack} from './playerQueue';
import {buildQueueWithInsertedSong as buildQueueWithInsertedSongPure} from './playbackPlaySongSupport';
import {createPreloadScheduling} from './playbackPreloadScheduling';
import {createCoverPreparation} from './playbackCoverPreparation';
import {createPlaybackRequestState} from './playbackRequestState';
import {createPlaybackGaplessQueue} from './playbackGaplessQueue';
import {createPlaybackPlayCover} from './playbackPlayCover';
import {createPlaySong} from './playbackPlaySongFlow';

interface CreatePlayerPlaybackDeps {
  getDisplaySongList: () => Song[];
  addToHistory: (song: Song) => void | Promise<void>;
  loadLyrics: (overrideLyricsRaw?: string) => void | Promise<void>;
  handleAutoNext: () => void;
  /** 无缝预拼接：队列侧「下一首」解析（不推进队列） */
  peekNextTrack?: () => PeekedNextTrack | null;
  /** 无缝拼接切换生效后按来源分支推进队列 */
  advanceQueueForSplicedSong?: (song: Song, source: PeekedNextSource) => void;
  onBeforePlay?: (song: Song, options: PlaySongOptions) => void;
}

export const createPlayerPlayback = ({
  getDisplaySongList,
  addToHistory,
  loadLyrics,
  handleAutoNext,
  peekNextTrack,
  advanceQueueForSplicedSong,
  onBeforePlay,
}: CreatePlayerPlaybackDeps) => {

  const playbackStore = usePlaybackStore();
  const settingsStore = useSettingsStore();
  const libraryStore = useLibraryStore();
  const uiStore = useUiStore();
  const authStore = useAuthStore();
  const dlnaCast = useDlnaCastStore();
  const abLoopStore = useAbLoopStore();
  void abLoopStore.ensureInit().catch(() => {});
  const { showToast } = useToast();
  const { isMainWindowLowPower } = useRenderingPower();
  const coverCache = useCoverCache();
  const {
    loadCover,
    peekCoverUrl,
    preloadPriorityCovers,
    retainFullCoverPaths,
  } = coverCache;
  const {
    currentCover,
    currentCoverPath,
    currentCoverFull,
    currentSong,
    currentTime,
    isPlaying,
    isSongLoaded,
    volume,
    playQueue,
    playQueuePaths,
    playMode,
    tempQueue,
    tempQueuePaths,
    currentAvailableQualities,
  } = storeToRefs(playbackStore);
  const { showPlayerDetail } = storeToRefs(uiStore);

  const {
    setManagedTimeout,
    clearManagedTimeout,
    clearManagedShortTimers,
  } = createPlaybackTimers();

  const requestState = createPlaybackRequestState();

  // —— 无缝播放（预拼接下一首）——
  const gaplessQueue = createPlaybackGaplessQueue({
    settingsStore,
    isCasting: () => dlnaCast.isCasting,
    getCurrentSong: () => currentSong.value,
    isPlaying: () => isPlaying.value,
    peekNextTrack,
  });
  const { clearPendingGapless, maybePrepareNextTrack } = gaplessQueue;

  let playbackRuntimeController!: ReturnType<typeof createPlaybackRuntime>;
  let playbackVolumeController!: ReturnType<typeof createPlaybackVolumeController>;
  let playbackStatisticsController!: ReturnType<typeof createPlaybackStatistics>;
  let onlineLyricsLoader!: ReturnType<typeof createOnlineLyricsLoader>;
  let onlinePlaybackFailureController!: ReturnType<typeof createOnlinePlaybackFailureController>;

  const clearVolumeRestoreTimer = () => playbackVolumeController?.clearRestoreTimer();
  const scheduleBackendVolumeRestore = (restoreVol: number, shouldRestore?: () => boolean) => {
    playbackVolumeController?.scheduleBackendRestore(restoreVol, shouldRestore);
  };
  const getCurrentBackendVolume = () => playbackVolumeController?.getCurrentVolume() ?? playbackStore.volume / 100;
  const setCurrentBackendVolume = (value: number) => playbackVolumeController?.setCurrentVolume(value);

  const { scheduleLyricsPlayerPreload, scheduleAddToHistory } = createPreloadScheduling({
    isMainWindowLowPower: () => isMainWindowLowPower.value,
    preloadLyricPlayer: preloadLyricsPlayer,
    setManagedTimeout,
    addToHistory,
  });

  const buildQueueWithInsertedSong = (song: Song, previousSong: Song | null, queue: Song[]) =>
    buildQueueWithInsertedSongPure(song, previousSong, queue);

  const { prepareDetailFullCovers, getLikelyThumbnailPaths } = createCoverPreparation({
    showPlayerDetail: () => showPlayerDetail.value,
    tempQueue: () => tempQueue.value,
    playQueue: () => playQueue.value,
    tempQueuePaths: () => tempQueuePaths.value,
    playQueuePaths: () => playQueuePaths.value,
    playMode: () => playMode.value,
    getDisplaySongList,
    retainFullCoverPaths,
  });

  const playCover = createPlaybackPlayCover({
    coverCache,
    currentCover,
    currentCoverPath,
    currentCoverFull,
    isDetailVisible: () => showPlayerDetail.value,
    getLikelyThumbnailPaths,
  });

  const stopPlaybackRuntime = () => playbackRuntimeController?.stop();
  const startPlaybackRuntime = () => playbackRuntimeController?.start();
  const resetPlaybackProgressTracking = () => playbackRuntimeController?.resetProgressTracking();
  const reanchorPlaybackClock = (time: number) => playbackRuntimeController?.reanchor(time);

  const cancelFade = () => playbackVolumeController?.cancelFade();
  const fadeVolumeTo = (targetVolume: number, durationMs: number, startVolumeOverride?: number) =>
    playbackVolumeController?.fadeTo(targetVolume, durationMs, startVolumeOverride) ?? Promise.resolve();

  const previewPlayback = createPreviewPlayback({
    getCurrentSong: () => currentSong.value,
    getCurrentTime: () => currentTime.value,
    reanchorPlaybackClock,
    patchCurrentSong: (song) => { currentSong.value = song; },
    patchQueueSongMeta: (path, patch) => playbackStore.patchQueueSongMeta(path, patch),
    showToast: (message, type) => showToast(message, type),
  });
  const {
    getActivePreviewClip,
    setActivePreviewClip,
    getPreviewPath,
    setPreviewPath,
    getPreviewDetectedPath,
    setPreviewDetectedPath,
    handlePreviewClipDetected,
  } = previewPlayback;

  const seek = createPlaybackSeek({
    getCurrentSong: () => currentSong.value,
    getCurrentTime: () => currentTime.value,
    isPlaying: () => isPlaying.value,
    isCasting: () => dlnaCast.isCasting,
    castSeek: (time) => dlnaCast.castSeek(time),
    seekAudio: (payload) => playbackApi.seekAudio(payload),
    accumulateForSeek: () => playbackStatisticsController.accumulateForSeek(),
    stopPlaybackRuntime,
    startPlaybackRuntime,
    reanchorPlaybackClock,
    getActivePreviewClip,
    getAbLoopRange: () => abLoopStore.activeRange(),
    clearAbLoop: () => abLoopStore.clear(),
    setManagedTimeout,
    togglePlay: () => togglePlay(),
  });
  const {
    seekTo,
    playAt,
    handleSeek,
    stepSeek,
    handleSeekCompleted,
  } = seek;

  const flushPlaySession = () => playbackStatisticsController?.flush();
  const startStatisticsSession = () => playbackStatisticsController?.startSession();

  const preflightKnownFailedPlugin = (song: Song) =>
    onlinePlaybackFailureController?.preflightKnownFailedPlugin(song) ?? false;

  const handleOnlinePlaybackFailure = async (
    song: Song,
    options: PlaySongOptions,
    requestId: number,
    shouldFade: boolean | null,
  ) => {
    await onlinePlaybackFailureController?.handleFailure(song, options, requestId, shouldFade);
    if (shouldFade) setCurrentBackendVolume(playbackStore.volume / 100);
  };

  const playSong = createPlaySong({
    playbackStore,
    settingsStore,
    dlnaCast,
    showToast,
    getDisplaySongList,
    loadLyrics,
    onBeforePlay,
    currentSong,
    isPlaying,
    isSongLoaded,
    playQueue,
    playQueuePaths,
    currentAvailableQualities,
    requestState,
    gapless: gaplessQueue,
    cover: playCover,
    runtime: {
      stop: stopPlaybackRuntime,
      start: startPlaybackRuntime,
      resetProgressTracking: resetPlaybackProgressTracking,
      reanchor: reanchorPlaybackClock,
    },
    volume: {
      clearRestoreTimer: clearVolumeRestoreTimer,
      cancelFade,
      fadeTo: fadeVolumeTo,
      setCurrentBackendVolume,
      getCurrentBackendVolume,
    },
    preview: {
      getActivePreviewClip,
      setActivePreviewClip,
      getPreviewPath,
      setPreviewPath,
      setPreviewDetectedPath,
    },
    flushPlaySession,
    startStatisticsSession,
    prepareDetailFullCovers,
    getStatsController: () => playbackStatisticsController,
    getOnlineLyricsLoader: () => onlineLyricsLoader,
    failure: {
      preflightKnownFailedPlugin,
      handleOnlinePlaybackFailure,
    },
    scheduleLyricsPlayerPreload,
    scheduleAddToHistory,
    buildQueueWithInsertedSong,
  });

  playbackVolumeController = createPlaybackVolumeController({
    setBackendVolume: (nextVolume) => playbackApi.setVolume(nextVolume),
    setManagedTimeout,
    clearManagedTimeout,
  });

  playbackStatisticsController = createPlaybackStatistics({
    volume,
    isPlaying,
    getCurrentSong: () => currentSong.value,
    getUser: () => authStore.user,
    setActiveOutputMode: (mode) => { playbackStore.activeOutputMode = mode; },
    reportBehavior: reportUserBehavior,
    recordPlay: (payload) => playbackApi.recordPlay(payload),
    getTitle: getSmtcTitle,
    getCurrentTime: () => currentTime.value,
    getOutputDevice: () => playbackApi.getCurrentOutputDevice(),
  });

  onlineLyricsLoader = createOnlineLyricsLoader({
    getCurrentSong: () => currentSong.value,
    setCurrentSong: (nextSong) => { currentSong.value = nextSong; },
    patchSongMeta: (path, patch) => libraryStore.patchSongMeta(path, patch),
    patchQueueSongMeta: (path, patch) => playbackStore.patchQueueSongMeta(path, patch),
    loadLyrics,
    isCurrentRequest: (nextSong, requestId) => requestId === requestState.getPlayRequestId() && currentSong.value?.path === nextSong.path,
  });

  // 日推 finish 埋点：优先使用实时播放位置（交叉淡入提前切换时不会多算到整首时长），
  // 位置不可用时回退整首时长；trackDailyRecommendPlaybackFinish 内部会按 duration 截断。
  const finishCurrentDailySong = () => {
    const endedSong = currentSong.value;
    if (!endedSong) return;
    const duration = endedSong.duration || 0;
    const position = currentTime.value > 0 ? currentTime.value : duration;
    trackDailyRecommendPlaybackFinish(endedSong, position, duration);
  };
  const finishAndAutoNext = () => {
    finishCurrentDailySong();
    handleAutoNext();
  };

  playbackRuntimeController = createPlaybackRuntime({
    currentSong,
    currentTime,
    isPlaying,
    isSongLoaded,
    isMainWindowLowPower,
    isSeeking: seek.isSeeking,
    isCasting: () => dlnaCast.isCasting,
    getCastPosition: () => dlnaCast.interpolatedPosition(),
    getCastDuration: () => dlnaCast.tvDuration,
    patchSongDuration: (targetSong, duration) => {
      currentSong.value = {...targetSong, duration};
      libraryStore.patchSongMeta(targetSong.path, {duration} as Partial<Song>);
      playbackStore.patchQueueSongMeta(targetSong.path, {duration});
    },
    getActivePreviewClip,
    setActivePreviewClip,
    getPreviewPath,
    setPreviewPath,
    getPreviewDetectedPath,
    setPreviewDetectedPath,
    onPreviewDetected: handlePreviewClipDetected,
    onAutoNext: finishAndAutoNext,
    isGaplessPending: () => gaplessQueue.isGaplessPending(),
    onGaplessStuck: () => { gaplessQueue.setPendingGapless(null); },
    getAbLoop: () => abLoopStore.activeRange(),
    flushStatistics: flushPlaySession,
    startStatisticsSession,
  });

  onlinePlaybackFailureController = createOnlinePlaybackFailureController({
    playbackApi: {
      stopAudio: () => playbackApi.stopAudio(),
      setVolume: (nextVolume) => playbackApi.setVolume(nextVolume),
    },
    playbackStore,
    settingsStore,
    getCurrentSong: () => currentSong.value,
    setIsPlaying: (playing) => { isPlaying.value = playing; },
    setIsSongLoaded: (loaded) => { isSongLoaded.value = loaded; },
    stopPlaybackRuntime,
    showToast: (message, type) => showToast(message, type as 'success' | 'error' | 'info' | undefined),
    handleAutoNext,
    playSong,
    getPlayRequestId: () => requestState.getPlayRequestId(),
    isShareLinkPlaybackActive: () => requestState.isShareLinkPlaybackActive(),
  });

  // 事件监听统一登记，dispose 时解绑，避免重复创建实例或重新初始化时叠加监听
  const playbackEventUnlisteners = new Set<() => void>();
  let playbackDisposed = false;
  function listenPlaybackEvent<T>(eventName: string, handler: (event: { payload: T }) => void): void {
    void listen<T>(eventName, handler)
      .then((unlisten) => {
        if (typeof unlisten !== 'function') return;
        if (playbackDisposed) {
          unlisten();
          return;
        }
        playbackEventUnlisteners.add(unlisten);
      })
      .catch(() => {});
  }

  // 无缝拼接切换生效（后端已开始输出下一首）：采纳预拼接曲目，按来源分支推进队列，
  // 并做与 playSong 成功路径一致的最小状态变更（进度基线/歌词/封面/媒体信息/统计）。
  listenPlaybackEvent<{seq: number; durationSecs: number}>('playback:transitioned', (event) => {
    const pending = gaplessQueue.getPendingGapless();
    gaplessQueue.setPendingGapless(null);
    if (!pending) {
      // 预拼接状态丢失（如交叉中途 seek 作废后槽位残留再拼接）：按普通自动切歌对齐
      // （同样先记 finish，避免已播完的歌被下一首的 playSong 误记成 skip）
      finishAndAutoNext();
      return;
    }
    const spliced = pending.song;
    if (currentSong.value && currentSong.value.path !== spliced.path) {
      finishCurrentDailySong();
    }
    advanceQueueForSplicedSong?.(spliced, pending.source);
    requestState.setOnlineStreamFailureCtx(null);

    if (event.payload?.durationSecs && event.payload.durationSecs > 0
      && (!spliced.duration || spliced.duration <= 0)) {
      spliced.duration = Math.floor(event.payload.durationSecs);
    }

    scheduleLyricsPlayerPreload(spliced);
    currentSong.value = spliced;
    isPlaying.value = true;
    isSongLoaded.value = true;

    flushPlaySession();
    startStatisticsSession();
    scheduleAddToHistory(spliced);
    reanchorPlaybackClock(0);
    resetPlaybackProgressTracking();
    trackDailyRecommendPlaybackPlay(spliced, 0);
    void loadLyrics();

    const coverLookupPath = spliced.cue_source_path || spliced.path;
    const cachedCover = peekCoverUrl(coverLookupPath) || spliced.cover_thumb_path || '';
    currentCoverPath.value = coverLookupPath;
    if (cachedCover) {
      const display = getDisplayCoverUrl(cachedCover);
      currentCover.value = display;
      currentCoverFull.value = display;
      void resolveLocalCoverDataUrl(cachedCover).then((dataUrl) => {
        if (!dataUrl || currentSong.value?.path !== spliced.path) return;
        currentCover.value = dataUrl;
        currentCoverFull.value = dataUrl;
      });
    } else {
      currentCover.value = '';
      currentCoverFull.value = '';
      void loadCover(coverLookupPath).then((cover) => {
        if (currentSong.value?.path !== spliced.path) return;
        const display = getDisplayCoverUrl(cover || '');
        if (display) {
          currentCover.value = display;
          currentCoverFull.value = display;
        }
        void resolveLocalCoverDataUrl(cover || '').then((dataUrl) => {
          if (!dataUrl || currentSong.value?.path !== spliced.path) return;
          currentCover.value = dataUrl;
          currentCoverFull.value = dataUrl;
        });
      }).catch(() => {});
    }
    preloadPriorityCovers(getLikelyThumbnailPaths(spliced));

    void playbackApi.updatePlaybackMetadata({
      title: getSmtcTitle(spliced),
      artist: spliced.artist || 'Unknown Artist',
      album: spliced.album || 'Unknown Album',
      cover: spliced.cover_thumb_path || '',
      duration: Math.floor(spliced.duration || 0),
      isPlaying: true,
    }).catch(() => {});

    // 链式预拼接「下一首的下一首」
    maybePrepareNextTrack();
  });

  // 后端判定无法拼接（装备缺失/会话不符/采样率声道不一致）：撤回抑制，曲终回落普通自动切歌。
  // 回执路径按后端语义为「被拒预拼接所属的当前曲」；兼容匹配下一首路径以防语义回退。
  listenPlaybackEvent<string>('playback:prepare-rejected', (event) => {
    const rejectedPath = event.payload;
    const currentKey = currentSong.value
      ? (currentSong.value.cue_source_path || currentSong.value.path)
      : '';
    if (rejectedPath && currentKey && rejectedPath === currentKey) {
      gaplessQueue.setPendingGapless(null);
      return;
    }
    const pendingRejected = gaplessQueue.getPendingGapless();
    if (pendingRejected
      && (pendingRejected.song.cue_source_path || pendingRejected.song.path) === rejectedPath) {
      gaplessQueue.setPendingGapless(null);
    }
  });

  // 在线音频流播放中途下载失败：后端通常表现为自然播完，这里显式接管换源。
  listenPlaybackEvent<{url: string; reason?: string}>('online-stream-failed', async (event) => {
    const ctx = requestState.getOnlineStreamFailureCtx();
    if (!ctx || !currentSong.value || !isPlaying.value) return;
    if (currentSong.value.path !== ctx.song.path) return;
    const failUrl = String(event.payload.url || '');
    if (failUrl !== ctx.url && sanitizeMediaUrl(failUrl) !== sanitizeMediaUrl(ctx.url)) return;
    requestState.setOnlineStreamFailureCtx(null);
    console.warn(`[Audio] 在线音频流播放中断，尝试自动换源: ${event.payload.reason || '未知原因'}`);
    await handleOnlinePlaybackFailure(ctx.song, ctx.options, ctx.requestId, false);
  });

  // 云端曲目内嵌元数据就绪（封面/歌词/时长）：回填曲库/播放队列，并刷新播放页。
  listenPlaybackEvent<{
    cloudPath: string;
    lyricsRaw?: string | null;
    coverPath?: string | null;
    durationSecs?: number | null;
  }>('cloud-track-meta-ready', (event) => {
    const meta = event.payload;
    if (!meta?.cloudPath) return;
    const patch: Partial<Song> = {};
    if (meta.coverPath) patch.cover_thumb_path = meta.coverPath;
    if (meta.lyricsRaw) patch.lyrics_raw = meta.lyricsRaw;
    if (meta.durationSecs && meta.durationSecs > 0) patch.duration = meta.durationSecs;
    if (Object.keys(patch).length === 0) return;
    libraryStore.patchSongMeta(meta.cloudPath, patch);
    playbackStore.patchQueueSongMeta(meta.cloudPath, patch);
    if (currentSong.value?.path !== meta.cloudPath) return;
    if (meta.coverPath) {
      const display = getDisplayCoverUrl(meta.coverPath);
      currentCover.value = display;
      currentCoverFull.value = display;
      currentCoverPath.value = meta.cloudPath;
      void resolveLocalCoverDataUrl(meta.coverPath).then((dataUrl) => {
        if (!dataUrl || currentSong.value?.path !== meta.cloudPath) return;
        currentCover.value = dataUrl;
        currentCoverFull.value = dataUrl;
      });
    }
    if (meta.lyricsRaw) {
      void loadLyrics();
    }
  });

  const pauseSong = async () => {
    playbackStatisticsController.pauseSession();
    flushPlaySession();
    // 暂停会拆掉后端无缝装备：预拼接状态一并作废，恢复后再重准备
    clearPendingGapless();

    if (!isSongLoaded.value) {
      requestState.markPlayRequestCancelled();
    }

    const fadeEnabled = settingsStore.settings.audio.fadeInOutEnabled;
    const fadeDuration = settingsStore.settings.audio.fadeInOutDurationMs;
    if (fadeEnabled && isPlaying.value && isSongLoaded.value) {
      await fadeVolumeTo(0, fadeDuration);
    }

    isPlaying.value = false;
    if (dlnaCast.isCasting) {
      await dlnaCast.castPause();
    } else {
      await playbackApi.pauseAudio();
    }
    stopPlaybackRuntime();

    if (fadeEnabled) {
      const restoreVol = playbackStore.volume / 100;
      scheduleBackendVolumeRestore(restoreVol);
    }
  };

  const togglePlay = async () => {
    if (!currentSong.value) return;

    const fadeEnabled = settingsStore.settings.audio.fadeInOutEnabled;
    const fadeDuration = settingsStore.settings.audio.fadeInOutDurationMs;

    const wasPlaying = isPlaying.value;
    isPlaying.value = !wasPlaying;
    const myToken = requestState.nextTogglePlayToken();

    if (wasPlaying) {
      // === 暂停分支 ===
      playbackStatisticsController.pauseSession();
      flushPlaySession();
      // 暂停会拆掉后端无缝装备：预拼接状态一并作废，恢复后再重准备
      clearPendingGapless();

      if (!isSongLoaded.value) {
        requestState.markPlayRequestCancelled();
      }

      if (fadeEnabled && isSongLoaded.value) {
        await fadeVolumeTo(0, fadeDuration);
        if (myToken !== requestState.getTogglePlayToken()) return;
      }

      await (dlnaCast.isCasting ? dlnaCast.castPause() : playbackApi.pauseAudio());
      if (myToken !== requestState.getTogglePlayToken()) return;
      stopPlaybackRuntime();

      if (fadeEnabled) {
        const restoreVol = playbackStore.volume / 100;
        scheduleBackendVolumeRestore(restoreVol, () => myToken === requestState.getTogglePlayToken());
      }
      return;
    }

    // === 播放分支 ===
    cancelFade();
    clearVolumeRestoreTimer();
    requestState.clearCancelledPlayRequest();

    if (!isSongLoaded.value) {
      await playSong(currentSong.value, {
        startTime: currentTime.value,
        continueStatisticsSession: true,
      });
      return;
    }

    if (fadeEnabled) {
      const targetVol = playbackStore.volume / 100;
      const currentVolume = getCurrentBackendVolume();
      const startVol = currentVolume < targetVol - 0.01
        ? currentVolume
        : 0;
      if (startVol === 0) {
        setCurrentBackendVolume(0);
        try { await playbackApi.setVolume(0); } catch {}
      }
      if (myToken !== requestState.getTogglePlayToken()) return;
      await (dlnaCast.isCasting ? dlnaCast.castPlay() : playbackApi.resumeAudio());
      startStatisticsSession();
      startPlaybackRuntime();
      void fadeVolumeTo(targetVol, fadeDuration, startVol);
    } else {
      await (dlnaCast.isCasting ? dlnaCast.castPlay() : playbackApi.resumeAudio());
      startStatisticsSession();
      startPlaybackRuntime();
    }
    // 恢复播放：暂停时后端无缝装备已拆，这里重新预拼接「下一首」
    maybePrepareNextTrack();
  };

  const dispose = () => {
    playbackDisposed = true;
    for (const unlisten of playbackEventUnlisteners) unlisten();
    playbackEventUnlisteners.clear();
    playbackRuntimeController.dispose();
    playbackVolumeController.dispose();
    playbackStatisticsController.dispose();
    onlinePlaybackFailureController.reset();
    stopPlaybackRuntime();
    cancelFade();
    clearVolumeRestoreTimer();
    clearManagedShortTimers();
    requestState.setOnlineStreamFailureCtx(null);
    clearPendingGapless(false);
    requestState.invalidateTokens();
    seek.invalidateSeek();
    stopPowerModeWatcher();
  };

  const stopPowerModeWatcher = watch(isMainWindowLowPower, () => {
    if (currentSong.value && isPlaying.value && !seek.isSeeking()) {
      startPlaybackRuntime();
    }
  });

  return {
    flushPlaySession,
    playSong,
    pauseSong,
    togglePlay,
    seekTo,
    playAt,
    handleSeek,
    stepSeek,
    handleSeekCompleted,
    stopPlaybackRuntime,
    dispose,
  };
};
