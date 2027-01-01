import { describe, expect, it, vi } from 'vitest';

import {
  resolveGuessLikeItems,
  type GuessLikeServerItem,
} from './guessLike';
import type { PluginSearchResult, PluginSource } from '../../types';

function plugin(id: string, format: PluginSource['format'] = 'musicfree'): PluginSource {
  return { id, name: id, format, enabled: true } as PluginSource;
}

function hit(title: string, artist: string, duration = 240_000): PluginSearchResult {
  return {
    id: `${title}-${artist}`,
    title,
    artist,
    album: '',
    coverUrl: '',
    duration,
    platform: 'test',
    platformId: `${title}-${artist}`,
    pluginId: 'p',
    rawData: {},
  } as unknown as PluginSearchResult;
}

describe('guessLike service bridge', () => {
  it('resolves server pool items via injected search and Core match bridge, keeping server reasons', async () => {
    const serverItems: GuessLikeServerItem[] = [
      { song_key: 'k1', song_name: '晴天', singer: '周杰伦', reason: '你喜欢的歌手 周杰伦 有新歌' },
      { song_key: 'k2', song_name: '不存在', singer: '无人', reason: '热门推荐' },
    ];
    const pickMatch = vi.fn(async (_t: string, _s: string, candidates: readonly { title: string }[]) =>
      candidates.findIndex(c => c.title === '晴天'));
    const resolved = await resolveGuessLikeItems(serverItems, [plugin('p1')], {
      targetCount: 12,
      budgetMs: 2_000,
      search: async (_plugin, query) => (query.includes('晴天')
        ? [{ song: hit('晴天', '周杰伦') }]
        : [{ song: hit('其他', '别人') }]),
      pickMatch,
    });
    expect(resolved).toHaveLength(1);
    expect(resolved[0].reason).toBe('你喜欢的歌手 周杰伦 有新歌');
    expect(resolved[0].strategyId).toBe('guess_like');
    expect(resolved[0].pluginName).toBe('p1');
    expect(pickMatch).toHaveBeenCalled();
  });

  it('respects Core match bridge returning -1 (no acceptable candidate)', async () => {
    const serverItems: GuessLikeServerItem[] = [{ song_key: 'k1', song_name: '晴天', singer: '周杰伦' }];
    const resolved = await resolveGuessLikeItems(serverItems, [plugin('p1')], {
      budgetMs: 2_000,
      search: async () => [{ song: hit('晴天', '翻唱', 10_000) }],
      pickMatch: async () => -1,
    });
    expect(resolved).toEqual([]);
  });

  it('returns empty when no plugins or server items', async () => {
    const items: GuessLikeServerItem[] = [{ song_key: 'k1', song_name: '晴天', singer: '周杰伦' }];
    expect(await resolveGuessLikeItems(items, [])).toEqual([]);
    expect(await resolveGuessLikeItems([], [plugin('p1')])).toEqual([]);
  });
});
