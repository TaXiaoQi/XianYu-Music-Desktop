import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecommendAlgorithm } from './dailyRecommendTypes';

const signedRequestMock = vi.fn();
const pluginSearchMock = vi.fn();
const getStoredPluginsMock = vi.fn();
const canPlayMusicMock = vi.fn(async () => true);
const pluginGetMusicInfoMock = vi.fn(async () => ({ url: 'https://example.com/a.mp3' }));
const lxSearchMock = vi.fn(async () => ({ list: [] }));

const cloudMocks = vi.hoisted(() => ({
  providers: [] as Array<Record<string, unknown>>,
  accountsFor: vi.fn(),
  pathsFor: vi.fn(),
  parseFileName: vi.fn(),
}));

vi.mock('../auth/authService', () => ({
  getStoredAuth: () => ({ user: { ciyuanxi_id: 'ciyuan-user-1' } }),
  signedRequest: (...args: unknown[]) => signedRequestMock(...args),
}));

vi.mock('./pluginEngine', () => ({
  getStoredPlugins: (...args: unknown[]) => getStoredPluginsMock(...args),
  pluginSearch: (...args: unknown[]) => pluginSearchMock(...args),
  canPlayMusic: (..._args: unknown[]) => canPlayMusicMock(),
  pluginGetMusicInfo: (..._args: unknown[]) => pluginGetMusicInfoMock(),
}));

vi.mock('../tauri/recommendRulesApi', () => ({
  recommendRulesApi: {
    extractReleaseTsBatch: vi.fn(async (items: Array<Record<string, unknown>>) =>
      items.map((it) => {
        const v = (it.publishTime ?? it.releaseDate ?? it.year);
        if (typeof v === 'number') return v > 100_000_000_000 ? Math.floor(v / 1000) : (v >= 1900 && v <= 2100 ? Math.floor(Date.UTC(v, 0, 1) / 1000) : v);
        if (typeof v === 'string') return Math.floor(Date.parse(v) / 1000) || 0;
        return 0;
      })),
    pickGuessMatchIndex: vi.fn(async () => -1),
  },
}));

vi.mock('./lxMusicSdkSearch', () => ({
  lxSearch: (..._args: unknown[]) => lxSearchMock(),
}));

vi.mock('../cloud/cloudRegistry', () => ({
  cloudProviders: cloudMocks.providers,
}));

vi.mock('../cloud/cloudCredentialsStore', () => ({
  CloudCredentialsStore: {
    instance: {
      accountsFor: (...args: unknown[]) => cloudMocks.accountsFor(...args),
    },
  },
}));

vi.mock('../cloud/cloudFolderSelectionStore', () => ({
  CloudFolderSelectionStore: {
    instance: {
      pathsFor: (...args: unknown[]) => cloudMocks.pathsFor(...args),
    },
  },
}));

vi.mock('../cloud/cloudFilename', () => ({
  parseCloudFileNameCoreFirst: (...args: unknown[]) => cloudMocks.parseFileName(...args),
}));

import * as core from './dailyRecommendCore';

const algorithm: DailyRecommendAlgorithm = {
  version: 1,
  date: '2026-12-28',
  daily_seed: 12345,
  target_count: 2,
  profile: { top_artists: [], top_songs: [], total_plays: 0, active_days: 0 },
  strategies: [
    { id: 'st-1', type: 'artist_search', weight: 0.8, queries: ['歌手甲'], reason: '喜欢歌手甲' },
  ],
  exclusions: { match_mode: 'exact', songs: [{ title: '被排除歌', artist: '歌手甲' }] },
  shuffle: { algorithm: 'seed', seed: 12345 },
};

const songA = {
  id: 'a', title: '歌A', artist: '歌手甲', album: '专辑A', coverUrl: 'coverA',
  duration: 180_000, platform: 'wy', platformId: 'pid-a', pluginId: 'mf1',
};
const songB = {
  id: 'b', title: '歌B', artist: '歌手乙', album: '专辑B', coverUrl: 'coverB',
  duration: 200_000, platform: 'wy', platformId: 'pid-b', pluginId: 'mf1',
};

describe('dailyRecommend server-scored pipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    core._aliveProbes.clear();
    cloudMocks.providers.length = 0;
    getStoredPluginsMock.mockReturnValue([
      { id: 'mf1', name: '测试插件', format: 'musicfree', enabled: true, sortOrder: 0 },
    ]);
    canPlayMusicMock.mockResolvedValue(true);
    lxSearchMock.mockResolvedValue({ list: [] });
    cloudMocks.accountsFor.mockResolvedValue([]);
    cloudMocks.pathsFor.mockResolvedValue([]);
    cloudMocks.parseFileName.mockImplementation(async (name: string) => ({
      title: String(name).replace(/\.mp3$/, ''),
      artist: '歌手甲',
    }));
    pluginSearchMock.mockImplementation(async (_plugin: unknown, _q: string, _page: number, limit: number) => {
      if (limit === 1) return [songA];
      return [
        songA,
        { ...songB, title: '' },
        { ...songB, title: '太短', id: 'short', duration: 10_000 },
        songB,
      ];
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('removes legacy local scoring/shuffle exports', () => {
    expect('mulberry32' in core).toBe(false);
    expect('executeDailyRecommend' in core).toBe(false);
  });

  it('collects candidates and restores DailyRecommendItem strictly in server score order', async () => {
    signedRequestMock.mockImplementation(async (action: string, body: Record<string, unknown>) => {
      expect(action).toBe('score_daily_recommend');
      expect(body.include_pool).toBe(false);
      expect(body.limit).toBe(2);
      expect(body.ciyuanxi_id).toBe('ciyuan-user-1');
      const candidates = body.candidates as Array<Record<string, unknown>>;
      expect(candidates).toHaveLength(2);
      expect(candidates[0]).toMatchObject({
        song_name: '歌A', singer: '歌手甲', source_id: 'pid-a', strategy_id: 'st-1', weight: 0.8, duration_ms: 180_000,
      });
      // 服务端返回乱序（歌B 在前），客户端不得重排
      return {
        items: [
          { song_name: '歌B', singer: '歌手乙', source_id: 'pid-b', strategy_id: 'st-1' },
          { song_name: '歌A', singer: '歌手甲', source_id: 'pid-a', strategy_id: 'st-1' },
        ],
      };
    });

    const collected = await core.collectDailyRecommendCandidates(algorithm, []);
    expect(collected.candidates).toHaveLength(2);
    expect(collected.items).toHaveLength(2);

    const items = await core.scoreDailyRecommendCandidates(algorithm, collected);
    expect(items.map(i => i.song.id)).toEqual(['b', 'a']);
    expect(items[0].pluginName).toBe('测试插件');
    expect(items[0].strategyId).toBe('st-1');
  });

  it('returns empty list when candidates or server items are empty without local fallback scoring', async () => {
    const empty = await core.scoreDailyRecommendCandidates(algorithm, { candidates: [], items: [] });
    expect(empty).toEqual([]);
    expect(signedRequestMock).not.toHaveBeenCalled();

    signedRequestMock.mockResolvedValueOnce({ items: [] });
    const collected = await core.collectDailyRecommendCandidates(algorithm, []);
    const res = await core.scoreDailyRecommendCandidates(algorithm, collected);
    expect(res).toEqual([]);
  });

  it('skips preflight probes in main collection and treats search success as availability', async () => {
    const collected = await core.collectDailyRecommendCandidates(algorithm, []);

    expect(collected.candidates).toHaveLength(2);
    expect(canPlayMusicMock).not.toHaveBeenCalled();
    expect(pluginGetMusicInfoMock).not.toHaveBeenCalled();
    expect(pluginSearchMock).toHaveBeenCalledTimes(1);
    expect(pluginSearchMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mf1' }),
      '歌手甲',
      1,
      20,
    );
    expect(core._aliveProbes.size).toBe(0);
  });

  it('times out a hanging pluginSearch at 6s while keeping fast results and returning empty when all time out', async () => {
    vi.useFakeTimers();
    const twoQueryAlgo: DailyRecommendAlgorithm = {
      ...algorithm,
      strategies: [
        { id: 'st-1', type: 'artist_search', weight: 0.8, queries: ['快词', '慢词'], reason: '测试' },
      ],
    };
    pluginSearchMock.mockImplementation((_plugin: unknown, q: string) =>
      q === '快词' ? Promise.resolve([songA]) : new Promise(() => {}),
    );

    const partialPromise = core.collectDailyRecommendCandidates(twoQueryAlgo, []);
    let partialDone = false;
    void partialPromise.then(() => { partialDone = true; });
    await vi.advanceTimersByTimeAsync(core.DAILY_RECOMMEND_SEARCH_TIMEOUT_MS - 1);
    expect(partialDone).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const partial = await partialPromise;
    expect(partialDone).toBe(true);
    expect(partial.candidates.map(c => c.source_id)).toEqual(['pid-a']);

    pluginSearchMock.mockImplementation(() => new Promise(() => {}));
    const emptyPromise = core.collectDailyRecommendCandidates(algorithm, []);
    await vi.advanceTimersByTimeAsync(core.DAILY_RECOMMEND_SEARCH_TIMEOUT_MS);
    expect((await emptyPromise).items).toEqual([]);
  });

  it('uses concurrency 8 and stops unfinished work at the 11s collection budget without starting extra waves', async () => {
    vi.useFakeTimers();
    const manyQueries = Array.from({ length: 17 }, (_, i) => `词${i}`);
    const wideAlgo: DailyRecommendAlgorithm = {
      ...algorithm,
      strategies: [{ id: 'st-wide', type: 'keyword_search', weight: 1, queries: manyQueries, reason: '测试' }],
    };
    pluginSearchMock.mockImplementation(() => new Promise(() => {}));

    let finished = false;
    const pending = core.collectDailyRecommendCandidates(wideAlgo, []).then(res => {
      finished = true;
      return res;
    });

    // 立即启动 8 个并发任务，其余排队
    expect(pluginSearchMock).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(6_000);
    // 第一波 6s 超时后启动第二波，总预算 11s 将覆盖第二波剩余时间
    expect(pluginSearchMock).toHaveBeenCalledTimes(16);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    const result = await pending;
    expect(finished).toBe(true);
    expect(result.items).toEqual([]);
    expect(result.candidates).toEqual([]);
    expect(pluginSearchMock).toHaveBeenCalledTimes(16);
  });

  it('starts cloud provider-side search in parallel with plugin search and never falls back to traversal', async () => {
    const listDir = vi.fn(async () => { throw new Error('不应遍历目录'); });
    const searchFiles = vi.fn(async () => ({
      files: [
        {
          id: 'cloud-1', name: '歌手甲 - 歌C.mp3', path: '/selected/歌手甲 - 歌C.mp3',
          isDir: false, isAudio: true, toJson: () => ({ id: 'cloud-1' }),
        },
        {
          id: 'outside', name: '歌手甲 - 歌D.mp3', path: '/other/歌手甲 - 歌D.mp3',
          isDir: false, isAudio: true, toJson: () => ({ id: 'outside' }),
        },
      ],
    }));
    cloudMocks.providers.push({
      id: 'drive1', displayName: '测试网盘', rootPath: '/', searchFiles, listDir,
    });
    cloudMocks.accountsFor.mockResolvedValue([{ accountId: 'acc-1', cred: { token: 't' } }]);
    cloudMocks.pathsFor.mockResolvedValue(['/selected']);

    const cloudAlgo: DailyRecommendAlgorithm = {
      ...algorithm,
      profile: { ...algorithm.profile, top_artists: [{ name: '歌手甲', play_count: 5 }] },
    };
    let releasePlugin!: (value: typeof songA[]) => void;
    const pluginDeferred = new Promise<typeof songA[]>(resolve => { releasePlugin = resolve; });
    pluginSearchMock.mockReturnValueOnce(pluginDeferred);

    const pending = core.collectDailyRecommendCandidates(cloudAlgo, []);
    // 插件搜索仍未返回时，网盘盘侧搜索已并行启动
    await vi.waitFor(() => expect(searchFiles).toHaveBeenCalledTimes(1));
    expect(pluginSearchMock).toHaveBeenCalledTimes(1);
    releasePlugin([songA]);

    const result = await pending;
    expect(listDir).not.toHaveBeenCalled();
    expect(searchFiles).toHaveBeenCalledWith({ token: 't' }, '歌手甲');
    expect(result.items.some(i => i.song.id === songA.id)).toBe(true);
    const cloudItems = result.items.filter(i => i.cloudCtx);
    expect(cloudItems).toHaveLength(1);
    expect(cloudItems[0].song.id).toBe('cloud-1');
  });

  it('applies a 2.5s cloud keyword budget and never traverses on cloud search failure or timeout', async () => {
    vi.useFakeTimers();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const listDir = vi.fn();
    const hangingSearch = vi.fn(() => new Promise(() => {}));
    cloudMocks.providers.push({
      id: 'drive2', displayName: '慢网盘', rootPath: '/', searchFiles: hangingSearch, listDir,
    });
    cloudMocks.accountsFor.mockResolvedValue([{ accountId: 'acc-2', cred: {} }]);
    cloudMocks.pathsFor.mockResolvedValue([]);

    const timeoutAlgo: DailyRecommendAlgorithm = {
      ...algorithm,
      profile: { ...algorithm.profile, top_artists: [{ name: '歌手甲', play_count: 5 }] },
    };
    const pending = core.collectDailyRecommendCandidates(timeoutAlgo, []);
    await vi.advanceTimersByTimeAsync(0);
    expect(hangingSearch).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(core.DAILY_RECOMMEND_CLOUD_KEYWORD_TIMEOUT_MS);
    const result = await pending;

    expect(result.items.some(i => i.cloudCtx)).toBe(false);
    expect(result.items.length).toBeGreaterThan(0); // 已完成的插件结果保留
    expect(listDir).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalled();

    vi.useRealTimers();
    listDir.mockClear();
    hangingSearch.mockRejectedValueOnce(new Error('盘侧搜索失败'));
    const failed = await core.collectDailyRecommendCandidates(timeoutAlgo, []);
    expect(failed.items.some(i => i.cloudCtx)).toBe(false);
    expect(listDir).not.toHaveBeenCalled();
  });

  it('keeps probePluginAlive available with a bounded canPlayMusic wait', async () => {
    vi.useFakeTimers();
    canPlayMusicMock.mockReturnValueOnce(new Promise<boolean>(() => {}));
    const source = getStoredPluginsMock.mock.results[0]?.value?.[0]
      ?? { id: 'mf1', name: '测试插件', format: 'musicfree', enabled: true };
    const probing = core.probePluginAlive(source, '热门音乐');
    await vi.advanceTimersByTimeAsync(1_200);
    expect(await probing).toBe(false);
  });
});

describe('extractReleaseTsBatchSeconds bridge', () => {
  it('delegates raw batch to Core bridge and returns timestamp array per input entry', async () => {
    const { extractReleaseTsBatchSeconds } = await import('./dailyRecommendCore');
    const song = (title: string, rawData: Record<string, unknown>) => ({
      id: title, title, artist: 'a', album: '', coverUrl: '', duration: 200000,
      platform: 'test', platformId: title, pluginId: 'p', rawData,
    });
    const result = await extractReleaseTsBatchSeconds([
      { song: song('s1', { publishTime: 1765000000000 }) },
      { song: song('s2', { releaseDate: '2026-12-01' }) },
    ]);
    expect(result).toEqual([1765000000, Math.floor(Date.UTC(2026, 11, 1) / 1000)]);
  });
});


