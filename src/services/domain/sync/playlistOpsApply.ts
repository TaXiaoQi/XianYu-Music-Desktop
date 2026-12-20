import type { Playlist, Song } from '../../../types';
import { syncPayloadToSong, toSyncSongPayload } from '../playlistSyncSong';
import type { SyncOp, SyncSongPayload } from '../playlistSyncTypes';
import { resolveLocalPath, type LibraryMatchIndex } from './libraryMatch';
import { tauriInvoke } from '../../tauri/invoke';
import { asRawRecord, toPluginRawItem } from '../pluginRawData';

// ==================== v2 ops 应用（纯函数，PR-3 启用） ====================
// 与 v1 下载合并（playlistSyncService.downloadPlaylists）同构：
// diff 计算移到 Server，本模块负责把 ops 幂等地应用到本地歌单。
// 匹配既有歌单时 cloudId 优先、云端快照 id 兜底（消除跨设备重复建单）。
//
// Core 下沉接入（XianYu-Music-Core music/playlist_sync_ops，commit 4145c2b）：
// applySyncOps 为 Core 优先——target 提供 snapshotCoreState/commitCoreState
// 快照钩子时走 Tauri command apply_sync_ops（Core 单点实现，行为已按桌面
// 基准移植并由 Core 单测锁定）；Core 调用失败或钩子缺省时回退下方 TS 实现
// （applySyncOpsLocal，行为不变）。

export interface PlaylistMetaPatch {
  name?: string;
  renamedAt?: number;
  cloudCoverUrl?: string;
  sourcePluginId?: string;
  sourceUrl?: string;
  sourceRaw?: unknown;
  cloudId?: string;
  isCloud?: boolean;
}

/**
 * 改名 LWW：云端 renamedAt 不小于本地时才采纳云端 name；
 * 旧端/旧服务端快照缺省视为 0，不会覆盖本端未同步的改名。
 */
function applyRenameLww(
  meta: PlaylistMetaPatch,
  existing: Playlist,
  cloudName: string | undefined,
  cloudRenamedAt: number | undefined,
): void {
  if (cloudRenamedAt === undefined || cloudRenamedAt < (existing.renamedAt ?? 0)) return;
  if (cloudName !== undefined) meta.name = cloudName;
  meta.renamedAt = cloudRenamedAt;
}

/** 写回既有歌单的完整状态（songPaths/songs 由本模块算好，实现方只负责落 store）。 */
export interface SyncOpsWriteState {
  songPaths: string[];
  songs: Song[] | undefined;
  meta: PlaylistMetaPatch;
}

export interface SyncOpsTarget {
  matchIndex: LibraryMatchIndex;
  findByCloudId(cloudId: string): Playlist | undefined;
  findById(id: string): Playlist | undefined;
  /** 客户端 tombstone 过滤（与 v1 下载 songKeepMap 语义一致）：仅删本地、云端保留 */
  isSongKept(cloudId: string, path: string): boolean;
  /** 待上报删除集合：本地已删、墓碑未上传 */
  isSongPendingDeleted(cloudId: string, path: string): boolean;
  createPlaylist(playlist: Playlist): void;
  writePlaylist(id: string, next: SyncOpsWriteState): void;
  setExtraSongs(songs: Song[]): void;
  /** Core 路径钩子：提供当前客户端歌单状态快照（Core playlist_sync_ops 契约的 state）。
   * 返回 null 表示当前不可快照（走 TS 实现）。 */
  snapshotCoreState?(): SyncOpsStateSnapshot | null;
  /** Core 路径钩子：把 Core 返回的新状态写回本地集合（仅 playlists 字段变化）。 */
  commitCoreState?(next: SyncOpsStateSnapshot): void;
}

/** Core apply_sync_ops 的 state 契约（Core playlist_sync_ops.rs 模块文档冻结）。 */
export interface SyncOpsStateSnapshot {
  playlists: Array<Partial<Playlist> & { id?: string }>;
  /** 本地曲库快照：云端路径 → 本地路径重映射用；缺省视为空曲库 */
  library?: Song[];
  /** 客户端 keep 集合：cloudId → 云歌曲元数据可解析的本地路径数组 */
  cloudKeep?: Record<string, string[]>;
  /** 客户端墓碑集合：cloudId → 本地已删未上报路径数组 */
  pendingDeleted?: Record<string, string[]>;
}

export interface SyncOpsOutcome {
  createdPlaylists: number;
  mergedPlaylists: number;
  /** 各歌单可见云歌曲总数（与 v1 downloadedSongs 口径一致，非净新增） */
  addedSongs: number;
  removedSongs: number;
}

function emptyOutcome(): SyncOpsOutcome {
  return { createdPlaylists: 0, mergedPlaylists: 0, addedSongs: 0, removedSongs: 0 };
}

function toLocalSongs(payloads: SyncSongPayload[], index: LibraryMatchIndex): Song[] {
  return payloads.map(raw => {
    const restored = syncPayloadToSong(raw);
    const resolved = resolveLocalPath(index, restored);
    return resolved === restored.path ? restored : { ...restored, path: resolved };
  });
}

/** 与 v1 下载一致：展开墓碑（含云歌曲元数据可解析的本地路径）并过滤 keep/pending。 */
function visibleLocalSongs(
  cloudSongs: SyncSongPayload[],
  cloudId: string,
  deletedPaths: Set<string>,
  target: SyncOpsTarget,
): { localSongs: Song[]; pathRemap: Map<string, string>; expandedDeleted: Set<string> } {
  const expandedDeleted = new Set(deletedPaths);
  if (deletedPaths.size > 0) {
    for (const raw of cloudSongs) {
      const p = typeof raw.path === 'string' ? raw.path : undefined;
      if (p && deletedPaths.has(p)) {
        const restored = syncPayloadToSong(raw);
        expandedDeleted.add(resolveLocalPath(target.matchIndex, restored));
      }
    }
  }

  const visible = cloudSongs.filter(raw => {
    const p = typeof raw.path === 'string' ? raw.path : undefined;
    if (!p) return true;
    if (expandedDeleted.has(p) || target.isSongPendingDeleted(cloudId, p)) return false;
    return !target.isSongKept(cloudId, p);
  });

  const localSongs = toLocalSongs(visible, target.matchIndex);
  const pathRemap = new Map<string, string>();
  visible.forEach((raw, i) => {
    const originalPath = typeof raw.path === 'string' ? raw.path : undefined;
    const newPath = localSongs[i]?.path;
    if (originalPath && newPath && originalPath !== newPath) {
      pathRemap.set(originalPath, newPath);
    }
  });
  return { localSongs, pathRemap, expandedDeleted };
}

function findExisting(target: SyncOpsTarget, cloudId: string, localId?: string): Playlist | undefined {
  return (cloudId ? target.findByCloudId(cloudId) : undefined)
    ?? (localId ? target.findById(localId) : undefined);
}

/** 把云端歌单增量并入既有歌单（路径重映射/墓碑过滤/按 path 去重追加），返回净增歌曲数。 */
function mergeIntoExisting(
  existing: Playlist,
  localSongs: Song[],
  pathRemap: Map<string, string>,
  expandedDeleted: Set<string>,
  meta: PlaylistMetaPatch,
  target: SyncOpsTarget,
): number {
  if (pathRemap.size > 0) {
    existing.songPaths = existing.songPaths.map(p => pathRemap.get(p) ?? p);
  }

  let songPaths = existing.songPaths;
  let songs = existing.songs;
  let netAdded = 0;

  if (expandedDeleted.size > 0) {
    songPaths = songPaths.filter(p => !expandedDeleted.has(p));
    if (songs?.length) {
      const kept = songs.filter(s => !expandedDeleted.has(s.path));
      songs = kept.length > 0 ? kept : undefined;
    }
  }

  const localSongPaths = new Set(songPaths);
  for (const song of localSongs) {
    if (!localSongPaths.has(song.path)) {
      songPaths = [...songPaths, song.path];
      localSongPaths.add(song.path);
      netAdded++;
    }
  }

  const existingSongPaths = new Set((songs ?? []).map(s => s.path));
  const mergedSongs = [...(songs ?? [])];
  for (const song of localSongs) {
    if (!existingSongPaths.has(song.path)) {
      mergedSongs.push(song);
      existingSongPaths.add(song.path);
    }
  }
  songs = mergedSongs.length > 0 ? mergedSongs : undefined;

  target.writePlaylist(existing.id, { songPaths, songs, meta });
  target.setExtraSongs(localSongs);
  return netAdded;
}

function buildNewPlaylist(cloudPl: {
  id: string;
  name: string;
  cloudId?: string;
  cloudCoverUrl?: string;
  isFavorite?: boolean;
  createdAt?: string;
  sourcePluginId?: string;
  sourceUrl?: string;
  sourceRaw?: unknown;
  renamedAt?: number;
}, localSongs: Song[]): Playlist {
  return {
    id: cloudPl.id,
    name: cloudPl.name,
    songPaths: localSongs.map(s => s.path),
    songs: localSongs.length > 0 ? localSongs : undefined,
    cloudId: cloudPl.cloudId,
    isCloud: true,
    cloudCoverUrl: cloudPl.cloudCoverUrl || '',
    isFavorite: cloudPl.isFavorite,
    createdAt: cloudPl.createdAt,
    ...(cloudPl.renamedAt !== undefined ? { renamedAt: cloudPl.renamedAt } : {}),
    ...(cloudPl.sourcePluginId ? { sourcePluginId: cloudPl.sourcePluginId } : {}),
    ...(cloudPl.sourceUrl ? { sourceUrl: cloudPl.sourceUrl } : {}),
    ...(cloudPl.sourceRaw ? { sourceRaw: cloudPl.sourceRaw } : {}),
  };
}

// ==================== Core 下沉接入（Core 优先，TS 回退） ====================

/** Core apply_sync_ops 结果 JSON（命令返回 snake_case 字段，冻结）。 */
interface CoreApplyResultJson {
  new_state: { playlists?: Array<Record<string, unknown>> } & Record<string, unknown>;
  created_playlists: number;
  merged_playlists: number;
  added_songs: number;
  removed_songs: number;
  extra_songs: Array<Record<string, unknown>>;
}

/**
 * applySyncOps：Core 优先（Tauri command apply_sync_ops，Core 单点实现），
 * 宿主不可用/快照钩子缺省/调用失败时回退本地 TS 实现（行为不变）。
 */
export async function applySyncOps(ops: SyncOp[], target: SyncOpsTarget): Promise<SyncOpsOutcome> {
  if (target.snapshotCoreState && target.commitCoreState) {
    try {
      const viaCore = await applySyncOpsViaCore(ops, target);
      if (viaCore) return viaCore;
    } catch {
      /* Core 不可用或提交失败：回退 TS 实现 */
    }
  }
  return applySyncOpsLocal(ops, target);
}

/** Core 路径：快照 → command → 新状态写回。返回 null 表示无法快照。 */
async function applySyncOpsViaCore(ops: SyncOp[], target: SyncOpsTarget): Promise<SyncOpsOutcome | null> {
  const snapshotFn = target.snapshotCoreState;
  if (!snapshotFn) return null;
  const snapshot = snapshotFn();
  if (!snapshot || !Array.isArray(snapshot.playlists)) return null;

  // 标注原始路径：Core 会把 plugin:// 载荷转成 lx:// 并做曲库路径解析，
  // 写回时需还原 TS syncPayloadToSong 的完整歌曲对象（lxExtra 等附加字段）。
  interface AnnotatedOp {
    type?: string;
    playlist?: { songs?: Array<Record<string, unknown>> };
    songs?: Array<Record<string, unknown>>;
  }
  const annotatedOps = JSON.parse(JSON.stringify(ops)) as AnnotatedOp[];
  for (const op of annotatedOps) {
    const payloads: Array<Record<string, unknown>> =
      op?.type === 'create_playlist' ? op.playlist?.songs ?? [] : op?.type === 'add_songs' ? op.songs ?? [] : [];
    for (const p of payloads) {
      if (p && typeof p === 'object' && typeof p.path === 'string') p._lx_orig_path = p.path;
    }
  }

  const raw = await tauriInvoke('apply_sync_ops', {
    stateJson: JSON.stringify(snapshot),
    opsJson: JSON.stringify(annotatedOps),
  });
  const result = JSON.parse(raw) as CoreApplyResultJson;

  target.commitCoreState!(
    commitCoreNewState(result.new_state, snapshot, target),
  );
  target.setExtraSongs((result.extra_songs ?? []).map(s => coreSongToSong(s)));

  return {
    createdPlaylists: result.created_playlists ?? 0,
    mergedPlaylists: result.merged_playlists ?? 0,
    addedSongs: result.added_songs ?? 0,
    removedSongs: result.removed_songs ?? 0,
  };
}

/** Core 产物歌曲（payload 克隆 + 关键字段覆写 + 路径已解析）→ TS 完整 Song 对象。 */
function coreSongToSong(raw: unknown): Song {
  const coreSong = asRawRecord(raw) ?? {};
  const origPath = typeof coreSong._lx_orig_path === 'string' && coreSong._lx_orig_path
    ? coreSong._lx_orig_path
    : coreSong.path;
  const { _lx_orig_path: _omit, ...payloadRest } = coreSong;
  const restored = syncPayloadToSong(toSyncSongPayload({ ...payloadRest, path: origPath }));
  // 路径以 Core 解析结果为准（songPaths 与歌曲元数据保持一致；Core 与桌面
  // resolveLocalPath 同语义，测试锁定）
  const resolved = typeof coreSong.path === 'string' ? coreSong.path : restored.path;
  return resolved === restored.path ? restored : { ...restored, path: resolved };
}

const CORE_META_FIELDS = [
  'name', 'renamedAt', 'cloudCoverUrl', 'sourcePluginId', 'sourceUrl', 'sourceRaw', 'cloudId', 'isCloud',
] as const;

function sameJsonish(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function corePlaylistToPlaylist(
  record: Record<string, unknown>,
  songPaths: string[],
  songs: Song[] | undefined,
): Playlist {
  const text = (v: unknown): string | undefined => typeof v === 'string' ? v : undefined;
  const id = text(record.id) ?? '';
  const name = text(record.name) ?? '';
  const createdAt = text(record.createdAt);
  const coverPath = text(record.coverPath);
  const cloudId = text(record.cloudId);
  const cloudCoverUrl = text(record.cloudCoverUrl);
  const sourcePluginId = text(record.sourcePluginId);
  const sourceUrl = text(record.sourceUrl);
  const sourceRaw = toPluginRawItem(record.sourceRaw);
  return {
    id,
    name,
    songPaths,
    ...(songs ? { songs } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    ...(coverPath !== undefined ? { coverPath } : {}),
    ...(cloudId !== undefined ? { cloudId } : {}),
    ...(typeof record.isCloud === 'boolean' ? { isCloud: record.isCloud } : {}),
    ...(cloudCoverUrl !== undefined ? { cloudCoverUrl } : {}),
    ...(typeof record.isFavorite === 'boolean' ? { isFavorite: record.isFavorite } : {}),
    ...(sourcePluginId !== undefined ? { sourcePluginId } : {}),
    ...(sourceUrl !== undefined ? { sourceUrl } : {}),
    ...(sourceRaw !== undefined ? { sourceRaw } : {}),
    ...(typeof record.renamedAt === 'number' ? { renamedAt: record.renamedAt } : {}),
  };
}

/** 把 Core 新状态 diff 成逐歌单写回（新歌单 createPlaylist、既有歌单 writePlaylist）。 */
function commitCoreNewState(
  newState: CoreApplyResultJson['new_state'],
  snapshot: SyncOpsStateSnapshot,
  target: SyncOpsTarget,
): SyncOpsStateSnapshot {
  const origById = new Map<string, Partial<Playlist>>();
  for (const pl of snapshot.playlists) {
    if (pl.id) origById.set(pl.id, pl);
  }
  const outPlaylists: SyncOpsStateSnapshot['playlists'] = [];

  for (const np of newState.playlists ?? []) {
    const plId = typeof np.id === 'string' ? np.id : '';
    const newPaths = Array.isArray(np.songPaths)
      ? np.songPaths.filter((p): p is string => typeof p === 'string')
      : [];
    const orig = plId ? origById.get(plId) : undefined;
    const newSongsRaw = Array.isArray(np.songs)
      ? np.songs.filter((song): song is Record<string, unknown> => !!asRawRecord(song))
      : undefined;
    const newSongs = newSongsRaw?.map(s => coreSongToSong(s));

    if (orig && plId) {
      const origPaths = Array.isArray(orig.songPaths) ? orig.songPaths : [];
      const origSongs = Array.isArray(orig.songs) ? orig.songs : undefined;
      const songPathsChanged = !sameJsonish(newPaths, origPaths);
      const songsChanged =
        (newSongs?.length ?? 0) !== (origSongs?.length ?? 0)
        || (newSongs ?? []).some((s, i) => s.path !== origSongs?.[i]?.path);
      const meta: PlaylistMetaPatch = {};
      for (const k of CORE_META_FIELDS) {
        if (!sameJsonish(np[k], (orig as Record<string, unknown>)[k])) {
          (meta as Record<string, unknown>)[k] = np[k];
        }
      }
      outPlaylists.push(np as SyncOpsStateSnapshot['playlists'][number]);
      if (songPathsChanged || songsChanged || Object.keys(meta).length > 0) {
        target.writePlaylist(plId, {
          songPaths: newPaths,
          songs: songsChanged || songPathsChanged ? newSongs : origSongs,
          meta,
        });
      }
    } else {
      target.createPlaylist(corePlaylistToPlaylist(np, newPaths, newSongs));
      outPlaylists.push(np as SyncOpsStateSnapshot['playlists'][number]);
    }
  }

  return { ...snapshot, playlists: outPlaylists };
}

// ==================== TS 实现（宿主不可用 fallback） ====================

export function applySyncOpsLocal(ops: SyncOp[], target: SyncOpsTarget): SyncOpsOutcome {
  const outcome = emptyOutcome();

  for (const op of ops) {
    switch (op.type) {
      case 'create_playlist': {
        const cloudPl = op.playlist;
        const existing = findExisting(target, cloudPl.cloudId || '', cloudPl.id);
        const { localSongs, pathRemap, expandedDeleted } = visibleLocalSongs(
          cloudPl.songs ?? [],
          cloudPl.cloudId || '',
          new Set(cloudPl.deletedSongPaths ?? []),
          target,
        );

        if (existing) {
          // 跨设备重复建单防护：cloudId/id 已匹配到本地歌单 → 走合并语义
          const meta: PlaylistMetaPatch = {
            ...(cloudPl.cloudCoverUrl ? { cloudCoverUrl: cloudPl.cloudCoverUrl } : {}),
            ...(cloudPl.sourcePluginId ? { sourcePluginId: cloudPl.sourcePluginId } : {}),
            ...(cloudPl.sourceUrl ? { sourceUrl: cloudPl.sourceUrl } : {}),
            ...(cloudPl.sourceRaw ? { sourceRaw: cloudPl.sourceRaw } : {}),
            isCloud: true,
            ...(cloudPl.cloudId ? { cloudId: cloudPl.cloudId } : {}),
          };
          applyRenameLww(meta, existing, cloudPl.name, cloudPl.renamedAt);
          mergeIntoExisting(existing, localSongs, pathRemap, expandedDeleted, meta, target);
          outcome.mergedPlaylists++;
          outcome.addedSongs += localSongs.length;
        } else {
          target.createPlaylist(buildNewPlaylist(cloudPl, localSongs));
          target.setExtraSongs(localSongs);
          outcome.createdPlaylists++;
          outcome.addedSongs += localSongs.length;
        }
        break;
      }

      case 'add_songs': {
        const existing = findExisting(target, op.cloudId, op.id);
        if (!existing) break;
        const cloudId = existing.cloudId || op.cloudId;
        const visible = (op.songs ?? []).filter(raw => {
          const p = typeof raw.path === 'string' ? raw.path : undefined;
          if (!p) return true;
          if (target.isSongPendingDeleted(cloudId, p)) return false;
          return !target.isSongKept(cloudId, p);
        });
        const localSongs = toLocalSongs(visible, target.matchIndex);
        // id 兜底命中的歌单回写 cloudId（对齐 v1 按 id 合并时的行为）
        const meta: PlaylistMetaPatch = existing.cloudId ? {} : { cloudId: op.cloudId };
        const netAdded = mergeIntoExisting(existing, localSongs, new Map(), new Set(), meta, target);
        outcome.mergedPlaylists++;
        outcome.addedSongs += netAdded;
        break;
      }

      case 'remove_songs': {
        const existing = findExisting(target, op.cloudId, op.id);
        if (!existing) break;
        const tombstones = new Set(op.paths ?? []);
        if (tombstones.size === 0) break;
        const before = existing.songPaths.length;
        const songPaths = existing.songPaths.filter(p => !tombstones.has(p));
        let songs = existing.songs;
        if (songs?.length) {
          const kept = songs.filter(s => !tombstones.has(s.path));
          songs = kept.length > 0 ? kept : undefined;
        }
        target.writePlaylist(existing.id, {
          songPaths,
          songs,
          meta: existing.cloudId ? {} : { cloudId: op.cloudId },
        });
        outcome.removedSongs += before - songPaths.length;
        break;
      }

      case 'update_playlist_meta': {
        const existing = findExisting(target, op.cloudId, op.id);
        if (!existing) break;
        const meta: PlaylistMetaPatch = existing.cloudId ? {} : { cloudId: op.cloudId };
        if (op.cloudCoverUrl !== undefined) meta.cloudCoverUrl = op.cloudCoverUrl;
        if (op.sourcePluginId !== undefined) meta.sourcePluginId = op.sourcePluginId;
        if (op.sourceUrl !== undefined) meta.sourceUrl = op.sourceUrl;
        applyRenameLww(meta, existing, op.name, op.renamedAt);
        target.writePlaylist(existing.id, {
          songPaths: existing.songPaths,
          songs: existing.songs,
          meta,
        });
        break;
      }
    }
  }

  return outcome;
}
