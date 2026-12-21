
import type { Song } from '../../types';
import { getStoredAuth } from '../auth/authService';
import { isPluginSong } from '../../utils/pluginSong';
import { isRemoteSong } from '../../utils/remoteSong';
import { tauriInvoke } from '../tauri/invoke';
import type { SyncSongPayload, SyncSongType, PlaylistType } from './playlistSyncTypes';
import { asRawRecord, toPluginRawItem } from './pluginRawData';
import { warnBoundaryIssue } from '../../utils/boundaryDiagnostics';

export function getCiyuanxiId(): string | null {
  const auth = getStoredAuth();
  return auth?.user?.ciyuanxi_id ?? null;
}

function isOnlineSong(song: Song): boolean {
  return (
    isRemoteSong(song)
    || isPluginSong(song)
    || song.path?.startsWith('lx://') === true
    || song.path?.startsWith('plugin://') === true
    || song.path?.startsWith('http://') === true
    || song.path?.startsWith('https://') === true
  );
}

function classifySyncSong(song: Song): SyncSongType {
  if (song.source_type === 'local') return 'local';
  if (song.source_type === 'remote' || song.source_type === 'plugin') return 'online';
  return isOnlineSong(song) ? 'online' : 'local';
}

export function classifySyncPlaylist(songs: Song[]): PlaylistType {
  if (songs.length === 0) return 'local';
  const types = new Set(songs.map(classifySyncSong));
  if (types.size === 1) {
    return types.has('local') ? 'local' : 'online';
  }
  return 'mixed';
}

/** v2 协议 song_hash：online=md5(path)，local=md5(name|artist|local)（与 Server song_diff_key 回退式对齐）。
 * 协议实现单点化在 Rust Core（xianyu_core::host_crypto::playlist_song_hash），
 * 在线/本地的分类是业务逻辑，保留在前端判好后传参。 */
function buildSongHashEntry(song: Song): { path: string | null; name: string; artist: string } {
  return {
    path: isOnlineSong(song) && song.path ? song.path : null,
    name: song.title || song.name || '',
    artist: song.artist || '',
  };
}

/** 批量计算 song_hash（一次 IPC，保持入参顺序；歌单/收藏同步上报多首时使用）。 */
export async function computeSongHashes(songs: Song[]): Promise<string[]> {
  if (songs.length === 0) return [];
  return tauriInvoke('host_playlist_song_hashes', {
    entries: songs.map(buildSongHashEntry),
  });
}

function buildOnlineSyncExtra(song: Song): {
  musicInfo?: Record<string, unknown>;
  coverUrl?: string;
  source?: string;
} {
  const path = song.path || '';
  if (!path.startsWith('lx://')) return {};
  const parts = path.replace('lx://', '').split('/');
  const source = parts[0];
  const songmid = parts.slice(1).join('/');
  if (!source || !songmid) return {};

  const songRecord = song as Song & Record<string, unknown>;
  const rawData = asRawRecord(song.rawData);

  const coverThumb =
    typeof song.cover_thumb_path === 'string' ? song.cover_thumb_path : '';
  const img = (typeof songRecord.img === 'string' ? songRecord.img : '')
    || (rawData && typeof rawData.img === 'string' ? rawData.img : '')
    || '';
  const coverUrl =
    /^https?:/.test(coverThumb) ? coverThumb
    : /^https?:/.test(img) ? img
    : '';

  const rawTypes = songRecord._types ?? rawData?._types;
  const hash = songRecord._hash ?? songRecord.hash ?? rawData?.hash ?? (source === 'kg' ? songmid : undefined);

  const musicInfo: Record<string, unknown> = {
    songId: songmid,
    name: song.name || song.title || songmid,
    singer: song.artist || '',
    albumName: song.album || '',
    source,
    songmid,
    ...(hash != null ? { hash } : {}),
    copyrightId: songRecord._copyrightId ?? songRecord.copyrightId ?? rawData?.copyrightId,
    strMediaMid: songRecord._strMediaMid ?? songRecord.strMediaMid ?? rawData?.strMediaMid,
    albumId: songRecord._albumId ?? songRecord.albumId ?? rawData?.albumId,
    albumMid: songRecord._albumMid ?? songRecord.albumMid ?? rawData?.albumMid,
    interval: songRecord.interval ?? rawData?.interval ?? '',
    img: coverUrl,
    ...(rawTypes ? { _types: rawTypes } : {}),
    types: rawData?.types,
  };

  return {
    musicInfo,
    ...(coverUrl ? { coverUrl } : {}),
    source,
  };
}

export function songToSyncPayload(song: Song, songHash: string): SyncSongPayload {
  const payload: SyncSongPayload = {
    ...song,
    syncType: classifySyncSong(song),
    song_hash: songHash,
  };
  if (classifySyncSong(song) === 'online') {
    const extra = buildOnlineSyncExtra(song);
    if (extra.musicInfo) payload.musicInfo = extra.musicInfo;
    if (extra.coverUrl) payload.coverUrl = extra.coverUrl;
    if (extra.source) payload.source = extra.source;
  }
  return payload;
}

function payloadText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function payloadStringList(field: string, value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value)) {
    warnBoundaryIssue('syncSongPayload', `${field} 不是数组，已忽略`, value);
    return [];
  }
  const valid: string[] = [];
  for (const item of value) {
    if (typeof item === 'string') {
      valid.push(item);
    } else if (item != null) {
      warnBoundaryIssue('syncSongPayload', `${field} 含非字符串条目，已忽略`, item);
    }
  }
  return valid;
}

/** 将 Core/客户端原始曲目对象按运行时字段校验规整为同步上传载荷。 */
export function toSyncSongPayload(record: Record<string, unknown>): SyncSongPayload {
  const sourceType = record.source_type === 'local'
    || record.source_type === 'remote'
    || record.source_type === 'plugin'
    ? record.source_type
    : undefined;
  if (record.source_type != null && sourceType === undefined) {
    warnBoundaryIssue('syncSongPayload', 'source_type 非法，已忽略', record.source_type);
  }
  const durationRaw = typeof record.duration === 'number' ? record.duration : Number(record.duration);
  if (record.duration != null && !Number.isFinite(durationRaw)) {
    warnBoundaryIssue('syncSongPayload', 'duration 非有效数字，已归零', record.duration);
  }
  const artist = payloadText(record.artist, '未知歌手');
  const album = payloadText(record.album, '未知专辑');
  const artistNames = payloadStringList('artist_names', record.artist_names);
  const effectiveArtistNames = payloadStringList('effective_artist_names', record.effective_artist_names);
  const name = payloadText(record.name ?? record.title, '');
  const path = payloadText(record.path, '');
  if (!name) warnBoundaryIssue('syncSongPayload', '曲目缺少 name/title，已使用空名称');
  if (!path) warnBoundaryIssue('syncSongPayload', '曲目缺少有效 path');
  const payload: SyncSongPayload = {
    ...record,
    name,
    path,
    artist,
    artist_names: artistNames.length > 0 ? artistNames : (artist ? [artist] : []),
    effective_artist_names: effectiveArtistNames.length > 0 ? effectiveArtistNames : (artist ? [artist] : []),
    album,
    album_artist: payloadText(record.album_artist, artist),
    album_key: payloadText(record.album_key, `${album}-${artist}`),
    is_various_artists_album: record.is_various_artists_album === true,
    collapse_artist_credits: record.collapse_artist_credits === true,
    duration: Number.isFinite(durationRaw) ? durationRaw : 0,
    source_type: sourceType,
    rawData: toPluginRawItem(record.rawData),
  };
  if (typeof record.title === 'string') payload.title = record.title;
  return payload;
}

const MOBILE_PLATFORM_TO_LX_SOURCE: Record<string, string> = {
  '网易云音乐': 'wy',
  '网易音乐': 'wy',
  'QQ音乐': 'tx',
  'qq音乐': 'tx',
  '酷我音乐': 'kw',
  '酷狗音乐': 'kg',
  '咪咕音乐': 'mg',
  '哔哩哔哩': 'bilibili',
  'bilibili': 'bilibili',
};

function tryConvertMobilePluginPathToLx(
  path: string,
  payload: SyncSongPayload,
): { path: string; lxSource: string | null; songmid: string | null } {
  if (!path.startsWith('plugin://')) return { path, lxSource: null, songmid: null };
  try {
    const withoutScheme = path.slice('plugin://'.length);
    const slashIdx = withoutScheme.indexOf('/');
    if (slashIdx < 0) return { path, lxSource: null, songmid: null };
    const rawPlatform = withoutScheme.slice(0, slashIdx);
    const rawSongId = withoutScheme.slice(slashIdx + 1);
    const platform = decodeURIComponent(rawPlatform);
    const songId = decodeURIComponent(rawSongId);
    const lxSource = MOBILE_PLATFORM_TO_LX_SOURCE[platform] ?? null;
    if (!lxSource || !songId) return { path, lxSource: null, songmid: null };
    const musicInfo = asRawRecord(asRawRecord(payload)?.musicInfo);
    const songmid = String(musicInfo?.songmid || musicInfo?.mid || songId);
    const lxPath = `lx://${lxSource}/${encodeURIComponent(songmid)}`;
    return { path: lxPath, lxSource, songmid };
  } catch {
    return { path, lxSource: null, songmid: null };
  }
}

export function syncPayloadToSong(song: SyncSongPayload): Song {
  const payload = song as SyncSongPayload;
  const title = payload.title || payload.name || '';
  const artist = payload.artist || '未知歌手';
  const album = payload.album || '未知专辑';
  const artistNames = payload.artist_names?.length
    ? payload.artist_names
    : artist.split(/[、,/&]|\sft\.?\s/i).map(s => s.trim()).filter(Boolean);

  const rawDuration = payload.duration || 0;
  const duration = rawDuration > 10000 ? Math.round(rawDuration / 1000) : rawDuration;

  const payloadRecord = asRawRecord(payload) ?? {};
  const coverThumbPath = String(payload.cover_thumb_path || payloadRecord.coverUrl || '');

  const { path: resolvedPath, lxSource, songmid } = tryConvertMobilePluginPathToLx(
    payload.path,
    payload,
  );

  const lxExtra: Record<string, unknown> = {};
  if (lxSource && songmid) {
    const musicInfo = asRawRecord(payloadRecord.musicInfo);
    if (musicInfo) {
      if (musicInfo._types) lxExtra._types = musicInfo._types;
      if (musicInfo.hash || musicInfo['320hash']) lxExtra._hash = musicInfo.hash || musicInfo['320hash'];
      if (musicInfo.strMediaMid) lxExtra._strMediaMid = musicInfo.strMediaMid;
      if (musicInfo.albumMid || musicInfo.albummid) lxExtra._albumMid = musicInfo.albumMid || musicInfo.albummid;
      if (musicInfo.albumId || musicInfo.album_id) lxExtra._albumId = musicInfo.albumId || musicInfo.album_id;
      if (musicInfo.copyrightId) lxExtra._copyrightId = musicInfo.copyrightId;
      if (musicInfo.songId || musicInfo.songid) lxExtra._songId = musicInfo.songId || musicInfo.songid;
      lxExtra.rawData = { ...musicInfo, source: lxSource, songmid };
    }
  }

  return {
    ...payload,
    ...lxExtra,
    name: payload.name || title,
    title,
    path: resolvedPath,
    artist,
    artist_names: artistNames.length > 0 ? artistNames : [artist],
    effective_artist_names: payload.effective_artist_names?.length
      ? payload.effective_artist_names
      : (artistNames.length > 0 ? artistNames : [artist]),
    album,
    album_artist: payload.album_artist || artist,
    album_key: payload.album_key || `${album}-${artist}`,
    is_various_artists_album: payload.is_various_artists_album ?? false,
    collapse_artist_credits: payload.collapse_artist_credits ?? false,
    duration,
    cover_thumb_path: coverThumbPath,
    source_type: payload.source_type ?? (payload.syncType === 'online' ? 'remote' : 'local'),
  };
}

export function firstRemoteSongCover(songs: Array<{ cover_thumb_path?: string; coverUrl?: string }> | undefined): string {
  for (const s of songs ?? []) {
    const c = s?.cover_thumb_path || s?.coverUrl || '';
    if (typeof c === 'string' && /^https?:\/\//i.test(c)) return c;
  }
  return '';
}