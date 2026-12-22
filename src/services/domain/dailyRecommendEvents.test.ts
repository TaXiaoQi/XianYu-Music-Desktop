import { beforeEach, describe, expect, it, vi } from 'vitest';

const { requestActionMock, getStoredAuthMock } = vi.hoisted(() => ({
  requestActionMock: vi.fn(),
  getStoredAuthMock: vi.fn(),
}));

vi.mock('../auth/authHttp', () => ({
  requestAction: requestActionMock,
}));

vi.mock('../auth/authService', () => ({
  getStoredAuth: getStoredAuthMock,
}));

import {
  registerDailyRecommendItems,
  resetDailyRecommendEventsForTests,
  trackDailyRecommendClick,
  trackDailyRecommendExposure,
  trackDailyRecommendFeedback,
  trackDailyRecommendPlaybackFinish,
  trackDailyRecommendPlaybackPlay,
  trackDailyRecommendPlaybackSkip,
} from './dailyRecommendEvents';
import type { DailyRecommendItem } from './dailyRecommendTypes';
import type { Song } from '../../types';

function makeItem(title: string, artist: string, strategyId = 'artist_explore'): DailyRecommendItem {
  return {
    song: {
      id: 'sid-1',
      title,
      name: title,
      artist,
      platform: 'kg',
      platformId: 'sid-1',
    },
    reason: '根据你常听的歌手',
    strategyId,
    pluginName: '测试插件',
  } as unknown as DailyRecommendItem;
}

function makeSong(path: string, title: string, artist: string): Song {
  return {
    path,
    name: title,
    title,
    artist,
    duration: 200,
  } as unknown as Song;
}

function sentEvents(callIndex = 0): Array<Record<string, unknown>> {
  const call = requestActionMock.mock.calls[callIndex];
  expect(call?.[0]).toBe('report_recommend_events');
  expect(call?.[1]?.ciyuanxi_id).toBe('user-1');
  return call?.[1]?.events as Array<Record<string, unknown>>;
}

describe('dailyRecommendEvents', () => {
  beforeEach(() => {
    resetDailyRecommendEventsForTests();
    requestActionMock.mockReset();
    requestActionMock.mockResolvedValue({});
    getStoredAuthMock.mockReturnValue({ user: { ciyuanxi_id: 'user-1' } });
  });

  it('reports exposure once per batch and keeps source/strategy/position metadata', async () => {
    const items = [makeItem('晴天', '周杰伦'), makeItem('江南', '林俊杰', 'fresh_discover')];
    const songs = [makeSong('plugin://kg/sid-1', '晴天', '周杰伦'), makeSong('plugin://wy/sid-2', '江南', '林俊杰')];

    trackDailyRecommendExposure(items, songs);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(1));
    const events = sentEvents(0);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event_type: 'expose',
      song_name: '晴天',
      singer: '周杰伦',
      strategy_id: 'artist_explore',
      source: 'kg',
      source_id: 'sid-1',
      position: 1,
      scene: 'daily',
      model_version: 'daily-v1-rules',
    });
    expect(typeof events[0].event_id).toBe('string');
    expect(events[1]).toMatchObject({ event_type: 'expose', position: 2, strategy_id: 'fresh_discover' });

    // 30 秒内相同批次不重复曝光
    trackDailyRecommendExposure(items, songs);
    await Promise.resolve();
    expect(requestActionMock).toHaveBeenCalledTimes(1);
  });

  it('tracks click -> play -> finish with play_ms and avoids duplicate skip', async () => {
    const items = [makeItem('晴天', '周杰伦')];
    const song = makeSong('plugin://kg/sid-1', '晴天', '周杰伦');
    registerDailyRecommendItems(items, [song]);

    trackDailyRecommendClick(song);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(1));
    expect(sentEvents(0)[0]).toMatchObject({ event_type: 'click', song_name: '晴天' });

    trackDailyRecommendPlaybackPlay(song);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(2));
    expect(sentEvents(1)[0]).toMatchObject({ event_type: 'play', play_ms: 0 });

    trackDailyRecommendPlaybackFinish(song, 199, 200);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(3));
    expect(sentEvents(2)[0]).toMatchObject({ event_type: 'finish', play_ms: 199_000 });

    // finish 已关闭会话，随后切歌的 skip 不应重复上报
    trackDailyRecommendPlaybackSkip(song, 199);
    await Promise.resolve();
    expect(requestActionMock).toHaveBeenCalledTimes(3);
  });

  it('tracks skip while active and filters non-daily favorite/playlist feedback', async () => {
    const items = [makeItem('晴天', '周杰伦')];
    const song = makeSong('plugin://kg/sid-1', '晴天', '周杰伦');
    registerDailyRecommendItems(items, [song]);

    trackDailyRecommendPlaybackPlay(song);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(1));
    trackDailyRecommendPlaybackSkip(song, 12.5);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(2));
    expect(sentEvents(1)[0]).toMatchObject({ event_type: 'skip', play_ms: 12_500 });

    // 未注册的普通收藏不写入日推漏斗
    trackDailyRecommendFeedback('普通歌曲', '路人', 'favorite');
    await Promise.resolve();
    expect(requestActionMock).toHaveBeenCalledTimes(2);

    // 已注册的日推收藏与不喜欢写入
    trackDailyRecommendFeedback('晴天', '周杰伦', 'favorite');
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(3));
    expect(sentEvents(2)[0]).toMatchObject({ event_type: 'favorite', position: 1 });

    trackDailyRecommendFeedback('另一首', '某人', 'dislike');
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(4));
    expect(sentEvents(3)[0]).toMatchObject({ event_type: 'dislike', song_name: '另一首' });
  });

  it('replaces previous batch metadata so old recommendations are not misattributed', async () => {
    const oldSong = makeSong('plugin://kg/sid-1', '晴天', '周杰伦');
    registerDailyRecommendItems([makeItem('晴天', '周杰伦')], [oldSong]);
    const newSong = makeSong('plugin://wy/sid-2', '江南', '林俊杰');
    registerDailyRecommendItems([makeItem('江南', '林俊杰')], [newSong]);

    // 上一批的歌曲不再属于当前日推：播放与收藏都不应上报
    trackDailyRecommendPlaybackPlay(oldSong);
    trackDailyRecommendFeedback('晴天', '周杰伦', 'favorite');
    await Promise.resolve();
    expect(requestActionMock).not.toHaveBeenCalled();

    trackDailyRecommendPlaybackPlay(newSong, 12);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(1));
    expect(sentEvents(0)[0]).toMatchObject({ event_type: 'play', song_name: '江南', play_ms: 12_000 });
  });

  it('sends events serially in enqueue order even when the first request is slow', async () => {
    let releaseFirst: () => void = () => {};
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    requestActionMock.mockImplementationOnce(async () => {
      await firstGate;
      return {};
    });

    const song = makeSong('plugin://kg/sid-1', '晴天', '周杰伦');
    registerDailyRecommendItems([makeItem('晴天', '周杰伦')], [song]);

    trackDailyRecommendPlaybackPlay(song);
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(1));
    trackDailyRecommendPlaybackSkip(song, 30);
    await Promise.resolve();
    // 第一条未完成前，第二条不会并发发出
    expect(requestActionMock).toHaveBeenCalledTimes(1);

    releaseFirst();
    await vi.waitFor(() => expect(requestActionMock).toHaveBeenCalledTimes(2));
    expect(sentEvents(0)[0]).toMatchObject({ event_type: 'play' });
    expect(sentEvents(1)[0]).toMatchObject({ event_type: 'skip', play_ms: 30_000 });
  });
});
