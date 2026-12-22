import { playbackApi } from '../../services/tauri/playbackApi';
import type { Song } from '../../types';
import type { PeekedNextTrack } from './playerQueue';
import type { useSettingsStore } from '../../stores/settings/store';

export interface PlaybackGaplessQueueOptions {
  settingsStore: ReturnType<typeof useSettingsStore>;
  isCasting: () => boolean;
  getCurrentSong: () => Song | null;
  isPlaying: () => boolean;
  /** 无缝预拼接：队列侧「下一首」解析（不推进队列） */
  peekNextTrack?: () => PeekedNextTrack | null;
}

/**
 * 无缝播放（预拼接下一首）：
 * 已成功入槽的预拼接曲目及其队列来源；拼接生效（transitioned）或人为干预时清除。
 */
export function createPlaybackGaplessQueue(options: PlaybackGaplessQueueOptions) {
  const { settingsStore, isCasting, getCurrentSong, isPlaying, peekNextTrack } = options;

  let pendingGapless: PeekedNextTrack | null = null;

  /** 无缝拼接只认本地磁盘文件（含 QMC/CUE 载体）；插件/在线/网盘链路退回普通切歌。 */
  const isGaplessEligiblePath = (path: string) =>
    !!path
    && !path.startsWith('http://')
    && !path.startsWith('https://')
    && !path.startsWith('plugin://')
    && !path.startsWith('lx://')
    && !path.startsWith('cloud://');

  const isGaplessPending = () => pendingGapless !== null;
  const getPendingGapless = () => pendingGapless;
  const setPendingGapless = (track: PeekedNextTrack | null) => {
    pendingGapless = track;
  };

  const clearPendingGapless = (cancelBackend = true) => {
    const hadPending = pendingGapless !== null;
    pendingGapless = null;
    if (hadPending && cancelBackend && !isCasting()) {
      void playbackApi.cancelPrepareNext().catch(() => {});
    }
  };

  /** 把「下一首」的解码链提前建好放进后端交接槽；当前曲自然播完时后端无缝接上。 */
  const maybePrepareNextTrack = () => {
    pendingGapless = null;
    const current = getCurrentSong();
    if (!current || !isPlaying() || isCasting()) return;
    if (!settingsStore.settings.audio.gaplessEnabled) return;
    if (!isGaplessEligiblePath(current.cue_source_path || current.path)) return;
    const peeked = peekNextTrack?.();
    if (!peeked) return;
    if (!isGaplessEligiblePath(peeked.song.cue_source_path || peeked.song.path)) return;
    const balance = settingsStore.settings.audio.volumeBalance;
    const currentPath = current.path;
    void playbackApi.prepareNextTrack({
      path: peeked.song.cue_source_path || peeked.song.path,
      forPath: current.cue_source_path || current.path,
      songId: peeked.song.id ?? null,
      volumeBalanceEnabled: balance?.enabled ?? false,
      gainOffsetDb: balance?.gainOffsetDb ?? 0,
      preventClipping: balance?.preventClipping ?? true,
    }).then((ok) => {
      // 异步期间曲子已被人为切走则丢弃（后端也会按 for_path 校验）
      if (ok && getCurrentSong()?.path === currentPath) {
        pendingGapless = peeked;
      }
    }).catch(() => {});
  };

  return {
    isGaplessPending,
    getPendingGapless,
    setPendingGapless,
    clearPendingGapless,
    maybePrepareNextTrack,
  };
}

export type PlaybackGaplessQueue = ReturnType<typeof createPlaybackGaplessQueue>;
