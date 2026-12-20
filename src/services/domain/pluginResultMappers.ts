import type { PluginPlaylistSearchResult, PluginSearchResult, PluginSource, QualityKey } from '../../types';
import { qualityKeyToBakaPluginQuality } from '../../types';
import { extractNeteasePicId, neteasePicIdToUrl, normalizeKuwoCoverUrl } from '../../utils/coverUrl';
import { asRawRecord, type PluginRawItem } from './pluginRawData';

export const stripHtmlTags = (str: unknown): string => {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/<[^>]*>/g, '');
};

const extractCoverFromNode = (node: PluginRawItem): string => {
  if (!node || typeof node !== 'object') return '';
  const raw = node.rawData || node.raw || node;
  let url: unknown =
    node.artwork || node.cover || node.coverImg || node.coverUrl || node.cover_url || node.pic || node.picurl || node.img || node.imgurl || node.imgUrl || node.albumPic || node.picture ||
    raw.artwork || raw.cover || raw.coverImg || raw.coverUrl || raw.cover_url || raw.pic || raw.picurl || raw.img || raw.imgurl || raw.imgUrl || raw.albumPic || raw.picture || '';

  if (url && typeof url !== 'string') url = '';

  const nodeAlbum = node.album && typeof node.album === 'object' ? node.album : undefined;
  const rawAlbum = raw.album && typeof raw.album === 'object' ? raw.album : undefined;
  if (!url && (node.al?.picUrl || raw.al?.picUrl)) url = node.al?.picUrl || raw.al?.picUrl;
  if (!url && (nodeAlbum?.picUrl || rawAlbum?.picUrl)) url = nodeAlbum?.picUrl || rawAlbum?.picUrl;
  if (!url && (nodeAlbum?.blurPicUrl || rawAlbum?.blurPicUrl)) url = nodeAlbum?.blurPicUrl || rawAlbum?.blurPicUrl;
  if (!url && (node.coverImgUrl || raw.coverImgUrl)) url = node.coverImgUrl || raw.coverImgUrl;
  if (!url && (node.picUrl || raw.picUrl)) url = node.picUrl || raw.picUrl;

  if (!url) {
    const picId = extractNeteasePicId(node) ?? extractNeteasePicId(raw);
    if (picId !== null) url = neteasePicIdToUrl(picId);
  }
  return typeof url === 'string' ? url : '';
};

const NESTED_ITEM_KEYS = ['song', 'data', 'music', 'musicInfo', 'detail'] as const;

export const extractCoverUrl = async (item: unknown): Promise<string> => extractCoverUrlBuiltin(item);

// 列表边界批量取封面：内置纯同步实现，逐项执行
export const extractCoverUrls = async (items: unknown[]): Promise<string[]> =>
  items.map(item => extractCoverUrlBuiltin(item));

const extractCoverUrlBuiltin = (item: unknown): string => {
  const record = asRawRecord(item) as PluginRawItem | null;
  if (!record) return '';
  let url = extractCoverFromNode(record);
  for (const k of NESTED_ITEM_KEYS) {
    const nested = record[k];
    if (!url && nested && typeof nested === 'object') {
      url = extractCoverFromNode(nested as PluginRawItem);
    }
  }
  if (!url && record.rawData && typeof record.rawData === 'object') {
    for (const k of NESTED_ITEM_KEYS) {
      const nested = record.rawData[k];
      if (nested && typeof nested === 'object') {
        url = extractCoverFromNode(nested as PluginRawItem);
        if (url) break;
      }
    }
  }
  if (url && typeof url === 'string' && url.startsWith('http://')) {
    url = url.replace('http://', 'https://');
  }
  if (url && typeof url === 'string' && /kuwo\.cn/i.test(url)) {
    url = normalizeKuwoCoverUrl(url) || url;
  }
  return typeof url === 'string' ? url : '';
};

export const resetMediaItem = (mediaItem: PluginRawItem, pluginName: string): PluginRawItem => {
  if (!mediaItem) return mediaItem;
  return {
    ...mediaItem,
    platform: pluginName,
  };
};

export const qualityKeyToPluginString = (quality: QualityKey): string => (
  qualityKeyToBakaPluginQuality(quality)
);

export const toPluginSearchResult = async (item: unknown, source: PluginSource): Promise<PluginSearchResult> => {
  const record = (asRawRecord(item) ?? {}) as PluginRawItem;
  return buildPluginSearchResult(record, source, await extractCoverUrl(record));
};

// 列表边界批量组装：封面一次 call_many 批量预取后再逐项组装，避免逐项 IPC
export const toPluginSearchResults = async (
  list: PluginRawItem[],
  source: PluginSource,
): Promise<PluginSearchResult[]> => {
  if (!Array.isArray(list) || list.length === 0) return [];
  const covers = await extractCoverUrls(list);
  return list.map((item, i) => buildPluginSearchResult(item, source, covers[i]));
};

const buildPluginSearchResult = (
  item: PluginRawItem,
  source: PluginSource,
  coverUrl: string,
): PluginSearchResult => {
  const id = String(item.id || item.songId || item.musicId || '');
  const title = stripHtmlTags(item.title || item.name || item.songname || '');
  const artist = extractArtist(item);
  const album = extractAlbum(item);
  const duration = extractDurationMs(item);

  return {
    id,
    title,
    artist,
    album,
    coverUrl,
    duration,
    platform: String(item.platform || source.name),
    platformId: id,
    pluginId: source.id,
    rawData: item,
  };
};

export const extractArtist = (item: PluginRawItem): string => {
  if (item.artist && typeof item.artist === 'string') return stripHtmlTags(item.artist);
  if (item.singer && typeof item.singer === 'string') return stripHtmlTags(item.singer);
  if (Array.isArray(item.artists)) {
    return stripHtmlTags(item.artists.map((a) => typeof a === 'string' ? a : (a?.name || '')).filter(Boolean).join('/'));
  }
  if (Array.isArray(item.ar)) {
    return stripHtmlTags(item.ar.map((a) => a?.name || '').filter(Boolean).join('/'));
  }
  return '';
};

export const extractAlbum = (item: PluginRawItem): string => {
  if (typeof item.album === 'string') return stripHtmlTags(item.album);
  if (item.album?.name) return stripHtmlTags(item.album.name);
  if (item.albumName) return stripHtmlTags(item.albumName);
  if (item.al?.name) return stripHtmlTags(item.al.name);
  return '';
};

export const parseDuration = (val: unknown): number => {
  if (val === null || val === undefined || val === '') return 0;
  if (typeof val === 'number') {
    if (!Number.isFinite(val) || val <= 0) return 0;
    return val >= 60000 ? Math.floor(val) : Math.floor(val * 1000);
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return 0;
    if (trimmed.includes(':')) {
      const parts = trimmed.split(':').map((p) => parseInt(p, 10));
      if (parts.every((n) => !isNaN(n))) {
        if (parts.length === 2) {
          return (parts[0] * 60 + parts[1]) * 1000;
        }
        if (parts.length === 3) {
          return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
        }
      }
    }
    const n = parseFloat(trimmed);
    if (!isNaN(n) && n > 0) {
      return n >= 60000 ? Math.floor(n) : Math.floor(n * 1000);
    }
  }
  return 0;
};

export const extractDurationMs = (item: unknown): number => {
  const record = asRawRecord(item) as PluginRawItem | null;
  if (!record) return 0;
  const targets = [record, record.rawData, record.raw, record.song, record.music, record.data, record.detail]
    .filter(Boolean) as PluginRawItem[];

  for (const t of targets) {
    const albumRecord = t.album && typeof t.album === 'object' ? t.album : undefined;
    const candidates = [
      t.duration,
      t.durationMs,
      t.interval,
      t.dt,
      t.time,
      t.length,
      t.dur,
      t.len,
      t.timelength,
      t.songTime,
      t.durationSeconds,
      t.intervalSeconds,
      t.al?.dt,
      albumRecord?.dt,
      albumRecord?.duration,
      t.song?.duration,
      t.music?.duration,
      t.data?.duration,
      t.detail?.duration,
    ];

    for (const candidate of candidates) {
      const durationMs = parseDuration(candidate);
      if (durationMs > 0) {
        return durationMs;
      }
    }
  }

  return 0;
};

export const extractArtistAvatarUrl = async (item: unknown): Promise<string> => {
  const record = asRawRecord(item);
  if (!record) return '';
  const candidates = [
    'avatarUrl', 'avatar', 'avatar_url', 'picUrl', 'pic_url', 'pic',
    'img1v1Url', 'img1v1', 'headUrl', 'head_url', 'face', 'artistPic',
    'artist_pic', 'coverUrl', 'cover', 'img',
  ];
  for (const key of candidates) {
    const v = record[key];
    if (typeof v === 'string' && v) return v;
  }
  for (const key of candidates) {
    const inner = asRawRecord(record[key]);
    if (inner) {
      const url =
        (typeof inner.url === 'string' && inner.url)
        || (typeof inner.picUrl === 'string' && inner.picUrl)
        || (typeof inner.coverUrl === 'string' && inner.coverUrl);
      if (url) return url;
    }
  }
  return extractCoverUrl(item);
};

export const extractIsEnd = (result: unknown): boolean | undefined => {
  const record = asRawRecord(result);
  if (!record) return undefined;
  if (typeof record.isEnd === 'boolean') return record.isEnd;
  if (typeof record.is_end === 'boolean') return record.is_end;
  for (const key of Object.keys(record)) {
    const nested = asRawRecord(record[key]);
    if (nested) {
      if (typeof nested.isEnd === 'boolean') return nested.isEnd;
      if (typeof nested.is_end === 'boolean') return nested.is_end;
    }
  }
  return undefined;
};

export const extractResultList = (result: unknown): PluginRawItem[] => {
  if (!result) return [];
  if (Array.isArray(result)) return result as PluginRawItem[];
  const record = asRawRecord(result);
  if (!record) return [];

  const songFields = [
    'musicList', 'musiclist', 'songList', 'songlist', 'song_list',
    'songs', 'tracks', 'dataList', 'list', 'items', 'data', 'resData',
    'sheetList', 'sheetlist', 'playlists', 'playlist',
  ];
  for (const field of songFields) {
    const val = record[field];
    if (Array.isArray(val) && val.length > 0) return val as PluginRawItem[];
  }
  for (const field of songFields) {
    const val = record[field];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const inner = extractResultList(val);
      if (inner.length > 0) return inner;
    }
  }
  return [];
};

export const flattenTopListCategories = async (
  topLists: unknown,
  source: PluginSource,
): Promise<PluginPlaylistSearchResult[]> => {
  if (!Array.isArray(topLists)) return [];

  // 先收集需要取封面的条目，一次 call_many 批量预取，再按原顺序组装
  type CoverRow = { item: PluginRawItem; categoryTitle: string; standalone: boolean };
  const rows: CoverRow[] = [];
  for (const category of topLists) {
    const record = asRawRecord(category);
    if (!record) continue;
    if (Array.isArray(record.data)) {
      const categoryTitle = typeof record.title === 'string' ? record.title : '';
      for (const item of record.data) {
        rows.push({ item: (item ?? {}) as PluginRawItem, categoryTitle, standalone: false });
      }
    } else {
      rows.push({ item: record as PluginRawItem, categoryTitle: '', standalone: true });
    }
  }
  const covers = await extractCoverUrls(rows.map(row => row.item));

  return rows.map((row, i) => {
    const item = row.item;
    const coverUrl = item.coverImg || item.cover || covers[i];
    const artist = row.standalone
      ? stripHtmlTags(item.artist || item.author || '')
      : stripHtmlTags(row.categoryTitle);
    return {
      id: String(item.id || ''),
      title: stripHtmlTags(item.title || item.name || ''),
      coverUrl: coverUrl || '',
      playCount: item.playCount ?? item.playcount ?? undefined,
      trackCount: item.trackCount ?? item.trackcount ?? undefined,
      artist,
      platform: source.name,
      platformId: String(item.id || ''),
      pluginId: source.id,
      rawData: { ...item, _isTopList: true },
    };
  });
};
