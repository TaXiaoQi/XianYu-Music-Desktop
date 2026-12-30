
import { getStoredPlugins, pluginSearch, canPlayMusic, pluginGetMusicInfo } from './pluginEngine';
import { asRawRecord } from './pluginRawData';
import { resolveLxUrlForSingleQuality } from './lxUrlResolver';
import { lxSearch } from './lxMusicSdkSearch';
import type { LxSearchResultItem } from './lxMusicSdkBase';
import type { LxSourceId } from './lxMusicSdkTypes';
import { signedRequest, getStoredAuth } from '../auth/authService';
import type { LibrarySong, PluginSearchResult, PluginSource } from '../../types';
import { cloudProviders } from '../cloud/cloudRegistry';
import { CloudCredentialsStore } from '../cloud/cloudCredentialsStore';
import { CloudFolderSelectionStore } from '../cloud/cloudFolderSelectionStore';
import { parseCloudFileNameCoreFirst } from '../cloud/cloudFilename';
import { DailyRecommendError } from './dailyRecommendTypes';
import type { DailyRecommendAlgorithm, DailyRecommendItem, DailyRecommendStrategy } from './dailyRecommendTypes';
import { errorText } from '../tauri/invoke';

const MAX_SCORE_CANDIDATES = 300;
const SEARCH_LIMIT = 20;
const SEARCH_CONCURRENCY = 8;
export const DAILY_RECOMMEND_SEARCH_TIMEOUT_MS = 6_000;
export const DAILY_RECOMMEND_COLLECTION_BUDGET_MS = 11_000;
export const DAILY_RECOMMEND_CLOUD_BUDGET_MS = 3_500;
export const DAILY_RECOMMEND_CLOUD_KEYWORD_TIMEOUT_MS = 2_500;
const CLOUD_SEARCH_CONCURRENCY = 4;
const MIN_DURATION_MS = 45_000;
/** 网盘候选全局上限（收集时计数截断） */
const CLOUD_MAX_CANDIDATES = 20;
/** 本地库候选全局上限（与网盘同量级，避免海量本地库挤占候选池） */
const LOCAL_MAX_CANDIDATES = 20;

function normalizeText(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[（(【[][^）)】\]]*[）)】\]]/g, '')
    .replace(/[\s'’`·・~～!！?？.。,，、]/g, '')
    .trim();
}

function firstArtist(artist: string): string {
  return (artist || '').split(/[/、,&]/)[0]?.trim() || '';
}

async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
  options: {
    taskTimeoutMs?: number;
    deadlineAt?: number;
    onError?: (error: unknown, item: T) => void;
  } = {},
): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = new Array(items.length).fill(undefined);
  let cursor = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const remainingMs = options.deadlineAt === undefined
        ? undefined
        : options.deadlineAt - Date.now();
      if (remainingMs !== undefined && remainingMs <= 0) return;
      const index = cursor++;
      const timeoutMs = remainingMs === undefined
        ? options.taskTimeoutMs
        : options.taskTimeoutMs === undefined
          ? remainingMs
          : Math.min(remainingMs, options.taskTimeoutMs);
      try {
        const pending = fn(items[index]);
        results[index] = await (timeoutMs === undefined
          ? pending
          : withTimeout(pending, timeoutMs));
      } catch (e) {
        /* 单个搜索失败/超时不影响整体；已写入的其他任务结果继续保留 */
        options.onError?.(e, items[index]);
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), Math.max(0, ms));
    p.then(v => { clearTimeout(t); resolve(v); }, e => { clearTimeout(t); reject(e); });
  });
}

/**
 * [服务端单点] 算法 DSL 唯一来源：get_daily_recommend（服务端 Core
 * build_algorithm 组装，含 daily_seed/权重/排除表）。调用层
 * dailyRecommend.ts 用其 strategies 查询词与画像收集候选，再交服务端统一打分。
 */
export async function fetchDailyRecommendAlgorithm(): Promise<DailyRecommendAlgorithm> {
  const auth = getStoredAuth();
  const ciyuanxiId = auth?.user?.ciyuanxi_id?.trim();
  if (!ciyuanxiId) {
    throw new DailyRecommendError('not_logged_in', '请先登录后使用每日推荐');
  }
  try {
    const data = await signedRequest<DailyRecommendAlgorithm>(
      'get_daily_recommend',
      { ciyuanxi_id: ciyuanxiId },
      { fetchTimeoutMs: 12_000, timeoutMs: 15_000 },
    );
    if (!data || !Array.isArray(data.strategies) || data.strategies.length === 0) {
      throw new Error('算法数据无效');
    }
    return data;
  } catch (e) {
    if (e instanceof DailyRecommendError) throw e;
    const msg = errorText(e);
    throw new DailyRecommendError('network', `获取推荐算法失败: ${msg}`);
  }
}

type SearchTask = {
  strategy: DailyRecommendStrategy;
  query: string;
  plugin: PluginSource;
  /** lx 插件按查询轮换内部平台（wy/kg/kw/tx），与 musicfree 单查询单请求次数一致 */
  lxSource?: LxSourceId;
};

function buildSearchTasks(algorithm: DailyRecommendAlgorithm, plugins: PluginSource[]): SearchTask[] {
  const tasks: SearchTask[] = [];
  let slot = 0;
  for (const strategy of algorithm.strategies) {
    const queries = strategy.queries || [];
    for (let qi = 0; qi < queries.length; qi++) {
      const plugin = plugins[(slot + qi) % plugins.length];
      let lxSource: LxSourceId | undefined;
      if (plugin.format === 'lx') {
        const srcs = plugin.sources?.length ? plugin.sources : ['kw'];
        lxSource = srcs[(slot + qi) % srcs.length] as LxSourceId;
      }
      tasks.push({ strategy, query: queries[qi], plugin, lxSource });
    }
    slot += queries.length;
  }
  return tasks;
}

/** lx 搜索条目 → PluginSearchResult 投影；lxItem 保留原始数据供 lx:// 播放链路使用 */
function lxItemToSearchResult(item: LxSearchResultItem): { song: DailyRecommendItem['song']; lxItem: LxSearchResultItem } {
  const [mm, ss] = String(item.interval || '').split(':').map(Number);
  const durationMs = Number.isFinite(mm) && Number.isFinite(ss) ? (mm * 60 + ss) * 1000 : 0;
  return {
    song: {
      id: item.songmid,
      title: item.name,
      artist: item.singer,
      album: item.albumName || '',
      coverUrl: item.img || '',
      duration: durationMs,
      platform: item.source,
      platformId: item.songmid,
      pluginId: '',
      rawData: item,
    },
    lxItem: item,
  };
}

/** 网盘搜索任务：已绑定账号（取首个）× 推荐歌手关键词 */
type CloudSearchTask = {
  provider: (typeof cloudProviders)[number];
  accountId: string;
  cred: Record<string, string>;
  keyword: string;
  /** 已选文件夹范围；非空时只遍历这些文件夹（不调全盘 searchFiles）。 */
  roots: string[];
};

const isUnderRoots = (path: string, roots: string[]): boolean =>
  roots.some(r => {
    const base = r.endsWith('/') ? r : `${r}/`;
    return path === r || path.startsWith(base);
  });

/**
 * 收集网盘候选：只做 provider.searchFiles 盘侧搜索，不回退目录/全盘遍历。
 * 已选文件夹时仅按 roots 路径前缀过滤盘侧结果。受总预算与单关键词预算约束，
 * 超时/异常只丢弃该任务，不影响已完成的其他网盘任务。
 */
async function collectCloudCandidates(
  algorithm: DailyRecommendAlgorithm,
  outerDeadlineAt: number,
): Promise<DailyRecommendItem[]> {
  const artists = (algorithm.profile?.top_artists || [])
    .map(a => normalizeText(a.name))
    .filter(Boolean)
    .slice(0, 3);
  if (artists.length === 0) return [];

  const deadlineAt = Math.min(
    outerDeadlineAt,
    Date.now() + DAILY_RECOMMEND_CLOUD_BUDGET_MS,
  );

  const tasks: CloudSearchTask[] = [];
  for (const provider of cloudProviders) {
    const remainingMs = deadlineAt - Date.now();
    if (remainingMs <= 0) break;
    let account: { accountId: string; cred: Record<string, string> };
    try {
      const accounts = await withTimeout(
        CloudCredentialsStore.instance.accountsFor(provider.id),
        remainingMs,
      );
      if (accounts.length === 0) continue;
      account = accounts[0];
    } catch (e) {
      console.warn(`[dailyRecommend] 读取网盘账号失败（${provider.displayName}）:`, e);
      continue;
    }

    let roots: string[] = [];
    const pathRemainingMs = deadlineAt - Date.now();
    if (pathRemainingMs > 0) {
      try {
        roots = await withTimeout(
          CloudFolderSelectionStore.instance.pathsFor(provider.id, account.accountId),
          pathRemainingMs,
        ) || [];
      } catch (e) {
        console.warn(`[dailyRecommend] 读取网盘目录范围失败（${provider.displayName}）:`, e);
      }
    }
    for (const keyword of artists) {
      tasks.push({ provider, accountId: account.accountId, cred: account.cred, keyword, roots });
    }
  }
  if (tasks.length === 0 || deadlineAt - Date.now() <= 0) return [];

  const taskResults = await mapWithLimit(tasks, CLOUD_SEARCH_CONCURRENCY, async (task) => {
    const files = (await task.provider.searchFiles(task.cred, task.keyword))?.files || [];
    const items: Array<{ key: string; item: DailyRecommendItem }> = [];
    for (const file of files) {
      if (items.length >= CLOUD_MAX_CANDIDATES) break;
      if (file.isDir || !file.isAudio) continue;
      // 不进入目录遍历：只保留盘侧结果里路径落在已选 roots 内的文件
      if (task.roots.length > 0 && (!file.path || !isUnderRoots(file.path, task.roots))) continue;
      const parts = await parseCloudFileNameCoreFirst(file.name);
      const normTitle = normalizeText(parts.title);
      const normArtist = normalizeText(firstArtist(parts.artist || ''));
      // 仅当歌名或歌手段（取 firstArtist）命中推荐歌手关键词才收
      if (normTitle !== task.keyword && normArtist !== task.keyword) continue;
      if (!normTitle) continue;
      const key = `${normTitle}|${normArtist}`;
      items.push({
        key,
        item: {
          // 兼容 PluginSearchResult 形状的占位对象：展示走 cloudCtx 载荷
          song: {
            id: file.id,
            title: parts.title,
            name: parts.title,
            artist: parts.artist || task.keyword,
            album: '',
            coverUrl: '',
            duration: 0,
            platform: task.provider.id,
            platformId: file.id,
            pluginId: '',
          },
          reason: `来自${task.provider.displayName}网盘`,
          strategyId: 'cloud',
          pluginName: task.provider.displayName,
          cloudCtx: {
            providerId: task.provider.id,
            accountId: task.accountId,
            providerName: task.provider.displayName,
            fileJson: JSON.stringify(file.toJson()),
          },
        },
      });
    }
    return items;
  }, {
    taskTimeoutMs: DAILY_RECOMMEND_CLOUD_KEYWORD_TIMEOUT_MS,
    deadlineAt,
    onError: (e, task) => {
      console.warn(`[dailyRecommend] 网盘候选搜索失败（${task.provider.displayName}）:`, e);
    },
  });

  const out: DailyRecommendItem[] = [];
  const seen = new Set<string>();
  for (const entries of taskResults) {
    for (const entry of entries || []) {
      if (out.length >= CLOUD_MAX_CANDIDATES) return out;
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      out.push(entry.item);
    }
  }
  return out;
}

/**
 * 收集本地库候选（与网盘候选同构）：库内歌曲的歌手段或歌名命中推荐歌手才收。
 */
function collectLocalCandidates(
  algorithm: DailyRecommendAlgorithm,
  localSongs: LibrarySong[],
): DailyRecommendItem[] {
  const out: DailyRecommendItem[] = [];
  const keywords = (algorithm.profile?.top_artists || [])
    .map(a => normalizeText(a.name))
    .filter(Boolean)
    .slice(0, 3);
  if (keywords.length === 0 || localSongs.length === 0) return out;

  const keywordSet = new Set(keywords);
  const seen = new Set<string>();
  const hits: Array<{ song: LibrarySong }> = [];
  for (const song of localSongs) {
    if (hits.length >= LOCAL_MAX_CANDIDATES) break;
    if (!song?.path || !song.title) continue;
    const normTitle = normalizeText(song.title);
    if (!normTitle) continue;
    // 与插件候选一致：短于 45s 的曲目不参与
    if (song.duration > 0 && song.duration * 1000 < MIN_DURATION_MS) continue;
    const artistSegs = (song.artist || '')
      .split(/[、,/&]/)
      .map(seg => normalizeText(seg))
      .filter(Boolean);
    if (!artistSegs.some(seg => keywordSet.has(seg)) && !keywordSet.has(normTitle)) {
      continue;
    }
    const key = `${normTitle}|${normalizeText(firstArtist(song.artist || ''))}`;
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ song });
  }

  hits.forEach(({ song }) => {
    out.push({
      song: {
        id: song.path,
        title: song.title || '',
        name: song.title ?? '',
        artist: song.artist || '未知歌手',
        album: song.album || '',
        coverUrl: song.cover_thumb_path || '',
        duration: song.duration * 1000,
        platform: 'local',
        platformId: song.path,
        pluginId: '',
      },
      reason: '来自本地音乐',
      strategyId: 'local',
      pluginName: '本地音乐',
      localPath: song.path,
    });
  });
  return out;
}

/** 是否存在已绑定的网盘（无插件时判断是否仍可生成日推；所有绑定盘都
 * 参与盘侧搜索）。 */
export async function anyBoundSearchableDrive(): Promise<boolean> {
  for (const provider of cloudProviders) {
    try {
      if ((await CloudCredentialsStore.instance.accountsFor(provider.id)).length > 0) {
        return true;
      }
    } catch {
      /* 单盘失败不阻塞判断 */
    }
  }
  return false;
}

export interface ScoreCandidatePayload {
  song_name: string;
  singer: string;
  album: string;
  duration_ms: number;
  cover_url: string;
  source: string;
  source_id: string;
  strategy_id: string;
  rank: number;
  weight: number;
  /** 歌曲发行时间（UTC epoch 秒，可选；服务端用于新歌识别，缺失不影响兼容）。 */
  release_ts?: number;
}

const RELEASE_TS_KEYS = [
  'publishTime',
  'publish_time',
  'releaseDate',
  'release_date',
  'releaseTime',
  'release_time',
  'release_ts',
  'date',
  'year',
] as const;

function normalizeReleaseNumber(n: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  const intN = Math.floor(n);
  if (intN > 100_000_000_000) return Math.floor(intN / 1000);
  if (intN >= 1900 && intN <= 2100) return Math.floor(Date.UTC(intN, 0, 1) / 1000);
  if (intN >= 946_684_800) return intN;
  return 0;
}

function parseReleaseDateString(raw: string): number {
  const s = raw.trim();
  if (!s) return 0;
  const num = Number(s);
  if (Number.isFinite(num) && num > 0) return normalizeReleaseNumber(num);
  const m = /(\d{4})[年\-/.](\d{1,2})[月\-/.](\d{1,2})/.exec(s);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return Math.floor(Date.UTC(y, mo - 1, d) / 1000);
    }
  }
  return 0;
}

/**
 * 从插件搜索结果 / 原始字段中提取歌曲发行时间（UTC epoch 秒）。
 * 多源字段名兼容 MusicFree / LX / Baka（publishTime、date、year、releaseDate 等），拿不到返回 0。
 */
export function extractReleaseTsSeconds(...sources: unknown[]): number {
  for (const source of sources) {
    const rec = asRawRecord(source);
    if (!rec) continue;
    for (const key of RELEASE_TS_KEYS) {
      const v = rec[key];
      if (v == null) continue;
      const ts = typeof v === 'number'
        ? normalizeReleaseNumber(v)
        : typeof v === 'string'
          ? parseReleaseDateString(v)
          : 0;
      if (ts > 0) return ts;
    }
  }
  return 0;
}

export interface CollectedDailyCandidates {
  candidates: ScoreCandidatePayload[];
  items: DailyRecommendItem[];
}

interface ScoreDailyRecommendResponseItem {
  song_name?: string;
  singer?: string;
  source_id?: string;
  strategy_id?: string;
}

interface ScoreDailyRecommendResponse {
  items?: ScoreDailyRecommendResponseItem[];
}

const KEY_SEP = '\u001f';

function buildScoreKey(songName: string, singer: string, sourceId: string, strategyId: string): string {
  return `${songName.slice(0, 200)}${KEY_SEP}${singer.slice(0, 200)}${KEY_SEP}${sourceId.slice(0, 128)}${KEY_SEP}${strategyId.slice(0, 32)}`;
}

/**
 * 只收集候选（插件搜索、网盘、本地库），不做本地打分、选优或洗牌。
 * candidates 与 items 一一对应，按收集顺序截断到最多 300 条供服务端打分。
 */
export async function collectDailyRecommendCandidates(
  algorithm: DailyRecommendAlgorithm,
  localSongs: LibrarySong[] = [],
): Promise<CollectedDailyCandidates> {
  const enabled = getStoredPlugins()
    .filter(p => p.enabled && (p.format === 'musicfree' || p.format === 'baka' || p.format === 'lx'))
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  // 主链路不预探活：所有启用插件直接参与搜索，单次搜索成功即可用。
  const plugins: PluginSource[] = enabled;
  const tasks = plugins.length > 0 ? buildSearchTasks(algorithm, plugins) : [];
  const collectionDeadline = Date.now() + DAILY_RECOMMEND_COLLECTION_BUDGET_MS;
  const searchPromise = mapWithLimit(tasks, SEARCH_CONCURRENCY, async (task) => {
    if (task.plugin.format === 'lx' && task.lxSource) {
      const r = await lxSearch(task.lxSource, task.query, 1, SEARCH_LIMIT);
      return { task, results: r.list.map(lxItemToSearchResult) };
    }
    const results = await pluginSearch(task.plugin, task.query, 1, SEARCH_LIMIT);
    return { task, results: results.map(song => ({ song, lxItem: undefined })) };
  }, {
    taskTimeoutMs: DAILY_RECOMMEND_SEARCH_TIMEOUT_MS,
    deadlineAt: collectionDeadline,
  });
  const cloudPromise = collectCloudCandidates(algorithm, collectionDeadline);
  const [searchResults, cloudItems] = await Promise.all([searchPromise, cloudPromise]);

  const collected: Array<{ candidate: ScoreCandidatePayload; item: DailyRecommendItem }> = [];
  for (const entry of searchResults) {
    if (!entry) continue;
    const { task, results } = entry;
    results.forEach(({ song, lxItem }, rank) => {
      if (!song?.title || !song.artist) return;
      if (song.duration > 0 && song.duration < MIN_DURATION_MS) return;
      if (!normalizeText(song.title) || !normalizeText(firstArtist(song.artist))) return;
      const releaseTs = extractReleaseTsSeconds(asRawRecord(song)?.rawData, song, lxItem);
      collected.push({
        candidate: {
          song_name: song.title,
          singer: song.artist,
          album: song.album || '',
          duration_ms: song.duration || 0,
          cover_url: song.coverUrl || '',
          source: task.plugin.format === 'lx' ? (song.platform || task.lxSource || '') : task.plugin.id,
          source_id: song.platformId || song.id,
          strategy_id: task.strategy.id,
          rank,
          weight: task.strategy.weight,
          ...(releaseTs > 0 ? { release_ts: releaseTs } : {}),
        },
        item: {
          song,
          reason: task.strategy.reason,
          strategyId: task.strategy.id,
          pluginName: task.plugin.name,
          lxItem,
        },
      });
    });
  }

  cloudItems.forEach((item, rank) => {
    collected.push({
      candidate: {
        song_name: item.song.title,
        singer: item.song.artist,
        album: item.song.album || '',
        duration_ms: item.song.duration || 0,
        cover_url: item.song.coverUrl || '',
        source: item.song.platform || 'cloud',
        source_id: item.song.platformId || item.song.id,
        strategy_id: 'cloud',
        rank,
        weight: 0.3,
      },
      item,
    });
  });

  const localItems = collectLocalCandidates(algorithm, localSongs);
  localItems.forEach((item, rank) => {
    collected.push({
      candidate: {
        song_name: item.song.title,
        singer: item.song.artist,
        album: item.song.album || '',
        duration_ms: item.song.duration || 0,
        cover_url: item.song.coverUrl || '',
        source: 'local',
        source_id: item.localPath || item.song.id,
        strategy_id: 'local',
        rank,
        weight: 0.3,
      },
      item,
    });
  });

  const capped = collected.slice(0, MAX_SCORE_CANDIDATES);
  return {
    candidates: capped.map(c => c.candidate),
    items: capped.map(c => c.item),
  };
}

/**
 * 调用服务端 score_daily_recommend 统一打分/排除/去重/多样性重排，
 * 严格按服务端返回顺序还原为本地完整播放载荷的 DailyRecommendItem。
 */
export async function scoreDailyRecommendCandidates(
  algorithm: DailyRecommendAlgorithm,
  collected: CollectedDailyCandidates,
): Promise<DailyRecommendItem[]> {
  if (collected.candidates.length === 0) return [];
  const auth = getStoredAuth();
  const ciyuanxiId = auth?.user?.ciyuanxi_id?.trim();
  if (!ciyuanxiId) {
    throw new DailyRecommendError('not_logged_in', '请先登录后使用每日推荐');
  }

  const limit = Math.min(50, Math.max(1, algorithm.target_count || 30));
  let data: ScoreDailyRecommendResponse;
  try {
    data = await signedRequest<ScoreDailyRecommendResponse>(
      'score_daily_recommend',
      {
        ciyuanxi_id: ciyuanxiId,
        limit,
        include_pool: false,
        candidates: collected.candidates,
      },
      { fetchTimeoutMs: 15_000, timeoutMs: 20_000 },
    );
  } catch (e) {
    if (e instanceof DailyRecommendError) throw e;
    throw new DailyRecommendError('network', `每日推荐打分失败: ${errorText(e)}`);
  }

  const serverItems = Array.isArray(data?.items) ? data.items : [];
  if (serverItems.length === 0) return [];

  const primary = new Map<string, DailyRecommendItem[]>();
  const fallback = new Map<string, DailyRecommendItem[]>();
  const enqueue = (map: Map<string, DailyRecommendItem[]>, key: string, item: DailyRecommendItem) => {
    const queue = map.get(key);
    if (queue) queue.push(item);
    else map.set(key, [item]);
  };
  collected.candidates.forEach((c, idx) => {
    const item = collected.items[idx];
    if (!item) return;
    enqueue(primary, buildScoreKey(c.song_name, c.singer, c.source_id, c.strategy_id), item);
    enqueue(fallback, `${c.song_name.slice(0, 200)}${KEY_SEP}${c.singer.slice(0, 200)}`, item);
  });

  const takeFrom = (map: Map<string, DailyRecommendItem[]>, key: string): DailyRecommendItem | undefined => {
    const queue = map.get(key);
    if (!queue || queue.length === 0) return undefined;
    const item = queue.shift();
    if (queue.length === 0) map.delete(key);
    return item;
  };

  const result: DailyRecommendItem[] = [];
  for (const s of serverItems) {
    const songName = String(s.song_name ?? '');
    const singer = String(s.singer ?? '');
    const matched = takeFrom(primary, buildScoreKey(songName, singer, String(s.source_id ?? ''), String(s.strategy_id ?? '')))
      ?? takeFrom(fallback, `${songName.slice(0, 200)}${KEY_SEP}${singer.slice(0, 200)}`);
    if (matched) result.push(matched);
  }
  return result;
}

// ==================== 插件活体探测 ====================

const ALIVE_PROBE_TTL_MS = 15 * 60_000;
const ALIVE_PROBE_TIMEOUT_MS = 4_000;
const ALIVE_PROBE_CANPLAY_TIMEOUT_MS = 1_200;
/** 仅供诊断/显式降级工具使用；候选收集主链路不再读取或等待它。 */
export const _aliveProbes = new Map<string, { alive: boolean; at: number }>();

export async function probePluginAlive(source: PluginSource, keyword: string): Promise<boolean> {
  const cached = _aliveProbes.get(source.id);
  if (cached && Date.now() - cached.at < ALIVE_PROBE_TTL_MS) return cached.alive;
  let alive = false;
  try {
    if (!(await withTimeout(canPlayMusic(source), ALIVE_PROBE_CANPLAY_TIMEOUT_MS))) {
      throw new Error('not playable');
    }
    let hits: PluginSearchResult[] = [];
    if (source.format === 'lx') {
      // lx 插件无 JS search 方法，走内置 lx_search 探测
      const lxSource = (source.sources?.[0] ?? 'kw') as LxSourceId;
      const r = await withTimeout(lxSearch(lxSource, keyword, 1, 1), ALIVE_PROBE_TIMEOUT_MS);
      hits = r.list.map(item => lxItemToSearchResult(item).song);
    } else {
      hits = await withTimeout(pluginSearch(source, keyword, 1, 1), ALIVE_PROBE_TIMEOUT_MS);
    }
    if (!hits?.length) {
      alive = true;
    } else if (source.format === 'lx') {
      const first = hits[0];
      const lxSource = first.platform || source.sources[0] || 'kw';
      const songInfo = (first.rawData && first.rawData.source === lxSource
        ? first.rawData
        : null) ?? {
        songId: first.id,
        songmid: first.id,
        name: first.title,
        singer: first.artist,
        source: lxSource,
        types: [],
      };
      const r = await withTimeout(
        resolveLxUrlForSingleQuality(source, lxSource, asRawRecord(songInfo) ?? {}, '128k'),
        ALIVE_PROBE_TIMEOUT_MS,
      );
      alive = Boolean(r?.url);
    } else {
      const info = await withTimeout(
        pluginGetMusicInfo(source, hits[0], '128k', 'lower'),
        ALIVE_PROBE_TIMEOUT_MS,
      );
      alive = Boolean(info?.url);
    }
  } catch {
    alive = false;
  }
  _aliveProbes.set(source.id, { alive, at: Date.now() });
  return alive;
}
