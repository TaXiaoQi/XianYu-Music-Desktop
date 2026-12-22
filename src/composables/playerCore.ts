import { storeToRefs } from 'pinia';

import { useLyrics } from './lyrics';
import { useToast } from './toast';
import { createPlayerFileManager } from '../features/playback/playerFileManager';
import { createPlayerLibraryFileFacade } from '../features/playback/playerLibraryFileFacade';
import { createLibraryFolderImport } from '../features/library/libraryFolderImport';
import { createLibraryFolderTree } from '../features/library/libraryFolderTree';
import { createLibraryBatch } from '../features/library/libraryBatch';
import { createLibraryCoreActions } from '../features/library/libraryCoreActions';
import { dedupePaths, dedupeSongs } from '../features/library/libraryDeduplication';
import { createLibraryManager } from '../features/library/libraryManager';
import { createLibraryRuntime } from '../features/library/libraryRuntime';
import { createLibrarySortingActions } from '../features/library/librarySortingActions';
import { createLibraryDomain } from '../features/library/libraryDomain';
import { createLibraryFolderRemoval } from '../features/library/libraryFolderRemoval';
import { createLibraryRefreshSummary } from '../features/library/libraryRefreshSummary';
import { createHistoryCollectionsActions } from './historyCollectionsActions';
import { createHistoryRestore } from '../features/statistics/historyRestore';
import { formatTimeAgo } from '../features/statistics/historyTimeFormat';
import { createStatisticsCleanup } from '../features/statistics/statisticsCleanup';
import { createMissingSongPlayback } from '../features/playback/missingSongPlayback';
import { createPlaybackCoreActions } from '../features/playback/playbackCoreActions';
import { createPlayerLifecycle } from '../features/playback/playerLifecycle';
import { createPlayerPersistence } from '../features/playback/playerPersistence';
import { createPlayerPlayback } from '../features/playback/playerPlayback';
import { createPlayerPlaylist } from './playerPlaylist';
import { createPlayerQueue } from '../features/playback/playerQueue';
import { createPlayerRestore } from '../features/playback/playerRestore';
import { createPlayerUiShell } from '../features/playback/playerUiShell';
import {
  createAppShellDomain,
  createLegacyPlayerApi,
  createLifecycleDomain,
  createPlayerCoreState,
  createPlayerCoreViews,
} from '../features/playback/playerCoreShape';
import { createPlaybackDomain } from '../features/playback/playbackDomain';
import type { PlaySongOptions } from '../features/playback/playbackDomain';
import { finalizeLibraryScanProgress } from '../features/library/libraryScan';
import type { ScanLibraryOptions } from '../features/library/libraryScan';
import { useCoverCache } from './useCoverCache';
import { useFileImport } from './useFileImport';
import { useLibrarySync } from '../features/library/useLibrarySync';
import { usePlaybackActions } from '../features/playback/usePlaybackActions';
import { usePlayerLibraryView } from '../features/library/usePlayerLibraryView';
import { useWindowActions } from './useWindowActions';
import { useCollectionsStore } from '../stores/collections';
import { useLibraryStore } from '../stores/library';
import { useNavigationStore } from '../stores/navigation';
import { usePlaybackStore } from '../stores/playback';
import { useUiStore } from '../stores/ui';
import type { FolderNode, Song } from '../types';
import { useSongDetailCache } from './useSongDetailCache';
import {
  LEGACY_PLAYER_HISTORY_KEY,
  LEGACY_PLAYER_LAST_SONG_KEY,
  LEGACY_PLAYER_PLAYLIST_KEY,
  LEGACY_PLAYER_QUEUE_KEY,
  PLAYER_LAST_SONG_PATH_KEY,
  PLAYER_PLAYLIST_PATHS_KEY,
  PLAYER_QUEUE_PATHS_KEY,
  readStoredSong,
  readStoredSongArray,
  readStoredStringArray,
} from '../features/playback/playerRestoreStorage';
import {
  createSongLookup,
  resolveSongsFromPaths,
} from '../features/playback/playerSongResolver';

function createPlayerCore() {
  const { loadLyrics } = useLyrics();
  const { showToast } = useToast();
  const { clearCoverCaches } = useCoverCache();
  const { clearSongDetailCache } = useSongDetailCache();

  const collectionsStore = useCollectionsStore();
  const libraryStore = useLibraryStore();
  const navigationStore = useNavigationStore();
  const playbackStore = usePlaybackStore();
  const uiStore = useUiStore();

  const collectionsRefs = storeToRefs(collectionsStore);
  const libraryRefs = storeToRefs(libraryStore);
  const navigationRefs = storeToRefs(navigationStore);
  const playbackRefs = storeToRefs(playbackStore);
  const uiRefs = storeToRefs(uiStore);

  const {
    currentSong,
    currentSongPath,
    playMode,
    isPlaying,
    isSongLoaded,
    currentCover,
    currentCoverFull,
    currentTime,
  } = playbackRefs;

  const libraryView = usePlayerLibraryView();
  const {
    artistList,
    albumList,
    filteredArtistList,
    filteredAlbumList,
    folderList,
    favoriteSongList,
    currentViewSongs,
    isLocalMusic,
    isFolderMode,
  } = libraryView;

  const {
    applyLibraryScanBatch,
    flushBufferedLibraryScanBatch,
    refreshStateSongReferences,
    dispose: disposeLibraryBatch,
  } = createLibraryBatch({
    createSongLookup,
  });

  let librarySync: ReturnType<typeof useLibrarySync>;
  let playerQueue: ReturnType<typeof createPlayerQueue>;
  let playerPlayback: ReturnType<typeof createPlayerPlayback>;
  let libraryRuntime: ReturnType<typeof createLibraryRuntime>;
  let libraryCoreActions: ReturnType<typeof createLibraryCoreActions>;
  let playbackCoreActions: ReturnType<typeof createPlaybackCoreActions>;

  const addLibraryFolder = async (): Promise<void> => {
    await librarySync.addLibraryFolder();
  };
  const addLibraryFolderPath = async (path: string): Promise<void> => {
    await librarySync.addLibraryFolderPath(path);
  };
  const removeLibraryFolderPath = async (path: string): Promise<void> => {
    await librarySync.removeLibraryFolderPath(path);
  };

  const resetShuffleState = () => playerQueue.resetShuffleState();

  const playerPlaylist = createPlayerPlaylist();

  const historyRestore = createHistoryRestore({
    legacyHistoryKey: LEGACY_PLAYER_HISTORY_KEY,
  });
  const statisticsCleanup = createStatisticsCleanup();
  const sortingActions = createLibrarySortingActions();

  const collectionsActions = createHistoryCollectionsActions({
    playerPlaylist,
  });

  const {
    stopPlaybackForMissingSong,
  } = createMissingSongPlayback({
    currentSong,
    currentSongPath,
    isPlaying,
    isSongLoaded,
    currentCover,
    currentCoverFull,
    currentTime,
    getPlayerPlayback: () => playerPlayback,
  });

  const {
    removeLibraryFolderLinkedWithCleanup: removeLibraryFolderLinked,
  } = createLibraryFolderRemoval({
    getCandidateSongs: () => [
      ...libraryStore.canonicalSongs,
      ...libraryStore.sourceSongs,
      ...playbackStore.playQueue,
      ...playbackStore.tempQueue,
      ...(playbackStore.currentSong ? [playbackStore.currentSong] : []),
    ],
    getActiveSongPath: () => currentSongPath.value ?? currentSong.value?.path ?? null,
    removeLibraryFolderLinked: (path, options) => librarySync.removeLibraryFolderLinked(path, options),
    stopPlayback: stopPlaybackForMissingSong,
    removeFromHistory: songPaths => collectionsActions.removeFromHistory(songPaths),
    removeSongStatistics: songPaths => statisticsCleanup.removeSongsFromHistoryAndStatistics(songPaths),
    clearCaches: () => {
      clearCoverCaches();
      clearSongDetailCache();
    },
  });

  const playerFileManager = createPlayerFileManager({
    removeLibraryFolderLinked,
    removeFromHistory: (songPaths: string[]) => collectionsActions.removeFromHistory(songPaths),
    showToast,
  });
  const libraryFileFacade = createPlayerLibraryFileFacade({ playerFileManager });

  const {
    fetchLibraryFolders,
    addLibraryFolderRecord,
    removeLibraryFolderRecord,
    linkLibraryFolder,
    unlinkLibraryFolder,
    processExternalPaths,
  } = createLibraryManager({
    fetchFolderTree,
    scanLibrary,
    playSong,
    dedupePaths,
    dedupeSongs,
    resetShuffleState,
  });

  const libraryFolderTree = createLibraryFolderTree({
    addLibraryFolderPath,
    removeLibraryFolderPath,
    showToast,
  });

  const libraryFolderImport = createLibraryFolderImport({
    showToast,
  });

  const playerUiShell = createPlayerUiShell({
    addFolder: () => addLibraryFolder(),
    removeFromHistory: (songPaths: string[]) => collectionsActions.removeFromHistory(songPaths),
  });

  const playbackActions = usePlaybackActions({
    currentSong,
    playMode,
    getPlayerPlayback: () => playerPlayback,
    getPlayerQueue: () => playerQueue,
    playerUiShell,
  });

  // eslint-disable-next-line prefer-const -- 先声明后赋值，供后面定义的函数闭包互相引用
  libraryRuntime = createLibraryRuntime({
    fetchLibraryFolders,
    fetchFolderTree,
    flushBufferedLibraryScanBatch,
    refreshStateSongReferences,
    finalizeLibraryScanProgress,
    onSilentScanError: () => {
      showToast('Background library scan failed. Please retry in library settings.', 'error');
    },
  });

  const {
    refreshLibraryAndCollectSummary,
  } = createLibraryRefreshSummary({
    getCanonicalSongPaths: () => libraryStore.canonicalSongPaths,
    currentSongPath,
    scanLibrary: options => libraryRuntime.scanLibrary(options),
    removeFromHistory: songPaths => collectionsActions.removeFromHistory(songPaths),
    refreshStateSongReferences,
    stopPlayback: stopPlaybackForMissingSong,
    showToast,
  });

  // eslint-disable-next-line prefer-const -- 同上：先声明后赋值以支持闭包互引用
  libraryCoreActions = createLibraryCoreActions({
    libraryFileFacade,
    libraryFolderTree,
    libraryFolderImport,
    libraryRuntime,
    addToHistory: song => collectionsActions.addToHistory(song),
    refreshLibraryAndCollectSummary,
  });

  const {
    restorePathBackedState,
  } = createPlayerRestore({
    keys: {
      playerPlaylistPaths: PLAYER_PLAYLIST_PATHS_KEY,
      playerQueuePaths: PLAYER_QUEUE_PATHS_KEY,
      playerLastSongPath: PLAYER_LAST_SONG_PATH_KEY,
      legacyPlayerPlaylist: LEGACY_PLAYER_PLAYLIST_KEY,
      legacyPlayerQueue: LEGACY_PLAYER_QUEUE_KEY,
      legacyPlayerLastSong: LEGACY_PLAYER_LAST_SONG_KEY,
    },
    createSongLookup,
    resolveSongsFromPaths,
    readStoredSongArray,
    readStoredSong,
    readStoredStringArray,
    loadLibrarySongsFromCache: () => libraryRuntime.loadLibrarySongsFromCache(),
  });

  const {
    flushPersistedState,
    schedulePersistedState,
    dispose: disposePlayerPersistence,
  } = createPlayerPersistence({
    keys: {
      playerPlaylistPaths: PLAYER_PLAYLIST_PATHS_KEY,
      playerQueuePaths: PLAYER_QUEUE_PATHS_KEY,
      legacyPlayerPlaylist: LEGACY_PLAYER_PLAYLIST_KEY,
      legacyPlayerQueue: LEGACY_PLAYER_QUEUE_KEY,
    },
  });

  const playerLifecycle = createPlayerLifecycle({
    bootstrapLibrary: () => libraryRuntime.bootstrapLibrary(),
    togglePlay,
    nextSong,
    prevSong,
    playSong: song => playerPlayback.playSong(song),
    seekTo,
    stopPlayback,
    applyLibraryScanBatch,
    flushBufferedLibraryScanBatch,
    handleSeekCompleted: payload => playerPlayback.handleSeekCompleted(payload),
    schedulePersistedState,
    flushPersistedState,
    restorePathBackedState,
    restoreRecentHistory: () => historyRestore.restoreRecentHistory(),
    refreshStateSongReferences,
    loadLyrics,
    disposePlayerPlayback: () => playerPlayback.dispose(),
    disposeLibraryRuntime: () => libraryRuntime.dispose(),
    disposePlayerPersistence,
    disposeLibraryBatch,
    lastSongPathKey: PLAYER_LAST_SONG_PATH_KEY,
    legacyLastSongKey: LEGACY_PLAYER_LAST_SONG_KEY,
  });

  playerQueue = createPlayerQueue({
    playSong: (song, options) => playerPlayback.playSong(song, options),
    stopPlaybackRuntime: () => playerPlayback.stopPlaybackRuntime(),
    showToast,
  });

  playerPlayback = createPlayerPlayback({
    getDisplaySongList: () => currentViewSongs.value,
    addToHistory: song => collectionsActions.addToHistory(song),
    loadLyrics,
    handleAutoNext: playbackActions.handleAutoNext,
    peekNextTrack: () => playerQueue?.peekNextTrack() ?? null,
    advanceQueueForSplicedSong: (song, source) =>
      playerQueue?.advanceQueueForSplicedSong(song, source),
    onBeforePlay: (song, options) => {
      playerQueue.handleBeforePlay(song, options);
    },
  });

  // eslint-disable-next-line prefer-const -- 同上：先声明后赋值以支持闭包互引用
  playbackCoreActions = createPlaybackCoreActions({
    getPlayerPlayback: () => playerPlayback,
    getPlayerQueue: () => playerQueue,
  });

  librarySync = useLibrarySync({
    fetchLibraryFolders,
    scanLibrary,
    refreshFolder,
    refreshAllFolders,
    linkLibraryFolder,
    unlinkLibraryFolder,
    processExternalPaths,
    addLibraryFolderRecord,
    removeLibraryFolderRecord,
  });

  const fileImportActions = useFileImport({
    addFolder: () => libraryCoreActions.addFolder(),
    addFoldersFromStructure: () => libraryCoreActions.addFoldersFromStructure(),
    getSongsInFolder: folderPath => libraryCoreActions.getSongsInFolder(folderPath),
    clearLocalMusic: () => libraryCoreActions.clearLocalMusic(),
  });

  const windowActions = useWindowActions({
    playerUiShell,
  });

  function deleteFolder(path: string) {
    return libraryCoreActions.deleteFolder(path);
  }

  function moveFilePhysical(sourcePath: string, targetFolderPath: string) {
    return libraryCoreActions.moveFilePhysical(sourcePath, targetFolderPath);
  }

  function scanLibrary(options: ScanLibraryOptions = {}) {
    return libraryCoreActions.scanLibrary(options);
  }

  function fetchFolderTree() {
    return libraryCoreActions.fetchFolderTree();
  }

  function ensureFolderChildrenLoaded(target: string | FolderNode) {
    return libraryCoreActions.ensureFolderChildrenLoaded(target);
  }

  function createFolder(parentPath: string, folderName: string) {
    return libraryCoreActions.createFolder(parentPath, folderName);
  }

  function toggleFolderNode(target: string | FolderNode) {
    return libraryCoreActions.toggleFolderNode(target);
  }

  function moveFilesToFolder(paths: string[], targetFolder: string) {
    return libraryCoreActions.moveFilesToFolder(paths, targetFolder);
  }

  function refreshFolder(folderPath: string) {
    return libraryCoreActions.refreshFolder(folderPath);
  }

  function removeFolder(folderPath: string) {
    return libraryCoreActions.removeFolder(folderPath);
  }

  function generateOrganizedPath(song: Song): string {
    return libraryCoreActions.generateOrganizedPath(song);
  }

  function moveFile(song: Song, newPath: string) {
    return libraryCoreActions.moveFile(song, newPath);
  }

  function openInFinder(path: string) {
    return libraryCoreActions.openInFinder(path);
  }

  function deleteFromDisk(song: Song) {
    return libraryCoreActions.deleteFromDisk(song);
  }

  function playSong(song: Song, options: PlaySongOptions = {}) {
    return playbackCoreActions.playSong(song, options);
  }

  function togglePlay() {
    return playbackCoreActions.togglePlay();
  }

  function nextSong() {
    return playbackCoreActions.nextSong();
  }

  function prevSong() {
    return playbackCoreActions.prevSong();
  }

  function seekTo(time: number) {
    return playbackCoreActions.seekTo(time);
  }

  function stopPlayback() {
    return playbackCoreActions.stopPlayback();
  }

  function init() {
    playerLifecycle.init();
  }

  function refreshAllFolders() {
    return libraryCoreActions.refreshAllFolders();
  }

  const state = createPlayerCoreState(
    collectionsRefs,
    libraryRefs,
    navigationRefs,
    playbackRefs,
    uiRefs,
  );

  const views = createPlayerCoreViews({
    artistList,
    albumList,
    filteredArtistList,
    filteredAlbumList,
    folderList,
    favoriteSongList,
    currentViewSongs,
    isLocalMusic,
    isFolderMode,
  });

  const playbackDomain = createPlaybackDomain({
    playSong,
    togglePlay,
    nextSong,
    prevSong,
    playbackActions,
  });

  const libraryDomain = createLibraryDomain({
    librarySync,
    fileImportActions,
    removeFolder,
    moveFile,
    generateOrganizedPath,
    openInFinder,
    deleteFromDisk,
    moveFilesToFolder,
    deleteFolder,
    moveFilePhysical,
    fetchFolderTree,
    ensureFolderChildrenLoaded,
    createFolder,
    toggleFolderNode,
    libraryFolderTree,
    libraryRuntime,
  });

  const sortingDomain = sortingActions;

  const lifecycle = createLifecycleDomain(init, formatTimeAgo);

  const appShellDomain = createAppShellDomain({
    init,
    playQueue: playbackRefs.playQueue,
    isMiniMode: uiRefs.isMiniMode,
    showPlayerDetail: uiRefs.showPlayerDetail,
    showMiniPlaylist: uiRefs.showMiniPlaylist,
    showPlaylist: uiRefs.showPlaylist,
    closeMiniPlaylist: playbackDomain.closeMiniPlaylist,
    showVolumePopover: uiRefs.showVolumePopover,
    handleExternalPaths: libraryDomain.handleExternalPaths,
    libraryScanProgress: libraryRefs.libraryScanProgress,
  });

  const legacyApi = createLegacyPlayerApi(
    state,
    views,
    lifecycle,
    libraryDomain,
    collectionsActions,
    playbackDomain,
    windowActions,
    sortingDomain,
  );

  return {
    state,
    views,
    lifecycle,
    appShellDomain,
    libraryDomain,
    collectionsDomain: collectionsActions,
    playbackDomain,
    windowDomain: windowActions,
    sortingDomain,
    legacyApi,
  };
}

let playerCore: ReturnType<typeof createPlayerCore> | null = null;

export function usePlayerCore() {
  if (!playerCore) {
    playerCore = createPlayerCore();
  }

  return playerCore;
}
