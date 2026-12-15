
export type {
  DailyRecommendAlgorithm,
  DailyRecommendItem,
  DailyRecommendResult,
} from './dailyRecommendTypes';
export { DailyRecommendError } from './dailyRecommendTypes';

export { anyBoundSearchableDrive } from './dailyRecommendCore';

import { getStoredAuth } from '../auth/authService';
import { executeDailyRecommend, fetchDailyRecommendAlgorithm } from './dailyRecommendCore';
import { loadCache, saveCache, localDateKey, pickBatchItems } from './dailyRecommendCache';
import { getStoredPlugins } from './pluginEngineBase';
import { DailyRecommendError } from './dailyRecommendTypes';
import type { DailyRecommendResult } from './dailyRecommendTypes';
import type { DailyRecommendAlgorithm, DailyRecommendItem } from './dailyRecommendTypes';
import type { LibrarySong } from '../../types';

// 候选池插件指纹：enabled 且 format 为 musicfree/baka/lx 的插件 id 集合（排序后拼接）。
// 插件装/卸/启停都会改变指纹 → 缓存失效重新生成，对齐移动端行为
function pluginFingerprint(): string {
  return getStoredPlugins()
    .filter(p => p.enabled && (p.format === 'musicfree' || p.format === 'baka' || p.format === 'lx'))
    .map(p => p.id)
    .sort()
    .join(',');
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
    const batch = cached.batch;
    const items = pickBatchItems(cached.candidates, cached.algorithm, batch);
    return { algorithm: cached.algorithm, items, batch };
  }

  // 服务端优先（同 pluginSubscriptions 范式）：算法 DSL 单点来自
  // get_daily_recommend；仅当服务端不可达（无网/故障）且当日缓存缺失时，
  // 降级用过期缓存兜底（离线仍可换批），连缓存都没有才上抛错误。
  // executeDailyRecommend 属降级路径，见 dailyRecommendCore.ts 顶部注释。
  let algorithm: DailyRecommendAlgorithm;
  let nextBatch: number;
  let candidates: DailyRecommendItem[];
  if (cacheValid) {
    algorithm = cached.algorithm;
    nextBatch = cached.batch + 1;
    candidates = cached.candidates;
  } else {
    let algorithmFromServer: DailyRecommendAlgorithm;
    try {
      algorithmFromServer = await fetchDailyRecommendAlgorithm();
    } catch (e) {
      if (e instanceof DailyRecommendError && e.kind === 'network') {
        const stale = loadCache();
        if (stale && stale.ciyuanxiId === ciyuanxiId && stale.candidates.length > 0) {
          const batch = stale.batch + 1;
          const items = pickBatchItems(stale.candidates, stale.algorithm, batch);
          return { algorithm: stale.algorithm, items, batch };
        }
      }
      throw e;
    }
    algorithm = algorithmFromServer;
    nextBatch = 0;
    candidates = await executeDailyRecommend(algorithm, nextBatch, localSongs);
  }

  saveCache({
    ciyuanxiId,
    date: today,
    batch: nextBatch,
    pluginFingerprint: fingerprint,
    algorithm,
    candidates,
  });

  const items = pickBatchItems(candidates, algorithm, nextBatch);
  return { algorithm, items, batch: nextBatch };
}