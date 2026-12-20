import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '../../features/auth/store';
import { openOnlineDetail } from '../../features/onlineDetail/store';
import {
  fetchAllLeaderboards,
  type LeaderboardData,
  type LeaderboardEntry,
  type LeaderboardPeriod,
} from '../../services/domain/leaderboardService';
import { errorText } from '../../services/tauri/invoke';
import { useI18n } from '../../features/i18n';
import type { useStatisticsStore } from '../../features/statistics/store';

interface UseStatisticsLeaderboardOptions {
  /** 玻璃档时内联排行榜不加载（由独立 LeaderboardPage 负责） */
  isGlass: () => boolean;
  /** 内联排行榜拉取完成后联动刷新听歌时长展示 */
  refreshListenDisplay: () => Promise<void>;
  /** 数据重置联动刷新行为统计 */
  statisticsStore: ReturnType<typeof useStatisticsStore>;
}

/**
 * 内联排行榜（经典扁平档）的加载、周期切换、缓存与右键菜单。
 * 逐字取自 04cacc5c^（排行榜拆成独立 tab 之前）的统计页脚本。玻璃档下排行榜走独立的
 * LeaderboardPage，本页不内联它：loadLeaderboard 在玻璃档直接返回，因此循环刷新、
 * 激活刷新与登录/路由 watch 在玻璃档都不产生额外请求。
 */
export function useStatisticsLeaderboard(options: UseStatisticsLeaderboardOptions) {
  const { isGlass, refreshListenDisplay, statisticsStore } = options;
  const { isEnglish } = useI18n();
  const authStore = useAuthStore();
  const router = useRouter();
  const route = useRoute();

  const leaderboard = ref<LeaderboardEntry[]>([]);
  const leaderboardLoading = ref(true);
  const leaderboardError = ref<string | null>(null);
  const currentPeriod = ref<LeaderboardPeriod>('daily');
  let leaderboardRequestId = 0;

  const showContextMenu = ref(false);
  const contextMenuX = ref(0);
  const contextMenuY = ref(0);
  const contextMenuTargetEntry = ref<LeaderboardEntry | null>(null);

  function handleLeaderboardContextMenu(e: MouseEvent, item: LeaderboardEntry) {
    e.preventDefault();
    contextMenuTargetEntry.value = item;
    contextMenuX.value = e.clientX;
    contextMenuY.value = e.clientY;
    showContextMenu.value = true;
  }

  function handleViewLeaderboardUser() {
    const entry = contextMenuTargetEntry.value;
    if (!entry) return;
    openOnlineDetail({
      type: 'user',
      title: entry.nickname || entry.username,
      subtitle: `@${entry.username}`,
      coverUrl: entry.avatar || '',
      rawData: { username: entry.ciyuanxi_id || entry.username, ciyuanxi_id: entry.ciyuanxi_id },
      platformId: entry.ciyuanxi_id || entry.username,
      engineType: 'musicfree',
    });
    showContextMenu.value = false;
  }

  const lbTrace: string[] = [];
  const lbDebug = (msg: string) => {
    try {
      lbTrace.push(`${new Date().toISOString().slice(11, 23)} ${msg}`);
      if (lbTrace.length > 40) lbTrace.shift();
      (window as unknown as { __lbTrace?: string[] }).__lbTrace = lbTrace;
    } catch { /* 诊断埋点绝不能影响业务 */ }
  };
  lbDebug(`init period=${currentPeriod.value} loading=${leaderboardLoading.value}`);

  const leaderboardCache = new Map<LeaderboardPeriod, { list: LeaderboardEntry[]; fetchedAt: number }>();

  const leaderboardSwitchKey = ref(0);

  const periodLabel = computed(() => {
    switch (currentPeriod.value) {
      case 'daily': return isEnglish.value ? 'Daily listening time' : '单日听歌时长排行';
      case 'weekly': return isEnglish.value ? 'Weekly listening time' : '本周听歌时长排行';
      default: return isEnglish.value ? 'All-time listening time' : '累计听歌时长排行';
    }
  });

  async function loadLeaderboard(silent = false, period: LeaderboardPeriod = currentPeriod.value) {
    // 玻璃档的排行榜由独立 LeaderboardPage 加载，本页不重复请求
    if (isGlass()) return;
    const requestId = ++leaderboardRequestId;
    lbDebug(`load req=${requestId} silent=${silent} period=${period} len=${leaderboard.value.length} loading=${leaderboardLoading.value} hasCache=${leaderboardCache.has(period)}`);
    const cached = leaderboardCache.get(period);
    if (cached && leaderboard.value.length === 0) {
      lbDebug(`show-cache req=${requestId} len=${cached.list.length}`);
      leaderboard.value = cached.list;
    }
    if (!silent && !cached) {
      lbDebug(`show-skeleton req=${requestId}`);
      leaderboard.value = [];
      leaderboardLoading.value = true;
      leaderboardError.value = null;
    }
    try {
      const all = await fetchAllLeaderboards(15);
      if (requestId !== leaderboardRequestId) return;
      const resetApplied = Boolean(all.resetApplied);
      await refreshListenDisplay();
      const results: Record<LeaderboardPeriod, LeaderboardData> = {
        daily: all.daily,
        weekly: all.weekly,
        total: all.total,
      };
      for (const p of (['daily', 'weekly', 'total'] as LeaderboardPeriod[])) {
        const data = results[p];
        const list = [...data.leaderboard];
        if (data.me && !list.some(u => u.isMe)) {
          list.push(data.me);
        }
        leaderboardCache.set(p, { list, fetchedAt: Date.now() });
      }
      leaderboard.value = leaderboardCache.get(period)?.list ?? [];
      lbDebug(`data-applied req=${requestId} period=${period} len=${leaderboard.value.length} silent=${silent} prevLen=${leaderboardDisplay.value.top.length}`);
      if (resetApplied) {
        await statisticsStore.refreshBehaviorOnly('All');
      }
      if (silent) leaderboardError.value = null;
    } catch (e) {
      if (requestId !== leaderboardRequestId) return;
      if (!silent || leaderboard.value.length === 0) {
        const msg = errorText(e);
        lbDebug(`error req=${requestId} silent=${silent} msg=${msg.slice(0, 60)}`);
        leaderboardError.value = msg;
        leaderboard.value = [];
      }
    } finally {
      if (requestId === leaderboardRequestId) {
        lbDebug(`loading-off req=${requestId} len=${leaderboard.value.length}`);
        leaderboardLoading.value = false;
      }
    }
  }

  function switchPeriod(period: LeaderboardPeriod) {
    if (currentPeriod.value === period) return;
    lbDebug(`switch ${currentPeriod.value}->${period} len=${leaderboard.value.length}`);
    currentPeriod.value = period;
    leaderboardRequestId++;
    leaderboardSwitchKey.value++;
    const cached = leaderboardCache.get(period);
    if (cached) {
      lbDebug(`switch-cache len=${cached.list.length}`);
      leaderboard.value = cached.list;
      leaderboardLoading.value = false;
      leaderboardError.value = null;
    } else {
      void loadLeaderboard(false, period);
    }
  }

  const PERIOD_OPTIONS = computed<{ value: LeaderboardPeriod; label: string }[]>(() => isEnglish.value ? [
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'total', label: 'All Time' },
  ] : [
    { value: 'daily', label: '日榜' },
    { value: 'weekly', label: '周榜' },
    { value: 'total', label: '总榜' },
  ]);

  const leaderboardDisplay = computed(() => {
    const top15 = leaderboard.value.slice(0, 15);
    const me = leaderboard.value.find(u => u.isMe);
    return { top: top15, me };
  });

  const isLeaderboardReady = ref(false);
  const openLoginPage = () => {
    void router.push('/auth');
  };

  watch(() => route.path, (newPath, oldPath) => {
    if (newPath === '/' && oldPath && oldPath !== '/') {
      void loadLeaderboard();
    }
  });

  watch(() => authStore.isLoggedIn, (isLoggedIn, wasLoggedIn) => {
    if (isLoggedIn !== wasLoggedIn && isLeaderboardReady.value) {
      void loadLeaderboard();
    }
  });

  watch(() => authStore.user?.username, () => {
    if (isLeaderboardReady.value) {
      void loadLeaderboard();
    }
  });

  // 玻璃↔扁平运行时切换：默认档是扁平，但用户可能先停在玻璃档——切进扁平档时立即拉一次内联
  // 排行榜；切回玻璃档无需处理，定时器里的 loadLeaderboard 会自行短路。
  watch(isGlass, (glass) => {
    if (!glass) {
      void loadLeaderboard();
    }
  });

  return {
    leaderboard,
    leaderboardLoading,
    leaderboardError,
    currentPeriod,
    showContextMenu,
    contextMenuX,
    contextMenuY,
    contextMenuTargetEntry,
    handleLeaderboardContextMenu,
    handleViewLeaderboardUser,
    leaderboardSwitchKey,
    periodLabel,
    loadLeaderboard,
    switchPeriod,
    PERIOD_OPTIONS,
    leaderboardDisplay,
    isLeaderboardReady,
    openLoginPage,
  };
}
