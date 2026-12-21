import { beforeEach, describe, expect, it, vi } from 'vitest';

// ==================== 双路径测试：Core 可用 / 不可用等价 ====================
// Core 路径 mock：把 apply_sync_ops 命令转发到 TS 实现（语义镜像）——
// 快照/提交/write-back/outcome 映射等接入管线由此锁定；Core 与桌面基准
// 的逐用例行为等价由 Core 侧 Rust 单测锁定（playlist_sync_ops.rs）。
const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { applySyncOps, applySyncOpsLocal, type PlaylistMetaPatch, type SyncOpsStateSnapshot, type SyncOpsTarget, type SyncOpsWriteState } from './playlistOpsApply';
import { buildLibraryMatchIndex } from './libraryMatch';
import type { Playlist, Song } from '../../../types';
import type { SyncOp } from '../playlistSyncTypes';

// ==================== 测试用 fake target ====================

function createFakeTarget(songList: Song[] = []) {
  const byId = new Map<string, Playlist>();
  const byCloudId = new Map<string, Playlist>();
  const keptByCloud = new Map<string, Set<string>>();
  const pendingByCloud = new Map<string, Set<string>>();
  const created: Playlist[] = [];
  const writes: Array<{ id: string; next: SyncOpsWriteState }> = [];
  const extraSongs: Song[] = [];

  const target: SyncOpsTarget = {
    matchIndex: buildLibraryMatchIndex(songList),
    findByCloudId: cloudId => byCloudId.get(cloudId),
    findById: id => byId.get(id),
    isSongKept: (cloudId, path) => keptByCloud.get(cloudId)?.has(path) ?? false,
    isSongPendingDeleted: (cloudId, path) => pendingByCloud.get(cloudId)?.has(path) ?? false,
    createPlaylist: pl => {
      created.push(pl);
      byId.set(pl.id, pl);
      if (pl.cloudId) byCloudId.set(pl.cloudId, pl);
    },
    writePlaylist: (id, next) => {
      writes.push({ id, next });
      const pl = byId.get(id);
      if (pl) {
        pl.songPaths = next.songPaths;
        pl.songs = next.songs;
        const meta: PlaylistMetaPatch = next.meta;
        if (meta.name !== undefined) pl.name = meta.name;
        if (meta.renamedAt !== undefined) pl.renamedAt = meta.renamedAt;
        if (meta.cloudCoverUrl !== undefined) pl.cloudCoverUrl = meta.cloudCoverUrl;
        if (meta.sourcePluginId !== undefined) pl.sourcePluginId = meta.sourcePluginId;
        if (meta.sourceUrl !== undefined) pl.sourceUrl = meta.sourceUrl;
        if (meta.sourceRaw !== undefined) (pl as any).sourceRaw = meta.sourceRaw;
        if (meta.cloudId !== undefined) {
          pl.cloudId = meta.cloudId;
          byCloudId.set(meta.cloudId, pl);
        }
        if (meta.isCloud !== undefined) pl.isCloud = meta.isCloud;
      }
    },
    setExtraSongs: songs => extraSongs.push(...songs),
    snapshotCoreState: (): SyncOpsStateSnapshot => {
      const cloudKeep: Record<string, string[]> = {};
      for (const [cid, set] of keptByCloud) cloudKeep[cid] = [...set];
      const pendingDeleted: Record<string, string[]> = {};
      for (const [cid, set] of pendingByCloud) pendingDeleted[cid] = [...set];
      return {
        playlists: [...byId.values()],
        library: songList,
        cloudKeep,
        pendingDeleted,
      };
    },
    commitCoreState: () => { /* 写回已由 createPlaylist/writePlaylist 落到 fake 集合 */ },
  };

  const addPlaylist = (pl: Partial<Playlist> & Pick<Playlist, 'id' | 'name' | 'songPaths'>): Playlist => {
    const full = { isCloud: false, ...pl } as Playlist;
    byId.set(full.id, full);
    if (full.cloudId) byCloudId.set(full.cloudId, full);
    return full;
  };

  return { target, byId, byCloudId, keptByCloud, pendingByCloud, created, writes, extraSongs, addPlaylist };
}

const song = (path: string, title: string, artist: string, duration = 180): Song =>
  ({ path, title, name: title, artist, duration } as Song);

// ==================== Core mock：apply_sync_ops → TS 语义镜像 ====================

/** Core 可用 mock：命令转发到 applySyncOpsLocal（Core 行为按桌面基准移植）。 */
function installCoreForwardingMock(): void {
  invokeMock.mockImplementation(async (cmd: string, args: Record<string, any>) => {
    if (cmd !== 'apply_sync_ops') throw new Error(`unexpected command: ${cmd}`);
    const state = JSON.parse(args.stateJson) as SyncOpsStateSnapshot;
    const ops = JSON.parse(args.opsJson) as SyncOp[];

    const byId = new Map<string, any>();
    const byCloudId = new Map<string, any>();
    const kept = new Map<string, Set<string>>(
      Object.entries(state.cloudKeep ?? {}).map(([cid, arr]) => [cid, new Set(arr)]),
    );
    const pending = new Map<string, Set<string>>(
      Object.entries(state.pendingDeleted ?? {}).map(([cid, arr]) => [cid, new Set(arr)]),
    );
    const created: any[] = [];
    const extras: Song[] = [];

    const mirrorTarget: SyncOpsTarget = {
      matchIndex: buildLibraryMatchIndex(state.library ?? []),
      findByCloudId: cid => byCloudId.get(cid),
      findById: id => byId.get(id),
      isSongKept: (cid, p) => kept.get(cid)?.has(p) ?? false,
      isSongPendingDeleted: (cid, p) => pending.get(cid)?.has(p) ?? false,
      createPlaylist: pl => {
        created.push(JSON.parse(JSON.stringify(pl)));
        byId.set(pl.id, pl);
        if (pl.cloudId) byCloudId.set(pl.cloudId, pl);
      },
      writePlaylist: (id, next) => {
        const pl = byId.get(id);
        if (!pl) return;
        pl.songPaths = next.songPaths;
        pl.songs = next.songs;
        const meta = next.meta;
        for (const k of ['name', 'renamedAt', 'cloudCoverUrl', 'sourcePluginId', 'sourceUrl', 'sourceRaw', 'cloudId', 'isCloud'] as const) {
          if ((meta as any)[k] !== undefined) pl[k] = (meta as any)[k];
        }
        if (meta.cloudId !== undefined) byCloudId.set(meta.cloudId, pl);
      },
      setExtraSongs: songs => extras.push(...songs),
    };
    for (const pl of state.playlists) {
      const clone = JSON.parse(JSON.stringify(pl));
      byId.set(clone.id, clone);
      if (clone.cloudId) byCloudId.set(clone.cloudId, clone);
    }

    const outcome = applySyncOpsLocal(ops, mirrorTarget);
    // 模拟 Core 产物形状：payload 克隆（TS Song 的 JSON 形态即含 _lx_orig_path 标注）
    const extrasJson = extras.map(s => JSON.parse(JSON.stringify(s)));
    const newPlaylists = state.playlists
      .map(p => (p.id ? byId.get(p.id) : undefined))
      .filter(Boolean)
      .map(p => JSON.parse(JSON.stringify(p)))
      .concat(created);
    return JSON.stringify({
      new_state: { ...state, playlists: newPlaylists },
      created_playlists: outcome.createdPlaylists,
      merged_playlists: outcome.mergedPlaylists,
      added_songs: outcome.addedSongs,
      removed_songs: outcome.removedSongs,
      extra_songs: extrasJson,
    });
  });
}

function installCoreUnavailableMock(): void {
  invokeMock.mockImplementation(() => Promise.reject(new Error('host unavailable')));
}

beforeEach(() => {
  invokeMock.mockReset();
});

// 两路径：core = Core 可用（经 apply_sync_ops 命令）；fallback = Core 不可用（TS 实现）
const MODES = ['core', 'fallback'] as const;
type Mode = (typeof MODES)[number];

function installMock(mode: Mode): void {
  if (mode === 'core') installCoreForwardingMock();
  else installCoreUnavailableMock();
}

describe('applySyncOps：Core 可用 / 不可用两路径等价', () => {
  for (const mode of MODES) {
    it(`[${mode}] create_playlist 新建歌单并解析本地路径`, async () => {
      installMock(mode);
      const local = song('C:/Music/a.mp3', 'Song A', 'Artist', 180);
      const env = createFakeTarget([local]);
      const ops: SyncOp[] = [{
        type: 'create_playlist',
        playlist: {
          id: 'pl-1', name: '云端歌单', cloudId: 'c-1', cloudCoverUrl: 'http://cover',
          isFavorite: true, createdAt: '2026-01-01',
          songs: [{ path: 'C:/Music/a.mp3', title: 'Song A', artist: 'Artist' } as any],
        },
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(outcome.createdPlaylists).toBe(1);
      expect(env.created).toHaveLength(1);
      const pl = env.created[0];
      expect(pl.cloudId).toBe('c-1');
      expect(pl.isCloud).toBe(true);
      expect(pl.cloudCoverUrl).toBe('http://cover');
      expect(pl.songPaths).toEqual(['C:/Music/a.mp3']);
      expect(env.extraSongs).toHaveLength(1);
    });

    it(`[${mode}] create_playlist 按 cloudId 命中既有歌单时走合并而非重复建单`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      const existing = env.addPlaylist({
        id: 'pl-1', name: '已有', songPaths: ['C:/Music/old.mp3'], cloudId: 'c-1',
      });
      const ops: SyncOp[] = [{
        type: 'create_playlist',
        playlist: {
          id: 'pl-1', name: '云端歌单', cloudId: 'c-1',
          songs: [{ path: 'C:/Music/new.mp3', title: 'New', artist: 'A' } as any],
        },
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(env.created).toHaveLength(0);
      expect(outcome.mergedPlaylists).toBe(1);
      const write = env.writes.find(w => w.id === 'pl-1');
      expect(write?.next.songPaths).toEqual(['C:/Music/old.mp3', 'C:/Music/new.mp3']);
      expect(existing.isCloud).toBe(true);
    });

    it(`[${mode}] create_playlist 在 cloudId 缺失时按本地 id 兜底匹配`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [] });
      const ops: SyncOp[] = [{
        type: 'create_playlist',
        playlist: { id: 'pl-1', name: '云端歌单', cloudId: 'c-1', songs: [] },
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(env.created).toHaveLength(0);
      expect(outcome.mergedPlaylists).toBe(1);
      expect(env.writes[0]?.next.meta.cloudId).toBe('c-1');
    });

    it(`[${mode}] add_songs 只追加本地没有的歌曲并按 path 去重`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({
        id: 'pl-1', name: '已有', songPaths: ['C:/Music/a.mp3'],
        songs: [song('C:/Music/a.mp3', 'Song A', 'Artist')],
        cloudId: 'c-1',
      });
      const ops: SyncOp[] = [{
        type: 'add_songs', cloudId: 'c-1',
        songs: [
          { path: 'C:/Music/a.mp3', title: 'Song A', artist: 'Artist' } as any,
          { path: 'C:/Music/b.mp3', title: 'Song B', artist: 'Artist' } as any,
        ],
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(outcome.addedSongs).toBe(1);
      expect(env.writes[0]?.next.songPaths).toEqual(['C:/Music/a.mp3', 'C:/Music/b.mp3']);
      expect(env.writes[0]?.next.songs).toHaveLength(2);
    });

    it(`[${mode}] add_songs 过滤 cloudKeep 与 pendingDeleted 中的歌曲`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [], cloudId: 'c-1' });
      env.keptByCloud.set('c-1', new Set(['keep://1']));
      env.pendingByCloud.set('c-1', new Set(['pending://1']));
      const ops: SyncOp[] = [{
        type: 'add_songs', cloudId: 'c-1',
        songs: [
          { path: 'keep://1' } as any,
          { path: 'pending://1' } as any,
          { path: 'lx://ok/1' } as any,
        ],
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(env.writes[0]?.next.songPaths).toEqual(['lx://ok/1']);
      expect(outcome.addedSongs).toBe(1);
    });

    it(`[${mode}] add_songs 无命中歌单时跳过`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      const ops: SyncOp[] = [{
        type: 'add_songs', cloudId: 'missing',
        songs: [{ path: 'lx://x/1' } as any],
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(outcome.mergedPlaylists).toBe(0);
      expect(env.writes).toHaveLength(0);
    });

    it(`[${mode}] add_songs 在 cloudId 未命中时按 id 字段兜底匹配`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [] });
      const ops: SyncOp[] = [{
        type: 'add_songs', cloudId: 'c-1', id: 'pl-1',
        songs: [{ path: 'lx://ok/1' } as any],
      }];

      const outcome = await applySyncOps(ops, env.target);

      expect(env.writes).toHaveLength(1);
      expect(outcome.addedSongs).toBe(1);
    });

    it(`[${mode}] id 兜底命中时回写 cloudId，已有一致 cloudId 时不重复写`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [] });
      const ops: SyncOp[] = [{ type: 'add_songs', cloudId: 'c-1', id: 'pl-1', songs: [] }];

      await applySyncOps(ops, env.target);

      expect(env.writes[0]?.next.meta.cloudId).toBe('c-1');

      const env2 = createFakeTarget();
      env2.addPlaylist({ id: 'pl-2', name: '已有', songPaths: ['a'], cloudId: 'c-9' });
      await applySyncOps(
        [{ type: 'add_songs', cloudId: 'c-9', songs: [] }],
        env2.target,
      );
      // Core 路径无变化时不产生写回（TS 路径总会 writePlaylist），两者
      // 最终状态等价：命中既有一致 cloudId 时 meta 均为空 patch。
      expect(env2.writes[0]?.next.meta ?? {}).toEqual({});
    });

    it(`[${mode}] remove_songs 过滤墓碑路径（songPaths 与 songs 元数据同步清理）`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({
        id: 'pl-1', name: '已有', songPaths: ['a', 'b', 'c'], cloudId: 'c-1',
        songs: [song('a', 'A', 'x'), song('b', 'B', 'x'), song('c', 'C', 'x')],
      });
      const ops: SyncOp[] = [{ type: 'remove_songs', cloudId: 'c-1', paths: ['a', 'c'] }];

      const outcome = await applySyncOps(ops, env.target);

      expect(outcome.removedSongs).toBe(2);
      expect(env.writes[0]?.next.songPaths).toEqual(['b']);
      expect(env.writes[0]?.next.songs?.map(s => s.path)).toEqual(['b']);
    });

    it(`[${mode}] update_playlist_meta 只应用 patch 中出现的字段`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      const existing = env.addPlaylist({
        id: 'pl-1', name: '已有', songPaths: ['a'], cloudId: 'c-1',
        cloudCoverUrl: 'http://old', sourcePluginId: 'p1',
      });
      const ops: SyncOp[] = [{
        type: 'update_playlist_meta', cloudId: 'c-1',
        cloudCoverUrl: 'http://new', sourceUrl: 'http://s',
      }];

      await applySyncOps(ops, env.target);

      expect(existing.cloudCoverUrl).toBe('http://new');
      expect(existing.sourceUrl).toBe('http://s');
      expect(existing.sourcePluginId).toBe('p1');
      expect(env.writes[0]?.next.songPaths).toEqual(['a']);
    });

    it(`[${mode}] 混合 ops 顺序应用且相互独立`, async () => {
      installMock(mode);
      const env = createFakeTarget();
      env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: ['old'], cloudId: 'c-1' });
      const ops: SyncOp[] = [
        { type: 'update_playlist_meta', cloudId: 'c-1', cloudCoverUrl: 'http://cover' },
        { type: 'add_songs', cloudId: 'c-1', songs: [{ path: 'lx://1' } as any] },
        { type: 'remove_songs', cloudId: 'c-1', paths: ['old'] },
        { type: 'create_playlist', playlist: { id: 'pl-2', name: '新歌单', cloudId: 'c-2', songs: [] } },
      ];

      const outcome = await applySyncOps(ops, env.target);

      expect(outcome.mergedPlaylists).toBe(1);
      expect(outcome.createdPlaylists).toBe(1);
      expect(outcome.removedSongs).toBe(1);
      expect(env.byId.get('pl-1')?.songPaths).toEqual(['lx://1']);
      expect(env.byId.get('pl-1')?.cloudCoverUrl).toBe('http://cover');
      expect(env.byId.get('pl-2')?.isCloud).toBe(true);
    });
  }

  it('Core 可用：确实发起 apply_sync_ops IPC', async () => {
    installCoreForwardingMock();
    const env = createFakeTarget();
    env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [], cloudId: 'c-1' });
    const ops: SyncOp[] = [{ type: 'add_songs', cloudId: 'c-1', songs: [{ path: 'lx://x/1' } as any] }];

    await applySyncOps(ops, env.target);

    expect(invokeMock).toHaveBeenCalledTimes(1);
    const [cmd, args] = invokeMock.mock.calls[0];
    expect(cmd).toBe('apply_sync_ops');
    const state = JSON.parse(args.stateJson);
    expect(state.playlists).toHaveLength(1);
    expect(Array.isArray(JSON.parse(args.opsJson))).toBe(true);
  });

  it('Core 不可用：不发起 IPC，走 TS 实现', async () => {
    installCoreUnavailableMock();
    const env = createFakeTarget();
    env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [], cloudId: 'c-1' });
    const ops: SyncOp[] = [{ type: 'add_songs', cloudId: 'c-1', songs: [{ path: 'lx://x/1' } as any] }];

    const outcome = await applySyncOps(ops, env.target);

    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(outcome.addedSongs).toBe(1);
    expect(env.writes[0]?.next.songPaths).toEqual(['lx://x/1']);
  });

  it('快照钩子缺省：直接走 TS 实现，不发起 IPC', async () => {
    installCoreForwardingMock();
    const env = createFakeTarget();
    env.addPlaylist({ id: 'pl-1', name: '已有', songPaths: [], cloudId: 'c-1' });
    const bareTarget: SyncOpsTarget = {
      matchIndex: env.target.matchIndex,
      findByCloudId: env.target.findByCloudId,
      findById: env.target.findById,
      isSongKept: env.target.isSongKept,
      isSongPendingDeleted: env.target.isSongPendingDeleted,
      createPlaylist: env.target.createPlaylist,
      writePlaylist: env.target.writePlaylist,
      setExtraSongs: env.target.setExtraSongs,
    };
    const ops: SyncOp[] = [{ type: 'add_songs', cloudId: 'c-1', songs: [{ path: 'lx://x/1' } as any] }];

    const outcome = await applySyncOps(ops, bareTarget);

    expect(invokeMock).not.toHaveBeenCalled();
    expect(outcome.addedSongs).toBe(1);
    expect(env.writes[0]?.next.songPaths).toEqual(['lx://x/1']);
  });
});
