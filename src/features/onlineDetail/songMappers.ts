import type { Song, PluginSearchResult } from '../../types';
import { asRawRecord } from '../../services/domain/pluginRawData';
import type { PluginAlbumResult } from '../../services/domain/pluginEngine';
import type { LxSearchResultItem } from '../../services/domain/lxMusicSdk';
import { parseIntervalToSeconds } from '../../services/domain/remoteSong';
import { extractDurationMs } from '../../services/domain/pluginResultMappers';

/** LX 结果映射出的扩展 Song（携带 LX 专属字段供播放链路使用） */
export type LxDetailSong = Song & Record<string, unknown>;

export interface SongMapperContext {
  isAlbumType: () => boolean;
  albumTitle: () => string;
}

/**
 * 在线详情行 → Song 的映射（专辑名缺省回落容器标题）。
 */
export function createOnlineDetailSongMappers(context: SongMapperContext) {
  const { isAlbumType, albumTitle } = context;

  function mfResultToSong(item: PluginSearchResult): Song {
    const artistNames = item.artist ? item.artist.split(/[、,/&]/).filter(Boolean).map(s => s.trim()) : ['未知歌手'];

    let album = item.album || '';
    if (!album && item.rawData) {
      const raw = item.rawData;
      const rawAl = asRawRecord(raw.al);
      const rawAlbum = asRawRecord(raw.album);
      album = (typeof rawAl?.name === 'string' ? rawAl.name : '')
        || (typeof rawAlbum?.name === 'string' ? rawAlbum.name : '')
        || (typeof raw.albumName === 'string' ? raw.albumName : '')
        || '';
    }
    if (!album && isAlbumType() && albumTitle()) {
      album = albumTitle();
    }
    album = album || '未知专辑';

    let durationMs = item.duration || 0;
    if ((!durationMs || durationMs <= 0) && item.rawData) {
      durationMs = extractDurationMs(item.rawData);
    }

    return {
      name: item.title,
      title: item.title,
      path: `plugin://${item.platform}/${item.id}`,
      artist: item.artist || '未知歌手',
      artist_names: artistNames,
      effective_artist_names: artistNames,
      album,
      album_artist: item.artist || '未知歌手',
      album_key: `${album}-${item.artist || '未知歌手'}`,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: Math.floor((durationMs || 0) / 1000),
      cover_thumb_path: item.coverUrl || '',
      source_type: 'plugin',
      remote_source_id: `plugin://${item.platform}/${item.id}`,
      rawData: item,
    };
  }

  function lxResultToSong(item: LxSearchResultItem): LxDetailSong {
    const artistNames = item.singer ? item.singer.split('、').filter(Boolean) : ['未知歌手'];
    const songDuration = parseIntervalToSeconds(item.interval);
    const album = item.albumName || (isAlbumType() ? albumTitle() : '') || '未知专辑';
    return {
      name: item.name,
      title: item.name,
      path: `lx://${item.source}/${item.songmid}`,
      artist: item.singer || '未知歌手',
      artist_names: artistNames,
      effective_artist_names: artistNames,
      album,
      album_artist: item.singer || '未知歌手',
      album_key: `${album}-${item.singer || '未知歌手'}`,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: songDuration,
      cover_thumb_path: item.img || '',
      source_type: 'remote',
      remote_source_id: `lx://${item.source}/${item.songmid}`,
      _hash: item.hash,
      _types: item._types,
      _copyrightId: item.copyrightId,
      _songmid: item.songmid,
      _source: item.source,
      _songId: item.songId,
      _strMediaMid: item.strMediaMid,
      _albumMid: item.albumMid,
      _albumId: item.albumId,
      rawData: item,
    };
  }

  return {
    mfResultToSong,
    lxResultToSong,
  };
}

/** MF 平台歌曲 id 提取（QQ/酷狗/其余平台的 raw 字段差异） */
export function extractMfSongId(s: PluginSearchResult, isQQ: boolean, isKugou: boolean): string {
  const raw = s.rawData || {};
  if (isQQ) {
    return String(s.id || s.platformId || raw.songmid || raw.mid || raw.songMid || '').trim();
  }
  if (isKugou) {
    for (const c of [s.id, s.platformId, raw.hash, raw.Hash, raw.FileHash, raw.fileHash, raw.mixsongid, raw.MixSongID, raw.audioId, raw.Audioid]) {
      if (c === undefined || c === null) continue;
      const n = String(c).trim();
      if (n) return n;
    }
    return '';
  }
  for (const c of [s.id, s.platformId, raw.rid, raw.musicrid, raw.MUSICRID, raw.musicRid, raw.musicId]) {
    if (c === undefined || c === null) continue;
    const n = String(c).replace(/^MUSIC_/i, '').trim();
    if (n) return n;
  }
  return '';
}

/** 歌手专辑 tab 无专辑接口时，从歌曲结果聚合出专辑列表 */
export function deriveAlbumsFromMfSongs(songResults: PluginSearchResult[]): PluginAlbumResult[] {
  const albumMap = new Map<string, PluginAlbumResult>();
  for (const song of songResults) {
    const albumName = song.album || '';
    if (!albumName) continue;
    const key = albumName.toLowerCase();
    const existing = albumMap.get(key);
    if (existing) {
      existing.songCount = (existing.songCount ?? 0) + 1;
      if (!existing.coverUrl && song.coverUrl) existing.coverUrl = song.coverUrl;
      continue;
    }
    albumMap.set(key, {
      id: String(song.rawData?.albumId || song.rawData?.al?.id || albumName),
      name: albumName,
      artist: song.artist || '',
      coverUrl: song.coverUrl || '',
      platform: song.platform || '',
      platformId: String(song.rawData?.albumId || song.rawData?.al?.id || albumName),
      pluginId: '',
      rawData: song.rawData,
    });
  }
  return [...albumMap.values()];
}
