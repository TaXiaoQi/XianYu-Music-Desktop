import {
  buildKuwoAlbumCoverUrl,
  normalizeKuwoCoverUrl,
} from '../../utils/coverUrl';
import { decodeName } from '../../utils/musicFormat';
import {
  formatPlayTime,
  httpGetJson,
  type LxSearchResult,
  type LxSearchResultItem,
} from './lxMusicSdkBase';
import { asRawRecord } from './pluginRawData';


// ==================== KW (酷我) Search ====================

const KW_MINFO_REGEX = /level:(\w+),bitrate:(\d+),format:(\w+),size:([\w.]+)/;

function kwSearchCover(info: unknown): string | null {
  const record = asRawRecord(info);
  if (!record) return null;
  const candidates = ['web_albumpic_short', 'web_album_pic', 'album_pic', 'albumpic_short', 'albumpic', 'pic'];
  for (const key of candidates) {
    const v = record[key];
    if (!v) continue;
    const s = String(v).trim();
    if (!s) continue;
    if (/^https?:\/\//i.test(s)) {
      const norm = normalizeKuwoCoverUrl(s);
      if (norm) return norm;
    } else {
      const built = buildKuwoAlbumCoverUrl(s);
      if (built) return built;
    }
  }
  return null;
}

interface KwRawTrack {
  MUSICRID?: string;
  N_MINFO?: string;
  DURATION?: string | number | null;
  SONGNAME?: string;
  ARTIST?: string;
  ALBUMID?: string | number | null;
  ALBUM?: string;
}

function kwHandleResult(rawData: unknown): LxSearchResultItem[] | null {
  const result: LxSearchResultItem[] = [];
  if (!Array.isArray(rawData)) return result;
  for (const rawValue of rawData) {
    const info = asRawRecord(rawValue) as KwRawTrack | null;
    if (!info) continue;
    const songId = String(info.MUSICRID ?? '').replace('MUSIC_', '');
    if (!info.N_MINFO) {
      return null;
    }
    const types: LxSearchResultItem['types'] = [];
    const _types: LxSearchResultItem['_types'] = {};
    const infoArr = String(info.N_MINFO).split(';');
    for (const item of infoArr) {
      const match = item.match(KW_MINFO_REGEX);
      if (match) {
        switch (match[2]) {
          case '4000':
            types.push({ type: 'flac24bit', size: match[4] });
            _types.flac24bit = { size: match[4].toLocaleUpperCase() };
            break;
          case '2000':
            types.push({ type: 'flac', size: match[4] });
            _types.flac = { size: match[4].toLocaleUpperCase() };
            break;
          case '320':
            types.push({ type: '320k', size: match[4] });
            _types['320k'] = { size: match[4].toLocaleUpperCase() };
            break;
          case '128':
            types.push({ type: '128k', size: match[4] });
            _types['128k'] = { size: match[4].toLocaleUpperCase() };
            break;
        }
      }
    }
    types.reverse();
    const interval = parseInt(String(info.DURATION ?? ''));
    const imgFromSearch = kwSearchCover(info);
    result.push({
      name: decodeName(String(info.SONGNAME ?? '')),
      singer: decodeName(String(info.ARTIST ?? '')).replace(/&/g, '、'),
      source: 'kw',
      songmid: songId,
      albumId: decodeName(String(info.ALBUMID ?? '')),
      interval: Number.isNaN(interval) ? '00:00' : formatPlayTime(interval),
      albumName: info.ALBUM ? decodeName(String(info.ALBUM)) : '',
      img: imgFromSearch,
      types,
      _types,
    });
  }
  return result;
}

export async function searchKw(str: string, page = 1, limit = 30, retryNum = 0): Promise<LxSearchResult> {
  if (retryNum > 2) throw new Error('KW search: try max num');
  const url = `http://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(str)}&pn=${page - 1}&rn=${limit}&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1&issubtitle=1`;
  const result = asRawRecord(await httpGetJson(url));
  if (!result || (result.TOTAL !== '0' && result.SHOW === '0')) return searchKw(str, page, limit, ++retryNum);
  const list = kwHandleResult(result.abslist);
  if (list == null) return searchKw(str, page, limit, ++retryNum);
  const total = parseInt(String(result.TOTAL ?? ''));
  return {
    list,
    allPage: Math.ceil(total / limit),
    limit,
    total,
    source: 'kw',
  };
}