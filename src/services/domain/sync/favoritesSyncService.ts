import type { Song } from '../../../types';
import { downloadFavoritesWithLedger, uploadFavorites } from '../favoritesSync';
import { getCiyuanxiId } from '../playlistSyncSong';
import {
  getCloudKeepPaths,
  getLocalOnlyPaths,
  loadSyncedFavoritePaths,
  persistSyncedFavoritePaths,
  removeCloudKeepPaths,
  removeLocalOnlyPaths,
} from '../favoritesSyncState';
import type { SyncResult } from '../playlistSync';
import type { ToastKind } from './toastKind';
import { buildLibraryMatchIndex, resolveLocalPath } from './libraryMatch';
import { errorText } from '../../tauri/invoke';
import type { SyncV3SyncResult } from './syncV3Client';

// ==================== 端口（由 UI 层注入 store 实例与状态） ====================

interface FavoritesSyncCollectionsPort {
  favoritePaths: string[];
  favoriteSongMeta: Record<string, Song>;
  setFavoritePaths(paths: string[]): void;
  setFavoriteSongMetaMap(map: Record<string, Song>): void;
}

interface FavoritesSyncLibraryPort {
  songList: Song[];
  songLookup: Map<string, Song>;
  setExtraSongs(songs: Song[]): void;
}

export interface FavoritesSyncFlowDeps {
  canSync(): boolean;
  /** 纯登录态：未登录时服务层应提示「请先登录」，与互斥区分开 */
  isAuthed(): boolean;
  /** 本域是否已在途：syncFavorites 串行编排内部调用时用它重入放行 */
  isSelfSyncing(): boolean;
  isUploadEnabled(): boolean;
  collections: FavoritesSyncCollectionsPort;
  library: FavoritesSyncLibraryPort;
  onProgress(msg: string): void;
  notify(msg: string, kind: ToastKind): void;
  setSyncing(v: boolean): void;
  setLastResult(result: SyncResult | null): void;
  setLastTime(time: number): void;
  log(msg: string, ...args: unknown[]): void;
  logError(msg: string, ...args: unknown[]): void;
  /** Sync V3 委托（常规同步走增量引擎；手动覆盖由 runtime.overwrite* 承担） */
  runV3Sync?(options?: { mode?: 'sync' | 'pull' | 'push'; force?: boolean }): Promise<SyncV3SyncResult | null>;
}

// ==================== 流程（业务决策与 IO，UI 状态经端口写入） ====================

export function createFavoritesSyncFlow(deps: FavoritesSyncFlowDeps) {
  const { collections, library } = deps;

  function collectFavoriteSongs(): Song[] {
    const lookup = library.songLookup;
    return collections.favoritePaths
      .map(path => lookup.get(path) || collections.favoriteSongMeta[path])
      .filter((song): song is Song => !!song);
  }

  async function uploadFavoritesOnly(options?: { silent?: boolean }): Promise<void> {
    // 静默模式（自动同步）：抑制结果 toast，避免每个同步周期打扰用户
    const notify = (msg: string, kind: ToastKind) => { if (!options?.silent) deps.notify(msg, kind); };
    deps.log('========== uploadFavoritesOnly 开始 ==========');
    // syncFavorites 串行编排内部调用时已持有互斥并完成登录检查，重入放行（此前自锁导致收藏永远同步不了）
    if (!deps.isSelfSyncing()) {
      if (!deps.isAuthed()) {
        deps.logError('uploadFavoritesOnly: 未登录或无弦予号');
        deps.notify('请先登录后再同步', 'error');
        return;
      }
      if (!deps.canSync()) {
        // 其他域同步中（互斥）：静默跳过，避免误报「未登录」
        deps.log('uploadFavoritesOnly: 其他同步进行中，跳过本次');
        return;
      }
    }

    if (!deps.isUploadEnabled()) {
      deps.log('uploadFavoritesOnly: 收藏上传未开启');
      notify('收藏同步已关闭，请在设置中开启', 'info');
      return;
    }

    if (deps.runV3Sync) {
      deps.setSyncing(true);
      deps.onProgress('正在上传收藏到云端...');
      try {
        const result = await deps.runV3Sync({ mode: 'push' });
        deps.setLastTime(Date.now());
        deps.setLastResult({
          uploadedPlaylists: 0, downloadedPlaylists: 0,
          uploadedSongs: result?.pushed ?? 0, downloadedSongs: 0, errors: [],
        });
        deps.log(`uploadFavoritesOnly(V3) 完成: pushed=${result?.pushed ?? 0}`);
        notify((result?.pushed ?? 0) > 0 ? '收藏已同步到云端' : '收藏已是最新', 'success');
      } catch (error) {
        const msg = errorText(error);
        deps.logError(`uploadFavoritesOnly(V3) 异常: ${msg}`, error);
        notify(`收藏上传失败：${msg}`, 'error');
      } finally {
        deps.setSyncing(false);
        deps.onProgress('');
      }
      return;
    }

    deps.setSyncing(true);
    deps.onProgress('正在上传收藏到云端...');

    try {
      const songs = collectFavoriteSongs();
      const ciyuanxiId = getCiyuanxiId();
      if (!ciyuanxiId) {
        notify('未获取到弦予号', 'error');
        return;
      }
      if (songs.length === 0) {
        deps.log('uploadFavoritesOnly: 本地收藏为空，跳过上传');
        notify('本地收藏为空，跳过上传', 'info');
        return;
      }
      const localOnly = getLocalOnlyPaths();
      const payload = songs.filter(s => !localOnly.has(s.path));
      const currentPaths = new Set(songs.map(s => s.path));
      removeLocalOnlyPaths(Array.from(localOnly).filter(p => !currentPaths.has(p)));
      const cloudKeep = getCloudKeepPaths();
      removeCloudKeepPaths(Array.from(cloudKeep).filter(p => currentPaths.has(p)));
      const result = await uploadFavorites(ciyuanxiId, payload, {
        deletePaths: loadSyncedFavoritePaths().filter(p => !currentPaths.has(p) && !cloudKeep.has(p)),
      });
      persistSyncedFavoritePaths(songs.map(s => s.path));
      deps.setLastTime(Date.now());
      deps.setLastResult({
        uploadedPlaylists: 0,
        downloadedPlaylists: 0,
        uploadedSongs: result.song_count,
        downloadedSongs: 0,
        errors: [],
      });
      deps.log(`uploadFavoritesOnly 完成: uploaded=${result.song_count}`);
      notify(result.song_count > 0 ? `已上传 ${result.song_count} 首收藏歌曲` : '收藏已是最新', 'success');
    } catch (error) {
      const msg = errorText(error);
      deps.logError(`uploadFavoritesOnly 异常: ${msg}`, error);
      notify(`收藏上传失败：${msg}`, 'error');
    } finally {
      deps.setSyncing(false);
      deps.onProgress('');
    }
  }

  async function downloadFavoritesOnly(options?: { silent?: boolean }): Promise<void> {
    const notify = (msg: string, kind: ToastKind) => { if (!options?.silent) deps.notify(msg, kind); };
    deps.log('========== downloadFavoritesOnly 开始 ==========');
    // syncFavorites 串行编排内部调用时已持有互斥并完成登录检查，重入放行（此前自锁导致收藏永远同步不了）
    if (!deps.isSelfSyncing()) {
      if (!deps.isAuthed()) {
        deps.logError('downloadFavoritesOnly: 未登录或无弦予号');
        deps.notify('请先登录后再同步', 'error');
        return;
      }
      if (!deps.canSync()) {
        // 其他域同步中（互斥）：静默跳过，避免误报「未登录」
        deps.log('downloadFavoritesOnly: 其他同步进行中，跳过本次');
        return;
      }
    }

    if (deps.runV3Sync) {
      deps.setSyncing(true);
      deps.onProgress('正在从云端下载收藏...');
      try {
        const result = await deps.runV3Sync({ mode: 'pull' });
        deps.setLastTime(Date.now());
        deps.setLastResult({
          uploadedPlaylists: 0, downloadedPlaylists: 0,
          uploadedSongs: 0, downloadedSongs: result?.pulled ?? 0, errors: [],
        });
        deps.log(`downloadFavoritesOnly(V3) 完成: pulled=${result?.pulled ?? 0}`);
        notify((result?.pulled ?? 0) > 0 ? '收藏已从云端更新' : '收藏已是最新', 'success');
      } catch (error) {
        const msg = errorText(error);
        deps.logError(`downloadFavoritesOnly(V3) 异常: ${msg}`, error);
        notify(`收藏下载失败：${msg}`, 'error');
      } finally {
        deps.setSyncing(false);
        deps.onProgress('');
      }
      return;
    }

    deps.setSyncing(true);
    deps.onProgress('正在从云端下载收藏...');

    try {
      const ciyuanxiId = getCiyuanxiId();
      if (!ciyuanxiId) {
        notify('未获取到弦予号', 'error');
        return;
      }
      const { songs: offlineList, deletedPaths } = await downloadFavoritesWithLedger(ciyuanxiId);

      // 云端删除广播裁剪：其他端「删除全部/删除云端」的收藏真删本地；
      // 「仅保留本地」墓碑中的路径是本机故意留下的，跳过。同时从已同步
      // 集合移除，避免下次上传把删除重推导一遍。
      if (deletedPaths.length > 0) {
        const localOnly = getLocalOnlyPaths();
        const victims = deletedPaths.filter(p => !localOnly.has(p));
        if (victims.length > 0) {
          const victimSet = new Set(victims);
          collections.setFavoritePaths(collections.favoritePaths.filter(p => !victimSet.has(p)));
          const nextMeta: Record<string, Song> = {};
          for (const [p, meta] of Object.entries(collections.favoriteSongMeta)) {
            if (!victimSet.has(p)) nextMeta[p] = meta;
          }
          collections.setFavoriteSongMetaMap(nextMeta);
          persistSyncedFavoritePaths(loadSyncedFavoritePaths().filter(p => !victimSet.has(p)));
          deps.log(`downloadFavoritesOnly: 按云端删除账本裁剪 ${victims.length} 首收藏`);
        }
      }

      const matchIndex = buildLibraryMatchIndex(library.songList);
      const matchedList = offlineList.map(song => {
        const resolved = resolveLocalPath(matchIndex, song);
        return resolved === song.path ? song : { ...song, path: resolved };
      });

      const cloudKeep = getCloudKeepPaths();
      const lookup = library.songLookup;
      const existingPaths = new Set(collections.favoritePaths);
      const mergedPaths = [...collections.favoritePaths];
      // 以现有元数据表为底合并，避免整体替换清掉既有在线收藏元数据。
      const metaMap: Record<string, Song> = { ...collections.favoriteSongMeta };
      const extraSongs: Song[] = [];
      // 统计实际新增数：云端原始条数含双端各自上传的同曲重复条目，
      // 直接展示会造成「本地 33 首却显示下载 64 首」的口径错位。
      let added = 0;
      for (const song of matchedList) {
        if (cloudKeep.has(song.path)) continue;
        if (existingPaths.has(song.path)) continue;
        existingPaths.add(song.path);
        mergedPaths.push(song.path);
        if (!lookup.has(song.path)) {
          metaMap[song.path] = song;
          extraSongs.push(song);
        }
        added++;
      }
      collections.setFavoritePaths(mergedPaths);
      collections.setFavoriteSongMetaMap(metaMap);
      // 不在曲库的在线收藏需补挂进曲库索引，否则收藏页按索引解析时会被全部过滤显示 0 首。
      if (extraSongs.length > 0) {
        library.setExtraSongs(extraSongs);
      }

      deps.setLastTime(Date.now());
      deps.setLastResult({
        uploadedPlaylists: 0,
        downloadedPlaylists: 0,
        uploadedSongs: 0,
        downloadedSongs: added,
        errors: [],
      });
      deps.log(`downloadFavoritesOnly 完成: added=${added}, cloud=${offlineList.length}`);
      notify(added > 0 ? `已下载 ${added} 首收藏歌曲` : '收藏已是最新', 'success');
    } catch (error) {
      const msg = errorText(error);
      deps.logError(`downloadFavoritesOnly 异常: ${msg}`, error);
      notify(`收藏下载失败：${msg}`, 'error');
    } finally {
      deps.setSyncing(false);
      deps.onProgress('');
    }
  }

  async function syncFavorites(options?: { silent?: boolean }): Promise<void> {
    deps.log('========== syncFavorites 开始 ==========');
    if (!deps.isAuthed()) {
      deps.logError('syncFavorites: 未登录或无弦予号');
      deps.notify('请先登录后再同步', 'error');
      return;
    }
    if (!deps.canSync()) {
      // 其他域同步中（互斥）：静默跳过，避免误报「未登录」
      deps.log('syncFavorites: 其他同步进行中，跳过本次');
      return;
    }

    if (deps.runV3Sync) {
      deps.setSyncing(true);
      deps.onProgress('正在增量同步收藏...');
      try {
        const result = await deps.runV3Sync({ mode: 'sync' });
        deps.setLastTime(Date.now());
        deps.setLastResult({
          uploadedPlaylists: 0, downloadedPlaylists: 0,
          uploadedSongs: result?.pushed ?? 0, downloadedSongs: result?.pulled ?? 0, errors: [],
        });
        deps.log(`syncFavorites(V3) 完成: pushed=${result?.pushed ?? 0}, pulled=${result?.pulled ?? 0}`);
        if (!options?.silent) deps.notify('收藏同步完成', 'success');
      } catch (error) {
        const msg = errorText(error);
        deps.logError(`syncFavorites(V3) 异常: ${msg}`, error);
        if (!options?.silent) deps.notify(`收藏同步失败：${msg}`, 'error');
      } finally {
        deps.setSyncing(false);
        deps.onProgress('');
      }
      return;
    }

    deps.setSyncing(true);
    deps.onProgress('正在从云端下载收藏...');

    try {
      // 内部调用经 isSelfSyncing 重入放行，互斥由本函数全程持有（先拉后推）
      const silent = options?.silent === true;
      await downloadFavoritesOnly({ silent });
      deps.onProgress('正在上传收藏到云端...');
      await uploadFavoritesOnly({ silent });
    } finally {
      deps.setSyncing(false);
      deps.onProgress('');
    }
  }

  return {
    collectFavoriteSongs,
    uploadFavoritesOnly,
    downloadFavoritesOnly,
    syncFavorites,
  };
}
