/**
 * 「猜你喜欢」独立板块的服务层：调用服务端 get_guess_like 拉取带理由的口味候选，
 * 再用本端启用的插件并发解析可播载荷（候选匹配规则单点在 Core Rust `recommend_match`，
 * 经 `recommendRulesApi` 调用；不写日推缓存、不污染日推曝光漏斗）。
 */
import { getStoredAuth, signedRequest } from '../auth/authService';
import { getStoredPlugins, pluginSearch } from './pluginEngine';
import { lxSearch } from './lxMusicSdkSearch';
import type { LxSearchResultItem } from './lxMusicSdkBase';
import { LX_SOURCE_NAMES, type LxSourceId } from './lxMusicSdkTypes';
import { lxItemToSearchResult } from './dailyRecommendCore';
import { DailyRecommendError, type DailyRecommendItem } from './dailyRecommendTypes';
import { recommendRulesApi, type GuessMatchCandidatePayload } from '../tauri/recommendRulesApi';
import { errorText } from '../tauri/invoke';
import type { PluginSearchResult, PluginSource } from '../../types';

export const GUESS_LIKE_SEARCH_TIMEOUT_MS = 5_000;
export const GUESS_LIKE_RESOLVE_BUDGET_MS = 9_000;
export const GUESS_LIKE_RESOLVE_CONCURRENCY = 4;
const GUESS_LIKE_MAX_EXCLUDE = 300;

export interface GuessLikeServerItem {
  song_key?: string;
  song_name?: string;
  singer?: string;
  reason?: string;
  recall?: string;
}

interface GuessLikeApiResponse {
  items?: GuessLikeServerItem[];
  total?: number;
  batch?: number;
  cold_start?: boolean;
  require_login?: boolean;
}

export interface GuessLikeBatchResult {
  items: DailyRecommendItem[];
  excludeKeys: string[];
  total: number;
  coldStart: boolean;
}

type GuessSearchHit = { song: PluginSearchResult; lxItem?: LxSearchResultItem };
type GuessSearchFn = (
  plugin: PluginSource,
  query: string,
  timeoutMs: number,
) => Promise<GuessSearchHit[]>;
type GuessPickMatchFn = (
  targetTitle: string,
  targetSinger: string,
  candidates: readonly GuessMatchCandidatePayload[],
) => Promise<number>;

function isLxSourceId(value: unknown): value is LxSourceId {
  return typeof value === 'string'
    && Object.prototype.hasOwnProperty.call(LX_SOURCE_NAMES, value);
}

function withGuessTimeout<T>(task: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    if (ms <= 0) {
      void task.catch(() => console.warn('[guessLike] 插件搜索超过总预算，已放弃'));
      resolve(null);
      return;
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, ms);
    task.then(
      (value) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(value);
        }
      },
      (error: unknown) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          console.warn('[guessLike] 插件搜索失败，跳过该源:', errorText(error));
          resolve(null);
        }
      },
    );
  });
}

async function defaultGuessSearch(
  plugin: PluginSource,
  query: string,
  timeoutMs: number,
  sourceSlot: number,
): Promise<GuessSearchHit[]> {
  if (plugin.format === 'lx') {
    const srcs: readonly string[] = plugin.sources?.length ? plugin.sources : ['kw'];
    const candidate: unknown = srcs[sourceSlot % srcs.length];
    const lxSource: LxSourceId = isLxSourceId(candidate) ? candidate : 'kw';
    const result = await withGuessTimeout(lxSearch(lxSource, query, 1, 8), timeoutMs);
    return result ? result.list.map(lxItemToSearchResult) : [];
  }
  const results = await withGuessTimeout(pluginSearch(plugin, query, 1, 8), timeoutMs);
  return (results ?? []).map(song => ({ song }));
}

const defaultPickMatch: GuessPickMatchFn = (title, singer, candidates) =>
  recommendRulesApi.pickGuessMatchIndex(title, singer, candidates);

export async function resolveGuessLikeItems(
  serverItems: readonly GuessLikeServerItem[],
  plugins: readonly PluginSource[],
  options: {
    targetCount?: number;
    budgetMs?: number;
    search?: GuessSearchFn;
    pickMatch?: GuessPickMatchFn;
  } = {},
): Promise<DailyRecommendItem[]> {
  const target = Math.min(12, Math.max(1, options.targetCount ?? 12));
  const budget = options.budgetMs ?? GUESS_LIKE_RESOLVE_BUDGET_MS;
  const valid = serverItems.filter(item => (item.song_name || '').trim() && (item.song_key || '').trim());
  if (plugins.length === 0 || valid.length === 0) return [];

  const deadlineAt = Date.now() + budget;
  const results: Array<DailyRecommendItem | null> = new Array(valid.length).fill(null);
  let cursor = 0;

  const search = options.search ?? ((plugin, query, timeout) =>
    defaultGuessSearch(plugin, query, timeout, cursor));
  const pickMatch = options.pickMatch ?? defaultPickMatch;

  const worker = async () => {
    while (true) {
      const index = cursor++;
      if (index >= valid.length) break;
      if (Date.now() >= deadlineAt) break;
      const serverItem = valid[index];
      const title = (serverItem.song_name || '').trim();
      const singer = (serverItem.singer || '').trim();
      const query = `${title} ${singer}`.trim();
      for (let step = 0; step < plugins.length; step++) {
        const remaining = deadlineAt - Date.now();
        if (remaining < 500) break;
        const plugin = plugins[(index + step) % plugins.length];
        const timeout = Math.min(GUESS_LIKE_SEARCH_TIMEOUT_MS, remaining);
        const hits = await search(plugin, query, timeout);
        if (hits.length === 0) continue;
        const candidates: GuessMatchCandidatePayload[] = hits.map(hit => ({
          title: hit.song.title,
          artist: hit.song.artist || '',
          duration_ms: hit.song.duration || 0,
        }));
        // 匹配规则单点在 Core Rust（标题归一严格相等、时长>=45s、歌手交集择优），这里只取索引。
        const matchIndex = await pickMatch(title, singer, candidates);
        if (matchIndex < 0 || matchIndex >= hits.length) continue;
        const matchedHit = hits[matchIndex];
        results[index] = {
          song: matchedHit.song,
          reason: (serverItem.reason || '').trim() || '猜你喜欢',
          strategyId: 'guess_like',
          pluginName: plugin.name,
          ...(matchedHit.lxItem ? { lxItem: matchedHit.lxItem } : {}),
        };
        break;
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(GUESS_LIKE_RESOLVE_CONCURRENCY, valid.length) }, () => worker()),
  );
  return results.filter((item): item is DailyRecommendItem => item !== null).slice(0, target);
}

export async function fetchGuessLikeBatch(
  batch: number,
  excludeKeys: readonly string[],
  options: { limit?: number; targetCount?: number } = {},
): Promise<GuessLikeBatchResult> {
  const auth = getStoredAuth();
  const ciyuanxiId = auth?.user?.ciyuanxi_id?.trim();
  if (!ciyuanxiId) {
    throw new DailyRecommendError('not_logged_in', '请先登录后使用猜你喜欢');
  }
  const limit = Math.min(30, Math.max(1, options.limit ?? 24));
  let data: GuessLikeApiResponse;
  try {
    data = await signedRequest<GuessLikeApiResponse>(
      'get_guess_like',
      {
        ciyuanxi_id: ciyuanxiId,
        batch: Math.max(0, Math.floor(batch)),
        limit,
        exclude: excludeKeys.slice(-GUESS_LIKE_MAX_EXCLUDE),
      },
      { fetchTimeoutMs: 8_000, timeoutMs: 12_000 },
    );
  } catch (e) {
    throw new DailyRecommendError('network', `猜你喜欢获取失败: ${errorText(e)}`);
  }
  if (data?.require_login) {
    throw new DailyRecommendError('not_logged_in', '请先登录后使用猜你喜欢');
  }
  const serverItems = Array.isArray(data?.items) ? data.items : [];
  const exclude = serverItems
    .map(item => (item.song_key || '').trim())
    .filter(Boolean);
  const plugins = getStoredPlugins()
    .filter(p => p.enabled && (p.format === 'musicfree' || p.format === 'baka' || p.format === 'lx'))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const items = await resolveGuessLikeItems(serverItems, plugins, {
    targetCount: options.targetCount ?? 12,
  });
  return {
    items,
    excludeKeys: exclude,
    total: typeof data?.total === 'number' ? data.total : serverItems.length,
    coldStart: Boolean(data?.cold_start),
  };
}
