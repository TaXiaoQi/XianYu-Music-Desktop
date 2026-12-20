import { hostWeapiEncrypt } from '../tauri/hostCryptoApi';
import { decodeName, formatSingerName } from '../../utils/musicFormat';
import type { PluginSearchResult } from '../../types';
import { asRawRecord, type PluginRawItem } from './pluginRawData';
import { errorMessageText } from '../../utils/errorMessage';
import {
  createSearchResult,
  formatPlayTime,
  httpFetch,
  log,
  type WyTrackMetaPatch,
} from './playlistImportBase';

// 歌单导入内置实现已下沉 Rust（src-tauri music/playlist_fetcher/wy.rs），
// 本文件仅保留 TrackMeta 富字段补齐链路（fetchWyTrackMetaByIds）。

// ==================== 加密工具（Rust host_crypto 计算） ====================

function weapiEncrypt(object: Record<string, unknown>): Promise<{ params: string; encSecKey: string }> {
  return hostWeapiEncrypt(JSON.stringify(object));
}

// ==================== 歌曲详情（TrackMeta 共享） ====================

async function fetchWyMusicDetailList(ids: string[]): Promise<PluginSearchResult[]> {
  if (ids.length === 0) return [];

  const MAX_RETRY = 2;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= MAX_RETRY; attempt++) {
    try {
      const encrypted = await weapiEncrypt({
        c: '[' + ids.map(id => `{"id":${id}}`).join(',') + ']',
        ids: '[' + ids.join(',') + ']',
      });

      const resp = await httpFetch(
        'https://music.163.com/weapi/v3/song/detail',
        'POST',
        {
          'Content-Type': 'application/x-www-form-urlencoded',
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
          'Origin': 'https://music.163.com',
          'Referer': 'https://music.163.com/',
        },
        `params=${encodeURIComponent(encrypted.params)}&encSecKey=${encodeURIComponent(encrypted.encSecKey)}`,
      );

      const rawBody = resp.body;
      const body = asRawRecord(rawBody);
      if (body && body.code === 200) {
        const songs = Array.isArray(body.songs) ? body.songs : [];
        const list: PluginSearchResult[] = [];
        for (const trackValue of songs) {
          const track = asRawRecord(trackValue);
          if (!track) continue;
          const parsed = parseWyTrack(track as PluginRawItem);
          if (parsed) list.push(parsed);
        }
        log(`fetchWyMusicDetailList: requested=${ids.length}, parsed=${list.length}, attempt=${attempt + 1}`);
        return list;
      }

      log(`fetchWyMusicDetailList: attempt=${attempt + 1} code=${String(body?.code)}, body=${typeof rawBody === 'string' ? rawBody.substring(0, 200) : String(JSON.stringify(rawBody) ?? '').substring(0, 200)}`);
      lastError = new Error(`code=${String(body?.code ?? 'unknown')}`);
    } catch (e: unknown) {
      log(`fetchWyMusicDetailList: attempt=${attempt + 1} exception: ${errorMessageText(e)}`);
      lastError = e;
    }

    if (attempt < MAX_RETRY) {
      await new Promise(r => setTimeout(r, 300));
    }
  }

  throw new Error(`网易云歌曲详情获取失败: ${lastError ? errorMessageText(lastError) : 'unknown'}`);
}

export async function fetchWyTrackMetaByIds(
  ids: string[],
): Promise<Map<string, WyTrackMetaPatch>> {
  const patches = new Map<string, WyTrackMetaPatch>();
  const validIds = ids.filter(id => /^\d+$/.test(id));
  if (validIds.length === 0) return patches;

  try {
    const BATCH_SIZE = 1000;
    for (let offset = 0; offset < validIds.length; offset += BATCH_SIZE) {
      const batch = validIds.slice(offset, offset + BATCH_SIZE);
      const details = await fetchWyMusicDetailList(batch);
      for (const detail of details) {
        patches.set(String(detail.id), {
          coverUrl: detail.coverUrl || '',
          durationMs: detail.duration || 0,
        });
      }
    }
  } catch (e: unknown) {
    log(`fetchWyTrackMetaByIds failed: ${errorMessageText(e)}`);
  }

  return patches;
}

// ==================== 歌单全量（v3 trackIds + weapi 批量详情） ====================

/// 匿名 v6/playlist/detail 的 tracks 明细只吐 10 条（trackIds 却是全量）——
/// 歌单全量走 v3 detail 拿全量 trackIds，再 weapi song/detail 批量补详情，
/// 与 wy.js 插件（40/批缓存续页）/ Rust playlist_fetcher wy.rs 同源
export async function fetchWySheetAllTracks(playlistId: string): Promise<PluginSearchResult[]> {
  if (!/^\d+$/.test(playlistId)) return [];

  const resp = await httpFetch(
    `https://music.163.com/api/v3/playlist/detail?id=${playlistId}&n=5000`,
    'GET',
    {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
      'Referer': 'https://music.163.com/',
      Cookie: 'MUSIC_A=1',
    },
  );
  const body = asRawRecord(resp.body);
  const playlist = asRawRecord(body?.playlist);
  const trackIds: unknown[] = Array.isArray(playlist?.trackIds) ? playlist.trackIds : [];
  const ids = trackIds.map(t => String(asRawRecord(t)?.id ?? '')).filter(id => /^\d+$/.test(id));
  if (ids.length === 0) {
    log(`fetchWySheetAllTracks: playlist ${playlistId} 无 trackIds（code=${String(body?.code)}）`);
    return [];
  }

  const BATCH_SIZE = 1000;
  const all: PluginSearchResult[] = [];
  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    all.push(...(await fetchWyMusicDetailList(ids.slice(offset, offset + BATCH_SIZE))));
  }
  log(`fetchWySheetAllTracks: playlist ${playlistId} trackIds=${ids.length}, details=${all.length}`);
  return all;
}

function parseWyTrack(track: PluginRawItem): PluginSearchResult | null {
  const id = String(track.id ?? '');
  if (!id || id === '0') return null;

  const name = decodeName(track.name || '');
  const ar = track.ar || track.artists || [];
  const al = asRawRecord(track.al) ?? asRawRecord(track.album) ?? {};
  const duration = Number(track.dt || track.duration) || 0;
  const img = al.picUrl || asRawRecord(track.album)?.picUrl || '';
  const singerName = formatSingerName(ar);

  const rawData = {
    songmid: id,
    name,
    singer: singerName,
    source: 'wy',
    interval: formatPlayTime(Math.floor(duration / 1000)),
  };

  return createSearchResult({
    id,
    title: name,
    artist: singerName,
    album: decodeName(String(al.name || '')),
    coverUrl: typeof img === 'string' ? img : '',
    duration,
    platform: '网易云',
    sourceKey: 'wy',
    rawData,
  });
}
