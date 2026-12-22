import { getCurrentWindow } from '@tauri-apps/api/window';
import { storeToRefs } from 'pinia';

import type { Song } from '../../types';
import { playbackApi } from '../../services/tauri/playbackApi';
import { useCollectionsStore } from '../../stores/collections';
import { useLibraryStore } from '../../stores/library';
import { useNavigationStore } from '../../stores/navigation';
import { usePlaybackStore } from '../../stores/playback';
import { useDlnaCastStore } from './castStore';
import { useUiStore } from '../../stores/ui';

interface CreatePlayerUiShellDeps {
  addFolder: () => void | Promise<void>;
  removeFromHistory: (songPaths: string[]) => Promise<void>;
}

const clampVolumePercent = (volume: number) => Math.max(0, Math.min(100, Math.round(volume)));

export interface VolumeInputEvent {
  target: { value: string };
}

function volumeInputValue(event: Event | VolumeInputEvent): string {
  const target = event.target;
  if (!target || typeof target !== 'object' || !('value' in target)) return '';
  return target.value == null ? '' : String(target.value);
}

export const getNextWheelVolume = (currentVolume: number, deltaY: number) => {
  if (deltaY === 0) {
    return clampVolumePercent(currentVolume);
  }

  return clampVolumePercent(currentVolume + (deltaY < 0 ? 1 : -1));
};

export const createPlayerUiShell = ({
  addFolder,
  removeFromHistory,
}: CreatePlayerUiShellDeps) => {
  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();
  const navigationStore = useNavigationStore();
  const playbackStore = usePlaybackStore();
  const dlnaCast = useDlnaCastStore();
  const uiStore = useUiStore();
  const { currentViewMode } = storeToRefs(navigationStore);
  const { canonicalSongs, sourceSongs } = storeToRefs(libraryStore);
  const { favoritePaths } = storeToRefs(collectionsStore);

  const applyVolume = async (volume: number) => {
    if (dlnaCast.isCasting) {
      await dlnaCast.castSetVolume(volume);
    } else {
      await playbackApi.setVolume(volume / 100);
    }
  };

  const handleVolume = async (event: Event | VolumeInputEvent) => {
    const volume = clampVolumePercent(parseInt(volumeInputValue(event), 10));
    playbackStore.volume = volume;
    await applyVolume(volume);
  };

  const handleVolumeWheel = async (event: WheelEvent) => {
    const volume = getNextWheelVolume(playbackStore.volume, event.deltaY);
    if (volume === playbackStore.volume) {
      return;
    }

    playbackStore.volume = volume;
    await applyVolume(volume);
  };

  const toggleMute = async () => {
    if (playbackStore.volume > 0) {
      playbackStore.volume = 0;
      await applyVolume(0);
      return;
    }

    playbackStore.volume = 100;
    await applyVolume(100);
  };

  const togglePlaylist = () => {
    uiStore.showPlaylist = !uiStore.showPlaylist;
  };

  const toggleMiniPlaylist = () => {
    uiStore.showMiniPlaylist = !uiStore.showMiniPlaylist;
  };

  const closeMiniPlaylist = () => {
    uiStore.showMiniPlaylist = false;
  };

  const handleScan = async () => {
    await addFolder();
  };

  const removeSongFromList = async (song: Song) => {
    if (currentViewMode.value === 'all') {
      canonicalSongs.value = canonicalSongs.value.filter(item => item.path !== song.path);
      sourceSongs.value = sourceSongs.value.filter(item => item.path !== song.path);
      return;
    }

    if (currentViewMode.value === 'favorites') {
      favoritePaths.value = favoritePaths.value.filter(path => path !== song.path);
      return;
    }

    if (currentViewMode.value === 'recent') {
      await removeFromHistory([song.path]);
    }
  };

  const toggleAlwaysOnTop = async (enable: boolean) => {
    try {
      await getCurrentWindow().setAlwaysOnTop(enable);
    } catch (error) {
      console.error('Failed to set always on top:', error);
    }
  };

  const togglePlayerDetail = () => {
    uiStore.showPlayerDetail = !uiStore.showPlayerDetail;
  };

  const toggleQueue = () => {
    uiStore.showQueue = !uiStore.showQueue;
  };

  const toggleComment = () => {
    uiStore.showComment = !uiStore.showComment;
  };

  return {
    handleVolume,
    handleVolumeWheel,
    toggleMute,
    togglePlaylist,
    toggleMiniPlaylist,
    closeMiniPlaylist,
    handleScan,
    removeSongFromList,
    toggleAlwaysOnTop,
    togglePlayerDetail,
    toggleQueue,
    toggleComment,
  };
};
