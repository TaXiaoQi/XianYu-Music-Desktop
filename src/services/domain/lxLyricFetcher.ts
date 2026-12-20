import type { Song } from '../../types';
import { errorMessageText } from '../../utils/errorMessage';
import { getStoredPlugins } from './pluginEngine';
import { ensureLxPluginInstance, lxPluginGetLyric } from './lxPluginEngine';
import { lyricsApi } from '../tauri/lyricsApi';
import { buildLxLyricsRawCoreFirst } from './lxLyricsBuilder';
import { fallbackMethodDisabled } from '../fallbackModules/registry';
import { kFallbackModuleLxLyric } from '../fallbackModules/types';
// ==================== Types ==================== 
interface LxLyricResult {
  lyric: string;
  tlyric: string;
  rlyric: string;
  lxlyric: string;
}
export interface LxSongInfo {
  songmid: string | number;
  hash?: string;
  name: string;
  singer: string;
  albumName?: string;
  interval?: string;
  _interval?: number;
  songId?: string | number;
  strMediaMid?: string;
  albumMid?: string;
  albumId?: string | number;
  copyrightId?: string;
  source?: string;
}
// ==================== Song Info Cache ==================== 
const songInfoCache = new Map<string, LxSongInfo>();
const MAX_CACHE_SIZE = 200;
function normalizeOptionalString(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  const text = String(value);
  return text.length > 0 ? text : undefined;
}

function normalizeLxSongInfo(songInfo: LxSongInfo): LxSongInfo & { songmid: string } {
  return {
    ...songInfo,
    songmid: String(songInfo.songmid),
    hash: normalizeOptionalString(songInfo.hash),
    name: String(songInfo.name || ''),
    singer: String(songInfo.singer || ''),
    albumName: normalizeOptionalString(songInfo.albumName),
    interval: normalizeOptionalString(songInfo.interval),
    strMediaMid: normalizeOptionalString(songInfo.strMediaMid),
    albumMid: normalizeOptionalString(songInfo.albumMid),
    copyrightId: normalizeOptionalString(songInfo.copyrightId),
    source: normalizeOptionalString(songInfo.source),
  };
}

export function cacheLxSongInfo(source: string, songmid: string | number, info: LxSongInfo): void {
  const normalizedInfo = normalizeLxSongInfo(info);
  const key = `${source}/${String(songmid)}`;
  if (songInfoCache.size >= MAX_CACHE_SIZE) {
    const firstKey = songInfoCache.keys().next().value;
    if (firstKey) songInfoCache.delete(firstKey);
  }
  songInfoCache.set(key, normalizedInfo);
}
function getCachedLxSongInfo(source: string, songmid: string | number): LxSongInfo | null {
  return songInfoCache.get(`${source}/${String(songmid)}`) ?? null;
}
// ==================== Unified Entry Point ==================== 
async function fetchLxLyric(
  source: LxDirectSource,
  songInfo: LxSongInfo,
): Promise<LxLyricResult | null> {
  // lx_lyric 链路固定原生实现；服务端签名配置可关闭该链路（关闭即返回空）
  if (fallbackMethodDisabled(kFallbackModuleLxLyric, 'fetchLyric')) return null;
  return fetchLxLyricBuiltin(source, songInfo);
}

async function fetchLxLyricBuiltin(
  source: LxDirectSource,
  songInfo: LxSongInfo,
): Promise<LxLyricResult | null> {
  try {
    const normalizedSongInfo = normalizeLxSongInfo(songInfo);
    const result = await lyricsApi.fetchLyricFromSource(source, normalizedSongInfo);
    return result;
  } catch (e: unknown) {
    console.warn(`[lxLyricFetcher] 获取 ${source} 歌词失败:`, errorMessageText(e));
    return null;
  }
}

const LX_SOURCES = new Set(['kw', 'kg', 'tx', 'wy', 'mg', 'qs']);

type LxDirectSource = 'kw' | 'kg' | 'tx' | 'wy' | 'mg';

export async function fetchLxSongLyricsRaw(song: Song): Promise<string> {
  if (song.lyrics_raw?.trim()) return song.lyrics_raw;

  const match = /^lx:\/\/([^/]+)\/(.+)$/.exec(song.path);
  if (!match) return '';

  const [, source, songmid] = match;
  if (!LX_SOURCES.has(source) || !songmid) return '';

  const extendedSong = song as Song & {
    _hash?: string;
    _songmid?: string | number;
    _copyrightId?: string;
    _songId?: string | number;
    _strMediaMid?: string;
    _albumMid?: string;
    _albumId?: string | number;
  };
  const cached = getCachedLxSongInfo(source, songmid);
  const rawInterval = cached?._interval || (song.duration > 0 ? Math.round(song.duration) : undefined);
  const intervalMs = rawInterval ? rawInterval * 1000 : undefined;

  const songInfo: LxSongInfo = {
    songmid: cached?.songmid || extendedSong._songmid || songmid,
    hash: cached?.hash || extendedSong._hash,
    name: cached?.name || song.title || song.name,
    singer: cached?.singer || song.artist || '',
    albumName: cached?.albumName || song.album,
    interval: cached?.interval,
    _interval: intervalMs,
    songId: cached?.songId ?? extendedSong._songId,
    strMediaMid: cached?.strMediaMid ?? extendedSong._strMediaMid,
    albumMid: cached?.albumMid ?? extendedSong._albumMid,
    albumId: cached?.albumId ?? extendedSong._albumId,
    copyrightId: cached?.copyrightId || extendedSong._copyrightId,
    source,
  };

  try {
    const lxPlugins = getStoredPlugins().filter((p) => p.enabled && p.format === 'lx');
    let matchedPlugin = lxPlugins.find((p) => p.sources.includes(source));
    if (!matchedPlugin && lxPlugins.length > 0) matchedPlugin = lxPlugins[0];
    if (matchedPlugin) {
      await ensureLxPluginInstance(matchedPlugin);
      const pluginLyrics = await lxPluginGetLyric(matchedPlugin, source, songInfo);
      if (pluginLyrics && (pluginLyrics.lyric || pluginLyrics.lxlyric || pluginLyrics.yrc || pluginLyrics.qrc || pluginLyrics.eslrc)) {
        const result = await buildLxLyricsRawCoreFirst(pluginLyrics);
        if (result && result.trim()) {
          if (hasWordLevelContent(result) || !LX_SOURCES.has(source)) {
            return result;
          }
          const directLyrics = await fetchLxLyric(source as LxDirectSource, songInfo);
          if (directLyrics) {
            const directResult = await buildLxLyricsRawCoreFirst(directLyrics);
            if (directResult && directResult.trim() && hasWordLevelContent(directResult)) {
              return directResult;
            }
          }
          return result;
        }
      }
    } else {
      // no plugin: fall through to direct API
    }
  } catch (e) {
    console.warn('[fetchLxSongLyricsRaw] LX 插件歌词获取失败，尝试直接 API 后备:', e);
  }

  if (LX_SOURCES.has(source)) {
    const lyrics = await fetchLxLyric(source as LxDirectSource, songInfo);
    if (lyrics) {
      const result = await buildLxLyricsRawCoreFirst(lyrics);
      return result;
    }
  }

  console.warn('[LX Lyrics] 所有歌词获取方式均失败:', { source, songmid, name: songInfo.name });
  return '';
}

function hasWordLevelContent(text: string): boolean {
  if (!text) return false;
  if (/<\d+:\d{2}(?:\.\d{1,3})?>/.test(text)) return true;
  if (/^\[\d+:\d{2}(?:\.\d+)?\]\(/.test(text) || /^\[\d+,\d+\]/.test(text)) return true;
  if (/<\d+,\d+>/.test(text)) return true;
  return false;
}
