import type { Song } from '../../../types';
import { asRawRecord } from '../../../utils/rawData';
import {
  favoriteRecordId,
  type SyncV3Baseline,
  type SyncV3DomainAdapter,
  type SyncV3Record,
} from './syncV3Client';
import {
  syncPayloadToSong,
  toSyncSongPayload,
} from '../playlistSyncSong';
import { buildLibraryMatchIndex, resolveLocalPath } from './libraryMatch';

export interface FavoritesV3CollectionsPort {
  favoritePaths: string[];
  favoriteSongMeta: Record<string, Song>;
  setFavoritePaths(paths: string[]): void;
  setFavoriteSongMetaMap(map: Record<string, Song>): void;
}

export interface FavoritesV3LibraryPort {
  songList: Song[];
  songLookup: Map<string, Song>;
  setExtraSongs(songs: Song[]): void;
}

export interface FavoritesV3Deps {
  collections: FavoritesV3CollectionsPort;
  library: FavoritesV3LibraryPort;
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function finiteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** favorites payload 与旧 favoritesSync 上传字段对齐，addedAt 可由基线沿用保证幂等。 */
export function favoritePayloadFromSong(song: Song, addedAt = 0): Record<string, unknown> {
  const rec: Record<string, unknown> = { ...song };
  const title = song.title || song.name || '';
  const rawData = asRawRecord(song.rawData);
  const source = text(rec.source) || text(song.remote_source_id) || text(rawData?.source);
  const payload: Record<string, unknown> = {
    title,
    name: title,
    path: song.path,
    artist: song.artist || '',
    album: song.album || '',
    duration: finiteNumber(song.duration),
    coverUrl: text(song.cover_thumb_path) || text(rec.coverUrl),
    source,
    addedAt,
  };
  for (const key of ['onlineSongJson', 'onlineQuality', 'onlineInfoJson', 'song_hash'] as const) {
    if (typeof rec[key] === 'string' && text(rec[key]) !== '') payload[key] = rec[key];
  }
  if (payload.onlineInfoJson === undefined && rawData) {
    payload.onlineInfoJson = JSON.stringify(rawData);
  }
  return payload;
}

/** 将 favorites payload 还原为桌面 Song（兼容在线/本地与旧端字段）。 */
export function favoritePayloadToSong(payload: unknown): Song | null {
  const rec = asRawRecord(payload);
  if (!rec) return null;
  const path = text(rec.path);
  if (!path) return null;
  let onlineSong: Record<string, unknown> | null = null;
  if (typeof rec.onlineSongJson === 'string' && rec.onlineSongJson) {
    try {
      onlineSong = asRawRecord(JSON.parse(rec.onlineSongJson) as unknown);
    } catch {
      onlineSong = null;
    }
  }
  const title = text(rec.title) || text(rec.name);
  const normalized = toSyncSongPayload({
    ...(onlineSong ?? {}),
    name: title || text(onlineSong?.name) || path,
    title,
    path,
    artist: text(rec.artist) || text(onlineSong?.artist) || '未知歌手',
    album: text(rec.album) || text(onlineSong?.album) || '未知专辑',
    duration: finiteNumber(rec.duration, finiteNumber(onlineSong?.duration)),
    cover_thumb_path: text(rec.coverUrl) || text(onlineSong?.cover_thumb_path),
    coverUrl: text(rec.coverUrl) || text(onlineSong?.coverUrl),
    source_type: path.startsWith('http://') || path.startsWith('https://')
      || path.startsWith('lx://') || path.startsWith('plugin://') || path.startsWith('remote://')
      ? 'remote'
      : 'local',
  });
  return syncPayloadToSong(normalized);
}

function collectFavoriteSongs(deps: FavoritesV3Deps): Song[] {
  const lookup = deps.library.songLookup;
  return deps.collections.favoritePaths
    .map((path) => lookup.get(path) ?? deps.collections.favoriteSongMeta[path])
    .filter((song): song is Song => !!song);
}

export function createFavoritesV3Adapter(deps: FavoritesV3Deps): SyncV3DomainAdapter {
  const { collections, library } = deps;

  async function collect(baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
    const records: Record<string, unknown> = {};
    for (const song of collectFavoriteSongs(deps)) {
      const id = favoriteRecordId({ path: song.path, title: song.title, name: song.name, artist: song.artist });
      const previous = asRawRecord(baseline[id]?.payload);
      const songRecord: Record<string, unknown> = { ...song };
      const addedAt = finiteNumber(previous?.addedAt, finiteNumber(songRecord.addedAt));
      records[id] = favoritePayloadFromSong(song, addedAt);
    }
    return records;
  }

  async function apply(records: SyncV3Record[]): Promise<void> {
    const ordered = [...records].sort((a, b) => a.seq - b.seq);
    for (const record of ordered) {
      const paths = [...collections.favoritePaths];
      const meta = { ...collections.favoriteSongMeta };
      const lookup = library.songLookup;

      if (record.deleted) {
        const victims = new Set<string>();
        for (const path of paths) {
          const song = lookup.get(path) ?? meta[path];
          if (!song) continue;
          const id = favoriteRecordId({ path: song.path, title: song.title, name: song.name, artist: song.artist });
          if (id === record.record_id) victims.add(path);
        }
        if (victims.size === 0) continue;
        collections.setFavoritePaths(paths.filter((path) => !victims.has(path)));
        const nextMeta: Record<string, Song> = {};
        for (const [path, song] of Object.entries(meta)) {
          if (!victims.has(path)) nextMeta[path] = song;
        }
        collections.setFavoriteSongMetaMap(nextMeta);
        continue;
      }

      const song = favoritePayloadToSong(record.payload);
      if (!song) continue;
      const matchIndex = buildLibraryMatchIndex(library.songList);
      const resolvedPath = resolveLocalPath(matchIndex, song);
      const resolvedSong: Song = resolvedPath === song.path ? song : { ...song, path: resolvedPath };
      if (paths.includes(resolvedPath)) continue;
      paths.push(resolvedPath);
      collections.setFavoritePaths(paths);
      if (!lookup.has(resolvedPath)) {
        meta[resolvedPath] = resolvedSong;
        collections.setFavoriteSongMetaMap(meta);
        library.setExtraSongs([resolvedSong]);
      }
    }
  }

  async function pruneMissing(activeIds: ReadonlySet<string>): Promise<void> {
    const paths = [...collections.favoritePaths];
    const meta = { ...collections.favoriteSongMeta };
    const victims = new Set<string>();
    for (const path of paths) {
      const song = library.songLookup.get(path) ?? meta[path];
      if (!song) continue;
      const id = favoriteRecordId({
        path: song.path, title: song.title, name: song.name, artist: song.artist,
      });
      if (!activeIds.has(id)) victims.add(path);
    }
    if (victims.size === 0) return;
    collections.setFavoritePaths(paths.filter((path) => !victims.has(path)));
    const nextMeta: Record<string, Song> = {};
    for (const [path, song] of Object.entries(meta)) {
      if (!victims.has(path)) nextMeta[path] = song;
    }
    collections.setFavoriteSongMetaMap(nextMeta);
  }

  return { domain: 'favorites', syncDeletes: true, collect, apply, pruneMissing };
}
