
export type {
  DailyRecommendAlgorithm,
  DailyRecommendItem,
  DailyRecommendResult,
} from './dailyRecommendTypes';
export { DailyRecommendError } from './dailyRecommendTypes';

export { anyBoundSearchableDrive } from './dailyRecommendCore';

import { getStoredAuth } from '../auth/authService';
import {
  collectDailyRecommendCandidates,
  fetchDailyRecommendAlgorithm,
  scoreDailyRecommendCandidates,
} from './dailyRecommendCore';
import { loadCache, saveCache, localDateKey, type DailyRecommendCache } from './dailyRecommendCache';
import { getStoredPlugins } from './pluginEngineBase';
import { DailyRecommendError } from './dailyRecommendTypes';
import type { DailyRecommendResult } from './dailyRecommendTypes';
import type { LibrarySong } from '../../types';

// 候选池插件指纹：enabled 且 format 为 musicfree/baka/lx 的插件 id 集合（排序后拼接）。
// 插件装/卸/启停都会改变指纹 → 缓存失效重新生成，对齐移动端行为
export function pluginFingerprint(): string {
  return getStoredPlugins()
    .filter(p => p.enabled && (p.format === 'musicfree' || p.format === 'baka' || p.format === 'lx'))
    .map(p => p.id)
    .sort()
    .join(',');
}

/** 同步取出同账号可直接展示的缓存（含跨天旧缓存），供视图先渲染再后台刷新。 */
export function peekDailyRecommendationCache(): DailyRecommendCache | null {
  const auth = getStoredAuth();
  const ciyuanxiId = auth?.user?.ciyuanxi_id?.trim();
  if (!ciyuanxiId) return null;
  const cached = loadCache();
  if (!cached || cached.ciyuanxiId !== ciyuanxiId || cached.items.length === 0) return null;
  return cached;
}

export async function getDailyRecommendation(
  refresh = false,
  localSongs: LibrarySong[] = [],
): Promise<DailyRecommendResult> {
  const auth = getStoredAuth();
  const ciyuanxiId = auth?.user?.ciyuanxi_id?.trim();
  if (!ciyuanxiId) {
    throw new DailyRecommendError('not_logged_in', '请先登录后使用每日推荐');
  }

  const today = localDateKey();
  const fingerprint = pluginFingerprint();
  const cached = loadCache();
  const cacheValid = cached
    && cached.ciyuanxiId === ciyuanxiId
    && cached.date === today
    && cached.pluginFingerprint === fingerprint;

  if (cacheValid && !refresh) {
    return { algorithm: cached.algorithm, items: cached.items, batch: cached.batch };
  }

  try {
    const algorithm = await fetchDailyRecommendAlgorithm();
    const collected = await collectDailyRecommendCandidates(algorithm, localSongs);
    const items = await scoreDailyRecommendCandidates(algorithm, collected);
    const nextBatch = cacheValid ? cached.batch : 0;
    saveCache({
      ciyuanxiId,
      date: today,
      batch: nextBatch,
      pluginFingerprint: fingerprint,
      algorithm,
      items,
    });
    return { algorithm, items, batch: nextBatch };
  } catch (e) {
    // 网络失败时若保留兜底，也只能原样展示缓存中服务端返回的最终结果，不做本地重排
    if (e instanceof DailyRecommendError && e.kind === 'network') {
      const stale = loadCache();
      if (stale && stale.ciyuanxiId === ciyuanxiId && stale.items.length > 0) {
        return { algorithm: stale.algorithm, items: stale.items, batch: stale.batch };
      }
    }
    throw e;
  }
}
