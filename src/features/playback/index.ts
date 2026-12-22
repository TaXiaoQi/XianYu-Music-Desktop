import { registerPlaybackSnapshotProvider } from '../../services/domain/playbackSnapshot';
import { usePlaybackStore } from '../../stores/playback';

// 装配层：向 domain 层提供当前播放状态只读快照（解除 domain → feature 反向依赖）
registerPlaybackSnapshotProvider(() => {
  const store = usePlaybackStore();
  return {
    currentSong: store.currentSong,
    currentPlayingAudioUrl: store.currentPlayingAudioUrl,
    currentPlayingQuality: store.currentPlayingQuality,
  };
});

export { usePlayer } from './player';
export { usePlaybackStore } from '../../stores/playback';
export { usePlaybackController } from './usePlaybackController';
export { getNextWheelVolume } from './playerUiShell';
