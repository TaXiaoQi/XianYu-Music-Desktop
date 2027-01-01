import type { Playlist, Song } from '../../../types';
import { asRawRecord } from '../../../utils/rawData';
import {
  playlistSongRecordId,
  playlistStableLocalId,
  type SyncV3Baseline,
  type SyncV3DomainAdapter,
  type SyncV3Record,
} from './syncV3Client';
import {
  computeSongHashes,
  songToSyncPayload,
  syncPayloadToSong,
  toSyncSongPayload,
} from '../playlistSyncSong';
import { buildLibraryMatchIndex, resolveLocalPath } from './libraryMatch';

export interface PlaylistsV3CollectionsPort {
  playlists: Playlist[];
  createPlaylist(name: string, initialSongs?: string[], fullSongs?: Song[]): string | null;
  deletePlaylist(id: string): boolean;
  setPlaylistCloudId(id: string, cloudId?: string): boolean;
  setPlaylistCloudCoverUrl(id: string, url: string): void;
  setPlaylists(next: Playlist[]): void;
  addSongsToPlaylist(id: string, songPaths: string[], fullSongs?: Song[]): number;
  removeFromPlaylist(id: string, path: string): boolean;
}

export interface PlaylistsV3LibraryPort {
  songList: Song[];
  songLookup: Map<string, Song>;
  setExtraSong(song: Song): void;
}

export interface PlaylistsV3Deps {
  collections: PlaylistsV3CollectionsPort;
  library: PlaylistsV3LibraryPort;
}

const PLAYLIST_KEY_STORAGE = 'xianyu_sync_v3_playlist_keymap_v1';

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function loadKeyMap(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(PLAYLIST_KEY_STORAGE) ?? '{}');
    const record = asRawRecord(parsed);
    if (!record) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(record)) {
      if (typeof value === 'string' && value) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

function saveKeyMap(map: Record<string, string>): void {
  try {
    localStorage.setItem(PLAYLIST_KEY_STORAGE, JSON.stringify(map));
  } catch {
    // 持久化失败不影响本会话映射
  }
}

export function playlistMetadataPayload(playlist: Playlist, key: string): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    id: playlist.id,
    cloudId: playlist.cloudId || key,
    name: playlist.name,
    coverUrl: playlist.cloudCoverUrl || playlist.coverPath || '',
    cloudCoverUrl: playlist.cloudCoverUrl || playlist.coverPath || '',
    isFavorite: playlist.isFavorite === true,
    createdAt: playlist.createdAt ?? '',
  };
  if (playlist.sourcePluginId) payload.sourcePluginId = playlist.sourcePluginId;
  if (playlist.sourceUrl) payload.sourceUrl = playlist.sourceUrl;
  if (typeof playlist.renamedAt === 'number' && Number.isFinite(playlist.renamedAt)) {
    payload.renamedAt = playlist.renamedAt;
  }
  return payload;
}

/** 歌单内歌曲收集：与 playlistSyncService.collectPlaylistSongs 同口径。 */
export function collectPlaylistSongs(deps: Pick<PlaylistsV3Deps, 'library'>, playlist: Playlist): Song[] {
  const songs: Song[] = Array.isArray(playlist.songs) ? [...playlist.songs] : [];
  const songMap = new Map<string, Song>();
  for (const song of deps.library.songList) songMap.set(song.path, song);
  for (const path of playlist.songPaths) {
    if (songs.some((song) => song.path === path)) continue;
    const song = songMap.get(path) ?? deps.library.songLookup.get(path);
    if (song) songs.push(song);
  }
  return songs;
}

/** 远端 tombstone 的精确定位：只返回 songHash 命中的本地歌曲，其余本地歌不动。 */
export function playlistSongTombstoneVictim(
  songs: Song[],
  hashes: string[],
  songHash: string,
): Song | null {
  if (!songHash) return null;
  const index = hashes.indexOf(songHash);
  return index >= 0 ? songs[index] ?? null : null;
}

function songPayloadToSong(raw: unknown): Song | null {
  const record = asRawRecord(raw);
  if (!record) return null;
  const normalized = toSyncSongPayload(record);
  if (!normalized.path) return null;
  return syncPayloadToSong(normalized);
}

function findPlaylistByKey(deps: PlaylistsV3Deps, key: string, keyMap: Record<string, string>): Playlist | undefined {
  const mappedLocalId = Object.keys(keyMap).find((localId) => keyMap[localId] === key);
  return deps.collections.playlists.find((playlist) =>
    playlist.cloudId === key || (mappedLocalId !== undefined && playlist.id === mappedLocalId));
}

function keyForPlaylist(playlist: Playlist, keyMap: Record<string, string>): string {
  return playlist.cloudId || keyMap[playlist.id]
    || playlistStableLocalId(playlist.id, playlist.name, playlist.createdAt);
}

function applyMetadata(deps: PlaylistsV3Deps, playlist: Playlist, payload: Record<string, unknown>): void {
  const name = text(payload.name);
  if (name) playlist.name = name;
  const cloudCover = text(payload.cloudCoverUrl) || text(payload.coverUrl);
  if (cloudCover) playlist.cloudCoverUrl = cloudCover;
  playlist.isFavorite = payload.isFavorite === true;
  const sourcePluginId = text(payload.sourcePluginId);
  const sourceUrl = text(payload.sourceUrl);
  if (sourcePluginId) playlist.sourcePluginId = sourcePluginId;
  if (sourceUrl) playlist.sourceUrl = sourceUrl;
  if (typeof payload.createdAt === 'string' && payload.createdAt) playlist.createdAt = payload.createdAt;
  if (typeof payload.renamedAt === 'number' && Number.isFinite(payload.renamedAt)) {
    playlist.renamedAt = payload.renamedAt;
  }
  deps.collections.setPlaylists([...deps.collections.playlists]);
}

export function createPlaylistsDomainAdapters(deps: PlaylistsV3Deps): {
  playlists: SyncV3DomainAdapter;
  playlistSongs: SyncV3DomainAdapter;
} {
  const keyMap = loadKeyMap();
  let knownSongKeys = new Map<string, { playlistKey: string; songHash: string }>();

  const playlistsAdapter: SyncV3DomainAdapter = {
    domain: 'playlists',
    syncDeletes: true,
    async collect(_baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
      const records: Record<string, unknown> = {};
      for (const playlist of deps.collections.playlists) {
        let key = keyForPlaylist(playlist, keyMap);
        if (!playlist.cloudId && !keyMap[playlist.id]) {
          keyMap[playlist.id] = key;
          saveKeyMap(keyMap);
        }
        records[key] = playlistMetadataPayload(playlist, key);
      }
      return records;
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      for (const record of [...records].sort((a, b) => a.seq - b.seq)) {
        if (record.deleted) {
          const target = findPlaylistByKey(deps, record.record_id, keyMap);
          if (target) deps.collections.deletePlaylist(target.id);
          for (const localId of Object.keys(keyMap)) {
            if (keyMap[localId] === record.record_id) delete keyMap[localId];
          }
          saveKeyMap(keyMap);
          continue;
        }
        const payload = asRawRecord(record.payload);
        if (!payload) continue;
        let target = findPlaylistByKey(deps, record.record_id, keyMap);
        if (!target) {
          const createdId = deps.collections.createPlaylist(text(payload.name) || '未命名歌单');
          if (!createdId) continue;
          deps.collections.setPlaylistCloudId(createdId, record.record_id);
          keyMap[createdId] = record.record_id;
          saveKeyMap(keyMap);
          target = deps.collections.playlists.find((playlist) => playlist.id === createdId);
          if (!target) continue;
        } else if (target.cloudId !== record.record_id) {
          deps.collections.setPlaylistCloudId(target.id, record.record_id);
          keyMap[target.id] = record.record_id;
          saveKeyMap(keyMap);
        }
        applyMetadata(deps, target, payload);
      }
    },
    async pruneMissing(activeIds: ReadonlySet<string>, previousBaseline: SyncV3Baseline): Promise<void> {
      let removed = 0;
      for (const playlist of [...deps.collections.playlists]) {
        const key = keyForPlaylist(playlist, keyMap);
        const tracked = key in previousBaseline || !!playlist.cloudId || playlist.isCloud === true;
        if (!tracked || activeIds.has(key)) continue;
        deps.collections.deletePlaylist(playlist.id);
        removed++;
      }
      if (removed > 0) {
        const activeKeys = new Set(activeIds);
        for (const localId of Object.keys(keyMap)) {
          if (!activeKeys.has(keyMap[localId])) delete keyMap[localId];
        }
        saveKeyMap(keyMap);
      }
    },
  };

  const playlistSongsAdapter: SyncV3DomainAdapter = {
    domain: 'playlist_songs',
    syncDeletes: true,
    async collect(_baseline: SyncV3Baseline): Promise<Record<string, unknown>> {
      const records: Record<string, unknown> = {};
      const nextKnown = new Map<string, { playlistKey: string; songHash: string }>();
      for (const playlist of deps.collections.playlists) {
        const key = keyForPlaylist(playlist, keyMap);
        const songs = collectPlaylistSongs(deps, playlist);
        const hashes = await computeSongHashes(songs);
        songs.forEach((song, index) => {
          const hash = hashes[index] ?? '';
          if (!hash) return;
          const id = playlistSongRecordId(key, hash);
          records[id] = {
            playlist: key,
            pos: index,
            song: songToSyncPayload(song, hash),
          };
          nextKnown.set(id, { playlistKey: key, songHash: hash });
        });
      }
      knownSongKeys = nextKnown;
      return records;
    },
    async apply(records: SyncV3Record[]): Promise<void> {
      const ordered = [...records].sort((a, b) => a.seq - b.seq);
      for (const record of ordered) {
        const payload = asRawRecord(record.payload);
        let playlistKey = text(payload?.playlist);
        let songHash = text(payload?.song_hash);
        const known = knownSongKeys.get(record.record_id);
        if (known) {
          playlistKey = playlistKey || known.playlistKey;
          songHash = songHash || known.songHash;
        }
        if (!playlistKey && record.record_id.startsWith('ps:')) {
          const body = record.record_id.slice(3);
          const split = body.lastIndexOf(':');
          if (split > 0) {
            playlistKey = body.slice(0, split);
            songHash = songHash || body.slice(split + 1);
          }
        }
        if (!playlistKey) continue;
        let playlist = findPlaylistByKey(deps, playlistKey, keyMap);
        if (!playlist && !record.deleted) {
          const name = text(payload?.playlistName) || '未命名歌单';
          const createdId = deps.collections.createPlaylist(name);
          if (!createdId) continue;
          deps.collections.setPlaylistCloudId(createdId, playlistKey);
          keyMap[createdId] = playlistKey;
          saveKeyMap(keyMap);
          playlist = deps.collections.playlists.find((item) => item.id === createdId);
        }
        if (!playlist) continue;

        if (record.deleted) {
          if (!songHash) continue;
          const songs = collectPlaylistSongs(deps, playlist);
          const hashes = await computeSongHashes(songs);
          const index = hashes.indexOf(songHash);
          if (index < 0) continue;
          const victim = songs[index];
          deps.collections.removeFromPlaylist(playlist.id, victim.path);
          if (Array.isArray(playlist.songs)) {
            playlist.songs = playlist.songs.filter((song) => song.path !== victim.path);
          }
          deps.collections.setPlaylists([...deps.collections.playlists]);
          continue;
        }

        const song = songPayloadToSong(payload?.song);
        if (!song) continue;
        const playlistSongs = collectPlaylistSongs(deps, playlist);
        const hashes = await computeSongHashes(playlistSongs);
        const incomingHash = songHash || hashes[hashes.length - 1] || '';
        if (incomingHash && hashes.includes(incomingHash)) continue;

        const matchIndex = buildLibraryMatchIndex(deps.library.songList);
        const resolvedPath = resolveLocalPath(matchIndex, song);
        const resolvedSong: Song = resolvedPath === song.path ? song : { ...song, path: resolvedPath };
        if (!deps.library.songLookup.has(resolvedPath)) deps.library.setExtraSong(resolvedSong);
        deps.collections.addSongsToPlaylist(playlist.id, [resolvedPath], [resolvedSong]);
      }
    },
    async pruneMissing(activeIds: ReadonlySet<string>, previousBaseline: SyncV3Baseline): Promise<void> {
      for (const playlist of [...deps.collections.playlists]) {
        const key = keyForPlaylist(playlist, keyMap);
        const tracksSongs = !!playlist.cloudId || Object.keys(previousBaseline).some((id) => id.startsWith(`ps:${key}:`));
        if (!tracksSongs) continue;
        const songs = collectPlaylistSongs(deps, playlist);
        const hashes = await computeSongHashes(songs);
        for (let i = songs.length - 1; i >= 0; i--) {
          const song = songs[i];
          const hash = hashes[i] ?? '';
          const id = hash ? playlistSongRecordId(key, hash) : '';
          if (id && activeIds.has(id)) continue;
          deps.collections.removeFromPlaylist(playlist.id, song.path);
          if (Array.isArray(playlist.songs)) {
            playlist.songs = playlist.songs.filter((item) => item.path !== song.path);
          }
        }
      }
      deps.collections.setPlaylists([...deps.collections.playlists]);
    },
  };

  return { playlists: playlistsAdapter, playlistSongs: playlistSongsAdapter };
}
