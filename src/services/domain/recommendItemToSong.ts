import { CloudFile } from '../cloud/cloudTypes';
import { cloudFileToSong } from '../../features/library/cloudFolderTree';
import { extractDurationMs } from './pluginResultMappers';
import { parseIntervalToSeconds } from './remoteSong';
import { asRawRecord } from './pluginRawData';
import type { PluginSearchResult, Song } from '../../types';
import type { DailyRecommendItem } from './dailyRecommendTypes';

type LocalSongLookup = (path: string) => Song | null | undefined;

/**
 * 将服务端推荐/猜你喜欢返回的 DailyRecommendItem 映射为播放器 Song（日推与猜你喜欢共用）。
 * 本地曲库条目通过 localLookup 查回完整 Song，缺失时构造最小本地壳保底展示。
 */
export function recommendItemToSong(item: DailyRecommendItem, localLookup?: LocalSongLookup): Song {
  // 本地库条目：按路径查回库内完整 Song（本地歌播放/收藏/上下文菜单全兼容）
  if (item.localPath) {
    const stored = localLookup?.(item.localPath);
    if (stored) return stored;
    // 歌曲可能已被移出曲库：构造最小 Song 壳保底展示
    const s = item.song;
    const artistNames = s.artist
      ? s.artist.split(/[、,/&]/).filter(Boolean).map(t => t.trim())
      : ['未知歌手'];
    const album = s.album || '未知专辑';
    return {
      name: s.title,
      title: s.title,
      path: item.localPath,
      artist: s.artist || '未知歌手',
      artist_names: artistNames,
      effective_artist_names: artistNames,
      album,
      album_artist: s.artist || '未知歌手',
      album_key: `${album}-${s.artist || '未知歌手'}`,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: Math.floor((s.duration || 0) / 1000),
      cover_thumb_path: s.coverUrl || '',
      source_type: 'local',
      rawData: s,
    };
  }

  // 网盘条目：解析 cloudCtx 载荷构造 cloud:// Song（与网盘浏览页 cloudFileToSong 同链路）
  const cloud = item.cloudCtx;
  if (cloud?.fileJson) {
    try {
      const file = CloudFile.fromJson(JSON.parse(cloud.fileJson));
      if (file.id) {
        return cloudFileToSong(file, cloud.providerId, cloud.providerName, cloud.accountId);
      }
    } catch {
      /* 载荷损坏时回落插件占位展示 */
    }
  }

  // lx 源条目：与搜索页 lxResultToSong 同构，播放走 lx:// 解析链路
  const lx = item.lxItem;
  if (lx?.songmid && lx.source) {
    const artistNames = lx.singer
      ? lx.singer.split(/[、,/&]/).filter(Boolean).map(s => s.trim())
      : ['未知歌手'];
    const album = lx.albumName || '未知专辑';
    const songPath = `lx://${lx.source}/${lx.songmid}`;
    return {
      name: lx.name,
      title: lx.name,
      path: songPath,
      artist: lx.singer || '未知歌手',
      artist_names: artistNames,
      effective_artist_names: artistNames,
      album,
      album_artist: lx.singer || '未知歌手',
      album_key: `${album}-${lx.singer || '未知歌手'}`,
      is_various_artists_album: false,
      collapse_artist_credits: false,
      duration: Math.floor(parseIntervalToSeconds(lx.interval)),
      cover_thumb_path: lx.img || '',
      source_type: 'remote',
      remote_source_id: songPath,
      _hash: lx.hash,
      _types: lx._types,
      _copyrightId: lx.copyrightId,
      _songmid: lx.songmid,
      _source: lx.source,
      _songId: lx.songId,
      _strMediaMid: lx.strMediaMid,
      _albumMid: lx.albumMid,
      _albumId: lx.albumId,
      rawData: lx,
    };
  }

  const result: PluginSearchResult = item.song;
  const artistNames = result.artist
    ? result.artist.split(/[、,/&]/).filter(Boolean).map(s => s.trim())
    : ['未知歌手'];

  let album = result.album || '';
  if (!album) {
    const raw = asRawRecord(result.rawData);
    if (raw) {
      const al = asRawRecord(raw.al);
      const rawAlbum = asRawRecord(raw.album);
      album = (typeof al?.name === 'string' ? al.name : '')
        || (typeof rawAlbum?.name === 'string' ? rawAlbum.name : '')
        || (typeof raw.albumName === 'string' ? raw.albumName : '')
        || '';
    }
  }
  album = album || '未知专辑';

  let durationMs = result.duration || 0;
  if ((!durationMs || durationMs <= 0) && result.rawData) {
    durationMs = extractDurationMs(result.rawData);
  }

  return {
    name: result.title,
    title: result.title,
    path: `plugin://${result.platform}/${result.id}`,
    artist: result.artist || '未知歌手',
    artist_names: artistNames,
    effective_artist_names: artistNames,
    album,
    album_artist: result.artist || '未知歌手',
    album_key: `${album}-${result.artist || '未知歌手'}`,
    is_various_artists_album: false,
    collapse_artist_credits: false,
    duration: Math.floor((durationMs || 0) / 1000),
    cover_thumb_path: result.coverUrl || '',
    source_type: 'plugin',
    remote_source_id: `plugin://${result.platform}/${result.id}`,
    rawData: result,
  };
}
