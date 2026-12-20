import type { PluginSearchResult } from '../../types';
import { extractResultList } from './pluginResultMappers';
import { log } from './pluginEngineBase';
import { asRawRecord, pluginErrorText, type PluginRawItem } from './pluginRawData';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const MF_EMPTY_SEARCH_RETRY_DELAY_MS = 450;

export const catalogLog = (msg: string) => {
  log(msg);
};

const describeResult = (r: unknown): string => {
  const record = asRawRecord(r);
  if (!record) return `type=${typeof r}`;
  const keys = Object.keys(record).filter(k => k !== 'isEnd').join(',') || '空对象';
  let len = 0;
  try { len = extractResultList(record).length; } catch { /* ignore */ }
  return `keys=[${keys}] extractedLen=${len}`;
};

export async function retryOnEmpty<T>(
  label: string,
  fn: () => Promise<T>,
  isEmpty: (val: T) => boolean,
  delay: number | ((attempt: number) => number) = (i: number) => MF_EMPTY_SEARCH_RETRY_DELAY_MS * 2 * i,
  attempts: number = 6,
): Promise<T> {
  const getDelay = (i: number) => (typeof delay === 'function' ? delay(i) : delay);
  let result: T | undefined;
  let lastErr: unknown;
  for (let i = 1; i <= attempts; i++) {
    const wait = getDelay(i);
    try {
      result = await fn();
      catalogLog(`${label} 第${i}次 → ${describeResult(result)}`);
      if (!isEmpty(result)) return result;
      if (i < attempts) {
        catalogLog(`${label} 第${i}次为空，${wait}ms后重试(共${attempts}次)`);
        await sleep(wait);
      }
    } catch (e: unknown) {
      lastErr = e;
      catalogLog(`${label} 第${i}次异常: ${pluginErrorText(e)}`);
      if (i < attempts) {
        catalogLog(`${label} 异常后 ${wait}ms重试(共${attempts}次)`);
        await sleep(wait);
      }
    }
  }
  if (result === undefined || isEmpty(result as T)) {
    throw lastErr ?? new Error(`${label} 多次尝试后仍为空`);
  }
  return result as T;
}

export function extractArtistDescription(raw: unknown): string {
  const record = asRawRecord(raw);
  if (!record) return '';
  const candidates = [
    'artistDesc', 'artistIntro', 'artist_intro', 'briefDesc', 'briefdesc',
    'intro', 'desc', 'description', 'profile', 'bio', 'biography',
    'aDesc', 'aDes',
  ];
  for (const key of candidates) {
    const v = record[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const inner = extractArtistDescription(v);
      if (inner) return inner;
    }
  }
  return '';
}

// MF 插件 tags 出参取默认标签：defaultTag → tags[0]（旧约定）→
// pinned 首个（MusicFree 标准形态 {pinned, data}，酷我[T]/JOOX/网易云/bilibili
// 等社区插件）→ 首分组首标签兜底；标签须原样回传（如酷我 pinned.digest 决定
// 取数端点），无可选标签传 null 交插件自身默认。社区插件普遍未对 null 判空
// （tag.id 直接抛错），绝不能在标签可得时把 null 传下去
export function pickDefaultRecommendTag(tags: unknown): PluginRawItem | null {
  const record = asRawRecord(tags);
  if (!record) return null;
  if (record.defaultTag) {
    const defaultTag = asRawRecord(record.defaultTag);
    if (defaultTag) return defaultTag as PluginRawItem;
  }
  if (Array.isArray(record.tags) && record.tags.length > 0) {
    const firstTag = asRawRecord(record.tags[0]);
    if (firstTag) return firstTag as PluginRawItem;
  }
  const firstGroup = Array.isArray(record.data) && record.data.length > 0 ? asRawRecord(record.data[0]) : null;
  const groupData = firstGroup && Array.isArray(firstGroup.data) ? firstGroup.data : [];
  const candidates: unknown[] = [
    ...(Array.isArray(record.pinned) ? record.pinned : []),
    ...groupData,
  ];
  for (const candidate of candidates) {
    const tag = asRawRecord(candidate);
    if (tag && tag.id != null) return tag as PluginRawItem;
  }
  return null;
}

// ==================== 类型 ====================

type PluginMusicSearchStatus =
  | 'success'
  | 'empty'
  | 'init_failed'
  | 'search_unsupported'
  | 'lyrics_unsupported'
  | 'invalid_response'
  | 'search_failed';

export interface PluginMusicSearchDiagnostics {
  results: PluginSearchResult[];
  status: PluginMusicSearchStatus;
  reason: string;
  searchType?: string;
  supportsLyrics: boolean;
}

export interface PluginArtistResult {
  id: string;
  name: string;
  avatarUrl: string;
  description?: string;
  songCount?: number;
  albumCount?: number;
  platform: string;
  platformId: string;
  pluginId: string;
  rawData?: PluginRawItem;
}

export interface PluginAlbumResult {
  id: string;
  name: string;
  artist: string;
  coverUrl: string;
  description?: string;
  year?: string;
  songCount?: number;
  platform: string;
  platformId: string;
  pluginId: string;
  rawData?: PluginRawItem;
}