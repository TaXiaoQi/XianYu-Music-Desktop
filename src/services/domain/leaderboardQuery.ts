
import { signedRequest } from '../auth/authService';
import { getCiyuanxiId } from './playlistSync';
import { reportAndHandleReset } from './leaderboardReport';
import { tauriInvoke } from '../tauri/invoke';
import type { LeaderboardData, LeaderboardEntry, LeaderboardPeriod } from './leaderboardTypes';

const LOG = '[Leaderboard]';

interface LeaderboardPeriodPayload {
  leaderboard: Array<{
    rank: number;
    username: string;
    nickname: string;
    ciyuanxi_id?: string;
    avatar: string;
    duration: number;
    is_me: boolean;
  }>;
  me: {
    rank: number;
    username: string;
    nickname: string;
    ciyuanxi_id?: string;
    avatar: string;
    duration: number;
    is_me: boolean;
  } | null;
  total_users: number;
  period?: string;
}

/** 统一后端（xianyu_core::leaderboard）输出的 snake_case 条目 → 端内 camel 模型 */
function mapNormalizedEntry(e: {
  rank: number;
  username: string;
  nickname: string;
  ciyuanxi_id: string;
  avatar: string;
  duration: number;
  is_me: boolean;
}): LeaderboardEntry {
  return {
    rank: e.rank,
    username: e.username,
    nickname: e.nickname,
    ciyuanxi_id: e.ciyuanxi_id,
    avatar: e.avatar || undefined,
    duration: e.duration,
    isMe: e.is_me,
  };
}

async function mapLeaderboardPayload(
  data: LeaderboardPeriodPayload,
  ciyuanxiId: string | null,
): Promise<LeaderboardData> {
  // 归一化单点在统一后端（与移动端 frb 共用）：nickname 回落 username、
  // is_me 双保险（登录 id 匹配条目 id）、total_users 缺失回落榜长
  const normalized = await tauriInvoke('normalize_leaderboard', {
    payloadJson: JSON.stringify(data),
    viewerCiyuanxiId: ciyuanxiId || null,
  });
  const v = JSON.parse(normalized) as {
    leaderboard: Array<Parameters<typeof mapNormalizedEntry>[0]>;
    me: Parameters<typeof mapNormalizedEntry>[0] | null;
    total_users: number;
  };
  return {
    leaderboard: (v.leaderboard ?? []).map(mapNormalizedEntry),
    me: v.me ? mapNormalizedEntry(v.me) : null,
    totalUsers: v.total_users ?? 0,
  };
}

export async function fetchAllLeaderboards(
  limit = 15,
): Promise<{
  daily: LeaderboardData;
  weekly: LeaderboardData;
  total: LeaderboardData;
  resetApplied?: boolean;
}> {
  const ciyuanxiId = getCiyuanxiId();
  const reportPromise: Promise<{ resetApplied: boolean }> = ciyuanxiId
    ? reportAndHandleReset()
    : Promise.resolve({ resetApplied: false });

  try {
    const data = await signedRequest<{
      leaderboards?: Record<LeaderboardPeriod, LeaderboardPeriodPayload>;
    }>('get_leaderboard', {
      ...(ciyuanxiId ? { ciyuanxi_id: ciyuanxiId } : {}),
      limit,
      period: 'all',
    }, {
      fetchTimeoutMs: 12_000,
      timeoutMs: 15_000,
    });

    if (!data.leaderboards) {
      const [daily, weekly, total] = await Promise.all([
        fetchLeaderboard(limit, 'daily'),
        fetchLeaderboard(limit, 'weekly'),
        fetchLeaderboard(limit, 'total'),
      ]);
      const { resetApplied } = await reportPromise;
      return { daily, weekly, total, resetApplied };
    }

    const { resetApplied } = await reportPromise;
    return {
      daily: await mapLeaderboardPayload(data.leaderboards.daily, ciyuanxiId),
      weekly: await mapLeaderboardPayload(data.leaderboards.weekly, ciyuanxiId),
      total: await mapLeaderboardPayload(data.leaderboards.total, ciyuanxiId),
      resetApplied,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`${LOG} 获取排行榜失败:`, msg);
    throw e;
  }
}

export async function fetchLeaderboard(
  limit = 50,
  period: LeaderboardPeriod = 'total',
): Promise<LeaderboardData & { resetApplied?: boolean }> {
  const ciyuanxiId = getCiyuanxiId();

  const reportPromise: Promise<{ resetApplied: boolean }> = ciyuanxiId
    ? reportAndHandleReset()
    : Promise.resolve({ resetApplied: false });

  try {
    const data = await signedRequest<LeaderboardPeriodPayload>('get_leaderboard', {
      ...(ciyuanxiId ? { ciyuanxi_id: ciyuanxiId } : {}),
      limit,
      period,
    }, {
      fetchTimeoutMs: 12_000,
      timeoutMs: 15_000,
    });

    const { resetApplied } = await reportPromise;
    return {
      ...(await mapLeaderboardPayload(data, ciyuanxiId)),
      resetApplied,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`${LOG} 获取排行榜失败:`, msg);
    throw e;
  }
}