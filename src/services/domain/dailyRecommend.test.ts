import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DailyRecommendError, type DailyRecommendAlgorithm, type DailyRecommendItem } from './dailyRecommendTypes';
import type { DailyRecommendCache } from './dailyRecommendCache';
import { loadCache, localDateKey, saveCache } from './dailyRecommendCache';
import { getDailyRecommendation, peekDailyRecommendationCache, pluginFingerprint } from './dailyRecommend';

const serviceMocks = vi.hoisted(() => ({
  getStoredPlugins: vi.fn(),
  fetchAlgorithm: vi.fn(),
  collect: vi.fn(),
  score: vi.fn(),
  ciyuanxiId: 'user-a',
}));

vi.mock('../auth/authService', () => ({
  getStoredAuth: () => ({ user: { ciyuanxi_id: serviceMocks.ciyuanxiId } }),
}));
vi.mock('./pluginEngineBase', () => ({
  getStoredPlugins: (...args: unknown[]) => serviceMocks.getStoredPlugins(...args),
}));
vi.mock('./dailyRecommendCore', () => ({
  anyBoundSearchableDrive: vi.fn(async () => false),
  fetchDailyRecommendAlgorithm: (...args: unknown[]) => serviceMocks.fetchAlgorithm(...args),
  collectDailyRecommendCandidates: (...args: unknown[]) => serviceMocks.collect(...args),
  scoreDailyRecommendCandidates: (...args: unknown[]) => serviceMocks.score(...args),
}));

const algo = {
  version: 1,
  date: '2026-12-30',
  daily_seed: 1,
  target_count: 2,
  profile: { top_artists: [], top_songs: [], total_plays: 0, active_days: 0 },
  strategies: [{ id: 's1', type: 'artist_search', weight: 1, queries: ['歌手'], reason: '常听' }],
  exclusions: { match_mode: 'exact', songs: [] },
  shuffle: { algorithm: 'seed', seed: 1 },
} as DailyRecommendAlgorithm;

const cachedItem = {
  song: {
    id: 'old-1', title: '昨日歌', artist: '歌手', album: '', coverUrl: '',
    duration: 180_000, platform: 'wy', platformId: 'old-1', pluginId: 'mf-a',
  },
  reason: '旧缓存',
  strategyId: 's1',
  pluginName: '插件A',
} as DailyRecommendItem;

const freshItem = {
  ...cachedItem,
  song: { ...cachedItem.song, id: 'new-1', title: '今日新歌', platformId: 'new-1' },
  reason: '新结果',
} as DailyRecommendItem;

function makeCache(overrides: Partial<DailyRecommendCache> = {}): DailyRecommendCache {
  return {
    ciyuanxiId: 'user-a',
    date: '2000-01-01',
    batch: 3,
    pluginFingerprint: pluginFingerprint(),
    algorithm: algo,
    items: [cachedItem],
    ...overrides,
  };
}

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, String(value)); },
    removeItem: (key: string) => { data.delete(key); },
    clear: () => { data.clear(); },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() { return data.size; },
  };
}

describe('dailyRecommend cache and stale-while-revalidate support', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    vi.stubGlobal('localStorage', createMemoryStorage());
    serviceMocks.ciyuanxiId = 'user-a';
    serviceMocks.getStoredPlugins.mockReturnValue([
      { id: 'mf-b', format: 'musicfree', enabled: true, version: '2.0.0', codeHash: 'bbb' },
      { id: 'mf-a', format: 'lx', enabled: true, version: '9.9.9', codeHash: 'aaa' },
      { id: 'mf-off', format: 'musicfree', enabled: false },
      { id: 'other-format', format: 'unknown', enabled: true },
    ]);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('fingerprints only enabled searchable plugin ids, independent of versions or code hashes', () => {
    expect(pluginFingerprint()).toBe('mf-a,mf-b');
  });

  it('synchronously exposes same-account stale items and hides other-account or empty caches', () => {
    saveCache(makeCache());
    const stale = peekDailyRecommendationCache();
    expect(stale?.date).toBe('2000-01-01');
    expect(stale?.items[0].song.id).toBe('old-1');

    saveCache(makeCache({ ciyuanxiId: 'user-b' }));
    expect(peekDailyRecommendationCache()).toBeNull();
    saveCache(makeCache({ items: [] }));
    expect(peekDailyRecommendationCache()).toBeNull();
  });

  it('returns same-day same-account same-fingerprint cache immediately without service requests', async () => {
    const todayCache = makeCache({ date: localDateKey() });
    saveCache(todayCache);

    const result = await getDailyRecommendation(false, []);
    expect(result.items[0].song.id).toBe('old-1');
    expect(result.batch).toBe(todayCache.batch);
    expect(serviceMocks.fetchAlgorithm).not.toHaveBeenCalled();
    expect(serviceMocks.collect).not.toHaveBeenCalled();
    expect(serviceMocks.score).not.toHaveBeenCalled();
  });

  it('recomputes through the server pipeline on stale date and overwrites cache with server order', async () => {
    saveCache(makeCache());
    serviceMocks.fetchAlgorithm.mockResolvedValueOnce(algo);
    serviceMocks.collect.mockResolvedValueOnce({
      candidates: [{
        song_name: '今日新歌', singer: '歌手', album: '', duration_ms: 180_000, cover_url: '',
        source: 'mf-a', source_id: 'new-1', strategy_id: 's1', rank: 0, weight: 1,
      }],
      items: [freshItem],
    });
    serviceMocks.score.mockResolvedValueOnce([freshItem]);

    const result = await getDailyRecommendation(false, []);
    expect(result.items[0].song.id).toBe('new-1');
    expect(serviceMocks.fetchAlgorithm).toHaveBeenCalledTimes(1);
    expect(loadCache()?.date).toBe(localDateKey());
    expect(loadCache()?.items[0].song.id).toBe('new-1');
  });

  it('manual refresh bypasses fresh cache and still runs the server flow', async () => {
    saveCache(makeCache({ date: localDateKey() }));
    serviceMocks.fetchAlgorithm.mockResolvedValueOnce(algo);
    serviceMocks.collect.mockResolvedValueOnce({ candidates: [], items: [] });
    serviceMocks.score.mockResolvedValueOnce([freshItem]);

    const result = await getDailyRecommendation(true, []);
    expect(result.items[0].song.id).toBe('new-1');
    expect(serviceMocks.fetchAlgorithm).toHaveBeenCalledTimes(1);
  });

  it('keeps stale cache on network failure and warns (without throwing) when saveCache fails', async () => {
    saveCache(makeCache());
    serviceMocks.fetchAlgorithm.mockRejectedValueOnce(new DailyRecommendError('network', 'offline'));
    const fallback = await getDailyRecommendation(false, []);
    expect(fallback.items[0].song.id).toBe('old-1');

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      ...createMemoryStorage(),
      setItem: () => { throw new Error('QuotaExceededError'); },
    });
    expect(() => saveCache(makeCache({ date: localDateKey() }))).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(
      '[dailyRecommend] 推荐缓存写入失败:',
      expect.any(Error),
    );
  });
});
