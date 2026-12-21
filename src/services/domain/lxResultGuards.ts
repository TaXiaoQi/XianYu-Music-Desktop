import type { LxSourceId } from './lxMusicSdkTypes';
import type { LxSearchResultItem } from './lxMusicSdkBase';
import { asRawRecord } from './pluginRawData';
import { warnBoundaryIssue } from '../../utils/boundaryDiagnostics';

const LX_SOURCE_IDS: readonly LxSourceId[] = ['kw', 'kg', 'tx', 'wy', 'mg', 'qs'];

export function toLxSourceId(value: unknown): LxSourceId | null {
  return LX_SOURCE_IDS.find((id) => id === value) ?? null;
}

function text(value: unknown, fallback = ''): string {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return fallback;
}

function optionalText(value: unknown): string | undefined {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

function idValue(value: unknown): string | number | undefined {
  if (typeof value === 'string' && value) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

function normalizeTypes(value: unknown, fallback: LxSearchResultItem['types']): LxSearchResultItem['types'] {
  if (value == null) return fallback;
  if (!Array.isArray(value)) {
    warnBoundaryIssue('lxResult', 'types 不是数组，已忽略', value);
    return fallback;
  }
  const result: LxSearchResultItem['types'] = [];
  for (const entryValue of value) {
    const entry = asRawRecord(entryValue);
    if (!entry || typeof entry.type !== 'string') {
      warnBoundaryIssue('lxResult', 'types 存在非法条目，已忽略', entryValue);
      continue;
    }
    const size = typeof entry.size === 'string' ? entry.size : null;
    const hash = typeof entry.hash === 'string' ? entry.hash : undefined;
    result.push(hash ? { type: entry.type, size, hash } : { type: entry.type, size });
  }
  return result;
}

function normalizeTypesRecord(
  value: unknown,
  fallback: LxSearchResultItem['_types'],
): LxSearchResultItem['_types'] {
  if (value == null) return fallback;
  const record = asRawRecord(value);
  if (!record) {
    warnBoundaryIssue('lxResult', '_types 不是普通对象，已忽略', value);
    return fallback;
  }
  const result: LxSearchResultItem['_types'] = {};
  for (const [key, entryValue] of Object.entries(record)) {
    const entry = asRawRecord(entryValue);
    if (!entry) {
      warnBoundaryIssue('lxResult', '_types 条目不是普通对象，已忽略', entryValue);
      continue;
    }
    const size = typeof entry.size === 'string' ? entry.size : null;
    const hash = typeof entry.hash === 'string' ? entry.hash : undefined;
    result[key] = hash ? { size, hash } : { size };
  }
  return result;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  const record = asRawRecord(value);
  if (!record) return undefined;
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry === 'string') result[key] = entry;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * 将插件/持久化原始条目按运行时字段校验规整为 LX 搜索结果条目。
 * 缺失的必备字段用 fallback 补齐；无有效 source 时返回 null。
 */
export function toLxSearchResultItem(
  value: unknown,
  fallback: Partial<LxSearchResultItem> = {},
  forcedSource?: LxSourceId | null,
): LxSearchResultItem | null {
  const raw = asRawRecord(value);
  if (!raw) {
    if (value != null) {
      warnBoundaryIssue('lxResult', '条目不是普通对象，已跳过', value);
    }
    return null;
  }
  const source = toLxSourceId(raw.source)
    ?? forcedSource
    ?? (fallback.source ? toLxSourceId(fallback.source) : null);
  if (!source) {
    warnBoundaryIssue('lxResult', '条目缺少有效 source，已跳过', raw);
    return null;
  }

  const albumName = text(raw.albumName, '') || text(raw.album, fallback.albumName ?? '') || '';
  const songmid = text(raw.songmid ?? raw.mid ?? raw.songId ?? raw.id, fallback.songmid ?? '');
  const rawImg = raw.img;
  const img = typeof rawImg === 'string'
    ? rawImg
    : (rawImg === null ? null : fallback.img ?? null);

  const item: LxSearchResultItem = {
    name: text(raw.name ?? raw.title, fallback.name ?? ''),
    singer: text(raw.singer ?? raw.artist, fallback.singer ?? ''),
    albumName,
    albumId: idValue(raw.albumId ?? raw.albumid) ?? fallback.albumId ?? '',
    songmid,
    source,
    interval: text(raw.interval, fallback.interval ?? ''),
    img,
    types: normalizeTypes(raw.types, fallback.types ?? []),
    _types: normalizeTypesRecord(raw._types, fallback._types ?? {}),
  };

  const hash = optionalText(raw.hash ?? raw.Hash ?? raw.FileHash ?? raw.fileHash) ?? fallback.hash;
  if (hash !== undefined) item.hash = hash;
  const strMediaMid = optionalText(raw.strMediaMid ?? raw.media_mid ?? raw.str_media_mid) ?? fallback.strMediaMid;
  if (strMediaMid !== undefined) item.strMediaMid = strMediaMid;
  const songId = idValue(raw.songId) ?? fallback.songId;
  if (songId !== undefined) item.songId = songId;
  const albumMid = optionalText(raw.albumMid ?? raw.album_mid ?? raw.albummid) ?? fallback.albumMid;
  if (albumMid !== undefined) item.albumMid = albumMid;
  const copyrightId = optionalText(raw.copyrightId ?? raw.copyright_id) ?? fallback.copyrightId;
  if (copyrightId !== undefined) item.copyrightId = copyrightId;
  const singerAvatars = stringRecord(raw.singerAvatars) ?? fallback.singerAvatars;
  if (singerAvatars !== undefined) item.singerAvatars = singerAvatars;
  const singerIds = stringRecord(raw.singerIds) ?? fallback.singerIds;
  if (singerIds !== undefined) item.singerIds = singerIds;
  const lrcUrl = optionalText(raw.lrcUrl) ?? fallback.lrcUrl;
  if (lrcUrl !== undefined) item.lrcUrl = lrcUrl;
  const mrcUrl = optionalText(raw.mrcUrl) ?? fallback.mrcUrl;
  if (mrcUrl !== undefined) item.mrcUrl = mrcUrl;
  const trcUrl = optionalText(raw.trcUrl) ?? fallback.trcUrl;
  if (trcUrl !== undefined) item.trcUrl = trcUrl;

  return item;
}
