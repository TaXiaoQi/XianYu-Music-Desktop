import type { LxSourceId } from '../services/domain/lxMusicSdk';
import { getStoredPlugins, pluginsVersion, readPluginIdAliases } from '../services/domain/pluginEngine';
import type { PluginSource } from '../types';
import { asRawRecord } from '../services/domain/pluginRawData';

export const isRemoteSong = (song: { path?: string; source_type?: string } | null | undefined) =>
  song?.source_type === 'remote' || song?.path?.startsWith('remote://') === true;

export const parseIntervalToSeconds = (interval?: string | null): number => {
  if (!interval) return 0;
  const parts = interval.trim().split(':').map(part => parseInt(part, 10));
  if (parts.length === 0 || parts.some(n => Number.isNaN(n))) return 0;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

let pluginCacheVersion = -1;
let pluginCache = new Map<string, PluginSource>();
let pluginCacheList: PluginSource[] = [];

function getCachedPlugins(): PluginSource[] {
  if (pluginCacheVersion !== pluginsVersion.value) {
    pluginCacheVersion = pluginsVersion.value;
    pluginCacheList = getStoredPlugins();
    pluginCache = new Map();
    for (const p of pluginCacheList) {
      pluginCache.set(p.id, p);
    }
  }
  return pluginCacheList;
}

function getStoredPluginById(pluginId: string): PluginSource | null {
  getCachedPlugins();
  const direct = pluginCache.get(pluginId);
  if (direct) return direct;
  // 插件更新即换 id（脚本哈希）并删旧条目，行内存的旧 pluginId 沿别名
  // 链换算后再匹配，避免标签降级「在线」；限深防环
  const aliases = readPluginIdAliases();
  let cur = pluginId;
  for (let i = 0; i < 8; i++) {
    const next = aliases[cur];
    if (!next || next === cur) break;
    cur = next;
    const hit = pluginCache.get(cur);
    if (hit) return hit;
  }
  return null;
}

// —— 付费订阅来源品牌（聆澜/ikun 等）：订阅/插件安装 URL 的 query 带 source=，
// 标签直接显示来源品牌名；仅带 key= 无来源名时回落显示「付费」。
const SUB_SOURCE_BRAND_ALIAS: Record<string, string> = { linglan: '聆澜' };

// —— baka 免费聚合音源品牌（全豆要/次合代等）：同样按 source=/名称识别，
// 标签用 baka 配色渲染，与付费金色区分
const FREE_SUB_SOURCE_BRAND_ALIAS: Record<string, string> = {
  quandouyao: '全豆要',
  cihedai: '次合代',
  ciheidai: '次合代',
};

// 插件名/作者内置品牌词（ikun 插件 URL 只有 key 无 source，靠名称识别）
const SUB_SOURCE_BRAND_KEYWORDS: Array<[string, string]> = [
  ['聆澜', '聆澜'],
  ['ikun', 'ikun'],
];

const FREE_SUB_SOURCE_BRAND_KEYWORDS: Array<[string, string]> = [
  ['全豆要', '全豆要'],
  ['次合代', '次合代'],
];

const brandFromIdentity = (
  name: string | undefined,
  author: string | undefined,
  keywords: Array<[string, string]>,
): string | null => {
  const hay = `${(name ?? '').trim()} ${(author ?? '').trim()}`.toLowerCase();
  if (!hay.trim()) return null;
  for (const [kw, brand] of keywords) {
    if (hay.includes(kw)) return brand;
  }
  return null;
};

const urlSourceValue = (url?: string | null): string | null => {
  if (!url) return null;
  try {
    return new URL(url).searchParams.get('source')?.trim() || null;
  } catch {
    return null;
  }
};

// 订阅 URL 的 source 常带 .json 后缀（如 quandouyao.json），插件安装 URL 是去后缀的
// 标识（如 quandouyao）——归属判定前统一去掉 .json 再比较
const normalizeSourceValue = (v: string): string =>
  v.toLowerCase().replace(/\.json$/, '');

const brandFromUrl = (
  url: string | null | undefined,
  alias: Record<string, string>,
): string | null => {
  const v = urlSourceValue(url);
  if (!v) return null;
  // 仅识别已知品牌别名：公开订阅也会用 source= 传自定义标识，
  // 未知值不视为任何来源品牌，避免免费插件被误标为付费
  return alias[v.toLowerCase()] ?? null;
};

const urlHasKey = (url?: string | null): boolean => {
  if (!url) return false;
  try {
    return !!new URL(url).searchParams.get('key')?.trim();
  } catch {
    return false;
  }
};

interface PluginSubscriptionLike {
  name?: string;
  url: string;
}

// localStorage 订阅记录按原始串缓存，避免逐行标签重复 JSON.parse
let subCacheRaw: string | null = null;
let subCache: PluginSubscriptionLike[] = [];

const readSubscriptions = (): PluginSubscriptionLike[] => {
  const raw = localStorage.getItem('xianyu_plugin_subscriptions');
  if (raw === subCacheRaw) return subCache;
  let list: PluginSubscriptionLike[] = [];
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) list = parsed;
  } catch {
    list = [];
  }
  subCacheRaw = raw;
  subCache = list;
  return list;
};

export interface SongSourceTagInfo {
  label: string;
  /** true=付费订阅来源（插件页金色高亮）；false=免费音源品牌（baka 配色）；省略=普通来源 */
  paid?: boolean;
}

// URL 型插件转正后 filePath 指向本地脚本，带 key=/source= 的原始安装 URL
// 保留在 sourceUrl，付费标志判定必须读原始 URL
const installUrl = (p: PluginSource): string => p.sourceUrl || p.filePath;

const pluginSubTag = (p: PluginSource): SongSourceTagInfo | null => {
  const url = installUrl(p);
  const own = brandFromUrl(url, SUB_SOURCE_BRAND_ALIAS);
  if (own) return { label: own, paid: true };
  const named = brandFromIdentity(p.name, p.author, SUB_SOURCE_BRAND_KEYWORDS);
  if (named) return { label: named, paid: true };
  if (urlHasKey(url)) return { label: '付费', paid: true };
  // baka 免费聚合音源（全豆要/次合代）：同样按 source=/名称识别，普通配色渲染
  const freeFromUrl = brandFromUrl(url, FREE_SUB_SOURCE_BRAND_ALIAS);
  if (freeFromUrl) return { label: freeFromUrl, paid: false };
  const freeNamed = brandFromIdentity(p.name, p.author, FREE_SUB_SOURCE_BRAND_KEYWORDS);
  if (freeNamed) return { label: freeNamed, paid: false };
  // 插件 URL 自带 source 标识时按 source 值精确归属订阅（订阅 URL 的 source 常多一个
  // .json 后缀）；同一台主机可挂多个订阅（公共+付费并存），禁止按 host/名称猜归属
  const ownSrc = urlSourceValue(url);
  if (!ownSrc) return null;
  const ownKey = normalizeSourceValue(ownSrc);
  for (const sub of readSubscriptions()) {
    const subSrc = urlSourceValue(sub.url);
    if (!subSrc || normalizeSourceValue(subSrc) !== ownKey) continue;
    const brand = brandFromUrl(sub.url, SUB_SOURCE_BRAND_ALIAS);
    if (brand) return { label: brand, paid: true };
    if (urlHasKey(sub.url)) return { label: '付费', paid: true };
    const freeBrand = brandFromUrl(sub.url, FREE_SUB_SOURCE_BRAND_ALIAS);
    if (freeBrand) return { label: freeBrand, paid: false };
    break;
  }
  return null;
};

// 插件管理页等直接持有 PluginSource 的场景使用
export const getPluginSubTag = (p: PluginSource): SongSourceTagInfo | null =>
  pluginSubTag(p);

// LX 源的实际播放插件：与 lxUrlResolver 定位规则一致——声明支持该源的启用插件
// 优先，否则取任一启用的 lx 插件；均无（LX 已关闭）时返回 null
const findEnabledLxPluginForSource = (lxSource: string): PluginSource | null => {
  const lxPlugins = getCachedPlugins().filter(p => p.enabled && p.format === 'lx');
  if (lxPlugins.length === 0) return null;
  return lxPlugins.find(p => p.sources?.includes(lxSource)) ?? lxPlugins[0] ?? null;
};

export const getSongSourceTag = (
  song: { path?: string; source_type?: string; plugin_id?: string; rawData?: unknown } | null | undefined,
): SongSourceTagInfo => {
  const path = song?.path;
  const rawData = asRawRecord(song?.rawData);
  if (path?.startsWith('cloud://')) {
    // 网盘歌曲：优先取搜索结果写入的盘名（rawData.providerName），缺失时兜底
    const providerName = rawData?.providerName;
    return { label: typeof providerName === 'string' && providerName ? providerName : '网盘' };
  }
  if (path?.startsWith('lx://')) {
    const sourceId = path.slice('lx://'.length).split('/')[0] as LxSourceId;
    // 标签跟随真正承接播放的插件（关闭 LX 后不再显示小秋/小蜗等化名）
    const lxPlugin = findEnabledLxPluginForSource(sourceId);
    if (lxPlugin) {
      const subTag = pluginSubTag(lxPlugin);
      return subTag ?? { label: lxPlugin.name };
    }
    return { label: '在线' };
  }

  if (path?.startsWith('plugin://')) {
    const rawPluginId = rawData?.pluginId;
    const pluginId = song?.plugin_id || (typeof rawPluginId === 'string' ? rawPluginId : '');
    const plugin = pluginId ? getStoredPluginById(pluginId) : null;
    // 歌曲页等场景维持原样（红色标签显示插件名）；付费品牌标签只在插件管理页展示
    if (plugin) return { label: plugin.name };
    return { label: '在线' };
  }

  return { label: '远程' };
};
