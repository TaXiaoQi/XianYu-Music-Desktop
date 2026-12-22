// 播放状态只读快照端口（依赖倒置）：
// services/domain 层（下载等）需要读取「当前播放曲目/音频直链/音质」，
// 但不得反向依赖 features/playback 的 Pinia store。由 features/playback 在
// 应用装配层注册提供者；未注册（如纯单测/极早期）时返回空快照。
import type { QualityKey, Song } from '../../types';

export interface PlaybackSnapshot {
  currentSong: Song | null;
  currentPlayingAudioUrl: string | null;
  currentPlayingQuality: QualityKey | null;
}

export type PlaybackSnapshotProvider = () => PlaybackSnapshot;

const EMPTY_SNAPSHOT: PlaybackSnapshot = {
  currentSong: null,
  currentPlayingAudioUrl: null,
  currentPlayingQuality: null,
};

let provider: PlaybackSnapshotProvider = () => EMPTY_SNAPSHOT;

/** 由上层（features/playback）注册快照提供者；返回注销函数便于测试隔离。 */
export function registerPlaybackSnapshotProvider(next: PlaybackSnapshotProvider): () => void {
  const previous = provider;
  provider = next;
  return () => {
    if (provider === next) provider = previous;
  };
}

export function getPlaybackSnapshot(): PlaybackSnapshot {
  try {
    return provider() ?? EMPTY_SNAPSHOT;
  } catch {
    return EMPTY_SNAPSHOT;
  }
}
