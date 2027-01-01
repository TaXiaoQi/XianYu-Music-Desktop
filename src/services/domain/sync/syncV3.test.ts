import { describe, expect, it, vi } from 'vitest';
import type { Song } from '../../../types';
import {
  favoriteRecordId,
  playlistSongRecordId,
  settingsLocalWins,
  subscriptionRecordId,
  SyncV3Engine,
  type SyncV3Domain,
  type SyncV3DomainAdapter,
  type SyncV3Mutation,
  type SyncV3Record,
  type SyncV3Storage,
  type SyncV3Transport,
} from './syncV3Client';
import { playlistSongTombstoneVictim } from './syncV3Playlists';
import { signedRequest } from '../../auth/authService';

vi.mock('../../auth/authService', () => ({
  signedRequest: vi.fn(async () => ({ ok: true })),
}));

function memoryStorage(initial?: Record<string, string>): SyncV3Storage & { dump(): Record<string, string> } {
  const data = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    dump: () => Object.fromEntries(data.entries()),
  };
}

interface FakeServer {
  records: Record<SyncV3Domain, Record<string, SyncV3Record>>;
  pushBodies: Array<Record<string, unknown>>;
  pullBodies: Array<Record<string, unknown>>;
  failNextMutation?: (mutation: { id: string; base_rev: number }) => boolean;
  seq: number;
}

function createFakeServer(): { transport: SyncV3Transport; server: FakeServer } {
  const server: FakeServer = {
    records: {
      favorites: {}, playlists: {}, playlist_songs: {}, plugins: {},
      subscriptions: {}, settings: {}, history: {}, cloud_creds: {},
    },
    pushBodies: [],
    pullBodies: [],
    seq: 0,
    failNextMutation: undefined,
  };
  const transport: SyncV3Transport = {
    manifest: vi.fn(async () => {
      const domains: Record<string, { seq: number; count: number }> = {};
      for (const [domain, records] of Object.entries(server.records)) {
        const list = Object.values(records);
        domains[domain] = { seq: list.reduce((max, item) => Math.max(max, item.seq), 0), count: list.length };
      }
      return { domains, server_time_ms: Date.now() };
    }),
    pull: vi.fn(async (body: Record<string, unknown>) => {
      server.pullBodies.push(body);
      const cursors = body.cursors as Record<string, number>;
      const limit = typeof body.limit === 'number' ? body.limit : 500;
      const all: SyncV3Record[] = [];
      for (const [domain, cursor] of Object.entries(cursors)) {
        const list = Object.values(server.records[domain as SyncV3Domain] ?? {})
          .filter((record) => record.seq > cursor)
          .sort((a, b) => a.seq - b.seq);
        all.push(...list);
      }
      all.sort((a, b) => a.seq - b.seq);
      const page = all.slice(0, limit);
      const next: Record<string, number> = { ...cursors };
      for (const record of page) next[record.domain] = Math.max(next[record.domain] ?? 0, record.seq);
      return { records: page, next_cursors: next, has_more: all.length > limit };
    }),
    push: vi.fn(async (body: Record<string, unknown>) => {
      server.pushBodies.push(body);
      const mutations = body.mutations as Array<{
        mutation_id: string; domain: SyncV3Domain; id: string;
        op: 'upsert' | 'delete'; base_rev: number; payload: unknown;
      }>;
      const results = [];
      for (const mutation of mutations) {
        const existing = server.records[mutation.domain][mutation.id];
        const currentRev = existing?.rev ?? 0;
        if (server.failNextMutation?.(mutation) || currentRev !== mutation.base_rev) {
          const latest = server.records[mutation.domain][mutation.id] ?? existing;
          results.push({
            mutation_id: mutation.mutation_id,
            status: 'conflict',
            current: latest
              ? { rev: latest.rev, deleted: latest.deleted, payload: latest.payload }
              : { rev: 0, deleted: true, payload: null },
          });
          continue;
        }
        server.seq++;
        const rev = currentRev + 1;
        server.records[mutation.domain][mutation.id] = {
          domain: mutation.domain, record_id: mutation.id, seq: server.seq, rev,
          deleted: mutation.op === 'delete', payload: mutation.payload,
        };
        results.push({ mutation_id: mutation.mutation_id, status: 'applied', rev, seq: server.seq });
      }
      return { results };
    }),
  };
  return { transport, server };
}

function simpleAdapter(
  domain: SyncV3Domain,
  local: Record<string, unknown>,
  options?: { syncDeletes?: boolean; onApply?: (records: SyncV3Record[]) => void },
): SyncV3DomainAdapter {
  return {
    domain,
    syncDeletes: options?.syncDeletes,
    async collect() { return local; },
    async apply(records) { options?.onApply?.(records); },
  };
}

function adapterMap(adapters: SyncV3DomainAdapter[]): Partial<Record<SyncV3Domain, SyncV3DomainAdapter>> {
  return Object.fromEntries(adapters.map((adapter) => [adapter.domain, adapter])) as Partial<Record<SyncV3Domain, SyncV3DomainAdapter>>;
}

function seededServer(): { transport: SyncV3Transport; server: FakeServer } {
  const fake = createFakeServer();
  let seq = 1;
  const put = (domain: SyncV3Domain, id: string, payload: unknown) => {
    fake.server.records[domain][id] = {
      domain, record_id: id, seq: seq, rev: 1, deleted: false, payload,
    };
    seq++;
  };
  put('favorites', favoriteRecordId({ path: 'lx://wy/1' }), { title: 'Cloud' });
  put('playlists', 'pl_cloud', { id: 'remote-pl', cloudId: 'pl_cloud', name: '云端歌单' });
  fake.server.seq = seq - 1;
  return fake;
}

describe('Sync V3 record contract', () => {
  it('favorite record_id: 在线用 path md5，本地用 title|artist|local，空标题/歌手回退 path', () => {
    expect(favoriteRecordId({ path: 'lx://wy/1', title: 'x', artist: 'y' })).toMatch(/^fav_[0-9a-f]{32}$/);
    expect(favoriteRecordId({ path: 'C:\\a.mp3', title: ' 歌 ', artist: ' 手 ' }))
      .toBe(favoriteRecordId({ path: 'D:\\b.flac', title: ' 歌 ', artist: ' 手 ' }));
    expect(favoriteRecordId({ path: 'C:\\a.mp3', title: '', artist: '' }))
      .toBe(favoriteRecordId({ path: 'C:\\a.mp3' }));
  });

  it('subscription / playlist_songs record_id 与长度限制', () => {
    expect(subscriptionRecordId('https://x/a.js')).toMatch(/^sub_[0-9a-f]{32}$/);
    expect(playlistSongRecordId('p'.repeat(120), 'f'.repeat(80))).toHaveLength(191);
    expect(playlistSongRecordId('pl', 'abc')).toBe('ps:pl:abc');
  });

  it('settings LWW: 毫秒大者胜，相等时 deviceId 字典序大者胜', () => {
    expect(settingsLocalWins(2, 1, 'a', 'z')).toBe(true);
    expect(settingsLocalWins(1, 2, 'z', 'a')).toBe(false);
    expect(settingsLocalWins(5, 5, 'b', 'a')).toBe(true);
    expect(settingsLocalWins(5, 5, 'a', 'b')).toBe(false);
  });
});

describe('SyncV3Engine', () => {
  it('首次同步全量拉取并把远端记录交给适配器，游标/rev 持久化', async () => {
    const { transport, server } = seededServer();
    const storage = memoryStorage();
    const applied: SyncV3Record[] = [];
    const localRecords: Record<string, unknown> = {};
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    const result = await engine.syncDomains(
      ['favorites', 'playlists'],
      adapterMap([
        {
          domain: 'favorites',
          async collect() { return localRecords; },
          async apply(records) {
            applied.push(...records);
            for (const record of records) localRecords[record.record_id] = record.payload;
          },
        },
        {
          domain: 'playlists',
          async collect() { return localRecords; },
          async apply(records) {
            applied.push(...records);
            for (const record of records) localRecords[record.record_id] = record.payload;
          },
        },
      ]),
      { mode: 'pull' },
    );
    expect(result.pulled).toBe(2);
    expect(applied.map((record) => record.record_id).sort()).toEqual([
      favoriteRecordId({ path: 'lx://wy/1' }), 'pl_cloud',
    ].sort());
    expect(engine.cursor.favorites).toBe(1);
    expect(engine.cursor.playlists).toBe(2);
    expect(engine.getBaseline('playlists').pl_cloud).toEqual({
      deleted: false, payload: { id: 'remote-pl', cloudId: 'pl_cloud', name: '云端歌单' },
    });
    const reloaded = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    expect(reloaded.cursor).toEqual(engine.cursor);
    expect(server.pullBodies[0]).toMatchObject({ user_id: 'u1', cursors: { favorites: 0, playlists: 0 } });
  });

  it('manifest 显示没有新记录时不发 pull，首次本地数据仍可上传', async () => {
    const { transport, server } = createFakeServer();
    const storage = memoryStorage();
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    const local = { fav_1: { title: 'new' } };
    const result = await engine.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', local)]), {});
    expect(server.pullBodies).toHaveLength(0);
    expect(result.pushed).toBe(1);
    expect(server.records.favorites.fav_1.payload).toEqual({ title: 'new' });
    expect(engine.getBaseline('favorites').fav_1).toEqual({ deleted: false, payload: { title: 'new' } });
  });

  it('本地变更 diff 生成 upsert，本地删除基线记录生成 delete tombstone', async () => {
    const { transport, server } = createFakeServer();
    const storage = memoryStorage();
    const local: Record<string, unknown> = { a: { v: 1 }, b: { v: 2 } };
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    const adapter = simpleAdapter('settings', local, { syncDeletes: true });
    await engine.syncDomains(['settings'], adapterMap([adapter]), {});
    expect(server.records.settings.a.deleted).toBe(false);

    local.a = { v: 3 };
    delete local.b;
    local.c = { v: 4 };
    const result = await engine.syncDomains(['settings'], adapterMap([adapter]), {});
    expect(result.pushed).toBe(3);
    expect(server.records.settings.a.payload).toEqual({ v: 3 });
    expect(server.records.settings.b.deleted).toBe(true);
    expect(server.records.settings.c.payload).toEqual({ v: 4 });
    expect(server.pushBodies.every((body) => (body.mutations as unknown[]).length <= 50)).toBe(true);
  });

  it('push 按 <=50 分批且换批无重复', async () => {
    const { transport, server } = createFakeServer();
    const storage = memoryStorage();
    const local: Record<string, unknown> = {};
    for (let i = 0; i < 123; i++) local[`id_${i}`] = { i };
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    await engine.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', local)]), {});
    expect(server.pushBodies.map((body) => (body.mutations as unknown[]).length)).toEqual([50, 50, 23]);
    const ids = server.pushBodies.flatMap((body) =>
      (body.mutations as Array<{ id: string }>).map((mutation) => mutation.id));
    expect(new Set(ids).size).toBe(123);
  });

  it('pull 分页到 has_more=false，并逐页推进游标不重复拉取', async () => {
    const { transport, server } = createFakeServer();
    const storage = memoryStorage();
    for (let i = 0; i < 5; i++) {
      server.seq++;
      server.records.favorites[`f${i}`] = {
        domain: 'favorites', record_id: `f${i}`, seq: server.seq, rev: 1, deleted: false, payload: { i },
      };
    }
    const seen: string[] = [];
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    const result = await engine.syncDomains(
      ['favorites'],
      adapterMap([simpleAdapter('favorites', {}, { onApply: (records) => seen.push(...records.map((r) => r.record_id)) })]),
      { mode: 'pull', limit: 2 },
    );
    expect(seen).toEqual(['f0', 'f1', 'f2', 'f3', 'f4']);
    expect(result.pulled).toBe(5);
    expect(server.pullBodies).toHaveLength(3);
    expect(server.pullBodies.map((body) => (body.cursors as Record<string, number>).favorites)).toEqual([0, 2, 4]);
    expect(engine.cursor.favorites).toBe(5);
  });

  it('conflict 时保留本地 payload、rebase base_rev 并立即重试生效', async () => {
    const { transport, server } = createFakeServer();
    const storage = memoryStorage();
    let conflicted = 0;
    server.failNextMutation = (mutation) => {
      if (mutation.id === 'fav_1' && mutation.base_rev === 0 && conflicted === 0) {
        conflicted++;
        server.seq++;
        server.records.favorites.fav_1 = {
          domain: 'favorites', record_id: 'fav_1', seq: server.seq, rev: 4,
          deleted: false, payload: { title: 'remote' },
        };
        return true;
      }
      return false;
    };
    const engine = new SyncV3Engine({
      userId: 'u1', deviceId: 'd1', transport, storage,
      onConflict: () => { conflicted += 10; },
    });
    const local = { fav_1: { title: 'local' } };
    const result = await engine.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', local)]), {});
    expect(result.conflicts).toBe(1);
    expect(conflicted).toBeGreaterThanOrEqual(11);
    const secondBatch = server.pushBodies[1].mutations as SyncV3Mutation[];
    expect(secondBatch[0].base_rev).toBe(4);
    expect(secondBatch[0].payload).toEqual({ title: 'local' });
    expect(secondBatch[0].mutation_id).not.toBe((server.pushBodies[0].mutations as SyncV3Mutation[])[0].mutation_id);
    expect(server.records.favorites.fav_1.payload).toEqual({ title: 'local' });
    expect(engine.outbox).toHaveLength(0);
  });

  it('幂等：同一状态重复 sync 不发重复写，持久化后重建引擎也不重复', async () => {
    const { transport, server } = createFakeServer();
    const storage = memoryStorage();
    const local = { a: { v: 1 } };
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    await engine.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', local)]), {});
    expect(server.pushBodies).toHaveLength(1);
    await engine.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', local)]), {});
    expect(server.pushBodies).toHaveLength(1);
    const reloaded = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    await reloaded.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', local)]), {});
    expect(server.pushBodies).toHaveLength(1);
    expect(server.records.favorites.a.rev).toBe(1);
  });

  it('状态 JSON 损坏/非法字段安全回落为空状态，不崩溃', async () => {
    const { transport } = createFakeServer();
    const broken = memoryStorage({ xianyu_sync_v3_state_u1: '{bad json' });
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage: broken });
    expect(engine.cursor).toEqual({});
    expect(engine.outbox).toEqual([]);
    expect(engine.baselines).toEqual({});
    await engine.syncDomains(['favorites'], adapterMap([simpleAdapter('favorites', {})]), { mode: 'pull' });

    const partial = memoryStorage({
      xianyu_sync_v3_state_u1: JSON.stringify({
        version: 1, cursors: { favorites: 'x', bogus: 3 },
        recordRevs: { favorites: { a: -1, b: 2 } },
        outbox: [{ mutation_id: 'x', domain: 'nope', id: 'a', op: 'upsert', base_rev: 0 }],
        baselines: { favorites: { a: { deleted: 'no' }, b: 'bad' } },
      }),
    });
    const safe = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage: partial });
    expect(safe.cursor).toEqual({});
    expect(safe.outbox).toEqual([]);
    expect(safe.getBaseline('favorites')).toEqual({ a: { deleted: false } });
  });

  it('远端 tombstone 只删除精确 record_id 对应项，不误删本地新增记录', async () => {
    const { transport } = createFakeServer();
    const storage = memoryStorage();
    const local: Record<string, unknown> = { old: { v: 1 }, newLocal: { v: 2 } };
    const deleted: string[] = [];
    const adapter: SyncV3DomainAdapter = {
      domain: 'favorites',
      async collect() { return local; },
      async apply(records) {
        for (const record of records) {
          if (record.deleted) {
            deleted.push(record.record_id);
            delete local[record.record_id];
          }
        }
      },
    };
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    await engine.syncDomains(['favorites'], adapterMap([adapter]), { mode: 'push' });
    // 模拟远端其他端删除 old：加入 tombstone 记录（seq 新于本地游标）
    await engine.syncDomains(['favorites'], adapterMap([adapter]), { mode: 'pull' });
    const remoteTombstone: SyncV3Record = {
      domain: 'favorites', record_id: 'old', seq: 99, rev: 2, deleted: true, payload: null,
    };
    const pullTransport: SyncV3Transport = {
      ...transport,
      manifest: async () => ({ domains: { favorites: { seq: 99, count: 2 } }, server_time_ms: 1 }),
      pull: async () => ({ records: [remoteTombstone], next_cursors: { favorites: 99 }, has_more: false }),
    };
    const remoteEngine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport: pullTransport, storage });
    await remoteEngine.syncDomains(['favorites'], adapterMap([adapter]), { mode: 'pull' });
    expect(deleted).toEqual(['old']);
    expect(local).toEqual({ newLocal: { v: 2 } });
  });

  it('playlist_songs tombstone 只移除目标 songHash，保留本地未同步新歌', async () => {
    const makeSong = (path: string): Song => ({
      name: path, title: path, path, artist: 'a', album: 'b',
      artist_names: ['a'], effective_artist_names: ['a'], album_artist: 'a', album_key: 'b-a',
      is_various_artists_album: false, collapse_artist_credits: false, duration: 1,
    });
    const songs = [makeSong('s1'), makeSong('s2'), makeSong('localNew')];
    const hashes = ['hash-s1', 'hash-s2', 'hash-new'];
    expect(playlistSongTombstoneVictim(songs, hashes, 'hash-s1')?.path).toBe('s1');
    expect(playlistSongTombstoneVictim(songs, hashes, 'hash-new')?.path).toBe('localNew');
    expect(playlistSongTombstoneVictim(songs, hashes, 'missing')).toBeNull();
  });

  it('overwriteUpload 强制推送本地记录（冲突保留本地）并调 sync_v3_delete_missing 清理云端多余项', async () => {
    const { transport, server } = seededServer();
    const local: Record<string, unknown> = { fav_local: { title: '本地歌' } };
    let injectedConflict = false;
    server.failNextMutation = (mutation) => {
      if (!injectedConflict && mutation.id === 'fav_local') {
        injectedConflict = true;
        server.seq++;
        server.records.favorites.fav_local = {
          domain: 'favorites', record_id: 'fav_local', seq: server.seq, rev: 3,
          deleted: false, payload: { title: '并发云端值' },
        };
        return true;
      }
      return false;
    };
    const deleteMissing = vi.fn(async (body: Record<string, unknown>) => {
      const keep = new Set(body.keep_ids as string[]);
      for (const [id, record] of Object.entries(server.records.favorites)) {
        if (!keep.has(id)) {
          server.seq++;
          server.records.favorites[id] = { ...record, deleted: true, seq: server.seq, rev: record.rev + 1 };
        }
      }
      return { ok: true };
    });
    const adapter: SyncV3DomainAdapter = {
      domain: 'favorites',
      async collect() { return { ...local }; },
      async apply() { /* 覆盖上传不回放本地 pull */ },
    };
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport: { ...transport, deleteMissing }, storage: memoryStorage() });
    const result = await engine.overwriteUpload(['favorites'], adapterMap([adapter]));
    expect(result.pushed).toBeGreaterThanOrEqual(1);
    expect(server.records.favorites.fav_local).toMatchObject({ deleted: false, payload: { title: '本地歌' } });
    expect(server.records.favorites.fav_local.rev).toBe(4);
    expect(deleteMissing).toHaveBeenCalledTimes(1);
    expect(deleteMissing).toHaveBeenCalledWith({ user_id: 'u1', domain: 'favorites', keep_ids: ['fav_local'] });
    expect(server.records.favorites[ favoriteRecordId({ path: 'lx://wy/1' }) ].deleted).toBe(true);
    expect(Object.keys(engine.getBaseline('favorites'))).toEqual(['fav_local']);
    expect(engine.outbox).toHaveLength(0);
  });

  it('overwriteUpload 在 transport 未提供 deleteMissing 时回退 signedRequest(sync_v3_delete_missing)', async () => {
    vi.mocked(signedRequest).mockClear();
    const { transport } = createFakeServer();
    const engine = new SyncV3Engine({
      userId: 'u1', deviceId: 'd1', transport, storage: memoryStorage(),
    });
    await engine.overwriteUpload(['favorites'], adapterMap([simpleAdapter('favorites', { a: { v: 1 } })]));
    expect(signedRequest).toHaveBeenCalledWith(
      'sync_v3_delete_missing',
      { user_id: 'u1', domain: 'favorites', keep_ids: ['a'] },
      expect.objectContaining({ fetchTimeoutMs: expect.any(Number) }),
    );
  });

  it('overwriteDownload 游标清零分页拉全量，并清理本地多余残留与墓碑项', async () => {
    const { transport, server } = seededServer();
    const keepId = favoriteRecordId({ path: 'lx://wy/1' });
    server.seq++;
    server.records.favorites.deleted_remote = {
      domain: 'favorites', record_id: 'deleted_remote', seq: server.seq, rev: 2, deleted: true, payload: null,
    };
    const local: Record<string, unknown> = {
      stale_local: { title: '本地残留' },
      deleted_remote: { title: '云端已删残留' },
      [keepId]: { title: '旧标题' },
    };
    const appliedOverwrites: string[][] = [];
    const adapter: SyncV3DomainAdapter = {
      domain: 'favorites',
      async collect() { return { ...local }; },
      async apply(records) { for (const r of records) local[r.record_id] = r.payload; },
      async applyOverwrite(records) {
        appliedOverwrites.push(records.map((r) => r.record_id));
        for (const r of records) {
          if (r.deleted) delete local[r.record_id];
          else local[r.record_id] = r.payload;
        }
      },
      async pruneMissing(activeIds) {
        for (const id of Object.keys(local)) if (!activeIds.has(id)) delete local[id];
      },
    };
    const storage = memoryStorage({
      xianyu_sync_v3_state_u1: JSON.stringify({
        version: 1,
        cursors: { favorites: 99 },
        recordRevs: { favorites: { stale_local: 1 } },
        outbox: [{ mutation_id: 'm1', domain: 'favorites', id: 'stale_local', op: 'upsert', base_rev: 1, payload: { title: '本地残留' } }],
        baselines: { favorites: { stale_local: { deleted: false, payload: { title: '本地残留' } } } },
      }),
    });
    const engine = new SyncV3Engine({ userId: 'u1', deviceId: 'd1', transport, storage });
    const result = await engine.overwriteDownload(['favorites'], adapterMap([adapter]));
    expect(result.pulled).toBe(2);
    expect(appliedOverwrites.length).toBeGreaterThan(0);
    expect(server.pullBodies[0]).toMatchObject({ user_id: 'u1', cursors: { favorites: 0 } });
    expect(local).toEqual({ [keepId]: { title: 'Cloud' } });
    expect(engine.outbox).toHaveLength(0);
    expect(Object.keys(engine.getBaseline('favorites'))).toEqual([keepId]);
    expect(engine.cursor.favorites).toBe(server.records.favorites.deleted_remote.seq);
  });
});
