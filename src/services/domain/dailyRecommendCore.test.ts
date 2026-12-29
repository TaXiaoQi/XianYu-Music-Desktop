import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DailyRecommendAlgorithm } from './dailyRecommendTypes';

const signedRequestMock = vi.fn();
const pluginSearchMock = vi.fn();
const getStoredPluginsMock = vi.fn();

vi.mock('../auth/authService', () => ({
  getStoredAuth: () => ({ user: { ciyuanxi_id: 'ciyuan-user-1' } }),
  signedRequest: (...args: unknown[]) => signedRequestMock(...args),
}));

vi.mock('./pluginEngine', () => ({
  getStoredPlugins: (...args: unknown[]) => getStoredPluginsMock(...args),
  pluginSearch: (...args: unknown[]) => pluginSearchMock(...args),
  canPlayMusic: vi.fn(async () => true),
  pluginGetMusicInfo: vi.fn(async () => ({ url: 'https://example.com/a.mp3' })),
}));

vi.mock('./lxMusicSdkSearch', () => ({
  lxSearch: vi.fn(async () => ({ list: [] })),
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
    getStoredPluginsMock.mockReturnValue([
      { id: 'mf1', name: '测试插件', format: 'musicfree', enabled: true, sortOrder: 0 },
    ]);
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
});
