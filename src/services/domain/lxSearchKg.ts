import { decodeName, formatSingerName } from '../../utils/musicFormat';
import {
  formatPlayTime,
  httpGetJson,
  sizeFormate,
  type LxSearchResult,
  type LxSearchResultItem,
} from './lxMusicSdkBase';
import { asRawRecord } from './pluginRawData';


// ==================== KG (酷狗) Search ====================

export function buildKugouCoverUrl(url: string | null | undefined, size = 480): string | null {
  if (!url || typeof url !== 'string') return null;
  let u = url.trim();
  if (!u) return null;
  u = u.replace(/^http:\/\//i, 'https://');
  u = u.replace('{size}', String(size));
  return u;
}

interface KgRawTrack {
  FileSize?: number | string | null;
  FileHash?: string;
  HQFileSize?: number | string | null;
  HQFileHash?: string;
  SQFileSize?: number | string | null;
  SQFileHash?: string;
  ResFileSize?: number | string | null;
  ResFileHash?: string;
  Image?: string | null;
  SongName?: string;
  AlbumName?: string;
  AlbumID?: string | number | null;
  Audioid?: string | number | null;
  Duration?: number | string | null;
  Singers?: unknown[] | string | null;
  trans_param?: { union_cover?: string };
  Grp?: unknown[];
}

export function kgFilterData(rawData: KgRawTrack): LxSearchResultItem {
  const types: LxSearchResultItem['types'] = [];
  const _types: LxSearchResultItem['_types'] = {};
  if (rawData.FileSize !== 0) {
    const size = sizeFormate(Number(rawData.FileSize));
    types.push({ type: '128k', size, hash: rawData.FileHash });
    _types['128k'] = { size, hash: rawData.FileHash };
  }
  if (rawData.HQFileSize !== 0) {
    const size = sizeFormate(Number(rawData.HQFileSize));
    types.push({ type: '320k', size, hash: rawData.HQFileHash });
    _types['320k'] = { size, hash: rawData.HQFileHash };
  }
  if (rawData.SQFileSize !== 0) {
    const size = sizeFormate(Number(rawData.SQFileSize));
    types.push({ type: 'flac', size, hash: rawData.SQFileHash });
    _types.flac = { size, hash: rawData.SQFileHash };
  }
  if (rawData.ResFileSize !== 0) {
    const size = sizeFormate(Number(rawData.ResFileSize));
    types.push({ type: 'flac24bit', size, hash: rawData.ResFileHash });
    _types.flac24bit = { size, hash: rawData.ResFileHash };
  }
  const imgUrl = buildKugouCoverUrl(rawData.Image || rawData.trans_param?.union_cover);
  return {
    singer: decodeName(formatSingerName(rawData.Singers, 'name')),
    name: decodeName(String(rawData.SongName ?? '')),
    albumName: decodeName(String(rawData.AlbumName ?? '')),
    albumId: rawData.AlbumID ?? '',
    songmid: String(rawData.Audioid ?? ''),
    source: 'kg',
    interval: formatPlayTime(Number(rawData.Duration) || 0),
    img: imgUrl,
    hash: rawData.FileHash,
    types,
    _types,
  };
}

function kgItemQualityScore(item: LxSearchResultItem): number {
  const rank: Record<string, number> = { '128k': 1, '320k': 2, flac: 3, flac24bit: 4 };
  let score = 0;
  for (const t of item?.types || []) {
    if (t && rank[t.type]) score = Math.max(score, rank[t.type]);
  }
  return score;
}

function kgNormalKey(name: string): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, '');
}

function kgHandleResult(rawData: unknown): LxSearchResultItem[] {
  const rawList: LxSearchResultItem[] = [];
  if (!Array.isArray(rawData)) return rawList;
  for (const rawValue of rawData) {
    const record = asRawRecord(rawValue);
    if (!record) continue;
    const item = record as KgRawTrack;
    rawList.push(kgFilterData(item));
    if (Array.isArray(item.Grp)) {
      for (const childValue of item.Grp) {
        const child = asRawRecord(childValue);
        if (child) rawList.push(kgFilterData(child as KgRawTrack));
      }
    }
  }
  const best = new Map<string, LxSearchResultItem>();
  for (const item of rawList) {
    const key = `${kgNormalKey(item.name)}|${kgNormalKey(item.singer)}`;
    if (!kgNormalKey(item.name)) continue;
    const prev = best.get(key);
    if (!prev || kgItemQualityScore(item) >= kgItemQualityScore(prev)) {
      best.set(key, item);
    }
  }
  const list: LxSearchResultItem[] = [];
  const seen = new Set<string>();
  for (const item of rawList) {
    const key = `${kgNormalKey(item.name)}|${kgNormalKey(item.singer)}`;
    if (!kgNormalKey(item.name) || seen.has(key)) continue;
    seen.add(key);
    list.push(best.get(key)!);
  }
  return list;
}

export async function searchKg(str: string, page = 1, limit = 30, retryNum = 0): Promise<LxSearchResult> {
  if (++retryNum > 3) throw new Error('KG search: try max num');
  const url = `https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(str)}&page=${page}&pagesize=${limit}&userid=0&clientver=&platform=WebFilter&filter=2&iscorrection=1&privilege_filter=0&area_code=1`;
  const result = asRawRecord(await httpGetJson(url));
  if (!result || result.error_code !== 0) return searchKg(str, page, limit, retryNum);
  const resultData = asRawRecord(result.data);
  const list = resultData ? kgHandleResult(resultData.lists) : null;
  if (!resultData || list == null) return searchKg(str, page, limit, retryNum);
  const total = Number(resultData.total);
  return {
    list,
    allPage: Math.ceil(total / limit),
    limit,
    total,
    source: 'kg',
  };
}