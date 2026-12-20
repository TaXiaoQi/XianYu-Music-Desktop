import { neteasePicIdToUrl } from '../../utils/coverUrl';
import {
  formatPlayTime,
  httpGetJson,
  type LxSearchResult,
  type LxSearchResultItem,
} from './lxMusicSdkBase';
import { asRawRecord } from './pluginRawData';


// ==================== WY (网易云) Search ====================

export async function searchWy(str: string, page = 1, limit = 30, retryNum = 0): Promise<LxSearchResult> {
  if (++retryNum > 3) throw new Error('WY search: try max num');
  const offset = limit * (page - 1);
  const url = `https://music.163.com/api/search/get/web?s=${encodeURIComponent(str)}&type=1&offset=${offset}&limit=${limit}`;
  const result = asRawRecord(await httpGetJson(url, {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/69.0.3497.100 Safari/537.36',
    'Referer': 'https://music.163.com',
    'Cookie': 'MUSIC_A=1',
  }));
  if (!result || result.code !== 200) {
    console.warn('[LxMusicSdk] WY search failed, code:', result?.code, 'retrying...');
    return searchWy(str, page, limit, retryNum);
  }
  const rawSongs: unknown[] = Array.isArray(asRawRecord(result.result)?.songs)
    ? asRawRecord(result.result)!.songs as unknown[]
    : [];
  const list = rawSongs.map((songValue): LxSearchResultItem => {
    const song = asRawRecord(songValue) ?? {};
    const types: LxSearchResultItem['types'] = [];
    const _types: LxSearchResultItem['_types'] = {};
    if (song.hq) { types.push({ type: '320k', size: null }); _types['320k'] = { size: null }; }
    if (song.sq) { types.push({ type: 'flac', size: null }); _types.flac = { size: null }; }
    types.push({ type: '128k', size: null }); _types['128k'] = { size: null };
    if (!song.hq) { types.push({ type: '320k', size: null }); _types['320k'] = { size: null }; }
    if (!song.sq) { types.push({ type: 'flac', size: null }); _types.flac = { size: null }; }
    types.push({ type: 'flac24bit', size: null }); _types.flac24bit = { size: null };
    types.push({ type: 'master', size: null }); _types.master = { size: null };
    types.reverse();
    const ar = (Array.isArray(song.artists) ? song.artists : [])
      .map((item) => asRawRecord(item))
      .filter((item): item is Record<string, unknown> => !!item);
    const al = asRawRecord(song.album) ?? {};
    const rawPicId = al.picId_str || al.pic_str || al.picId || al.pic;
    const picId = typeof rawPicId === 'string' || typeof rawPicId === 'number' ? rawPicId : undefined;
    const img =
      (typeof al.picUrl === 'string' && al.picUrl ? al.picUrl.replace(/^http:\/\//i, 'https://') : '')
      || neteasePicIdToUrl(picId)
      || null;
    const singerAvatars: Record<string, string> = {};
    const singerIds: Record<string, string> = {};
    for (const s of ar) {
      const name = typeof s.name === 'string' ? s.name : '';
      if (name && typeof s.img1v1Url === 'string' && s.img1v1Url) {
        singerAvatars[name] = s.img1v1Url;
      }
      if (name && s.id != null) {
        singerIds[name] = String(s.id);
      }
    }
    return {
      singer: ar.map((s) => typeof s.name === 'string' ? s.name : '').join('、'),
      name: typeof song.name === 'string' ? song.name : '',
      albumName: typeof al.name === 'string' ? al.name : '',
      albumId: typeof al.id === 'string' || typeof al.id === 'number' ? al.id : '',
      source: 'wy' as const,
      interval: formatPlayTime((Number(song.duration) || 0) / 1000),
      songmid: String(song.id ?? ''),
      img,
      singerAvatars: Object.keys(singerAvatars).length > 0 ? singerAvatars : undefined,
      singerIds: Object.keys(singerIds).length > 0 ? singerIds : undefined,
      types,
      _types,
    };
  });
  const total = Number(asRawRecord(result.result)?.songCount) || 0;
  return {
    list,
    allPage: Math.ceil(total / limit),
    limit,
    total,
    source: 'wy',
  };
}