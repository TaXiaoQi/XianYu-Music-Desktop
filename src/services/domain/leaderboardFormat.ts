import type { LeaderboardData, LeaderboardEntry, LeaderboardPeriod } from './leaderboardTypes';

export type { LeaderboardData, LeaderboardEntry, LeaderboardPeriod };

/**
 * 排行榜听歌时长展示格式化（StatisticsPage 内联分支与 LeaderboardPage 共用单点）。
 * 小时位存在时附分钟位；无小时位按分钟口径（中英两套文案）。
 */
export function formatLeaderboardDuration(seconds: number, isEnglish: boolean): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (isEnglish) {
    if (h > 0) return `${h}h${m > 0 ? ` ${m}m` : ''}`;
    return `${m} min`;
  }
  if (h > 0) return `${h}小时${m > 0 ? `${m}分` : ''}`;
  return `${m}分钟`;
}
