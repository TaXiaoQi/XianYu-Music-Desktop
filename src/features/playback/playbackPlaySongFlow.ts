import type { Ref } from 'vue';
import type { QualityKey, Song } from '../../types';
import { playbackApi } from '../../services/tauri/playbackApi';
import { prepareOnlinePlayback } from './onlinePlaybackFacade';
import {
  fetchQishuiPreviewInfo,
  hasQishuiPreviewCached,
  isQishuiPluginPath,
  extractPluginTrackId,
} from './onlineFailover';
import { getLastPluginError } from '../../services/domain/pluginEngine';
import { getLastCloudResolveError } from './cloudPlaybackResolver';
import { scheduleOnlinePrecache } from './onlinePrecache';
import { sanitizeMediaUrl } from '../../utils/mediaUrl';
import { prepareAudioTransfer } from './audioTransferPreparation';
import { looksWordLevel } from './onlineLyricsLoader';
import { consumeFlyCoverPromise } from '../../composables/useFlyingCover';
import type { useToast } from '../../composables/toast';
import type { usePlaybackStore } from '../../stores/playback';
import type { useSettingsStore } from '../../stores/settings/store';
import type { useDlnaCastStore } from './castStore';
import type { PlaySongOptions } from './playerPlaybackTypes';
import {
  trackDailyRecommendPlaybackPlay,
  trackDailyRecommendPlaybackSkip,
} from '../../services/domain/dailyRecommendEvents';
import type { createOnlineLyricsLoader } from './onlineLyricsLoader';
import type { createPlaybackStatistics } from './playbackStatistics';
import type { createPreviewPlayback } from './previewPlayback';
import type { PlaybackRequestState } from './playbackRequestState';
import type { PlaybackGaplessQueue } from './playbackGaplessQueue';
import type { PlaybackPlayCover } from './playbackPlayCover';
import {
  clampResumeTimeToPreviewClip,
  getErrorMessage,
  getSmtcTitle,
  isOriginalOnlinePath,
  isQualitySwitchRequest,
  isSameCurrentlyPlayingSong as isSameCurrentlyPlayingSongPure,
  isStaleRequest,
  shouldFadeOnSwitch as shouldFadeOnSwitchPure,
  shouldStopPreviousAudioBeforeOnlineResolve as shouldStopPreviousAudioBeforeOnlineResolvePure,
} from './playbackPlaySongSupport';

type OnlineLyricsLoader = ReturnType<typeof createOnlineLyricsLoader>;
type PlaybackStatsController = ReturnType<typeof createPlaybackStatistics>;

export interface PlaySongFlowDeps {
  playbackStore: ReturnType<typeof usePlaybackStore>;
  settingsStore: ReturnType<typeof useSettingsStore>;
  dlnaCast: ReturnType<typeof useDlnaCastStore>;
  showToast: ReturnType<typeof useToast>['showToast'];
  getDisplaySongList: () => Song[];
  loadLyrics: () => void | Promise<void>;
  onBeforePlay?: (song: Song, options: PlaySongOptions) => void;
  currentSong: Ref<Song | null>;
  isPlaying: Ref<boolean>;
  isSongLoaded: Ref<boolean>;
  playQueue: Ref<Song[]>;
  playQueuePaths: Ref<string[]>;
  currentAvailableQualities: Ref<QualityKey[] | null>;
  requestState: PlaybackRequestState;
  gapless: Pick<PlaybackGaplessQueue, 'clearPendingGapless' | 'maybePrepareNextTrack'>;
  cover: Pick<PlaybackPlayCover, 'beginCoverLoad' | 'applyResolvedCoverThumb' | 'attachThumbnailMetadata'>;
  runtime: {
    stop: () => void;
    start: () => void;
    resetProgressTracking: () => void;
    reanchor: (time: number) => void;
  };
  volume: {
    clearRestoreTimer: () => void;
    cancelFade: () => void;
    fadeTo: (targetVolume: number, durationMs: number, startVolumeOverride?: number) => Promise<void>;
    setCurrentBackendVolume: (value: number) => void;
    getCurrentBackendVolume: () => number;
  };
  preview: Pick<ReturnType<typeof createPreviewPlayback>,
    'getActivePreviewClip' | 'setActivePreviewClip' | 'getPreviewPath' | 'setPreviewPath' | 'setPreviewDetectedPath'>;
  /** 统计控制器在 playSong 创建之后才赋值，这里晚绑定读取 */
  getStatsController: () => Pick<PlaybackStatsController, 'reset' | 'pauseSession'> | undefined;
  /** 歌词加载器在 playSong 创建之后才赋值，这里晚绑定读取 */
  getOnlineLyricsLoader: () => OnlineLyricsLoader | undefined;
  failure: {
    preflightKnownFailedPlugin: (song: Song) => boolean | Promise<boolean>;
    handleOnlinePlaybackFailure: (
      song: Song,
      options: PlaySongOptions,
      requestId: number,
      shouldFade: boolean | null,
    ) => Promise<void>;
  };
  flushPlaySession: () => void;
  startStatisticsSession: () => void;
  prepareDetailFullCovers: (song: Song) => string[];
  scheduleLyricsPlayerPreload: (song: Song) => void;
  scheduleAddToHistory: (song: Song) => void;
  buildQueueWithInsertedSong: (song: Song, previousSong: Song | null, queue: Song[]) => Song[];
}

/**
 * playSong 主流程：同曲短路/预检、在线音源并行解析、封面装配（playbackPlayCover）、
 * Rust/投屏起播与淡入淡出、失败换源回退。竞态令牌与无缝拼接状态由调用方注入。
 */
export function createPlaySong(deps: PlaySongFlowDeps) {
  const {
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
    gapless: { clearPendingGapless, maybePrepareNextTrack },
    cover,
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
    getStatsController,
    getOnlineLyricsLoader,
    flushPlaySession,
    startStatisticsSession,
    prepareDetailFullCovers,
    failure: { preflightKnownFailedPlugin, handleOnlinePlaybackFailure },
    scheduleLyricsPlayerPreload,
    scheduleAddToHistory,
    buildQueueWithInsertedSong,
  } = deps;
  const {
    setShareLinkPlaybackActive,
    nextPlayRequestId,
    getPlayRequestId,
    isPlayRequestCancelled,
    clearCancelledPlayRequest,
    setOnlineStreamFailureCtx,
  } = requestState;

  return async (song: Song, options: PlaySongOptions = {}) => {
    if (!options._sourceSwitchCtx) {
      setShareLinkPlaybackActive(!!options.shareLinkPlayback);
    }
    const previousSong = currentSong.value;
    const isSameCurrentlyPlayingSong = isSameCurrentlyPlayingSongPure(
      song,
      previousSong,
      isPlaying.value,
      options,
    );

    if (isSameCurrentlyPlayingSong) {
      return;
    }

    if (song.path.startsWith('plugin://') && !options._sourceSwitchCtx) {
      const preflightResult = preflightKnownFailedPlugin(song);
      if (preflightResult instanceof Promise ? await preflightResult : preflightResult) return;
    }

    const requestId = nextPlayRequestId();
    clearVolumeRestoreTimer();
    // 人为换曲：作废预拼接状态并通知后端清槽（新链路会重新装备）
    clearPendingGapless();

    clearCancelledPlayRequest();
    const fadeEnabled = settingsStore.settings.audio.fadeInOutEnabled;
    const fadeDuration = settingsStore.settings.audio.fadeInOutDurationMs;

    const isQualitySwitch = isQualitySwitchRequest(song, previousSong, options);

    let audioFilePath = song.cue_source_path || song.path;
    const isOriginalOnlineSong = isOriginalOnlinePath(audioFilePath);

    const shouldStopPreviousAudioBeforeOnlineResolve = shouldStopPreviousAudioBeforeOnlineResolvePure(
      audioFilePath,
      isPlaying.value,
      playbackStore.isPlaying,
      previousSong,
      song,
      isQualitySwitch,
    );

    const shouldFadeOnSwitch = shouldFadeOnSwitchPure(
      fadeEnabled,
      isPlaying.value,
      previousSong,
      song,
    );

    const effectiveFadeDuration = fadeDuration;

    let usingDownloadedAudioFile = false;
    let pluginHeaders: Record<string, string> | null = null;
    let pluginEkey: string | undefined = undefined;
    let pluginCek: string | undefined = undefined;
    let pluginFullBuffer = false;
    let pluginStreamCacheKey: string | null | undefined = undefined;

    currentAvailableQualities.value = null;
    playbackStore.currentPlayingQuality = null;
    playbackStore.currentPlayingAudioUrl = null;
    if (previousSong && previousSong.path !== song.path) {
      playbackStore.sessionQualityOverride = null;
    }

    // 歌词链独立于音源解析并行发起（而非等音频 resolve 后再跑），在线歌词往往比音频多
    // 次后端往返（am lyricBoth/lyricWord），串行会进一步拉大「歌词晚到」的差距。
    // 必须定义在音源解析分支之外——音源解析失败时歌词链路仍需独立可用。
    // 与音频解析并行发起，不等音频 resolve。
    void getOnlineLyricsLoader()?.loadForSong(song, requestId);

    const previousAudioStopPromise = shouldStopPreviousAudioBeforeOnlineResolve
      ? playbackApi.stopAudio().then(() => {}).catch(() => {})
      : null;
    if (shouldStopPreviousAudioBeforeOnlineResolve) {
      stopPlaybackRuntime();
    }

    const onlineAudioPreparationPromise = prepareOnlinePlayback({
      audioFilePath,
      song,
      requestedQuality: (playbackStore.sessionQualityOverride
        || settingsStore.settings.audio.onlineDefaultQuality || '320k') as QualityKey,
      fallbackBehavior: settingsStore.settings.audio.onlineQualityFallbackBehavior ?? 'lower',
      preFetchedUrl: song.remote_source_id,
    }).catch((error) => {
      console.warn('[Audio] 在线音频预解析失败:', error);
      return {
        audioFilePath,
        usingDownloadedAudioFile: false,
        availableQualities: null,
        resolvedOnlineAudio: null,
      };
    });
    if (shouldFadeOnSwitch) {
      fadeVolumeTo(0, effectiveFadeDuration).catch(() => {});
    } else {
      cancelFade();
    }

    if (requestId !== getPlayRequestId()) return;

    // 记录切歌前旧歌的播放位置：需在停止旧音频/重置进度前读取。
    const previousSongTimeAtSwitch = previousSong ? playbackStore.currentTime : 0;

    flushPlaySession();
    if (previousAudioStopPromise) {
      await previousAudioStopPromise;
      if (requestId !== getPlayRequestId()) return;
    }
    // 确认本次请求仍是最新且旧音频已停止后再上报 skip，避免被取消的请求误记旧歌为跳过。
    if (previousSong && previousSong.path !== song.path) {
      trackDailyRecommendPlaybackSkip(previousSong, previousSongTimeAtSwitch);
    }
    if (!options.continueStatisticsSession) {
      getStatsController()?.reset();
    }
    onBeforePlay?.(song, options);

    const preserveQueue = options.preserveQueue ?? false;
    currentSong.value = song;
    scheduleLyricsPlayerPreload(song);

    if (!preserveQueue) {
      if (options.insertAfterCurrent) {
        playQueue.value = buildQueueWithInsertedSong(song, previousSong, playQueue.value);
      } else {
        const displaySongList = getDisplaySongList();
        if (displaySongList.some(item => item.path === song.path)) {
          const displayPaths = displaySongList.map(s => s.path);
          playbackStore.setQueueFromPaths(displayPaths, displaySongList);
        } else if (!playQueuePaths.value.includes(song.path)) {
          if (playQueuePaths.value.length === 0) {
            playbackStore.setQueueFromPaths([song.path], [song]);
          } else {
            playbackStore.setQueueFromPaths([...playQueuePaths.value, song.path], [song]);
          }
        }
      }
    }


    const retainedFullCoverPaths = prepareDetailFullCovers(song);

    isPlaying.value = true;
    isSongLoaded.value = false;
    const coverState = cover.beginCoverLoad(
      song,
      requestId,
      (rid: number) => isStaleRequest(rid, getPlayRequestId(), currentSong.value?.path, song.path),
      retainedFullCoverPaths,
    );
    const { cachedCoverPath, immediateCover, currentThumbnailLoad } = coverState;
    const cueStartOffset = song.cue_start_offset || 0;
    const requestedStartTime = Number.isFinite(options.startTime) ? (options.startTime as number) : 0;
    let resumeTime = Math.max(0, Math.min(requestedStartTime, song.duration || requestedStartTime));

    stopPlaybackRuntime();
    if (getPreviewPath() !== song.path) {
      setActivePreviewClip(null);
      setPreviewPath('');
      setPreviewDetectedPath('');
      if (isQishuiPluginPath(song.path)) {
        const prewarmTrackId = extractPluginTrackId(song.path);
        if (prewarmTrackId && !hasQishuiPreviewCached(prewarmTrackId)) {
          void fetchQishuiPreviewInfo(prewarmTrackId);
        }
      }
    }
    const activeClip = getActivePreviewClip();
    resumeTime = clampResumeTimeToPreviewClip(resumeTime, activeClip);
    reanchorPlaybackClock(resumeTime);
    resetPlaybackProgressTracking();
    startPlaybackRuntime();

    let historyRecordedForRequest = false;
    const recordStartedSongToHistory = () => {
      if (
        historyRecordedForRequest
        || isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)
        || isPlayRequestCancelled(requestId)
      ) {
        return;
      }

      historyRecordedForRequest = true;
      const startedSong = currentSong.value ?? song;
      trackDailyRecommendPlaybackPlay(startedSong, playbackStore.currentTime);
      scheduleAddToHistory(startedSong);
    };

    const startOffsetMs = cueStartOffset
      + Math.round((resumeTime - (activeClip?.start ?? 0)) * 1000);

    try {
      const preparedOnlineAudio = await onlineAudioPreparationPromise;
      if (requestId !== getPlayRequestId()) return;

      audioFilePath = preparedOnlineAudio.audioFilePath;
      usingDownloadedAudioFile = preparedOnlineAudio.usingDownloadedAudioFile;
      currentAvailableQualities.value = preparedOnlineAudio.availableQualities;

      if (!usingDownloadedAudioFile && preparedOnlineAudio.resolvedOnlineAudio) {
        const resolvedOnlineAudio = preparedOnlineAudio.resolvedOnlineAudio;
        const sanitizedAudioFilePath = sanitizeMediaUrl(audioFilePath);
        if (sanitizedAudioFilePath && sanitizedAudioFilePath !== audioFilePath) {
          console.warn('[Audio] 播放前兜底清洗在线 URL:', {
            before: audioFilePath.slice(0, 120),
            after: sanitizedAudioFilePath.slice(0, 120),
          });
          audioFilePath = sanitizedAudioFilePath;
          if (resolvedOnlineAudio.currentPlayingAudioUrl) {
            resolvedOnlineAudio.currentPlayingAudioUrl = sanitizedAudioFilePath;
          }
        }
        if (audioFilePath && !audioFilePath.startsWith('http://') && !audioFilePath.startsWith('https://')) {
          const idx1 = audioFilePath.indexOf('https://');
          const idx2 = audioFilePath.indexOf('http://');
          const idx = idx1 >= 0 ? idx1 : idx2;
          if (idx >= 0) {
            console.warn('[Audio] sanitizeMediaUrl 失败，indexOf 强制提取 URL:', {
              before: audioFilePath.slice(0, 120),
              after: audioFilePath.substring(idx, idx + 120),
            });
            audioFilePath = audioFilePath.substring(idx);
            while (audioFilePath.length > 0) {
              const c = audioFilePath.charCodeAt(audioFilePath.length - 1);
              if (c === 0x2c || c === 0x3b || c === 0x60 || c === 0x27 || c === 0x22 || c <= 0x20) {
                audioFilePath = audioFilePath.substring(0, audioFilePath.length - 1);
              } else break;
            }
            if (resolvedOnlineAudio.currentPlayingAudioUrl) {
              resolvedOnlineAudio.currentPlayingAudioUrl = audioFilePath;
            }
          }
        }
        pluginHeaders = resolvedOnlineAudio.pluginHeaders;
        pluginEkey = resolvedOnlineAudio.ekey;
        pluginCek = resolvedOnlineAudio.cek;
        pluginFullBuffer = resolvedOnlineAudio.fullBuffer === true;
        pluginStreamCacheKey = resolvedOnlineAudio.streamCacheKey ?? undefined;
        if (pluginHeaders) {
          song.remote_headers = pluginHeaders;
        }
        if (resolvedOnlineAudio.currentPlayingQuality) {
          playbackStore.currentPlayingQuality = resolvedOnlineAudio.currentPlayingQuality;
        }
        if (resolvedOnlineAudio.currentPlayingAudioUrl) {
          playbackStore.currentPlayingAudioUrl = resolvedOnlineAudio.currentPlayingAudioUrl;
        }
        // 同 getLyric 链：旧数据为逐行而新数据含词级（尖括号或 QRC XML）时升级覆盖
        if (resolvedOnlineAudio.lyricsRaw
          && (!song.lyrics_raw?.trim()
            || (!looksWordLevel(song.lyrics_raw) && looksWordLevel(resolvedOnlineAudio.lyricsRaw)))) {
          song.lyrics_raw = resolvedOnlineAudio.lyricsRaw;
        }
        if (!song.cover_thumb_path && resolvedOnlineAudio.coverThumbPath) {
          song.cover_thumb_path = resolvedOnlineAudio.coverThumbPath;
          if (requestId === getPlayRequestId() && currentSong.value?.path === song.path) {
            cover.applyResolvedCoverThumb(
              song,
              requestId,
              (rid: number) => isStaleRequest(rid, getPlayRequestId(), currentSong.value?.path, song.path),
              resolvedOnlineAudio.coverThumbPath,
            );
          }
        }
      }

    if (requestId !== getPlayRequestId()) return;

      const flyPromise = consumeFlyCoverPromise();

      const isNetworkAudio = audioFilePath.startsWith('http://') || audioFilePath.startsWith('https://');

      if (!isNetworkAudio && audioFilePath.startsWith('lx://')) {
        const songWithTypes = song as Song & { _types?: unknown };
        const songRawData = song.rawData as { _types?: unknown } | undefined;
        console.warn('[Audio] lx:// 直链解析失败（audioFilePath 仍为 lx://）:', {
          path: song.path,
          audioFilePath: audioFilePath.slice(0, 150),
          requestedQuality: (playbackStore.sessionQualityOverride || settingsStore.settings.audio.onlineDefaultQuality || '320k'),
          hasRawData: !!song.rawData,
          hasTypes: !!songWithTypes._types || !!songRawData?._types,
        });
        await handleOnlinePlaybackFailure(song, options, requestId, shouldFadeOnSwitch);
        return;
      }

      if (!isNetworkAudio && isOriginalOnlineSong && !usingDownloadedAudioFile) {
        console.warn('[Audio] 在线插件解析后不是有效 http(s) URL:', {
          originalPath: song.path,
          resolvedPathPrefix: audioFilePath.slice(0, 120),
        });
        const pluginError = getLastPluginError();
        if (pluginError.includes('60 秒试听')) {
          showToast('该音源仅能获取 60 秒试听，已跳过', 'error');
        } else if (pluginError.includes('该音源无法提供此歌曲')) {
          showToast(`${pluginError}，已跳过`, 'error');
        } else if (audioFilePath.startsWith('cloud://')) {
          showToast(getLastCloudResolveError() || '网盘播放失败', 'error');
        }
        await handleOnlinePlaybackFailure(song, options, requestId, shouldFadeOnSwitch);
        return;
      }

      const preparedAudioTransfer = await prepareAudioTransfer(audioFilePath, pluginHeaders);
      const actualAudioPath = preparedAudioTransfer.audioPath;

      const isM4sLocal = actualAudioPath !== audioFilePath;

      const finishRustPlaybackStart = () => {
        isSongLoaded.value = true;
        startStatisticsSession();
        loadLyrics();
        reanchorPlaybackClock(resumeTime);
        recordStartedSongToHistory();

        void cover.attachThumbnailMetadata(
          song,
          currentThumbnailLoad,
          requestId,
          (rid: number) => isStaleRequest(rid, getPlayRequestId(), currentSong.value?.path, song.path),
          () => isPlaying.value,
          immediateCover,
        );
      };

      const tryPlayOnlineViaRust = async (): Promise<boolean> => {
        const audioPathStr = String(audioFilePath == null ? '' : audioFilePath);
        const finalAudioPath = sanitizeMediaUrl(audioPathStr)
          || audioPathStr.replace(/^[`'"\s]+|[`'"\s]+$/g, '')
          || audioPathStr;

        if (dlnaCast.isCasting) {
          try {
            await dlnaCast.castFromPlayAudio({
              path: finalAudioPath,
              title: getSmtcTitle(song),
              artist: song.artist || 'Unknown Artist',
              album: song.album || 'Unknown Album',
              // 本地歌用磁盘缩略图路径（peekCoverUrl 是 UI loopback 地址，
              // Rust 端自抓会拿空导致渲染端封面 0 字节）
              cover: dlnaCast.castCoverSource(song.path) || (song.cover_thumb_path || '').trim(),
              duration: Math.floor(song.duration),
              headers: pluginHeaders,
              startOffsetMs: startOffsetMs || undefined,
              lyrics: song.lyrics_raw ?? '',
            });
            return true;
          } catch (error) {
            console.warn('[Audio] 投屏 castSetUri 失败:', getErrorMessage(error));
            return false;
          }
        }

        try {
          await playbackApi.playAudio({
            path: finalAudioPath,
            title: getSmtcTitle(song),
            artist: song.artist || 'Unknown Artist',
            album: song.album || 'Unknown Album',
            cover: cachedCoverPath,
            duration: Math.floor(song.duration),
            outputMode: settingsStore.settings.audio.outputMode,
            startOffsetMs: startOffsetMs || undefined,
            songId: song.id ?? undefined,
            volumeBalanceEnabled: settingsStore.settings.audio.volumeBalance?.enabled,
            gainOffsetDb: settingsStore.settings.audio.volumeBalance?.gainOffsetDb,
            preventClipping: settingsStore.settings.audio.volumeBalance?.preventClipping,
            headers: pluginHeaders,
            ekey: pluginEkey,
            cek: pluginCek,
            dsdNativePassthrough: settingsStore.settings.audio.dsdNativePassthrough,
            outputBitPerfect: settingsStore.settings.audio.outputBitPerfect,
            fullBuffer: pluginFullBuffer || undefined,
            cacheKey: pluginStreamCacheKey,
          });
          setOnlineStreamFailureCtx({ url: finalAudioPath, song, options, requestId });
        } catch (error) {
          console.warn('[Audio] 在线直链 playAudio 调用失败:', getErrorMessage(error));
          return false;
        }

        const READY_TIMEOUT_MS = 20000;
        const PROBE_INTERVAL_MS = 200;
        const probeStart = Date.now();
        let ready = false;
        while (Date.now() - probeStart < READY_TIMEOUT_MS) {
          if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) {
            return true;
          }
          try {
            const failInfo = await playbackApi.getPlaybackStartFailedInfo();
            if (failInfo.failed) {
              console.warn('[Audio] 在线直链走 Rust 起播失败（后端报错）:', failInfo.reason ?? '(无详细原因)');
              return false;
            }
          } catch (e) {
            console.warn('[Audio] 起播失败探测命令异常（忽略，继续探测 ready）:', e);
          }
          try {
            if (!ready) {
              ready = await playbackApi.getPlaybackReady();
            }
            if (ready) {
              return true;
            }
          } catch { /* ignore, keep probing */ }
          await new Promise(resolve => setTimeout(resolve, PROBE_INTERVAL_MS));
        }

        console.warn('[Audio] 在线直链走 Rust 起播探测失败（未就绪）');
        return false;
      };

      if (isNetworkAudio && !isM4sLocal) {

        if (flyPromise) {
          await Promise.race([
            flyPromise,
            new Promise<void>(resolve => setTimeout(resolve, 1200)),
          ]);
          if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) return;
          if (isPlayRequestCancelled(requestId)) {
            isPlaying.value = false;
            isSongLoaded.value = false;
            stopPlaybackRuntime();
            loadLyrics();
            return;
          }
        }

        const rustOk = await tryPlayOnlineViaRust();
        if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) return;

        if (isPlayRequestCancelled(requestId)) {
          try { await playbackApi.stopAudio(); } catch {}
          if (shouldFadeOnSwitch) {
            setCurrentBackendVolume(playbackStore.volume / 100);
            void playbackApi.setVolume(getCurrentBackendVolume()).catch(() => {});
          }
          isPlaying.value = false;
          isSongLoaded.value = false;
          stopPlaybackRuntime();
          return;
        }

        if (rustOk) {
          if (shouldFadeOnSwitch) {
            setCurrentBackendVolume(0);
            try { await playbackApi.setVolume(0); } catch {}
            finishRustPlaybackStart();
            void fadeVolumeTo(playbackStore.volume / 100, effectiveFadeDuration, 0);
          } else {
            setCurrentBackendVolume(playbackStore.volume / 100);
            try { await playbackApi.setVolume(getCurrentBackendVolume()); } catch {}
            finishRustPlaybackStart();
          }
          // 云端曲目：头部缓存起播后安排内嵌元数据探针（封面/歌词/时长回填）
          if (pluginFullBuffer) {
            void playbackApi.probeCloudTrackMeta({
              url: audioFilePath,
              cloudPath: song.path,
              durationHint: Math.floor(song.duration),
            }).catch(() => {});
          }
          scheduleOnlinePrecache(
            settingsStore.settings.audio.onlineDefaultQuality || '320k',
            settingsStore.settings.audio.onlineQualityFallbackBehavior ?? 'lower',
          );
        } else {
          console.warn('[Audio] Rust 起播失败（tryPlayOnlineViaRust=false）:', {
            path: song.path,
            audioFilePath: audioFilePath.slice(0, 150),
          });
          await handleOnlinePlaybackFailure(song, options, requestId, shouldFadeOnSwitch);
          return;
        }
      } else {

        const playBeforeFlyCover = !!flyPromise;

        const localPlayAudioParams = {
          path: actualAudioPath,
          title: getSmtcTitle(song),
          artist: song.artist || 'Unknown Artist',
          album: song.album || 'Unknown Album',
          cover: cachedCoverPath,
          duration: Math.floor(song.duration),
          outputMode: settingsStore.settings.audio.outputMode,
          startOffsetMs: startOffsetMs || undefined,
          songId: song.id,
          volumeBalanceEnabled: settingsStore.settings.audio.volumeBalance?.enabled,
          gainOffsetDb: settingsStore.settings.audio.volumeBalance?.gainOffsetDb,
          preventClipping: settingsStore.settings.audio.volumeBalance?.preventClipping,
          dsdNativePassthrough: settingsStore.settings.audio.dsdNativePassthrough,
          outputBitPerfect: settingsStore.settings.audio.outputBitPerfect,
        };

        if (playBeforeFlyCover) {
          if (dlnaCast.isCasting) {
            await dlnaCast.castFromPlayAudio({
              path: localPlayAudioParams.path,
              title: localPlayAudioParams.title,
              artist: localPlayAudioParams.artist,
              album: localPlayAudioParams.album,
              cover: localPlayAudioParams.cover,
              duration: localPlayAudioParams.duration,
              startOffsetMs: localPlayAudioParams.startOffsetMs,
              lyrics: song.lyrics_raw ?? '',
            });
          } else {
            await playbackApi.playAudio(localPlayAudioParams);
          }
          if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) return;

          if (isPlayRequestCancelled(requestId)) {
            isSongLoaded.value = true;
            isPlaying.value = false;
            stopPlaybackRuntime();
            try { await playbackApi.pauseAudio(); } catch {}
            loadLyrics();
            return;
          }
        }

        if (flyPromise) {
          await Promise.race([
            flyPromise,
            new Promise<void>(resolve => setTimeout(resolve, 1200)),
          ]);
          if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) return;
          if (isPlayRequestCancelled(requestId)) {
            if (playBeforeFlyCover) {
              isSongLoaded.value = true;
              try { await playbackApi.pauseAudio(); } catch {}
            } else {
              isSongLoaded.value = false;
            }
            isPlaying.value = false;
            stopPlaybackRuntime();
            loadLyrics();
            return;
          }
        }

        if (!playBeforeFlyCover) {
          if (dlnaCast.isCasting) {
            await dlnaCast.castFromPlayAudio({
              path: localPlayAudioParams.path,
              title: localPlayAudioParams.title,
              artist: localPlayAudioParams.artist,
              album: localPlayAudioParams.album,
              cover: localPlayAudioParams.cover,
              duration: localPlayAudioParams.duration,
              startOffsetMs: localPlayAudioParams.startOffsetMs,
              lyrics: song.lyrics_raw ?? '',
            });
          } else {
            await playbackApi.playAudio(localPlayAudioParams);
          }
          if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) return;

          if (isPlayRequestCancelled(requestId)) {
            isSongLoaded.value = true;
            isPlaying.value = false;
            stopPlaybackRuntime();
            try { await playbackApi.pauseAudio(); } catch {}
            loadLyrics();
            return;
          }
        }

        isSongLoaded.value = true;
        startStatisticsSession();
        loadLyrics();
        startPlaybackRuntime();
        recordStartedSongToHistory();
        // 本地曲起播成功：预拼接「下一首」，曲终时后端无缝接上
        maybePrepareNextTrack();

        if (shouldFadeOnSwitch) {
          if (!playBeforeFlyCover) {
            setCurrentBackendVolume(0);
            try { await playbackApi.setVolume(0); } catch {}
          }
          void fadeVolumeTo(playbackStore.volume / 100, effectiveFadeDuration, 0);
        } else {
          setCurrentBackendVolume(playbackStore.volume / 100);
          void playbackApi.setVolume(getCurrentBackendVolume()).catch(() => {});
        }

        void cover.attachThumbnailMetadata(
          song,
          currentThumbnailLoad,
          requestId,
          (rid: number) => isStaleRequest(rid, getPlayRequestId(), currentSong.value?.path, song.path),
          () => isPlaying.value,
          immediateCover,
        );
      }
    } catch {
      if (isStaleRequest(requestId, getPlayRequestId(), currentSong.value?.path, song.path)) return;

      if (shouldFadeOnSwitch) {
        setCurrentBackendVolume(playbackStore.volume / 100);
        void playbackApi.setVolume(getCurrentBackendVolume()).catch(() => {});
      }
      isPlaying.value = false;
      isSongLoaded.value = false;
      getStatsController()?.pauseSession();
      stopPlaybackRuntime();
    }
  };
}
