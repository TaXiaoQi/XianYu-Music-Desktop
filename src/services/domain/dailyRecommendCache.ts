import type { DailyRecommendAlgorithm, DailyRecommendItem } from './dailyRecommendTypes';

// v4：直接缓存服务端 score_daily_recommend 返回的最终有序 items，
// 不再缓存本地候选池（v3 及更早版本自然作废）
const CACHE_KEY = 'xy.dailyRecommend.v4';

export interface DailyRecommendCache {
  ciyuanxiId: string;
  date: string;
  batch: number;
  pluginFingerprint: string;
  algorithm: DailyRecommendAlgorithm;
  items: DailyRecommendItem[];
}

export function loadCache(): DailyRecommendCache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DailyRecommendCache;
    if (!parsed?.algorithm?.strategies || !Array.isArray(parsed.items)) return null;
    if (typeof parsed.pluginFingerprint !== 'string') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveCache(cache: DailyRecommendCache): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch (e) {
    console.warn('[dailyRecommend] 推荐缓存写入失败:', e);
  }
}

export function localDateKey(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
