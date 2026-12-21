import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { toSyncSongPayload } from './playlistSyncSong';

describe('toSyncSongPayload runtime guard', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes missing and invalid fields with safe defaults', () => {
    const payload = toSyncSongPayload({
      name: null,
      title: 'Title fallback',
      path: 'C:/music/a.mp3',
      artist: undefined,
      artist_names: ['Artist A', 2],
      effective_artist_names: 'not-an-array',
      album: null,
      duration: '42',
      source_type: 'invalid-source',
      rawData: 'not-an-object',
    });

    expect(payload).toMatchObject({
      name: 'Title fallback',
      title: 'Title fallback',
      path: 'C:/music/a.mp3',
      artist: '未知歌手',
      artist_names: ['Artist A'],
      effective_artist_names: ['未知歌手'],
      album: '未知专辑',
      album_artist: '未知歌手',
      album_key: '未知专辑-未知歌手',
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: 42,
      source_type: undefined,
      rawData: undefined,
    });
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:syncSongPayload]'),
      expect.anything(),
    );
  });

  it('preserves valid fields, nested rawData and source metadata', () => {
    const rawData = { source: 'wy', id: 186016, _types: { '320k': { size: '10MB' } } };
    const payload = toSyncSongPayload({
      name: 'Name',
      title: 'Title',
      path: 'lx://wy/186016',
      artist: 'Artist',
      artist_names: ['Artist', 'Guest'],
      effective_artist_names: ['Artist'],
      album: 'Album',
      album_artist: 'Artist',
      album_key: 'Album-Artist',
      is_various_artists_album: true,
      collapse_artist_credits: true,
      duration: 180,
      source_type: 'remote',
      rawData,
    });

    expect(payload).toMatchObject({
      name: 'Name',
      title: 'Title',
      path: 'lx://wy/186016',
      artist: 'Artist',
      artist_names: ['Artist', 'Guest'],
      effective_artist_names: ['Artist'],
      album: 'Album',
      album_artist: 'Artist',
      album_key: 'Album-Artist',
      is_various_artists_album: true,
      collapse_artist_credits: true,
      duration: 180,
      source_type: 'remote',
    });
    expect(payload.rawData).toBe(rawData);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('reports invalid duration instead of propagating NaN', () => {
    const payload = toSyncSongPayload({
      name: 'Name',
      path: 'C:/music/b.mp3',
      duration: 'not-a-number',
    });
    expect(payload.duration).toBe(0);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('[boundary:syncSongPayload]'),
      'not-a-number',
    );
  });
});
