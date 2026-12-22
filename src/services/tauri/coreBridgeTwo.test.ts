// Core 下沉接入二期（ed3a3c7 之后模块）的前端双路径测试：
// Core 可用（mock 返回 Core 结果）与不可用（mock 返回 null/抛错回退 TS）
// 两条路径都要锁定，mock 模式对齐 coreQualityFallback.test.ts。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const coreMocks = vi.hoisted(() => ({
  mediaPlatformHeadersViaCore: vi.fn(),
  bakaSourceTextFlagsViaCore: vi.fn(),
  isNeteaseOuterUrlViaCore: vi.fn(),
  buildLrcLinesViaCore: vi.fn(),
  convertLxLyricViaCore: vi.fn(),
  convertKugouKrcViaCore: vi.fn(),
  isKugouKrcLikeViaCore: vi.fn(),
  lxSearchViaCore: vi.fn(),
  lxToplistBoardsViaCore: vi.fn(),
  lxToplistBoardSongsViaCore: vi.fn(),
  extractMusicFreeVersionViaCore: vi.fn(),
  extractMusicFreeSrcUrlViaCore: vi.fn(),
  fetchCoreAudioFormatLists: vi.fn(),
  getCoreAudioFormatLists: vi.fn(() => null as { lossless: string[]; lossy: string[]; audioExtensions: string[] } | null),
  readCoreMfQuality: vi.fn(() => undefined),
}));

vi.mock('./coreMusicApi', () => coreMocks);

import { normalizeMediaRequestHeaders, registerCoreMediaHeadersFetcher, resetCoreMediaHeadersForTests } from '../../utils/mediaUrl';
import { isKugouLikeSource, isNeteaseLikeSource, isNeteaseOuterUrl } from '../domain/bakaPluginManagerBase';
import { lxSearch } from '../domain/lxMusicSdkSearch';
import { lxToplistFetchTopLists, lxToplistFetchTracks } from '../domain/lxToplist';
import {
  buildLxLyricsRawCoreFirst,
  buildLxLyricsRaw,
} from '../domain/lxLyricsBuilder';
import {
  buildPluginLyricsRawCoreFirst,
} from '../domain/pluginLyricsBuilder';
import {
  extractMusicFreeVersionCoreFirst,
} from '../domain/pluginUpdateVersion';

const coreHeaders = { platform: 'kugou', referer: 'https://www.kugou.com/', origin: 'https://www.kugou.com' };

describe('mediaUrl normalizeMediaRequestHeaders Core 优先', () => {
  beforeEach(() => {
    resetCoreMediaHeadersForTests();
    vi.clearAllMocks();
    registerCoreMediaHeadersFetcher(coreMocks.mediaPlatformHeadersViaCore as any);
  });

  it('Core 可用：缓存命中后用 Core 表（TS 表不再决定 Referer）', async () => {
    coreMocks.mediaPlatformHeadersViaCore.mockResolvedValue(coreHeaders);
    const url = 'https://fsn.kugou.com/a.flac';
    // 第一次：缓存未就绪 → TS 同步兜底（kugou 表恰好一致）
    const first = normalizeMediaRequestHeaders(url, null);
    expect(first?.Referer).toBe('https://www.kugou.com/');
    // 等 Core 回填缓存
    await vi.waitFor(() => expect(coreMocks.mediaPlatformHeadersViaCore).toHaveBeenCalled());
    const second = normalizeMediaRequestHeaders(url, null);
    expect(second?.Referer).toBe(coreHeaders.referer);
    expect(second?.Origin).toBe(coreHeaders.origin);
  });

  it('Core 不可用：保持 TS fallback，行为不变', async () => {
    coreMocks.mediaPlatformHeadersViaCore.mockRejectedValue(new Error('host unavailable'));
    const url = 'https://music.163.com/song/media/outer/url?id=1';
    expect(normalizeMediaRequestHeaders(url, null)?.Referer).toBe('https://music.163.com/');
    await vi.waitFor(() => expect(coreMocks.mediaPlatformHeadersViaCore).toHaveBeenCalled());
    // 降级后依然稳定输出 TS 表
    expect(normalizeMediaRequestHeaders(url, null)?.Referer).toBe('https://music.163.com/');
  });
});

describe('bakaPluginManagerBase 平台判定 Core 优先', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const source = { name: '测试源', id: 'p1' } as any;

  it('Core 可用：kugou 文本命中 Core 判定', async () => {
    coreMocks.bakaSourceTextFlagsViaCore.mockResolvedValue({ kugou: true, netease: false });
    expect(isKugouLikeSource(source, { platform: 'kugou' })).toBe(true);
    await vi.waitFor(() => expect(coreMocks.bakaSourceTextFlagsViaCore).toHaveBeenCalled());
    expect(isNeteaseLikeSource(source, { platform: 'kugou' })).toBe(false);
  });

  it('Core 不可用：回退 TS 判定', async () => {
    coreMocks.bakaSourceTextFlagsViaCore.mockRejectedValue(new Error('x'));
    expect(isKugouLikeSource(source, { platform: 'kugou' })).toBe(true);
    expect(isNeteaseLikeSource(source, { platform: 'wy' })).toBe(true);
  });

  it('isNeteaseOuterUrl：Core 失败回退 TS', async () => {
    coreMocks.isNeteaseOuterUrlViaCore.mockRejectedValue(new Error('x'));
    expect(isNeteaseOuterUrl('https://music.163.com/song/media/outer/url?id=1')).toBe(true);
    expect(isNeteaseOuterUrl('https://example.com/x')).toBe(false);
  });
});

describe('lxSearch / lxToplist Core 优先', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Core 可用：首页走 Core 并映射回 TS 形状', async () => {
    coreMocks.lxSearchViaCore.mockResolvedValue([
      {
        name: '晴天', singer: '周杰伦', album_name: '叶惠美', album_id: 1,
        songmid: 's1', source: 'wy', interval: '04:29', img: null,
        hash: null, str_media_mid: null, song_id: 's1', album_mid: null,
        copyright_id: null,
        types: [{ type: '320k', size: null }],
        lx_types: null,
      },
    ]);
    const r = await lxSearch('wy', '晴天', 1, 30);
    expect(r.list).toHaveLength(1);
    expect(r.list[0]).toMatchObject({ name: '晴天', albumName: '叶惠美', source: 'wy', songmid: 's1' });
    expect(r.list[0]?._types['320k']).toBeDefined();
    expect(r.allPage).toBe(1);
    expect(coreMocks.lxSearchViaCore).toHaveBeenCalledWith('wy', '晴天', 30);
  });

  it('Core 不可用：回退 TS 抓取编排（page>1 也不走 Core）', async () => {
    coreMocks.lxSearchViaCore.mockResolvedValue(null);
    const spyWy = vi.spyOn(await import('../domain/lxSearchPlatform'), 'searchWy');
    await expect(lxSearch('wy', '晴天', 2, 30)).rejects.toThrow();
    expect(coreMocks.lxSearchViaCore).not.toHaveBeenCalled();
    expect(spyWy).toHaveBeenCalled();
  });

  it('lxToplist：Core 可用走 Core，不可用回退 TS', async () => {
    coreMocks.lxToplistBoardsViaCore.mockResolvedValue([
      { id: '1', title: '飙升榜', coverImg: null, description: '日', source: 'wy' },
    ]);
    const r1 = await lxToplistFetchTopLists(['wy']);
    expect(r1[0]?.data[0]).toMatchObject({ id: '1', title: '飙升榜', source: 'wy', coverImg: '' });

    coreMocks.lxToplistBoardSongsViaCore.mockResolvedValue([
      { name: '晴天', singer: '周杰伦', album_name: '', album_id: null, songmid: 'h1',
        source: 'wy', interval: '04:29', img: null, hash: null, str_media_mid: null,
        song_id: null, album_mid: null, copyright_id: null, types: [], lx_types: null },
      { name: 'broken', singer: '', album_name: '', album_id: null, songmid: '',
        source: 'wy', interval: '', img: null, hash: null, str_media_mid: null,
        song_id: null, album_mid: null, copyright_id: null, types: [], lx_types: null },
    ]);
    const r2 = await lxToplistFetchTracks('wy', '1', 1, 30);
    expect(r2.list).toHaveLength(1);
    expect(r2.isEnd).toBe(true);

    coreMocks.lxToplistBoardsViaCore.mockResolvedValue(null);
    coreMocks.lxToplistBoardSongsViaCore.mockResolvedValue(null);
    const fallbackSpy = vi.spyOn(await import('../domain/lxToplist'), 'lxToplistFetchTopLists');
    await expect(lxToplistFetchTopLists(['wy'])).resolves.toBeDefined();
    expect(fallbackSpy).toHaveBeenCalled();
  });
});

describe('歌词构建器 Core 优先', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('buildLxLyricsRawCoreFirst：Core 可用按 LyricLine 映射回 TS 行形状', async () => {
    coreMocks.buildLrcLinesViaCore.mockResolvedValue([
      { timeMs: 62500, text: '<00:00.400>x<00:01.000>y' },
    ]);
    const r = await buildLxLyricsRawCoreFirst({ lxlyric: '[kuwo: 12]<0,100>a' });
    expect(r).toBe('[01:02.500]<00:00.400>x<00:01.000>y');
    expect(coreMocks.buildLrcLinesViaCore).toHaveBeenCalledWith(expect.any(String), 'lx');
  });

  it('buildLxLyricsRawCoreFirst：Core 不可用与 TS 同步版结果一致', async () => {
    coreMocks.buildLrcLinesViaCore.mockResolvedValue(null);
    const payload = { lxlyric: '[00:10.000]<00:00.400>x<00:01.000>', tlyric: '[00:10.000]翻' };
    const core = await buildLxLyricsRawCoreFirst(payload);
    const ts = buildLxLyricsRaw(payload);
    expect(core).toBe(ts);
  });

  it('buildPluginLyricsRawCoreFirst：Core 可用走 convert_lx_lyric 语义', async () => {
    coreMocks.convertLxLyricViaCore.mockResolvedValue('[00:10.000]<00:00.400>x');
    const r = await buildPluginLyricsRawCoreFirst({ lxlyric: '<0,100>x' });
    expect(r).toBe('[00:10.000]<00:00.400>x');
    expect(coreMocks.convertLxLyricViaCore).toHaveBeenCalledWith(expect.any(String), false);
  });

  it('buildPluginLyricsRawCoreFirst：Core 不可用回退 TS 内核', async () => {
    coreMocks.convertLxLyricViaCore.mockRejectedValue(new Error('x'));
    coreMocks.isKugouKrcLikeViaCore.mockRejectedValue(new Error('x'));
    const r = await buildPluginLyricsRawCoreFirst({ lyric: '[00:10.000]纯文本' });
    expect(r).toBe('[00:10.000]纯文本');
  });
});

describe('pluginUpdateVersion Core 优先提取', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Core 可用：返回 Core 提取结果', async () => {
    coreMocks.extractMusicFreeVersionViaCore.mockResolvedValue('1.2.3');
    await expect(extractMusicFreeVersionCoreFirst("module.exports={version:'1.2.3'}")).resolves.toBe('1.2.3');
  });

  it('Core 不可用：回退 TS 正则', async () => {
    coreMocks.extractMusicFreeVersionViaCore.mockRejectedValue(new Error('x'));
    await expect(extractMusicFreeVersionCoreFirst("module.exports={version:'1.2.3'}")).resolves.toBe('1.2.3');
  });
});

describe('格式桶 Core 优先', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('coreAudioFormats getter：Core 未就绪返回 null（TS fallback），就绪返回 Core 表', async () => {
    const mod = await import('./coreAudioFormats');
    expect(mod.coreLosslessFormats()).toBeNull();
    coreMocks.getCoreAudioFormatLists.mockReturnValue({ lossless: ['flac'], lossy: ['mp3'], audioExtensions: ['mp3', 'flac'] });
    expect(mod.coreLosslessFormats()).toEqual(['flac']);
    expect(mod.coreAudioExtensions()).toEqual(['mp3', 'flac']);
  });
});
