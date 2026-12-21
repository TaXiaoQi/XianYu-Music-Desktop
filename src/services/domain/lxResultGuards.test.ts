import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toLxSearchResultItem, toLxSourceId } from './lxResultGuards';

describe('lxResultGuards', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('recognizes only supported LX source ids', () => {
    for (const source of ['kw', 'kg', 'tx', 'wy', 'mg', 'qs']) {
      expect(toLxSourceId(source)).toBe(source);
    }
    expect(toLxSourceId('WY')).toBeNull();
    expect(toLxSourceId('bilibili')).toBeNull();
    expect(toLxSourceId(1)).toBeNull();
    expect(toLxSourceId(null)).toBeNull();
  });

  it('normalizes raw LX items and validates nested types', () => {
    const item = toLxSearchResultItem({
      source: 'wy',
      songmid: 123,
      name: 'Song',
      singer: 'Singer',
      albumName: 'Album',
      albumId: 99,
      interval: '03:20',
      img: 'https://cover.example/a.jpg',
      types: [
        { type: '128k', size: '3MB', hash: 'h1' },
        { bad: true },
      ],
      _types: {
        '320k': { size: '10MB', hash: 'h2' },
        broken: 'x',
      },
      hash: 456,
      strMediaMid: 'media-mid',
      songId: 789,
      albumMid: 'album-mid',
      copyrightId: 'copyright-id',
      singerAvatars: { Singer: 'avatar.jpg', Ignored: 1 },
      singerIds: { Singer: '5' },
      lrcUrl: 'lrc-url',
      mrcUrl: 'mrc-url',
      trcUrl: 'trc-url',
    });

    expect(item).not.toBeNull();
    expect(item).toMatchObject({
      source: 'wy',
      songmid: '123',
      name: 'Song',
      singer: 'Singer',
      albumName: 'Album',
      albumId: 99,
      interval: '03:20',
      img: 'https://cover.example/a.jpg',
      types: [{ type: '128k', size: '3MB', hash: 'h1' }],
      _types: { '320k': { size: '10MB', hash: 'h2' } },
      hash: '456',
      strMediaMid: 'media-mid',
      songId: 789,
      albumMid: 'album-mid',
      copyrightId: 'copyright-id',
      singerAvatars: { Singer: 'avatar.jpg' },
      singerIds: { Singer: '5' },
      lrcUrl: 'lrc-url',
      mrcUrl: 'mrc-url',
      trcUrl: 'trc-url',
    });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:lxResult]'),
      expect.anything(),
    );
  });

  it('fills missing fields from fallback and forced source', () => {
    const item = toLxSearchResultItem(
      { source: 'kg' },
      {
        source: 'wy',
        songmid: 'sm-1',
        name: 'Fallback Name',
        singer: 'Fallback Singer',
        albumName: 'Fallback Album',
        albumId: 'album-1',
        interval: '00:10',
        img: 'https://cover.example/fallback.jpg',
        types: [{ type: 'flac', size: '20MB' }],
        _types: { flac: { size: '20MB' } },
      },
    );

    expect(item).toMatchObject({
      source: 'kg',
      songmid: 'sm-1',
      name: 'Fallback Name',
      singer: 'Fallback Singer',
      albumName: 'Fallback Album',
      albumId: 'album-1',
      interval: '00:10',
      img: 'https://cover.example/fallback.jpg',
      types: [{ type: 'flac', size: '20MB' }],
      _types: { flac: { size: '20MB' } },
    });

    const forced = toLxSearchResultItem({ name: 'Raw' }, { songmid: 'sm-2' }, 'qs');
    expect(forced).toMatchObject({ source: 'qs', songmid: 'sm-2', name: 'Raw' });
  });

  it('rejects invalid inputs and malformed containers with diagnostics', () => {
    expect(toLxSearchResultItem(null)).toBeNull();
    expect(toLxSearchResultItem('text')).toBeNull();
    expect(toLxSearchResultItem({ songmid: 'sm-1', name: 'No source' })).toBeNull();

    const invalidTypes = toLxSearchResultItem({
      source: 'kw',
      songmid: 'sm-3',
      types: 'bad-types',
      _types: ['bad-types'],
      img: null,
    });
    expect(invalidTypes).toMatchObject({
      source: 'kw',
      songmid: 'sm-3',
      types: [],
      _types: {},
      img: null,
    });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:lxResult]'),
      expect.anything(),
    );
  });
});
